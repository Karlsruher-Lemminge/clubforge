"""Firebase Cloud Messaging, HTTP v1 mit Dienstkonto.

Nur Daten, keine `notification`: Die App entschlüsselt und zeigt selbst an. Bewusst ohne `collapse_key`: Google erlaubt
je Gerät nur vier verschiedene, wir hätten einen je Unterhaltung; die App ersetzt die Anzeige über den entschlüsselten
`tag`.
"""

import asyncio
import base64
import json
import re
import time
from collections.abc import Callable, Mapping
from pathlib import Path

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from .provider import Alarm, Connection, Push, Result, clean, json_object, log, retry_after
from .store import Target

URL = "https://fcm.googleapis.com"
# Fest statt `token_uri` aus der Datei: Dorthin geht die Anmeldung des Dienstkontos
TOKEN_URL = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"


class AuthError(Exception):
    def __init__(self, reason: str, config: bool) -> None:
        super().__init__(reason)
        self.reason, self.config = reason, config


def message(target: Target, push: Push | None) -> dict:
    msg: dict = {"fid" if target.target_kind == "fid" else "token": target.target}
    if push is None:  # nur prüfen, nicht zustellen
        return {"validate_only": True, "message": {**msg, "data": {"cf_v": "1"}}}
    body = base64.urlsafe_b64encode(push.body).decode().rstrip("=")
    return {"message": {**msg, "data": {"cf_v": "1", "cf_e": push.endpoint_id, "cf_b": body},
                        "android": {"priority": "HIGH", "ttl": f"{push.ttl}s"}}}


def error_code(error: dict) -> str:
    """`errorCode` aus den Einzelheiten von FCM, sonst der allgemeine Status von Google."""
    for d in error.get("details") or []:
        if isinstance(d, dict) and str(d.get("@type", "")).endswith("FcmError") and d.get("errorCode"):
            return clean(d["errorCode"])
    return clean(error.get("status"))


def bad_target(error: dict) -> bool:
    """INVALID_ARGUMENT meint das Ziel, nicht unsere Nachricht."""
    fields = {v.get("field") for d in error.get("details") or [] if isinstance(d, dict)
              for v in d.get("fieldViolations") or [] if isinstance(v, dict)}
    return bool(fields & {"message.token", "message.fid"}) or \
        "registration token is not a valid" in str(error.get("message", ""))


class Fcm:
    production = True

    def __init__(self, project_id: str, client_email: str, key: rsa.RSAPrivateKey, *, url: str = URL,
                 token_url: str = TOKEN_URL, clock: Callable[[], float] = time.time) -> None:
        self.project_id, self.client_email, self._key = project_id, client_email, key
        self.token_url, self._clock = token_url, clock
        self._conn = Connection(url, http1=True)
        self._auth_conn = Connection("", http1=True)
        self._token: tuple[float, str] | None = None  # gültig bis, Token
        self._lock = asyncio.Lock()
        self._alarm = Alarm("Google")

    def ready(self, target: Target) -> bool:
        return True

    async def _access_token(self) -> str:
        async with self._lock:
            now = self._clock()
            if self._token and now < self._token[0]:
                return self._token[1]
            assertion = jwt.encode({"iss": self.client_email, "scope": SCOPE, "aud": TOKEN_URL, "iat": int(now),
                                    "exp": int(now) + 3600}, self._key, algorithm="RS256")
            res = await self._auth_conn.post(self.token_url, data={
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion})
            data = json_object(res)
            token, lifetime = data.get("access_token"), data.get("expires_in")
            if res.status_code != 200 or not isinstance(token, str) or not isinstance(lifetime, int):
                raise AuthError(f"Anmeldung {clean(data.get('error')) or res.status_code}",
                                config=400 <= res.status_code < 500 and res.status_code != 429)
            self._token = (now + max(lifetime - 300, 60), token)
            return token

    async def send(self, target: Target, push: Push | None) -> Result:
        for renewed in (False, True):
            try:
                token = await self._access_token()
                res = await self._conn.post(f"/v1/projects/{self.project_id}/messages:send",
                                            json=message(target, push), headers={"Authorization": f"Bearer {token}"})
            except httpx.TransportError as e:
                log.warning("Google nicht erreichbar: %s", type(e).__name__)
                return Result("unavailable", type(e).__name__, timeout=isinstance(e, httpx.TimeoutException))
            except AuthError as e:
                if e.config:
                    self._alarm(e.reason)
                else:
                    log.warning("Google gestört: %s", e.reason)
                return Result("unavailable", e.reason, config=e.config)
            if res.status_code == 401 and not renewed:
                if self._token and self._token[1] == token:
                    self._token = None
                continue
            break
        if res.status_code == 200:
            return Result("ok", environment=target.environment)
        error = json_object(res).get("error")
        error = error if isinstance(error, dict) else {}
        code = error_code(error) or f"HTTP {res.status_code}"
        if code == "UNREGISTERED" or (res.status_code == 400 and bad_target(error)):
            return Result("gone", code)
        if res.status_code == 429:
            return Result("throttled", code, retry_after(res))
        if res.status_code >= 500:
            log.warning("Google gestört: %s", code)
            return Result("unavailable", code, retry_after(res))
        self._alarm(code)
        return Result("unavailable", code, retry_after(res), config=True)

    async def aclose(self) -> None:
        await self._conn.aclose()
        await self._auth_conn.aclose()


def load_fcm(env: Mapping[str, str]) -> Fcm | None:
    path = env.get("PUSHGW_FCM_ACCOUNT_FILE", "").strip()
    if not path:
        return None
    try:
        data = json.loads(Path(path).read_bytes())
        if not isinstance(data, dict) or not all(isinstance(data.get(k), str)
                                                 for k in ("project_id", "client_email", "private_key")):
            raise ValueError("keine Datei eines Dienstkontos")
        if not re.fullmatch(r"[a-z0-9:.-]{1,100}", data["project_id"]):
            raise ValueError("project_id ungültig")
        key = serialization.load_pem_private_key(data["private_key"].encode(), password=None)
        if not isinstance(key, rsa.RSAPrivateKey):
            raise ValueError("kein RSA-Schlüssel")
    except (OSError, ValueError, TypeError) as e:
        log.error("FCM abgeschaltet: %s", type(e).__name__ if isinstance(e, json.JSONDecodeError) else e)
        return None
    return Fcm(data["project_id"], data["client_email"], key)
