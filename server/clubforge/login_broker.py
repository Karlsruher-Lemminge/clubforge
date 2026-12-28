"""Login-Vermittlung (SPEC-anmeldung, ADR 0003): Anmeldewege, Zuordnung zum Mitglied, Abschluss der Anmeldung.

- Wege stehen in `auth_provider`: `email` (Link per Mail, `login_email.py`) und `oidc` (jeder OIDC-Anbieter; Zitadel
  ist ein solcher Weg und liest Aussteller und Client aus `oidc.json`, solange der Dienst läuft).
- Die App spricht nie selbst mit einem Anbieter: Der Server führt den Code-Flow (vertraulicher Client, PKCE) und gibt
  am Ende der App einen Einmal-Code an ihre Rückleitung, den sie mit ihrem eigenen PKCE-Prüfwert einlöst
  (`/native/redeem`). Das Web bekommt die Sitzung als Cookie.
- Zuordnung (§ 3): bekannte Kennung (`member_identity`), sonst – wenn der Weg es erlaubt – die bestätigte Adresse gegen
  alle Adressen der Mitgliederquelle (`member_email`).
"""

import base64
import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlencode, urlsplit
from uuid import UUID

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import audit, keys
from .auth import (
    IDP_AUTH_UNKNOWN,
    IDT_COOKIE,
    OIDC_COOKIE,
    SECOND_FACTOR,
    NativeSessionOut,
    Principal,
    _hash,
    _local_path,
    account_state,
    client_info,
    create_session,
    hold_account,
    issue_access_token,
    oidc,
    page_principal,
    require_fresh_login,
    second_factor_state,
    set_session_cookie,
)
from .config import settings
from .db import tx
from .errors import Problem
from .ids import uuid7
from .member_source import normalize_email
from .outbox import emit

router = APIRouter(prefix="/api/v1/auth")
log = logging.getLogger(__name__)

AUTH_MIN_APP_VERSION = "0.7.0"  # erste App mit diesem Ablauf; das Manifest meldet mindestens diese Version
GRANT_TTL = timedelta(minutes=2)
LINK_TTL = timedelta(minutes=10)
LINK_CODE_TTL_S = 120
FLOW_TTL_S = 600
# Bei `fresh`: So alt darf die Anmeldung beim Anbieter höchstens sein, ohne dass er neu fragt. Deutlich unter
# auth.FRESH_LOGIN, damit danach Zeit bleibt; nicht 0, das manche Anbieter wie „keine Angabe“ behandeln.
FRESH_MAX_AGE_S = 60
ID_TOKEN_MAX_AGE_S = 600
ID_TOKEN_LEEWAY_S = 60

# Codes, die die App kennt (apps/mobile/src/auth/messages.ts); nur der Code steht in einer URL, nie Freitext
LOGIN_ERRORS = frozenset({
    "not_member", "member_conflict", "identity_conflict", "email_not_verified", "invalid_state", "oidc_error",
    "token_exchange_failed", "invalid_id_token", "server_unavailable", "domain_not_allowed",
    "claim_missing", "identity_taken", "method_unavailable", "link_expired", "token_reused", "login_required",
})

# Vorlagen (§ 2): füllen beim Anlegen vor, danach gilt nur die Zeile
TEMPLATES: dict[str, dict] = {
    "google": {"label": "Mit Google anmelden", "icon": "google", "issuer": "https://accounts.google.com",
               "extra_params": {"prompt": "select_account"}, "link_by_email": True,
               "hint": "Workspace-Domain unter required_claims.hd und extra_params.hd eintragen"},
    "microsoft": {"label": "Mit Microsoft anmelden", "icon": "microsoft",
                  "issuer": "https://login.microsoftonline.com/<tenant>/v2.0", "link_by_email": True,
                  "extra_params": {"prompt": "select_account"}},
    "authentik": {"label": "Mit Vereinskonto anmelden", "icon": "key",
                  "issuer": "https://<host>/application/o/<slug>/", "link_by_email": True},
    "keycloak": {"label": "Mit Vereinskonto anmelden", "icon": "key", "issuer": "https://<host>/realms/<realm>",
                 "link_by_email": True},
    "zitadel": {"label": "Mit Vereinskonto anmelden", "icon": "key", "issuer": "", "link_by_email": True,
                "extra_params": {"prompt": "login"}},
    "generic": {"label": "Mit Vereinskonto anmelden", "icon": "key", "issuer": "https://", "link_by_email": False},
}


# ---------------------------------------------------------------- Wege


@dataclass(frozen=True)
class ProviderCfg:
    id: str
    type: str
    template: str
    label: str
    icon: str
    issuer: str | None
    client_id: str | None
    secret: str | None
    scopes: str
    extra_params: dict
    link_by_email: bool
    allowed_domains: list[str]
    required_claims: dict
    settings: dict
    enabled: bool
    position: int
    available: bool = True
    reason: str | None = None  # warum nicht verfügbar (Verwaltung)
    has_secret: bool = False


def _secret_fernet() -> Fernet:
    return Fernet(keys.derived_fernet_key("auth-provider"))


def encrypt_secret(secret: str) -> str:
    return _secret_fernet().encrypt(secret.encode()).decode()


def decrypt_secret(enc: str | None) -> str | None:
    if not enc:
        return None
    try:
        return _secret_fernet().decrypt(enc.encode()).decode()
    except InvalidToken:
        log.warning("Anmeldeweg: Client-Geheimnis nicht lesbar (CF_SECRET_KEY geändert?)")
        return None


def _zitadel_cfg() -> dict | None:
    if not settings.zitadel_enabled:  # vor dem Zwischenspeicher von `oidc()`
        return None
    try:
        return oidc()
    except (OSError, ValueError):
        return None


def _row_to_cfg(r) -> ProviderCfg:
    p = ProviderCfg(
        id=r.id, type=r.type, template=r.template, label=r.label, icon=r.icon, issuer=r.issuer,
        client_id=r.client_id, secret=decrypt_secret(r.client_secret_enc), scopes=r.scopes,
        extra_params=dict(r.extra_params or {}), link_by_email=r.link_by_email,
        allowed_domains=[d.lower() for d in (r.allowed_domains or [])], required_claims=dict(r.required_claims or {}),
        settings=dict(r.settings or {}), enabled=r.enabled, position=r.position,
        has_secret=bool(r.client_secret_enc),
    )
    if p.type == "email":
        if not settings.smtp_host:
            return replace(p, available=False, reason="no_smtp")
        return p
    if p.template == "zitadel" and not p.issuer:
        z = _zitadel_cfg()
        if z is None:
            return replace(p, available=False, reason="zitadel_missing")
        return replace(p, issuer=z["issuer"], client_id=z["web"]["client_id"], secret=z["web"]["client_secret"],
                       has_secret=True)
    if not p.issuer or not p.client_id or not p.issuer.startswith("https://"):
        return replace(p, available=False, reason="incomplete")
    return p


_cache: tuple[float, list[ProviderCfg]] = (0.0, [])


def load_providers(conn: Connection | None = None, *, fresh: bool = False) -> list[ProviderCfg]:
    """Alle Wege in Anzeigereihenfolge, mit `available`. Ohne Verbindung aus einem kurzen Zwischenspeicher (5 s,
    Manifest und Login rufen das bei jeder Anfrage)."""
    global _cache
    if conn is None and not fresh and time.monotonic() - _cache[0] < 5:
        return _cache[1]
    sql = text("SELECT * FROM auth_provider ORDER BY position, id")
    if conn is not None:
        rows = conn.execute(sql).all()
    else:
        with tx() as c:
            rows = c.execute(sql).all()
    out = [_row_to_cfg(r) for r in rows]
    if conn is None:
        _cache = (time.monotonic(), out)
    return out


def invalidate_cache() -> None:
    global _cache
    _cache = (0.0, [])


def usable(pid: str, kind: str | None = None) -> ProviderCfg:
    for p in load_providers():
        if p.id == pid and p.enabled and p.available and (kind is None or p.type == kind):
            return p
    raise Problem(404, "method_unavailable", "Diesen Anmeldeweg gibt es hier nicht")


def methods() -> list[dict]:
    """Wege für Manifest und Login-Bildschirm."""
    return [{"id": p.id, "type": p.type, "label": p.label, "icon": p.icon}
            for p in load_providers() if p.enabled and p.available]


SOCIAL_TEMPLATES = frozenset({"google", "microsoft"})
# auch über die Vorlage „generic“
SOCIAL_HOSTS = frozenset({"accounts.google.com", "login.microsoftonline.com", "login.microsoftonline.us",
                          "sts.windows.net", "login.live.com", "www.facebook.com", "facebook.com",
                          "www.linkedin.com", "linkedin.com", "www.amazon.com", "api.amazon.com"})


def mail_required(providers: list[ProviderCfg]) -> bool:
    """Wer Google, Microsoft oder über „generic“ ein anderes soziales Konto (`SOCIAL_HOSTS`) anbietet, muss auch den
    Link per Mail anbieten: Apple verlangt daneben einen gleichwertigen Weg (App Store 4.8), und nicht jedes
    Mitglied hat ein solches Konto."""
    return any(p.enabled and p.available and p.type == "oidc"
               and (p.template in SOCIAL_TEMPLATES
                    or (urlsplit(p.issuer or "").hostname or "").rstrip(".") in SOCIAL_HOSTS)
               for p in providers)


def redirect_uri(p: ProviderCfg) -> str:
    # Zitadel kennt seit jeher /api/v1/auth/callback (deploy/zitadel/bootstrap.py), alle anderen je Weg eine eigene
    if p.template == "zitadel":
        return f"{settings.public_url}/api/v1/auth/callback"
    return f"{settings.public_url}/api/v1/auth/oidc/{p.id}/callback"


# ---------------------------------------------------------------- OIDC-Anbieter

_discovery: dict[str, tuple[float, dict]] = {}
_jwks: dict[str, jwt.PyJWKClient] = {}


def discovery(issuer: str) -> dict:
    hit = _discovery.get(issuer)
    if hit and time.monotonic() - hit[0] < 3600:
        return hit[1]
    r = httpx.get(f"{issuer.rstrip('/')}/.well-known/openid-configuration", timeout=10)
    r.raise_for_status()
    doc = r.json()
    for k in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
        if not str(doc.get(k, "")).startswith("https://"):
            raise httpx.HTTPError(f"Discovery ohne {k}")
    _discovery[issuer] = (time.monotonic(), doc)
    return doc


def jwk_client(jwks_uri: str) -> jwt.PyJWKClient:
    if jwks_uri not in _jwks:
        _jwks[jwks_uri] = jwt.PyJWKClient(jwks_uri, cache_keys=True, lifespan=3600)
    return _jwks[jwks_uri]


def _issuers(p: ProviderCfg) -> list[str]:
    # Google stellt beide Formen aus (https://developers.google.com/identity/openid-connect/openid-connect)
    if p.issuer == "https://accounts.google.com":
        return ["https://accounts.google.com", "accounts.google.com"]
    return [p.issuer or ""]


def verify_id_token(p: ProviderCfg, id_token: str, nonce: str) -> dict:
    try:
        doc = discovery(p.issuer or "")
        key = jwk_client(doc["jwks_uri"]).get_signing_key_from_jwt(id_token)
        claims = jwt.decode(id_token, key.key, algorithms=["RS256", "ES256", "EdDSA"], audience=p.client_id,
                            issuer=_issuers(p), options={"require": ["exp", "iat", "sub"]},
                            leeway=ID_TOKEN_LEEWAY_S)
    except jwt.PyJWTError as e:
        raise Problem(401, "invalid_id_token", str(e)) from None
    if not secrets.compare_digest(str(claims.get("nonce", "")).encode(), nonce.encode()):
        raise Problem(401, "invalid_id_token", "nonce passt nicht")
    too_old = time.time() - ID_TOKEN_MAX_AGE_S - ID_TOKEN_LEEWAY_S
    if not isinstance(claims["iat"], int | float) or claims["iat"] < too_old:
        raise Problem(401, "invalid_id_token", "ID-Token zu alt")
    expires = datetime.fromtimestamp(float(claims["exp"]) + ID_TOKEN_LEEWAY_S, UTC)
    with tx() as conn:  # einmalig (Review G1/B2)
        conn.execute(text("DELETE FROM id_token_use WHERE expires_at < now()"))
        used = conn.execute(text("""INSERT INTO id_token_use (token_hash, expires_at) VALUES (:h, :e)
                                    ON CONFLICT (token_hash) DO NOTHING"""),
                            {"h": _hash(id_token), "e": expires}).rowcount
    if not used:
        raise Problem(401, "token_reused", "Diese Anmeldung wurde schon verwendet. Bitte melde dich erneut an.")
    return claims


def auth_time(claims: dict) -> datetime | None:
    """Wann der Anbieter die Person selbst angemeldet hat, falls er es sagt (OIDC Core § 2)"""
    at = claims.get("auth_time")
    if isinstance(at, bool) or not isinstance(at, int | float):
        return None
    try:
        return min(datetime.fromtimestamp(at, UTC), datetime.now(UTC))  # seine Uhr darf vorgehen
    except (OverflowError, ValueError, OSError):
        return None


def check_rules(p: ProviderCfg, claims: dict) -> None:
    """Regeln des Wegs (§ 2), auch beim Verknüpfen: erlaubte Domains der Adresse und Pflichtangaben im Token."""
    email = normalize_email(claims.get("email")) or ""
    if p.allowed_domains and email.rpartition("@")[2] not in p.allowed_domains:
        raise Problem(403, "domain_not_allowed", "Diese Adresse ist für die Anmeldung hier nicht zugelassen")
    for k, want in p.required_claims.items():
        got = claims.get(k)
        ok = (want in got) if isinstance(got, list) else (got is not None and str(got) == str(want))
        if not ok:
            raise Problem(403, "claim_missing", "Dieses Konto ist für die Anmeldung hier nicht zugelassen")


def rejection_key(p: ProviderCfg, subject: str) -> str:
    return subject if p.id == "zitadel" else f"{p.id}:{subject}"


def resolve_member(p: ProviderCfg, claims: dict) -> UUID:
    """Ordnet eine Anmeldung einem aktiven Mitglied zu (§ 3). Abgelehnte Anmeldungen sehen die Vereins-Admins
    (cf_note_login_rejection, eigene Transaktion) und ordnen sie bei Bedarf zu."""
    check_rules(p, claims)
    sub = str(claims["sub"])
    email = normalize_email(claims.get("email")) or ""
    verified = claims.get("email_verified") is True or claims.get("email_verified") == "true"
    with tx() as conn:
        rows = conn.execute(text("SELECT * FROM cf_match_identity(:p, :s, :e, :b)"),
                            {"p": p.id, "s": sub, "e": email, "b": p.link_by_email and verified}).all()
        if not rows and p.link_by_email and email and not verified:
            raise Problem(403, "email_not_verified", "Die Adresse ist beim Anbieter nicht bestätigt")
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
        elif rows[0].by_email and rows[0].other_subject is not None:
            # zweite Kennung desselben Wegs nur über die Adresse (M2): nicht still übernehmen; Admins ordnen zu
            problem = Problem(409, "identity_conflict",
                              "Für dieses Mitglied ist schon eine andere Anmeldung hinterlegt")
        if problem is None:
            m = rows[0]
            conn.execute(text("SELECT cf_link_identity(:p, :s, :m, :e, 'login')"),
                         {"p": p.id, "s": sub, "m": m.id, "e": email or None})
            if p.link_by_email and verified:
                confirm_email(conn, m.id, email)
            return m.id
    with tx() as conn:
        conn.execute(text("SELECT cf_note_login_rejection(:s, :e, :r, CAST(:m AS uuid[]))"),
                     {"s": rejection_key(p, sub), "e": email or None, "r": problem.code,
                      "m": [str(r.id) for r in rows]})
    raise problem


def confirm_email(conn: Connection, member_id: UUID, email: str) -> None:
    """Die Adresse gehört der Person: Nur solche gehen als bestätigt an Apps (oidc/)."""
    conn.execute(text("SELECT cf_confirm_email(:m, :e)"), {"m": member_id, "e": email})


# ---------------------------------------------------------------- Abschluss


@dataclass(frozen=True)
class Client:
    """Wer die Anmeldung begonnen hat: das Web (Cookie) oder App/Desktop (Einmal-Code an die eigene Rückleitung)."""
    kind: Literal["web", "native"] = "web"
    next: str = "/"
    challenge: str | None = None
    state: str | None = None
    redirect_uri: str | None = None
    extra: dict = field(default_factory=dict)

    def as_dict(self) -> dict:
        return {"k": self.kind, "n": self.next, "c": self.challenge, "s": self.state, "r": self.redirect_uri}

    @classmethod
    def from_dict(cls, d: dict) -> "Client":
        return cls(kind=d.get("k", "web"), next=d.get("n") or "/", challenge=d.get("c"), state=d.get("s"),
                   redirect_uri=d.get("r"))


def native_redirects() -> set[str]:
    """Rückleitungen der App für diese Instanz: die eingestellte und die Form, die die App aus dem Host bildet
    (`hostRedirectUri` in core: `org.clubforge.app:/oauth/<host ohne Port>`)."""
    host = urlsplit(settings.public_url).hostname or ""
    return {settings.native_redirect_uri, f"org.clubforge.app:/oauth/{host}"}


def make_client(kind: str, next: str | None, challenge: str | None, state: str | None,
                redirect_uri: str | None) -> Client:
    """Prüft die Angaben eines Login-Starts: Web nur lokale Pfade, App nur die eigene Rückleitung dieser Instanz und
    eine PKCE-Herausforderung (S256, base64url)."""
    if kind == "native":
        if redirect_uri not in native_redirects():
            raise Problem(400, "invalid_redirect", "Rückleitung passt nicht zu dieser Instanz")
        if not challenge or not (43 <= len(challenge) <= 128) or not all(
                c.isalnum() or c in "-_" for c in challenge):
            raise Problem(400, "invalid_challenge", "PKCE-Herausforderung fehlt oder ist ungültig")
        if not state or len(state) > 256:
            raise Problem(400, "invalid_state", "state fehlt")
        return Client(kind="native", challenge=challenge, state=state, redirect_uri=redirect_uri)
    if kind != "web":
        raise Problem(400, "invalid_client", "Unbekannte Art der Anmeldung")
    return Client(kind="web", next=next if next and _local_path(next) else "/")


def _with_query(url: str, params: dict) -> str:
    return f"{url}{'&' if '?' in url else '?'}{urlencode({k: v for k, v in params.items() if v is not None})}"


def web_session_response(conn: Connection, member_id: UUID, request: Request, target: str, *, status: int = 303,
                         idt: str | None = None, idp_auth_at: datetime | None = None) -> Response:
    _, raw = create_session(member_id, "web", device=request.headers.get("user-agent", "")[:200], platform="web",
                            idp_auth_at=idp_auth_at, conn=conn)
    resp = RedirectResponse(target if _local_path(target) else "/", status_code=status)
    set_session_cookie(resp, raw)
    if idt:
        resp.set_cookie(IDT_COOKIE, idt, max_age=settings.session_max_days * 86400, httponly=True, secure=True,
                        samesite="lax", path="/api/v1/auth")
    return resp


def issue_grant(conn: Connection, member_id: UUID, client: Client, method: str,
                idp_auth_at: datetime | None = None) -> str:
    """Einmal-Code für App und Desktop (2 min), gebunden an deren PKCE-Herausforderung."""
    code = secrets.token_urlsafe(32)
    conn.execute(text("""INSERT INTO login_ticket (id, kind, token_hash, member_id, provider, client, challenge,
                                                   state, redirect_uri, expires_at, idp_auth_at)
                         VALUES (:id, 'grant', :h, :m, :p, 'native', :c, :s, :r, :exp, :idp)"""),
                 {"id": uuid7(), "h": _hash(code), "m": member_id, "p": method, "c": client.challenge,
                  "s": client.state, "r": client.redirect_uri, "exp": datetime.now(UTC) + GRANT_TTL,
                  "idp": idp_auth_at})
    return code


def native_return_url(conn: Connection, member_id: UUID, client: Client, method: str,
                      idp_auth_at: datetime | None = None) -> str:
    code = issue_grant(conn, member_id, client, method, idp_auth_at)
    return _with_query(client.redirect_uri or settings.native_redirect_uri, {"code": code, "state": client.state})


def finish(conn: Connection, member_id: UUID, client: Client, request: Request, method: str, *,
           idt: str | None = None, idp_auth_at: datetime | None = None) -> Response:
    if client.kind == "native":
        return RedirectResponse(native_return_url(conn, member_id, client, method, idp_auth_at), status_code=303)
    return web_session_response(conn, member_id, request, client.next, idt=idt, idp_auth_at=idp_auth_at)


def fail(code: str, client: Client | None, link: bool = False) -> Response:
    """`link`: Beim Verknüpfen im Web zurück auf die Seite, von der es kam; /login zeigt Angemeldeten nichts."""
    code = code if code in LOGIN_ERRORS else "login_failed"
    if client is not None and client.kind == "native" and client.redirect_uri:
        resp: Response = RedirectResponse(_with_query(client.redirect_uri, {"error": code, "state": client.state}),
                                          status_code=303)
    elif client is not None and link:
        resp = RedirectResponse(_with_query(client.next, {"error": code}), status_code=303)
    else:
        # die wartende Seite überlebt auch einen gescheiterten Versuch (Zustimmung für einen Assistenten,
        # Anmeldung an einer App des Vereins)
        waits = ("/api/v1/oauth/", "/api/v1/oidc/")
        back = {"next": client.next} if client is not None and client.next.startswith(waits) else {}
        resp = RedirectResponse(f"/login?{urlencode({'error': code, **back}, safe='/')}", status_code=303)
    resp.delete_cookie(OIDC_COOKIE, path="/api/v1/auth")
    return resp


def login_error_redirect(code: str) -> Response:
    return fail(code, None)


# ---------------------------------------------------------------- OIDC-Ablauf


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _flow_fernet() -> Fernet:
    """Eigener Schlüssel für das Login-Cookie: das einzige Chiffrat, das beim Client liegt."""
    return Fernet(keys.derived_fernet_key("oidc-cookie"))


def start_oidc(p: ProviderCfg, client: Client, link: str | None = None, fresh: bool = False) -> Response:
    """`fresh`: Die App braucht eine neue Anmeldung (Key anlegen, Anmeldeweg verknüpfen). Ohne eigenes `prompt` des
    Wegs bittet clubforge den Anbieter darum; ob er wirklich neu fragt, entscheidet er. `max_age` verlangt außerdem
    `auth_time` im ID-Token (OIDC Core § 3.1.2.1); `auth.login_age` prüft es. Dass sie verlangt war, merkt sich das
    Cookie (`f`): Der Rückweg glaubt es nicht der Adresse."""
    doc = discovery(p.issuer or "")
    verifier = secrets.token_urlsafe(48)
    state, nonce = secrets.token_urlsafe(16), secrets.token_urlsafe(16)
    params = {**({"prompt": "login"} if fresh else {}), **{k: str(v) for k, v in p.extra_params.items()},
              **({"max_age": str(FRESH_MAX_AGE_S)} if fresh else {}),
              "client_id": p.client_id, "response_type": "code", "redirect_uri": redirect_uri(p),
              "scope": p.scopes, "state": state, "nonce": nonce,
              "code_challenge": _b64(hashlib.sha256(verifier.encode()).digest()), "code_challenge_method": "S256"}
    resp = RedirectResponse(_with_query(doc["authorization_endpoint"], params), status_code=302)
    payload = json.dumps({"p": p.id, "s": state, "n": nonce, "v": verifier, "c": client.as_dict(), "l": link,
                          "f": fresh})
    resp.set_cookie(OIDC_COOKIE, _flow_fernet().encrypt(payload.encode()).decode(), max_age=FLOW_TTL_S,
                    httponly=True, secure=True, samesite="lax", path="/api/v1/auth")
    return resp


def _exchange(p: ProviderCfg, code: str, verifier: str) -> dict:
    doc = discovery(p.issuer or "")
    data = {"grant_type": "authorization_code", "code": code, "code_verifier": verifier,
            "redirect_uri": redirect_uri(p)}
    auth = None
    methods_ = doc.get("token_endpoint_auth_methods_supported") or ["client_secret_basic"]
    if p.secret and "client_secret_basic" in methods_:
        auth = (p.client_id or "", p.secret)
    else:
        data["client_id"] = p.client_id or ""
        if p.secret:
            data["client_secret"] = p.secret
    r = httpx.post(doc["token_endpoint"], data=data, auth=auth, timeout=15)
    if r.status_code != 200:
        raise Problem(401, "token_exchange_failed", r.text[:300])
    return r.json()


@router.get("/oidc/{pid}/start")
def oidc_start(pid: str, client: str = "web", next: str = "/", challenge: str | None = None,
               state: str | None = None, redirect_uri: str | None = None, link: str | None = None,
               fresh: bool = False) -> Response:
    c: Client | None = None
    try:
        c = make_client(client, next, challenge, state, redirect_uri)
        return start_oidc(usable(pid, "oidc"), c, link, fresh)
    except Problem as e:
        return fail(e.code, c, bool(link))
    except (httpx.HTTPError, OSError):
        log.warning("Login: Anbieter %s nicht erreichbar", pid, exc_info=True)
        return fail("server_unavailable", c, bool(link))


def oidc_callback(request: Request, pid: str | None, code: str, state: str, error: str) -> Response:
    try:
        flow = json.loads(_flow_fernet().decrypt(request.cookies.get(OIDC_COOKIE, "").encode(), ttl=FLOW_TTL_S))
    except (InvalidToken, ValueError):
        return fail("oidc_error" if error else "invalid_state", None)
    client = Client.from_dict(flow.get("c") or {})
    try:
        if pid is not None and flow.get("p") != pid:
            raise Problem(400, "invalid_state", "Anmeldeweg passt nicht")
        if error:
            raise Problem(400, "oidc_error", error[:100])
        if not secrets.compare_digest(str(flow["s"]).encode(), state.encode()):
            raise Problem(400, "invalid_state")
        p = usable(flow["p"], "oidc")
        tokens = _exchange(p, code, flow["v"])
        id_token = tokens.get("id_token")
        if not id_token:
            raise Problem(401, "token_exchange_failed", "kein ID-Token")
        claims = verify_id_token(p, id_token, flow["n"])
        if flow.get("l"):
            return _finish_link(request, p, claims, flow["l"], client)
        member_id = resolve_member(p, claims)
        at = auth_time(claims)
        if at is None and not flow.get("f"):
            at = IDP_AUTH_UNKNOWN
        with tx() as conn:
            check_member_may_login(conn, member_id)
            # „Alle Sitzungen beenden“ kann den Weg seit der Zuordnung gelöst haben
            if not conn.execute(text("SELECT 1 FROM cf_match_identity(:p, :s, NULL, false) WHERE id = :m"),
                                {"p": p.id, "s": str(claims["sub"]), "m": member_id}).scalar():
                raise Problem(403, "not_member", "Anmeldeweg eben gelöst")
            resp = finish(conn, member_id, client, request, p.id, idp_auth_at=at,
                          idt=f"{p.id}|{id_token}" if client.kind == "web" else None)
        resp.delete_cookie(OIDC_COOKIE, path="/api/v1/auth")
        return resp
    except Problem as e:
        log.info("Login abgelehnt: %s %s", e.code, e.detail)
        return fail(e.code, client, bool(flow.get("l")))
    except (httpx.HTTPError, OSError):
        log.warning("Login: Anbieter nicht erreichbar", exc_info=True)
        return fail("server_unavailable", client, bool(flow.get("l")))


@router.get("/oidc/{pid}/callback")
def oidc_callback_route(pid: str, request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    return oidc_callback(request, pid, code, state, error)


@router.get("/callback")
def legacy_callback(request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    """Rückleitung des Wegs `zitadel` (in Zitadel so registriert)."""
    return oidc_callback(request, None, code, state, error)


@router.get("/config")
def auth_config() -> dict:
    """Öffentliche Anmeldewege (wie im Manifest) für Clients ohne Manifest."""
    return {"methods": methods(), "native_redirect_uri": settings.native_redirect_uri}


@router.get("/login")
def login(next: str = "/") -> Response:
    """Alter Einstieg der Web-App: ein einziger OIDC-Weg startet direkt, sonst zur Auswahl."""
    ms = methods()
    if len(ms) == 1 and ms[0]["type"] == "oidc":
        return oidc_start(ms[0]["id"], "web", next)
    return RedirectResponse(f"/login?{urlencode({'next': next})}" if _local_path(next) and next != "/"
                            else "/login", status_code=303)


# ---------------------------------------------------------------- Verknüpfen (Profil › Anmeldewege)


def create_link_ticket(member_id: UUID, pid: str, session_id: UUID) -> str:
    raw = secrets.token_urlsafe(24)
    with tx() as conn:
        require_fresh_login(conn, session_id)
        conn.execute(text("""INSERT INTO login_ticket (id, kind, token_hash, member_id, provider, session_id,
                                                       expires_at)
                             VALUES (:id, 'link', :h, :m, :p, :s, :exp)"""),
                     {"id": uuid7(), "h": _hash(raw), "m": member_id, "p": pid, "s": session_id,
                      "exp": datetime.now(UTC) + LINK_TTL})
    return raw


def _finish_link(request: Request, p: ProviderCfg, claims: dict, raw: str, client: Client) -> Response:
    """Die Start-Adresse lässt sich weitergeben. Verknüpft wird deshalb nur für die Sitzung, die sie angefordert hat: im
    Web am Cookie dieses Browsers, in App und Desktop erst beim Einlösen (`redeem_link`), denn ihr System-Browser
    kennt keine Sitzung. Sonst hinge das Konto einer anderen Person beim Anbieter an diesem Mitglied."""
    check_rules(p, claims)
    sub = str(claims["sub"])
    email = normalize_email(claims.get("email"))
    if client.kind == "native":
        with tx() as conn:
            require_fresh_login(conn, _link_ticket(conn, raw, p.id).session_id)
        code = _link_fernet().encrypt(json.dumps(
            {"t": raw, "p": p.id, "s": sub, "e": email, "c": client.challenge}).encode()).decode()
        return RedirectResponse(_with_query(client.redirect_uri or settings.native_redirect_uri,
                                            {"link_code": code, "state": client.state}), status_code=303)
    here = page_principal(request)
    _link(p, sub, email, raw, here.session_id if here else None)
    resp = RedirectResponse(client.next, status_code=303)
    resp.delete_cookie(OIDC_COOKIE, path="/api/v1/auth")
    return resp


def _link_fernet() -> Fernet:
    return Fernet(keys.derived_fernet_key("link-code"))


def _link_ticket(conn: Connection, raw: str, pid: str) -> Any:
    t = conn.execute(text("""SELECT id, member_id, session_id FROM login_ticket
                             WHERE token_hash = :h AND kind = 'link' AND provider = :p AND used_at IS NULL
                               AND expires_at > now()"""), {"h": _hash(raw), "p": pid}).one_or_none()
    if t is None:
        raise Problem(400, "link_expired", "Verknüpfen abgelaufen")
    return t


def redeem_link(p: Principal, code: str, verifier: str) -> str:
    """App und Desktop: Verknüpfen mit dem Code der Rückleitung, dem PKCE-Prüfwert und der eigenen Sitzung."""
    try:
        c = json.loads(_link_fernet().decrypt(code.encode(), ttl=LINK_CODE_TTL_S))
    except (InvalidToken, ValueError):
        raise Problem(400, "link_expired", "Verknüpfen abgelaufen") from None
    if not secrets.compare_digest(_b64(hashlib.sha256(verifier.encode()).digest()).encode(), (c["c"] or "").encode()):
        raise Problem(400, "link_expired", "Verknüpfen abgelaufen")
    provider = usable(c["p"], "oidc")
    _link(provider, c["s"], c["e"], c["t"], p.session_id)
    return provider.id


def _link(p: ProviderCfg, sub: str, email: str | None, raw: str, session_id: UUID | None) -> None:
    with tx() as conn:
        t = _link_ticket(conn, raw, p.id)
        require_fresh_login(conn, t.session_id)
        if t.session_id != session_id:
            raise Problem(400, "link_expired", "Verknüpfen abgelaufen")
        conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(t.member_id)})
        hold_account(conn, t.session_id)  # „Alle Sitzungen beenden“ löst auch den Weg, der gerade dazukommt
        if not use_ticket(conn, t.id):
            raise Problem(400, "link_expired", "Verknüpfen abgelaufen")
        known = conn.execute(text("SELECT 1 FROM member_identity WHERE provider = :p AND subject = :s "
                                  "AND member_id = :m"), {"p": p.id, "s": sub, "m": t.member_id}).scalar()
        linked = conn.execute(text("SELECT cf_link_identity(:p, :s, :m, :e, 'login')"),
                              {"p": p.id, "s": sub, "m": t.member_id, "e": email}).scalar()
        if not linked:
            raise Problem(409, "identity_taken", "Diese Anmeldung gehört schon zu einem anderen Mitglied")
        if not known:
            audit.write(conn, t.member_id, "member_identity.link", "member", t.member_id, after={"provider": p.id})
            # Glocke und Mail: Wer das nicht selbst war, muss es erfahren
            emit(conn, "IdentityLinked", "member", t.member_id, t.member_id, {"provider": p.id, "label": p.label})


# ---------------------------------------------------------------- Einlösen (App und Desktop)


class RedeemIn(BaseModel):
    code: str = Field(max_length=200)
    code_verifier: str = Field(min_length=43, max_length=128)
    device_name: str | None = Field(default=None, max_length=200)
    platform: str | None = Field(default=None, max_length=40)
    app_version: str | None = Field(default=None, max_length=40)
    os_major: Any = None


def native_session_out(conn: Connection, member_id: UUID, body: "RedeemIn | object",
                       idp_auth_at: datetime | None = None) -> NativeSessionOut:
    info = client_info(*(getattr(body, k, None) for k in ("app_version", "platform", "os_major")))
    sid, raw = create_session(member_id, "native", getattr(body, "device_name", None), idp_auth_at=idp_auth_at,
                              conn=conn, **info)
    m = conn.execute(text(f"""SELECT s.member_id, m.app_deletion_at, m.app_blocked_at, {SECOND_FACTOR}
                              FROM session s JOIN member m ON m.id = s.member_id WHERE s.id = :s"""), {"s": sid}).one()
    p = Principal(member_id, sid, m.app_deletion_at, m.app_blocked_at is not None, **second_factor_state(conn, m))
    t, exp = issue_access_token(p)
    return NativeSessionOut(token=t, expires_at=exp, member_id=str(member_id), endpoint=settings.sync_url,
                            refresh_token=raw, **account_state(p))


def check_member_may_login(conn: Connection, member_id: UUID) -> None:
    """Auch gesperrte Mitglieder: Ihre Sitzung taugt nur dazu, das App-Konto zu löschen (`auth.current`).

    Hält die Person bis zum Ende der Transaktion fest. In derselben Transaktion den Einmal-Code verbrauchen (danach,
    `use_ticket`) und Sitzung oder neuen Code anlegen: „Alle Sitzungen beenden“, Sperre, Austritt und Konto-Löschung
    warten dann und beenden auch das Neue; waren sie schneller, gilt der Code nicht mehr (`auth.end_login_tickets`)."""
    m = conn.execute(text("SELECT status FROM member WHERE id = :m FOR NO KEY UPDATE"),
                     {"m": member_id}).one_or_none()
    if m is None or m.status != "active":
        raise Problem(403, "not_member", "Mitgliedschaft nicht aktiv")


def use_ticket(conn: Connection, ticket_id: UUID) -> bool:
    return bool(conn.execute(text("""UPDATE login_ticket SET used_at = now()
                                     WHERE id = :id AND used_at IS NULL AND expires_at > now()"""),
                             {"id": ticket_id}).rowcount)


@router.post("/native/redeem")
def native_redeem(body: RedeemIn) -> NativeSessionOut:
    """Löst den Einmal-Code der Rückleitung ein (RFC 7636: S256 des Prüfwerts muss zur Herausforderung passen)."""
    with tx() as conn:
        t = conn.execute(text("""SELECT id, member_id, challenge, idp_auth_at FROM login_ticket
                                 WHERE token_hash = :h AND kind = 'grant' AND used_at IS NULL
                                   AND expires_at > now()"""), {"h": _hash(body.code)}).one_or_none()
        if t is not None:
            check_member_may_login(conn, t.member_id)
        if t is None or not use_ticket(conn, t.id):
            raise Problem(400, "invalid_grant", "Anmeldung abgelaufen oder schon verwendet")
        if secrets.compare_digest(_b64(hashlib.sha256(body.code_verifier.encode()).digest()).encode(),
                                  (t.challenge or "").encode()):
            return native_session_out(conn, t.member_id, body, t.idp_auth_at)
    # erst nach dem Commit ablehnen: Ein falscher Prüfwert verbraucht den Code (ein einziger Versuch)
    raise Problem(400, "invalid_grant", "Prüfwert passt nicht")


# ---------------------------------------------------------------- Abmelden


def end_session_url(idt: str | None) -> str | None:
    """RP-initiated Logout (OIDC) beim Weg der Anmeldung, falls er das anbietet (Zitadel): sonst wäre man beim
    nächsten Anmelden sofort wieder dieselbe Person. Das Cookie trägt `<weg>|<id_token>`."""
    if not idt or "|" not in idt:
        return None
    pid, _, id_token = idt.partition("|")
    try:
        p = usable(pid, "oidc")
        endpoint = discovery(p.issuer or "").get("end_session_endpoint")
    except (Problem, httpx.HTTPError, OSError):
        return None
    if not endpoint:
        return None
    return _with_query(endpoint, {"id_token_hint": id_token, "client_id": p.client_id,
                                  "post_logout_redirect_uri": settings.public_url + "/"})
