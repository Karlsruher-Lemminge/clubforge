"""Google Meet anlegen (F-EVT-19, Stufe 2): ein verbundenes Google-Konto des Vereins, daraus Links für Termine.

- Ein Vereins-Admin verbindet das Konto einmal im Browser (Code-Flow mit PKCE). Verlangt wird nur
  `meetings.space.created`: Räume anlegen und die selbst angelegten sehen. Kein Zugriff auf Kalender, Mail oder fremde
  Treffen, keine Rechte über die ganze Domain.
- Client-Geheimnis und Refresh-Token liegen verschlüsselt in `meet_account` (eine Zeile), lesbar nur für Vereins-Admins
  und über `cf_meet_credentials` für Personen, die Termine anlegen dürfen. Heraus geht nur der fertige Link.
- Räume entstehen mit `accessType: OPEN`: Das Konto des Vereins sitzt in keinem Treffen und könnte niemanden
  hereinlassen, Mitglieder mit privatem Google-Konto oder ohne Konto stünden sonst vor der Tür.
- Wer für den Termin verantwortlich ist, wird Co-Host; das gleicht der Worker ab (`meet_cohosts.py`).
- Google wird nie innerhalb einer Datenbank-Transaktion gerufen.
"""

import base64
import hashlib
import json
import logging
import secrets
import time
from typing import Annotated
from urllib.parse import urlencode
from uuid import UUID

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import Connection, text

from . import audit, authz, keys, login_broker, meeting
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .ids import stable, uuid7

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")

GOOGLE = "https://accounts.google.com"
AUTH_URL = f"{GOOGLE}/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
SPACES_URL = "https://meet.googleapis.com/v2/spaces"
SCOPE = "https://www.googleapis.com/auth/meetings.space.created"
ACCOUNT = stable("meet_account", "google")
COOKIE, COOKIE_PATH, FLOW_TTL_S = "cf_meet", "/api/v1/meet", 600
PER_DAY = 20  # je Person: genug für jeden Verein, zu wenig, um das Konto bei Google zu sperren
PAGE = "/admin/video-meetings"
_tokens: dict[str, tuple[str, float]] = {}  # Hash des Refresh-Tokens → Zugriffstoken, gültig bis


# Was die Person liest; den Grund von Google sieht nur die Verwaltung (`last_error`)
MESSAGES = {
    "meet_disconnected": "Die Verbindung zu Google gilt nicht mehr. Ein Vereins-Admin kann sie erneuern; bis dahin "
                         "kannst du einen Link einfügen.",
    "meet_refused": "Google hat das Treffen abgelehnt. Den Grund sehen Vereins-Admins unter „Videotreffen“; bis dahin "
                    "kannst du einen Link einfügen."}


class Refused(Exception):
    def __init__(self, code: str, reason: str) -> None:
        self.code, self.reason = code, reason


def http() -> httpx.Client:
    return httpx.Client(timeout=15, trust_env=False, follow_redirects=False)


def _fernet() -> Fernet:
    return Fernet(keys.derived_fernet_key("meet"))


def _enc(v: str) -> str:
    return _fernet().encrypt(v.encode()).decode()


def _dec(v: str | None) -> str | None:
    try:
        return _fernet().decrypt(v.encode()).decode() if v else None
    except InvalidToken:
        log.warning("Google Meet: Zugang nicht lesbar (CF_SECRET_KEY geändert?)")
        return None


def redirect_uri() -> str:
    return f"{settings.public_url}{COOKIE_PATH}/callback"


def _admin(conn: Connection, member_id: UUID) -> None:
    if not authz.db_is_club_admin(conn, member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


def _account(conn: Connection):
    return conn.execute(text("SELECT * FROM meet_account WHERE id = :i"), {"i": ACCOUNT}).one_or_none()


def _login_client(conn: Connection) -> tuple[str, str] | None:
    """Zugang der Google-Anmeldung, falls eingerichtet: derselbe Client darf beides"""
    p = next((p for p in login_broker.load_providers(conn) if p.issuer == GOOGLE and p.client_id and p.secret), None)
    return (p.client_id, p.secret) if p and p.client_id and p.secret else None


# ---------------------------------------------------------------- Verwaltung


class ConnectIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=300)] | None = None
    client_secret: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=300)] | None = None


@router.get("/admin/meet")
def status(p: CurrentPrincipal) -> dict:
    """Stand für die Verwaltung; Geheimnisse gibt es nie zurück"""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        a, login = _account(conn), _login_client(conn)
        failed = conn.execute(text("""SELECT DISTINCT ON (c.member_id) m.display_name AS name, c.email, c.error
                                      FROM meet_cohost c JOIN member m ON m.id = c.member_id
                                      WHERE c.error IS NOT NULL ORDER BY c.member_id, c.tried_at DESC
                                      LIMIT 50""")).mappings().all()
    return {"connected": bool(a), "email": a.email if a else None, "last_error": a.last_error if a else None,
            "connected_at": a.connected_at if a else None, "login_client": bool(login),
            "redirect_uri": redirect_uri(), "cohost_errors": sorted(map(dict, failed), key=lambda x: x["name"])}


@router.post("/admin/meet/connect")
def connect(body: ConnectIn, p: CurrentPrincipal) -> Response:
    """Adresse der Zustimmung bei Google. Nur im Browser: Das Cookie bindet den Rückweg an ihn, sonst könnte jemand
    einer fremden Person die Zustimmung unterschieben."""
    if (body.client_id is None) != (body.client_secret is None):
        raise Problem(422, "meet_client_missing", "Client-ID und Client-Geheimnis gehören zusammen")
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        a = _account(conn)
        client = (body.client_id, body.client_secret) if body.client_id and body.client_secret else \
            (a.client_id, _dec(a.client_secret_enc)) if a else _login_client(conn)
    if client is None or not client[1]:
        raise Problem(422, "meet_client_missing", "Client-ID und Client-Geheimnis von Google fehlen")
    verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(24)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    url = f"{AUTH_URL}?" + urlencode({
        "client_id": client[0], "redirect_uri": redirect_uri(), "response_type": "code",
        "scope": f"openid email {SCOPE}", "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        "access_type": "offline", "prompt": "consent select_account"})
    resp = Response(json.dumps({"url": url}), media_type="application/json")
    flow = json.dumps({"s": state, "v": verifier, "m": str(p.member_id), "c": client})
    resp.set_cookie(COOKIE, _enc(flow), max_age=FLOW_TTL_S, httponly=True, secure=True, samesite="lax",
                    path=COOKIE_PATH)
    return resp


@router.get("/meet/callback")
def callback(request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    """Rückweg von Google; ohne das Cookie aus `connect` geschieht nichts"""
    try:
        target = f"{PAGE}?connected={'1' if _finish(request.cookies.get(COOKIE, ''), code, state, error) else ''}"
    except Problem as e:
        log.info("Google Meet nicht verbunden: %s %s", e.code, e.detail)
        target = f"{PAGE}?error={e.code}"
    except (httpx.HTTPError, OSError, ValueError, KeyError):
        log.warning("Google Meet: Antwort von Google nicht lesbar", exc_info=True)
        target = f"{PAGE}?error=meet_unreachable"
    resp = RedirectResponse(settings.public_url + target, status_code=303)
    resp.delete_cookie(COOKIE, path=COOKIE_PATH)
    return resp


def _finish(cookie: str, code: str, state: str, error: str) -> bool:
    try:
        flow = json.loads(_fernet().decrypt(cookie.encode(), ttl=FLOW_TTL_S))
    except (InvalidToken, ValueError):
        raise Problem(400, "invalid_state") from None
    if not secrets.compare_digest(flow["s"].encode(), state.encode()):
        raise Problem(400, "invalid_state")
    if error or not code:
        raise Problem(400, "meet_denied", error[:100])
    member, (client_id, client_secret) = UUID(flow["m"]), flow["c"]
    with tx(member) as conn:  # wer inzwischen kein Admin mehr ist, verbindet nichts
        _admin(conn, member)
    with http() as h:
        r = h.post(TOKEN_URL, data={"grant_type": "authorization_code", "code": code, "code_verifier": flow["v"],
                                    "redirect_uri": redirect_uri(), "client_id": client_id,
                                    "client_secret": client_secret})
    if r.status_code != 200:
        raise Problem(400, "meet_refused", _reason(r))
    t = r.json()
    if SCOPE not in str(t.get("scope", "")).split() or not t.get("refresh_token"):
        raise Problem(400, "meet_scope_missing", "Die Zustimmung zum Anlegen von Treffen fehlt")
    # Kommt direkt vom Token-Endpunkt über TLS (OIDC Core § 3.1.3.7 Nr. 6); nur die Adresse für die Anzeige
    claims = jwt.decode(t["id_token"], options={"verify_signature": False}) if t.get("id_token") else {}
    with tx(member) as conn:
        _admin(conn, member)
        old = _account(conn)
        values = {"i": ACCOUNT, "c": client_id, "cs": _enc(client_secret), "rt": _enc(t["refresh_token"]),
                  "e": str(claims.get("email") or "")[:320] or None, "m": member}
        conn.execute(text("DELETE FROM meet_account WHERE id = :i"), values)
        conn.execute(text("""INSERT INTO meet_account (id, client_id, client_secret_enc, refresh_token_enc, email,
                                                       connected_by) VALUES (:i, :c, :cs, :rt, :e, :m)"""), values)
        audit.write(conn, member, "meet.connect", "meet_account", ACCOUNT, before={"email": old.email} if old else None,
                    after={"email": values["e"]})
    return True


@router.delete("/admin/meet", status_code=204)
def disconnect(p: CurrentPrincipal) -> Response:
    """Trennen: Zugang bei Google widerrufen und hier löschen. Schon angelegte Treffen bleiben gültig."""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        a = _account(conn)
        if a is None:
            return Response(status_code=204)
        conn.execute(text("DELETE FROM meet_account WHERE id = :i"), {"i": ACCOUNT})
        audit.write(conn, p.member_id, "meet.disconnect", "meet_account", ACCOUNT, before={"email": a.email})
    token = _dec(a.refresh_token_enc)
    try:
        if token:
            with http() as h:
                h.post(REVOKE_URL, data={"token": token})
    except httpx.HTTPError:
        log.warning("Google Meet: Widerruf nicht angekommen; der Zugang ist hier gelöscht")
    return Response(status_code=204)


# ---------------------------------------------------------------- Räume


def _credentials(conn: Connection):
    """Zugang, wenn die Person Termine anlegen darf und ein Konto verbunden ist (prüft die Funktion selbst)"""
    return conn.execute(text("SELECT * FROM cf_meet_credentials()")).one_or_none()


@router.get("/meet")
def available(p: CurrentPrincipal) -> dict:
    """Ob das Formular „Google Meet erstellen“ anbietet"""
    with tx(p.member_id) as conn:
        return {"available": _credentials(conn) is not None}


@router.post("/meet", status_code=201)
def create(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        a = _credentials(conn)
        if a is None:
            raise Problem(403, "meet_unavailable", "Google Meet ist nicht verbunden, oder du darfst keine Termine "
                                                   "anlegen")
        # Erst zählen, dann Google rufen: Gleichzeitige Anfragen kämen sonst am Limit vorbei
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('meet_space'), hashtext(:m))"),
                     {"m": str(p.member_id)})
        n = conn.execute(text("""SELECT count(*) FROM meet_space WHERE member_id = :m
                                 AND created_at > now() - interval '1 day'"""), {"m": p.member_id}).scalar_one()
        if n >= PER_DAY:
            raise Problem(429, "meet_limit", "Heute hast du schon viele Treffen erstellt, bitte morgen wieder")
        conn.execute(text("INSERT INTO meet_space (id, member_id) VALUES (:i, :m)"), {"i": uuid7(), "m": p.member_id})
    try:
        out = {"url": _space(a)}
    except Refused as e:
        _note(p.member_id, e.reason)
        raise Problem(502, e.code, MESSAGES[e.code]) from None
    except (httpx.HTTPError, ValueError, KeyError):
        log.warning("Google Meet nicht erreichbar", exc_info=True)
        raise Problem(502, "meet_unreachable", "Google antwortet gerade nicht. Bitte noch einmal versuchen oder "
                                               "einen Link einfügen.") from None
    if a.last_error:
        _note(p.member_id, None)
    return out


def _note(member_id: UUID, error: str | None) -> None:
    with tx(member_id) as conn:
        conn.execute(text("SELECT cf_meet_note(:e)"), {"e": error and error[:300]})


def call(h: httpx.Client, a, method: str, url: str, **kw) -> httpx.Response:
    """Aufruf mit dem Konto des Vereins; ist das Token vor der Zeit widerrufen, einmal mit einem frischen"""
    r = h.request(method, url, headers={"Authorization": f"Bearer {_access_token(h, a)}"}, **kw)
    if r.status_code == 401:
        _tokens.clear()
        r = h.request(method, url, headers={"Authorization": f"Bearer {_access_token(h, a)}"}, **kw)
    return r


def _space(a) -> str:
    with http() as h:
        r = call(h, a, "POST", SPACES_URL, json={"config": {"accessType": "OPEN", "entryPointAccess": "ALL"}})
    if r.status_code != 200:
        raise Refused("meet_refused", _reason(r))
    url = r.json()["meetingUri"]
    if meeting.service(url) != "Google Meet" or not meeting.valid_url(url):
        raise Refused("meet_refused", "Google nannte keinen Link zum Treffen")
    return url


def _access_token(h: httpx.Client, a) -> str:
    refresh, secret = _dec(a.refresh_token_enc), _dec(a.client_secret_enc)
    if not refresh or not secret:
        raise Refused("meet_disconnected", "Zugang nicht lesbar, bitte neu verbinden")
    key = hashlib.sha256(refresh.encode()).hexdigest()
    hit = _tokens.get(key)
    if hit and hit[1] > time.monotonic():
        return hit[0]
    r = h.post(TOKEN_URL, data={"grant_type": "refresh_token", "refresh_token": refresh, "client_id": a.client_id,
                                "client_secret": secret})
    if r.status_code in (400, 401):  # widerrufen, abgelaufen oder Client gelöscht: Hier hilft nur neu verbinden
        raise Refused("meet_disconnected", _reason(r))
    r.raise_for_status()
    t = r.json()
    _tokens.clear()  # es gibt nur ein Konto
    _tokens[key] = (t["access_token"], time.monotonic() + max(0, int(t.get("expires_in", 0)) - 60))
    return t["access_token"]


def _reason(r: httpx.Response) -> str:
    """Kurzer Grund aus Googles Antwort, für die Verwaltung"""
    try:
        e = r.json().get("error")
        words = e.get("message") if isinstance(e, dict) else e
    except (ValueError, AttributeError):
        words = None
    return f"Google: {str(words or r.status_code)[:200]}"
