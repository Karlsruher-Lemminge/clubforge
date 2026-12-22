"""Login und Sitzungen (SPEC-v2 § 3.5).

- Wie sich eine Person ausweist, entscheidet die Login-Vermittlung (`login_broker.py`, SPEC-anmeldung): Web bekommt
  danach eine Sitzung im Cookie, App und Desktop ein rotierendes Refresh-Token.
- Beide bekommen kurzlebige Access-Tokens (EdDSA, 5 min) für API und PowerSync.
"""

import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated
from uuid import UUID

import jwt
from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import text

from . import keys
from .config import settings
from .db import tx
from .errors import Problem
from .ids import uuid7

router = APIRouter(prefix="/api/v1/auth")
log = logging.getLogger(__name__)

SESSION_COOKIE = "cf_session"  # eigener Name, Zitadel nutzt denselben Host (anderer Port)
OIDC_COOKIE = "cf_oidc"
APP_DELETION_GRACE = timedelta(days=30)  # Bedenkzeit, wie lifecycle.ANONYMIZE_AFTER
IDT_COOKIE = "cf_idt"  # `<weg>|<ID-Token>` als id_token_hint fürs Abmelden beim Anbieter (nur Web, HttpOnly)


# ---------------------------------------------------------------- OIDC-Konfiguration


@lru_cache
def oidc() -> dict:
    """Zugang zu Zitadel aus dem Bootstrap (nur mit Compose-Profil `zitadel`; sonst OSError)."""
    if not settings.zitadel_enabled:
        raise FileNotFoundError("Zitadel ist aus (Compose-Profil zitadel)")
    with open(settings.oidc_bootstrap) as f:
        return json.load(f)


# ---------------------------------------------------------------- Sitzungen


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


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
        # erste Anmeldung festhalten (Migration 0047): erst danach sehen andere die Person, wenn der Verein das will
        conn.execute(text("SELECT cf_note_login(:m)"), {"m": member_id})
    return sid, f"{sid}.{token}"


@dataclass(frozen=True)
class Principal:
    member_id: UUID
    session_id: UUID
    # App-Konto gelöscht, 30 Tage Bedenkzeit (Migration 0050): Die Sitzung taugt nur zum Wiederherstellen (`current`)
    app_deletion_at: datetime | None = None
    # App-Sperre: Die Sitzung taugt nur dazu, das App-Konto zu löschen (`current`)
    app_blocked: bool = False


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
            text("""SELECT s.*, m.status AS member_status, m.app_blocked_at, m.app_deletion_at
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
        elif s.app_blocked_at is not None and s.created_at <= s.app_blocked_at:
            # nur Sitzungen von vor der Sperre; wer sich danach anmeldet, kann noch das App-Konto löschen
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
            principal = Principal(s.member_id, sid, s.app_deletion_at, s.app_blocked_at is not None)
    if fail is not None:
        raise fail
    return principal, new_raw


def session_principal(sid: UUID) -> Principal | None:
    """Zu wem eine gültige Sitzung gehört, sonst None."""
    with tx() as conn:
        r = conn.execute(
            text("""SELECT s.member_id, m.app_deletion_at, m.app_blocked_at IS NOT NULL AS blocked
                    FROM session s JOIN member m ON m.id = s.member_id
                    WHERE s.id = :id AND s.revoked_at IS NULL AND m.status = 'active'
                      AND (m.app_blocked_at IS NULL OR s.created_at > m.app_blocked_at)
                      AND s.expires_at > now() AND s.max_expires_at > now()"""),
            {"id": sid}
        ).first()
    return Principal(r.member_id, sid, r.app_deletion_at, r.blocked) if r else None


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
    p = session_principal(UUID(claims["sid"]))
    if p is None or p.member_id != UUID(claims["sub"]):
        raise Problem(401, "session_revoked")
    return p


def current_any(request: Request, authorization: Annotated[str | None, Header()] = None,
            x_cf_csrf: Annotated[str | None, Header()] = None) -> Principal:
    """Bearer-Token (App) oder Sitzungs-Cookie (Web). Schreibende Cookie-Anfragen brauchen den
    Header X-CF-CSRF, den ein fremder Ursprung ohne CORS nicht setzen kann. Nimmt auch Sitzungen gelöschter und
    gesperrter App-Konten an: nur für Token, Abmelden, Löschen und Wiederherstellen (Positivliste in
    test_app_account.py), alles andere nimmt `current`."""
    if authorization and authorization.lower().startswith("bearer "):
        return verify_access_token(authorization[7:])
    raw = request.cookies.get(SESSION_COOKIE)
    if raw:
        if request.method not in ("GET", "HEAD") and x_cf_csrf != "1":
            raise Problem(403, "csrf")
        principal, _ = _load_session(raw, rotate=False)
        return principal
    raise Problem(401, "unauthenticated")


AnyPrincipal = Annotated[Principal, Depends(current_any)]


def current(p: AnyPrincipal) -> Principal:
    if p.app_deletion_at is not None:
        raise Problem(403, "app_deletion_pending", "Dein App-Konto ist gelöscht. Du kannst es noch wiederherstellen.")
    if p.app_blocked:
        raise Problem(403, "app_blocked", "Der Zugang zur App ist gesperrt. Bitte wende dich an den Verein.")
    return p


CurrentPrincipal = Annotated[Principal, Depends(current)]


# ---------------------------------------------------------------- Endpunkte


@router.get("/jwks.json")
def get_jwks() -> dict:
    return keys.jwks()


def _local_path(path: str) -> bool:
    """Nur Pfade dieser App als Rücksprung, keine offenen Weiterleitungen („//fremd.example“)."""
    return path.startswith("/") and not path.startswith("//") and "\\" not in path


class TokenOut(BaseModel):
    token: str
    expires_at: int
    member_id: str
    endpoint: str
    # App-Konto gelöscht: Tag der endgültigen Löschung; die App zeigt dann nur „Konto wiederherstellen?“
    account_delete_at: datetime | None = None
    # App-Sperre: Die App zeigt nur den Hinweis und „App-Konto löschen“
    account_blocked: bool = False


def account_state(p: Principal) -> dict:
    return {"account_delete_at": account_delete_at(p), "account_blocked": p.app_blocked}


def account_delete_at(p: Principal) -> datetime | None:
    return p.app_deletion_at + APP_DELETION_GRACE if p.app_deletion_at else None


@router.get("/token")
def token(request: Request, authorization: Annotated[str | None, Header()] = None) -> TokenOut:
    """Access-Token für die Web-App, nur über das Sitzungs-Cookie. Mit einem Bearer-Token ließe sich sonst aus einem
    abgegriffenen Access-Token eine endlose Kette neuer machen (die App erneuert über /refresh)."""
    if authorization and authorization.lower().startswith("bearer "):
        raise Problem(403, "cookie_required", "Neue Zugangstoken gibt es nur mit der Sitzung im Browser")
    p = current_any(request, authorization=None, x_cf_csrf=None)
    t, exp = issue_access_token(p)
    return TokenOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url,
                    **account_state(p))


class NativeSessionOut(TokenOut):
    refresh_token: str


class RefreshIn(BaseModel):
    refresh_token: str


@router.post("/refresh")
def refresh(body: RefreshIn) -> NativeSessionOut:
    p, new_raw = _load_session(body.refresh_token, rotate=True)
    assert new_raw is not None
    t, exp = issue_access_token(p)
    return NativeSessionOut(token=t, expires_at=exp, member_id=str(p.member_id), endpoint=settings.sync_url,
                            refresh_token=new_raw, **account_state(p))


@router.post("/logout")
def logout(request: Request, p: AnyPrincipal) -> Response:
    with tx() as conn:
        conn.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'logout' WHERE id = :id"),
                     {"id": p.session_id})
    from .login_broker import end_session_url  # login_broker importiert auth

    url = end_session_url(request.cookies.get(IDT_COOKIE))
    resp = JSONResponse({"end_session_url": url}) if url else Response(status_code=204)
    resp.delete_cookie(SESSION_COOKIE, path="/")
    resp.delete_cookie(IDT_COOKIE, path="/api/v1/auth")
    return resp
