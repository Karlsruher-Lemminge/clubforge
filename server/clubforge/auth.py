"""Login und Sitzungen (SPEC-v2 § 3.5).

- Web: Backend-for-Frontend mit Authorization Code + PKCE gegen Zitadel, Sitzung im Cookie.
- App: PKCE im System-Browser, die App reicht das ID-Token an /auth/native/session weiter und
  bekommt ein rotierendes Refresh-Token.
- Beide bekommen kurzlebige Access-Tokens (EdDSA, 5 min) für API und PowerSync.
"""

import base64
import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated
from urllib.parse import urlencode
from uuid import UUID

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from . import keys
from .config import settings
from .db import tx
from .errors import Problem
from .ids import uuid7
from .member_source import normalize_email

router = APIRouter(prefix="/api/v1/auth")
log = logging.getLogger(__name__)

SESSION_COOKIE = "cf_session"  # eigener Name, Zitadel nutzt denselben Host (anderer Port)
OIDC_COOKIE = "cf_oidc"
IDT_COOKIE = "cf_idt"  # ID-Token als id_token_hint für das Abmelden bei Zitadel (nur Web, HttpOnly)


# ---------------------------------------------------------------- OIDC-Konfiguration


@lru_cache
def oidc() -> dict:
    with open(settings.oidc_bootstrap) as f:
        return json.load(f)


_discovery: dict | None = None
_jwk_client: jwt.PyJWKClient | None = None


def discovery() -> dict:
    global _discovery
    if _discovery is None:
        r = httpx.get(f"{oidc()['issuer']}/.well-known/openid-configuration", timeout=10)
        r.raise_for_status()
        _discovery = r.json()
    return _discovery


def jwk_client() -> jwt.PyJWKClient:
    global _jwk_client
    if _jwk_client is None:
        _jwk_client = jwt.PyJWKClient(discovery()["jwks_uri"], cache_keys=True, lifespan=3600)
    return _jwk_client


ID_TOKEN_MAX_AGE_S = 600  # native Anmeldung: ID-Token höchstens 10 min alt (Einlösen direkt nach dem Login)
ID_TOKEN_LEEWAY_S = 60  # Uhrabweichung zwischen Zitadel und API


def verify_id_token(id_token: str, audience: str, nonce: str | None, max_age_s: int | None = None) -> dict:
    try:
        key = jwk_client().get_signing_key_from_jwt(id_token)
        claims = jwt.decode(
            id_token, key.key, algorithms=["RS256", "ES256", "EdDSA"], audience=audience,
            issuer=oidc()["issuer"], options={"require": ["exp", "iat", "sub"]}, leeway=ID_TOKEN_LEEWAY_S,
        )
    except jwt.PyJWTError as e:
        raise Problem(401, "invalid_id_token", str(e)) from None
    if nonce is not None and not secrets.compare_digest(str(claims.get("nonce", "")).encode(), nonce.encode()):
        raise Problem(401, "invalid_id_token", "nonce passt nicht")
    if max_age_s is not None and not isinstance(claims["iat"], int | float):
        raise Problem(401, "invalid_id_token", "iat fehlt")
    if max_age_s is not None and claims["iat"] < time.time() - max_age_s - ID_TOKEN_LEEWAY_S:
        raise Problem(401, "invalid_id_token", "ID-Token zu alt")
    return claims


def use_id_token_once(id_token: str, claims: dict) -> None:
    """Ein ID-Token wird nur einmal gegen eine Sitzung getauscht (Review G1/B2): die Nonce stammt vom Client und
    beweist dem Server nichts, ein abgegriffenes Token wäre sonst bis zu seinem Ablauf beliebig oft einlösbar.
    Gespeichert wird nur der Hash, bis das Token ohnehin abläuft."""
    expires = datetime.fromtimestamp(float(claims["exp"]) + ID_TOKEN_LEEWAY_S, UTC)
    with tx() as conn:
        conn.execute(text("DELETE FROM id_token_use WHERE expires_at < now()"))
        used = conn.execute(text("""INSERT INTO id_token_use (token_hash, expires_at) VALUES (:h, :e)
                                    ON CONFLICT (token_hash) DO NOTHING"""),
                            {"h": _hash(id_token), "e": expires}).rowcount
    if not used:
        raise Problem(401, "token_reused", "Diese Anmeldung wurde schon verwendet. Bitte melde dich erneut an.")


# ---------------------------------------------------------------- Sitzungen


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def match_member(claims: dict) -> UUID:
    """Ordnet die Zitadel-Identität einem aktiven Mitglied zu (F-AUTH-02, SPEC.md § 8.2).

    Zuerst die bekannte Identität (`zitadel_sub`; die Provisionierung setzt sie schon vor der ersten Anmeldung) und die
    manuelle Zuordnung (identity_override, F-ADM-04), sonst die bestätigte Adresse gegen alle Adressen der Quelle
    (member_email), beides über cf_match_member. Passt die Adresse auf mehrere Mitglieder, entscheidet nur ein einziges
    aktives darunter; sonst Konflikt. Hat das Mitglied schon eine andere Identität, reicht die Adresse nicht
    (Konflikt). Abgelehnte Anmeldungen sehen die Vereins-Admins (cf_note_login_rejection, eigene
    Transaktion)."""
    sub = claims["sub"]
    email = normalize_email(claims.get("email")) or ""
    if not claims.get("email_verified"):
        raise Problem(403, "email_not_verified", "E-Mail-Adresse ist in Zitadel nicht bestätigt")
    with tx() as conn:
        rows = conn.execute(text("SELECT * FROM cf_match_member(:s, :e)"), {"s": sub, "e": email}).all()
        active = [r for r in rows if r.status == "active"]
        if len(rows) > 1 and len(active) == 1 and rows[0].by_email:
            rows = active
        problem = None
        if not rows:
            problem = Problem(403, "not_member", "Kein aktives Mitglied mit dieser Adresse gefunden", email=email)
        elif len(rows) > 1:
            problem = Problem(409, "member_conflict", "Adresse passt auf mehrere Mitglieder")
        elif rows[0].status != "active":
            problem = Problem(403, "not_member", "Mitgliedschaft nicht aktiv")
        elif rows[0].by_email and rows[0].zitadel_sub is not None and rows[0].zitadel_sub != sub:
            # zweite Identität nur über die Adresse (M2): nicht still übernehmen; Admins ordnen sie bei Bedarf über
            # identity_override zu
            problem = Problem(
                409, "identity_conflict", "Für dieses Mitglied ist schon eine andere Anmeldung hinterlegt"
            )
        if problem is None:
            m = rows[0]
            blocked = conn.execute(text("SELECT app_blocked_at FROM member WHERE id = :id"), {"id": m.id}).scalar()
            if blocked is not None:  # App-Sperre (F-CHAT-08 AK6, F-ADM-05), unabhängig vom Status
                raise Problem(403, "app_blocked", "Der Zugang zur App ist gesperrt. Bitte wende dich an den Verein.")
            if m.zitadel_sub is None:
                conn.execute(text("UPDATE member SET zitadel_sub = :s, updated_at = now() WHERE id = :id"),
                             {"s": sub, "id": m.id})
            return m.id
    with tx() as conn:
        conn.execute(text("SELECT cf_note_login_rejection(:s, :e, :r, CAST(:m AS uuid[]))"),
                     {"s": sub, "e": email or None, "r": problem.code, "m": [str(r.id) for r in rows]})
    raise problem


def create_session(member_id: UUID, kind: str, device: str | None = None, platform: str | None = None,
                   app_version: str | None = None) -> tuple[UUID, str]:
    sid = uuid7()
    token = secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    with tx() as conn:
        conn.execute(
            text("""INSERT INTO session (id, member_id, kind, token_hash, device_name, platform, app_version,
                                         expires_at, max_expires_at)
                    VALUES (:id, :m, :k, :h, :d, :p, :v, :exp, :max)"""),
            {"id": sid, "m": member_id, "k": kind, "h": _hash(token), "d": device, "p": platform,
             "v": app_version, "exp": now + timedelta(days=settings.session_idle_days),
             "max": now + timedelta(days=settings.session_max_days)},
        )
    return sid, f"{sid}.{token}"


@dataclass(frozen=True)
class Principal:
    member_id: UUID
    session_id: UUID


def _load_session(raw: str, rotate: bool) -> tuple[Principal, str | None]:
    """Prüft ein Sitzungstoken `<sid>.<secret>`. Mit rotate wird ein neues Secret ausgegeben;
    ein bereits verbrauchtes Secret beendet die Sitzung (Erkennung gestohlener Refresh-Tokens)."""
    try:
        sid_s, secret = raw.split(".", 1)
        sid = UUID(sid_s)
    except ValueError:
        raise Problem(401, "invalid_session") from None
    fail: Problem | None = None
    with tx() as conn:
        s = conn.execute(
            text("""SELECT s.*, m.status AS member_status, m.app_blocked_at
                    FROM session s JOIN member m ON m.id = s.member_id
                    WHERE s.id = :id FOR UPDATE OF s"""), {"id": sid}
        ).one_or_none()
        h = _hash(secret)
        now = datetime.now(UTC)
        revoke_reason = None
        if s is None:
            fail = Problem(401, "invalid_session")
        elif s.revoked_at is not None:
            fail = Problem(401, "session_revoked", s.revoked_reason or "")
        elif rotate and s.token_hash != h:
            # Ein verbrauchtes Secret (auch älter als eine Rotation) zeigt ein kopiertes Refresh-Token: Sitzung beenden.
            # Die Sitzungs-ID allein kennt nur, wer ein Token dieser Sitzung hatte.
            revoke_reason = "token_reuse"
        elif s.token_hash != h:
            fail = Problem(401, "invalid_session")
        elif s.expires_at < now or s.max_expires_at < now:
            fail = Problem(401, "session_expired")
        elif s.member_status != "active":
            revoke_reason = "member_inactive"
        elif s.app_blocked_at is not None:
            revoke_reason = "app_blocked"
        if revoke_reason:
            # Widerruf wird festgeschrieben, bevor der Fehler die Anfrage beendet
            conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = :r WHERE id = :id"),
                         {"id": sid, "r": revoke_reason})
            fail = Problem(401, "session_revoked", revoke_reason)
        if fail is None:
            new_raw = None
            params = {"id": sid, "exp": min(now + timedelta(days=settings.session_idle_days), s.max_expires_at)}
            if rotate:
                new_secret = secrets.token_urlsafe(32)
                conn.execute(text("""UPDATE session SET prev_token_hash = token_hash, token_hash = :h,
                                     last_used_at = now(), expires_at = :exp WHERE id = :id"""),
                             {**params, "h": _hash(new_secret)})
                new_raw = f"{sid}.{new_secret}"
            else:
                conn.execute(text("UPDATE session SET last_used_at = now(), expires_at = :exp WHERE id = :id"),
                             params)
            principal = Principal(s.member_id, sid)
    if fail is not None:
        raise fail
    return principal, new_raw


def session_active(sid: UUID) -> bool:
    with tx() as conn:
        return bool(conn.execute(
            text("""SELECT 1 FROM session s JOIN member m ON m.id = s.member_id
                    WHERE s.id = :id AND s.revoked_at IS NULL AND m.status = 'active'
                      AND m.app_blocked_at IS NULL AND s.expires_at > now() AND s.max_expires_at > now()"""),
            {"id": sid}
        ).first())


# ---------------------------------------------------------------- Access-Tokens


def issue_access_token(p: Principal) -> tuple[str, int]:
    key, kid = keys.signing_key()
    now = int(time.time())
    exp = now + settings.access_token_ttl_s
    token = jwt.encode(
        {"sub": str(p.member_id), "sid": str(p.session_id), "aud": ["api", "powersync"],
         "iss": settings.public_url, "iat": now, "exp": exp},
        key, algorithm="EdDSA", headers={"kid": kid},
    )
    return token, exp


def verify_access_token(token: str) -> Principal:
    key, _ = keys.signing_key()
    try:
        claims = jwt.decode(token, key.public_key(), algorithms=["EdDSA"], audience="api",
                            issuer=settings.public_url)
    except jwt.ExpiredSignatureError:
        raise Problem(401, "token_expired") from None
    except jwt.PyJWTError as e:
        raise Problem(401, "invalid_token", str(e)) from None
    p = Principal(UUID(claims["sub"]), UUID(claims["sid"]))
    if not session_active(p.session_id):
        raise Problem(401, "session_revoked")
    return p


def current(request: Request, authorization: Annotated[str | None, Header()] = None,
            x_cf_csrf: Annotated[str | None, Header()] = None) -> Principal:
    """Bearer-Token (App) oder Sitzungs-Cookie (Web). Schreibende Cookie-Anfragen brauchen den
    Header X-CF-CSRF, den ein fremder Ursprung ohne CORS nicht setzen kann."""
    if authorization and authorization.lower().startswith("bearer "):
        return verify_access_token(authorization[7:])
    raw = request.cookies.get(SESSION_COOKIE)
    if raw:
        if request.method not in ("GET", "HEAD") and x_cf_csrf != "1":
            raise Problem(403, "csrf")
        principal, _ = _load_session(raw, rotate=False)
        return principal
    raise Problem(401, "unauthenticated")


CurrentPrincipal = Annotated[Principal, Depends(current)]


# ---------------------------------------------------------------- Endpunkte


@router.get("/jwks.json")
def get_jwks() -> dict:
    return keys.jwks()


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _fernet() -> Fernet:
    """Eigener Schlüssel für das Login-Cookie (abgeleitet aus CF_SECRET_KEY): das einzige Chiffrat, das beim Client
    liegt, soll nicht mit dem Schlüssel der gespeicherten Geheimnisse (iCal, gcal, Webhooks) entstehen."""
    return Fernet(keys.derived_fernet_key("oidc-cookie"))


def _local_path(path: str) -> bool:
    """Nur Pfade dieser App als Rücksprung, keine offenen Weiterleitungen („//fremd.example“)."""
    return path.startswith("/") and not path.startswith("//") and "\\" not in path


class AuthConfigOut(BaseModel):
    issuer: str
    native_client_id: str
    native_redirect_uri: str


@router.get("/config")
def auth_config() -> AuthConfigOut:
    """Öffentliche Login-Konfiguration für die nativen Apps (PKCE direkt gegen Zitadel)."""
    return AuthConfigOut(issuer=oidc()["issuer"], native_client_id=oidc()["native"]["client_id"],
                         native_redirect_uri=settings.native_redirect_uri)


# Codes, die die App-Seite /anmelden kennt (apps/mobile/src/auth/messages.ts).
# Nur der Code steht in der URL, nie Freitext.
LOGIN_ERRORS = frozenset({
    "not_member", "member_conflict", "identity_conflict", "email_not_verified", "invalid_state", "oidc_error",
    "token_exchange_failed", "invalid_id_token", "server_unavailable", "app_blocked",
})


def login_error_redirect(code: str) -> Response:
    """Fehler beim Web-Login: ein Mensch sitzt vor dem Browser, also zurück in die App mit einer verständlichen
    Seite statt rohem JSON (die API für die App bleibt problem+json)."""
    resp = RedirectResponse(f"/anmelden?{urlencode({'fehler': code if code in LOGIN_ERRORS else 'login_failed'})}",
                            status_code=303)
    resp.delete_cookie(OIDC_COOKIE, path="/api/v1/auth")
    return resp


@router.get("/login")
def login(next: str = "/") -> Response:
    try:
        return _start_login(next)
    except (httpx.HTTPError, OSError):
        log.warning("Login: Zitadel nicht erreichbar", exc_info=True)
        return login_error_redirect("server_unavailable")


def _start_login(next: str) -> Response:
    verifier = secrets.token_urlsafe(48)
    state, nonce = secrets.token_urlsafe(16), secrets.token_urlsafe(16)
    params = {
        "client_id": oidc()["web"]["client_id"],
        "response_type": "code",
        "redirect_uri": f"{settings.public_url}/api/v1/auth/callback",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": _b64(hashlib.sha256(verifier.encode()).digest()),
        "code_challenge_method": "S256",
        # Immer Anmeldedaten verlangen, nie still die noch bestehende Zitadel-Sitzung nutzen (select_account zeigt sie
        # in Zitadel v4 weiter zur Auswahl an): so kann man die Person wechseln
        "prompt": "login",
    }
    resp = RedirectResponse(f"{discovery()['authorization_endpoint']}?{urlencode(params)}", status_code=302)
    payload = json.dumps({"s": state, "n": nonce, "v": verifier, "next": next if _local_path(next) else "/"})
    resp.set_cookie(OIDC_COOKIE, _fernet().encrypt(payload.encode()).decode(), max_age=600, httponly=True,
                    secure=True, samesite="lax", path="/api/v1/auth")
    return resp


@router.get("/callback")
def callback(request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    try:
        return _finish_login(request, code, state, error)
    except Problem as e:
        log.info("Login abgelehnt: %s %s", e.code, e.detail)
        return login_error_redirect(e.code)
    except (httpx.HTTPError, OSError):
        log.warning("Login: Zitadel nicht erreichbar", exc_info=True)
        return login_error_redirect("server_unavailable")


def _finish_login(request: Request, code: str, state: str, error: str) -> Response:
    if error:
        raise Problem(400, "oidc_error", error)
    try:
        flow = json.loads(_fernet().decrypt(request.cookies.get(OIDC_COOKIE, "").encode(), ttl=600))
    except (InvalidToken, ValueError):
        raise Problem(400, "invalid_state", "Login-Vorgang abgelaufen") from None
    if not secrets.compare_digest(str(flow["s"]).encode(), state.encode()):
        raise Problem(400, "invalid_state")
    web = oidc()["web"]
    r = httpx.post(
        discovery()["token_endpoint"],
        data={"grant_type": "authorization_code", "code": code, "code_verifier": flow["v"],
              "redirect_uri": f"{settings.public_url}/api/v1/auth/callback"},
        auth=(web["client_id"], web["client_secret"]), timeout=15,
    )
    if r.status_code != 200:
        raise Problem(401, "token_exchange_failed", r.text[:300])
    id_token = r.json()["id_token"]
    claims = verify_id_token(id_token, web["client_id"], flow["n"])
    member_id = match_member(claims)
    _, raw = create_session(member_id, "web", device=request.headers.get("user-agent", "")[:200], platform="web")
    resp = RedirectResponse(flow["next"], status_code=302)
    resp.delete_cookie(OIDC_COOKIE, path="/api/v1/auth")
    resp.set_cookie(SESSION_COOKIE, raw, max_age=settings.session_max_days * 86400, httponly=True, secure=True,
                    samesite="lax", path="/")
    resp.set_cookie(IDT_COOKIE, id_token, max_age=settings.session_max_days * 86400, httponly=True, secure=True,
                    samesite="lax", path="/api/v1/auth")
    return resp


class TokenOut(BaseModel):
    token: str
    expires_at: int
    member_id: str
    endpoint: str


@router.get("/token")
def token(request: Request, authorization: Annotated[str | None, Header()] = None) -> TokenOut:
    """Access-Token für die Web-App, nur über das Sitzungs-Cookie. Mit einem Bearer-Token ließe sich sonst aus einem
    abgegriffenen Access-Token eine endlose Kette neuer machen (die App erneuert über /refresh)."""
    if authorization and authorization.lower().startswith("bearer "):
        raise Problem(403, "cookie_required", "Neue Zugangstoken gibt es nur mit der Sitzung im Browser")
    p = current(request, authorization=None, x_cf_csrf=None)
    t, exp = issue_access_token(p)
    return TokenOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url)


class NativeSessionIn(BaseModel):
    id_token: str = Field(max_length=16384)
    nonce: str = Field(max_length=256)
    device_name: str | None = Field(default=None, max_length=200)
    platform: str | None = Field(default=None, max_length=40)
    app_version: str | None = Field(default=None, max_length=40)


class NativeSessionOut(TokenOut):
    refresh_token: str


@router.post("/native/session")
def native_session(body: NativeSessionIn) -> NativeSessionOut:
    claims = verify_id_token(body.id_token, oidc()["native"]["client_id"], body.nonce, max_age_s=ID_TOKEN_MAX_AGE_S)
    use_id_token_once(body.id_token, claims)
    member_id = match_member(claims)
    sid, raw = create_session(member_id, "native", body.device_name, body.platform, body.app_version)
    t, exp = issue_access_token(Principal(member_id, sid))
    return NativeSessionOut(token=t, expires_at=exp, member_id=str(member_id), endpoint=settings.sync_url,
                            refresh_token=raw)


class RefreshIn(BaseModel):
    refresh_token: str


@router.post("/refresh")
def refresh(body: RefreshIn) -> NativeSessionOut:
    p, new_raw = _load_session(body.refresh_token, rotate=True)
    assert new_raw is not None
    t, exp = issue_access_token(p)
    return NativeSessionOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url,
                            refresh_token=new_raw)


def end_session_url(id_token: str | None) -> str | None:
    """RP-initiated Logout (OIDC): beendet auch die SSO-Sitzung bei Zitadel, sonst wäre man beim nächsten Anmelden
    sofort wieder dieselbe Person. Ohne ID-Token (App, abgelaufenes Cookie) gibt es keine Adresse."""
    if not id_token:
        return None
    try:
        endpoint = discovery().get("end_session_endpoint")
    except (httpx.HTTPError, OSError):
        log.warning("Abmelden: Zitadel-Discovery nicht erreichbar", exc_info=True)
        return None
    if not endpoint:
        return None
    params = {"id_token_hint": id_token, "client_id": oidc()["web"]["client_id"],
              "post_logout_redirect_uri": settings.public_url + "/"}
    return f"{endpoint}?{urlencode(params)}"


@router.post("/logout")
def logout(request: Request, p: CurrentPrincipal) -> Response:
    with tx() as conn:
        conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'logout' WHERE id = :id"),
                     {"id": p.session_id})
    url = end_session_url(request.cookies.get(IDT_COOKIE))
    resp = JSONResponse({"end_session_url": url}) if url else Response(status_code=204)
    resp.delete_cookie(SESSION_COOKIE, path="/")
    resp.delete_cookie(IDT_COOKIE, path="/api/v1/auth")
    return resp
