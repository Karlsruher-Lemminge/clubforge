"""Ein Google-Konto des Vereins verbinden: gemeinsamer Teil von Google Meet (`meet.py`) und Google Drive (`drive.py`).

- Ein Vereins-Admin stimmt einmal im Browser zu (Code-Flow mit PKCE). Das Cookie bindet den Rückweg an diesen Browser.
- Client-Geheimnis und Refresh-Token liegen verschlüsselt in `<name>_account` (eine Zeile), jeder Dienst mit eigener
  Tabelle, eigenem Schlüssel und nur der Berechtigung, die er braucht.
- Google wird nie innerhalb einer Datenbank-Transaktion gerufen.
"""

import base64
import hashlib
import json
import logging
import secrets
import time
from collections.abc import Callable
from typing import Annotated
from urllib.parse import urlencode
from uuid import UUID

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import Connection, text

from . import audit, authz, keys, login_broker
from .config import settings
from .db import tx
from .errors import Problem
from .ids import stable

log = logging.getLogger(__name__)

GOOGLE = "https://accounts.google.com"
AUTH_URL = f"{GOOGLE}/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
FLOW_TTL_S = 600


class Refused(Exception):
    def __init__(self, code: str, reason: str) -> None:
        self.code, self.reason = code, reason


class ConnectIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    client_id: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=300)] | None = None
    client_secret: Annotated[str, StringConstraints(strip_whitespace=True, min_length=5, max_length=300)] | None = None


def require_admin(conn: Connection, member_id: UUID) -> None:
    if not authz.db_is_club_admin(conn, member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


def reason(r: httpx.Response) -> str:
    """Kurzer Grund aus Googles Antwort, für die Verwaltung"""
    try:
        e = r.json().get("error")
        words = e.get("message") if isinstance(e, dict) else e
    except (ValueError, AttributeError):
        words = None
    return f"Google: {str(words or r.status_code)[:200]}"


class GoogleAccount:
    """`name` steht in Tabelle, Cookie, Pfad, Fehlercodes und Audit-Schlüsseln, `page` ist die Seite der Verwaltung"""

    def __init__(self, name: str, label: str, scope: str, page: str, http: Callable[[], httpx.Client]) -> None:
        self.name, self.label, self.scope, self.page, self.http = name, label, scope, page, http
        self.table, self.id = f"{name}_account", stable(f"{name}_account", "google")
        self.cookie, self.path = f"cf_{name}", f"/api/v1/{name}"
        self.tokens: dict[str, tuple[str, float]] = {}  # Hash des Refresh-Tokens → Zugriffstoken, gültig bis

    def _fernet(self) -> Fernet:
        return Fernet(keys.derived_fernet_key(self.name))

    def enc(self, v: str) -> str:
        return self._fernet().encrypt(v.encode()).decode()

    def dec(self, v: str | None) -> str | None:
        try:
            return self._fernet().decrypt(v.encode()).decode() if v else None
        except InvalidToken:
            log.warning("%s: Zugang nicht lesbar (CF_SECRET_KEY geändert?)", self.label)
            return None

    def redirect_uri(self) -> str:
        return f"{settings.public_url}{self.path}/callback"

    def row(self, conn: Connection):
        return conn.execute(text(f"SELECT * FROM {self.table} WHERE id = :i"), {"i": self.id}).one_or_none()

    def login_client(self, conn: Connection) -> tuple[str, str] | None:
        """Zugang der Google-Anmeldung, falls eingerichtet: derselbe Client darf beides"""
        p = next((p for p in login_broker.load_providers(conn)
                  if p.issuer == GOOGLE and p.client_id and p.secret), None)
        return (p.client_id, p.secret) if p and p.client_id and p.secret else None

    def connect(self, body: ConnectIn, member_id: UUID) -> Response:
        """Adresse der Zustimmung bei Google. Nur im Browser: Das Cookie bindet den Rückweg an ihn, sonst könnte jemand
        einer fremden Person die Zustimmung unterschieben."""
        missing = f"{self.name}_client_missing"
        if (body.client_id is None) != (body.client_secret is None):
            raise Problem(422, missing, "Client-ID und Client-Geheimnis gehören zusammen")
        with tx(member_id) as conn:
            require_admin(conn, member_id)
            a = self.row(conn)
            client = (body.client_id, body.client_secret) if body.client_id and body.client_secret else \
                (a.client_id, self.dec(a.client_secret_enc)) if a else self.login_client(conn)
        if client is None or not client[1]:
            raise Problem(422, missing, "Client-ID und Client-Geheimnis von Google fehlen")
        verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(24)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        url = f"{AUTH_URL}?" + urlencode({
            "client_id": client[0], "redirect_uri": self.redirect_uri(), "response_type": "code",
            "scope": f"openid email {self.scope}", "state": state, "code_challenge": challenge,
            "code_challenge_method": "S256", "access_type": "offline", "prompt": "consent select_account"})
        resp = Response(json.dumps({"url": url}), media_type="application/json")
        flow = json.dumps({"s": state, "v": verifier, "m": str(member_id), "c": client})
        resp.set_cookie(self.cookie, self.enc(flow), max_age=FLOW_TTL_S, httponly=True, secure=True, samesite="lax",
                        path=self.path)
        return resp

    def callback(self, request: Request, code: str, state: str, error: str) -> Response:
        """Rückweg von Google; ohne das Cookie aus `connect` geschieht nichts"""
        try:
            self._finish(request.cookies.get(self.cookie, ""), code, state, error)
            target = f"{self.page}?connected=1"
        except Problem as e:
            log.info("%s nicht verbunden: %s %s", self.label, e.code, e.detail)
            target = f"{self.page}?error={e.code}"
        except (httpx.HTTPError, OSError, ValueError, KeyError):
            log.warning("%s: Antwort von Google nicht lesbar", self.label, exc_info=True)
            target = f"{self.page}?error={self.name}_unreachable"
        resp = RedirectResponse(settings.public_url + target, status_code=303)
        resp.delete_cookie(self.cookie, path=self.path)
        return resp

    def _finish(self, cookie: str, code: str, state: str, error: str) -> None:
        try:
            flow = json.loads(self._fernet().decrypt(cookie.encode(), ttl=FLOW_TTL_S))
        except (InvalidToken, ValueError):
            raise Problem(400, "invalid_state") from None
        if not secrets.compare_digest(flow["s"].encode(), state.encode()):
            raise Problem(400, "invalid_state")
        if error or not code:
            raise Problem(400, f"{self.name}_denied", error[:100])
        member, (client_id, client_secret) = UUID(flow["m"]), flow["c"]
        with tx(member) as conn:  # wer inzwischen kein Admin mehr ist, verbindet nichts
            require_admin(conn, member)
        with self.http() as h:
            r = h.post(TOKEN_URL, data={"grant_type": "authorization_code", "code": code, "code_verifier": flow["v"],
                                        "redirect_uri": self.redirect_uri(), "client_id": client_id,
                                        "client_secret": client_secret})
        if r.status_code != 200:
            raise Problem(400, f"{self.name}_refused", reason(r))
        t = r.json()
        if self.scope not in str(t.get("scope", "")).split() or not t.get("refresh_token"):
            raise Problem(400, f"{self.name}_scope_missing", "Die nötige Zustimmung bei Google fehlt")
        # Kommt direkt vom Token-Endpunkt über TLS (OIDC Core § 3.1.3.7 Nr. 6); nur die Adresse für die Anzeige
        claims = jwt.decode(t["id_token"], options={"verify_signature": False}) if t.get("id_token") else {}
        with tx(member) as conn:
            require_admin(conn, member)
            old = self.row(conn)
            values = {"i": self.id, "c": client_id, "cs": self.enc(client_secret), "rt": self.enc(t["refresh_token"]),
                      "e": str(claims.get("email") or "")[:320] or None, "m": member}
            conn.execute(text(f"DELETE FROM {self.table} WHERE id = :i"), values)
            conn.execute(text(f"""INSERT INTO {self.table} (id, client_id, client_secret_enc, refresh_token_enc, email,
                                                            connected_by) VALUES (:i, :c, :cs, :rt, :e, :m)"""), values)
            audit.write(conn, member, f"{self.name}.connect", self.table, self.id,
                        before={"email": old.email} if old else None, after={"email": values["e"]})

    def disconnect(self, member_id: UUID) -> Response:
        """Trennen: Zugang bei Google widerrufen und hier löschen"""
        with tx(member_id) as conn:
            require_admin(conn, member_id)
            a = self.row(conn)
            if a is None:
                return Response(status_code=204)
            conn.execute(text(f"DELETE FROM {self.table} WHERE id = :i"), {"i": self.id})
            audit.write(conn, member_id, f"{self.name}.disconnect", self.table, self.id, before={"email": a.email})
        token = self.dec(a.refresh_token_enc)
        try:
            if token:
                with self.http() as h:
                    h.post(REVOKE_URL, data={"token": token})
        except httpx.HTTPError:
            log.warning("%s: Widerruf nicht angekommen; der Zugang ist hier gelöscht", self.label)
        return Response(status_code=204)

    def call(self, h: httpx.Client, a, method: str, url: str, headers: dict | None = None, **kw) -> httpx.Response:
        """Aufruf mit dem Konto des Vereins; ist das Token vor der Zeit widerrufen, einmal mit einem frischen"""
        def send() -> httpx.Response:
            bearer = {"Authorization": f"Bearer {self._access_token(h, a)}"}
            return h.request(method, url, headers={**(headers or {}), **bearer}, **kw)

        r = send()
        if r.status_code == 401:
            self.tokens.clear()
            r = send()
        return r

    def _access_token(self, h: httpx.Client, a) -> str:
        gone = f"{self.name}_disconnected"
        refresh, secret = self.dec(a.refresh_token_enc), self.dec(a.client_secret_enc)
        if not refresh or not secret:
            raise Refused(gone, "Zugang nicht lesbar, bitte neu verbinden")
        key = hashlib.sha256(refresh.encode()).hexdigest()
        hit = self.tokens.get(key)
        if hit and hit[1] > time.monotonic():
            return hit[0]
        r = h.post(TOKEN_URL, data={"grant_type": "refresh_token", "refresh_token": refresh, "client_id": a.client_id,
                                    "client_secret": secret})
        if r.status_code in (400, 401):  # widerrufen, abgelaufen oder Client gelöscht: Hier hilft nur neu verbinden
            raise Refused(gone, reason(r))
        r.raise_for_status()
        t = r.json()
        self.tokens.clear()  # es gibt nur ein Konto
        self.tokens[key] = (t["access_token"], time.monotonic() + max(0, int(t.get("expires_in", 0)) - 60))
        return t["access_token"]
