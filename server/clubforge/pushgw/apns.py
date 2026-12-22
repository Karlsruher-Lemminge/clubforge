"""Apple Push Notification service: HTTP/2 mit Anbieter-Token (ES256).

Apple bekommt den Platzhalter „Neue Mitteilung“ und den verschlüsselten Inhalt; die Extension der App ersetzt den
Platzhalter nach dem Entschlüsseln. Neue Schlüssel gelten bei Apple für Produktion oder Sandbox, deshalb je Umgebung
einer.
"""

import base64
import hashlib
import json
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from .provider import Alarm, Connection, Push, Result, clean, json_object, log, retry_after
from .store import Target

URLS = {"production": "https://api.push.apple.com", "sandbox": "https://api.sandbox.push.apple.com"}
TOKEN_RENEW = 40 * 60  # Apple verlangt ein Token, das 20 bis 60 Minuten alt werden darf
TOKEN_MIN_AGE = 20 * 60
GONE = {"BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"}
ALERT = {"title": "clubforge", "body": "Neue Mitteilung"}


@dataclass(frozen=True)
class ApnsKey:
    key_id: str
    key: ec.EllipticCurvePrivateKey


def payload(push: Push | None) -> bytes:
    if push is None:
        data: dict = {"aps": {"content-available": 1}}
    else:
        body = base64.urlsafe_b64encode(push.body).decode().rstrip("=")
        data = {"aps": {"alert": ALERT, "mutable-content": 1}, "cf": {"v": 1, "e": push.endpoint_id, "b": body}}
    return json.dumps(data, separators=(",", ":")).encode()


def collapse_id(push: Push) -> str:
    """Gleiche Unterhaltung, gleiche Kennung: Die neue Mitteilung ersetzt die alte. Apple erfährt nur den Hash."""
    return base64.urlsafe_b64encode(hashlib.sha256(f"{push.endpoint_id}/{push.topic}".encode()).digest()).decode()


class Apns:
    def __init__(self, team_id: str, keys: Mapping[str, ApnsKey], *, urls: Mapping[str, str] = URLS, verify=True,
                 clock: Callable[[], float] = time.time) -> None:
        self.team_id, self.keys, self._clock = team_id, dict(keys), clock
        self.production = "production" in self.keys
        self._conns = {env: Connection(urls[env], http1=False, verify=verify) for env in self.keys}
        self._tokens: dict[str, tuple[float, str]] = {}
        self._alarm = Alarm("Apple")

    def ready(self, target: Target) -> bool:
        return target.environment in self.keys

    def _token(self, env: str) -> str:
        now = self._clock()
        cached = self._tokens.get(env)
        if cached is None or now - cached[0] >= TOKEN_RENEW:
            k = self.keys[env]
            cached = (now, jwt.encode({"iss": self.team_id, "iat": int(now)}, k.key, algorithm="ES256",
                                      headers={"kid": k.key_id}))
            self._tokens[env] = cached
        return cached[1]

    async def send(self, target: Target, push: Push | None) -> Result:
        if not self.ready(target):
            self._alarm(f"kein Schlüssel für {target.environment}")
            return Result("unavailable", "no_key", config=True)
        res = await self._send(target.environment, target, push)
        # Falsch gemeldete Umgebung sieht für Apple aus wie ein erfundenes Token: erst die andere fragen, dann löschen
        for env in self.keys:
            if res.status == "gone" and res.reason == "BadDeviceToken" and env != target.environment:
                other = await self._send(env, target, push)
                if not (other.config and env == "sandbox"):  # kaputter Sandbox-Schlüssel sagt nichts über das Ziel
                    res = other
        return res

    async def _send(self, env: str, target: Target, push: Push | None) -> Result:
        headers = {"apns-topic": target.app_id}
        if push is None:
            headers |= {"apns-push-type": "background", "apns-priority": "5", "apns-expiration": "0"}
        else:
            headers |= {"apns-push-type": "alert",
                        "apns-priority": "5" if push.urgency in ("very-low", "low") else "10",
                        "apns-expiration": str(int(self._clock()) + push.ttl) if push.ttl else "0"}
            if push.topic:
                headers["apns-collapse-id"] = collapse_id(push)
        for renewed in (False, True):
            try:
                res = await self._conns[env].post(f"/3/device/{target.target}", content=payload(push),
                                                  headers={**headers, "authorization": f"bearer {self._token(env)}"})
            except httpx.TransportError as e:
                log.warning("Apple nicht erreichbar: %s", type(e).__name__)  # ohne Text: er kann die Adresse enthalten
                return Result("unavailable", type(e).__name__, timeout=isinstance(e, httpx.TimeoutException))
            if res.status_code == 200:
                return Result("ok", environment=env)
            reason = clean(json_object(res).get("reason")) or f"HTTP {res.status_code}"
            if reason == "ExpiredProviderToken" and not renewed and \
                    self._clock() - self._tokens[env][0] >= TOKEN_MIN_AGE:
                del self._tokens[env]  # öfter als alle 20 Minuten nimmt Apple kein neues an
                continue
            break
        if res.status_code == 410 or (res.status_code == 400 and reason in GONE):
            return Result("gone", reason)
        if res.status_code == 429 and reason == "TooManyRequests":
            return Result("throttled", reason, retry_after(res))
        if res.status_code >= 500:
            log.warning("Apple gestört: %s", reason)
            return Result("unavailable", reason, retry_after(res))
        self._alarm(reason)
        return Result("unavailable", reason, retry_after(res), config=True)

    async def aclose(self) -> None:
        for c in self._conns.values():
            await c.aclose()


def load_apns(env: Mapping[str, str]) -> Apns | None:
    """Aus der Umgebung; ohne Angaben `None`. Ein unbrauchbarer Schlüssel schaltet nur seine Umgebung ab."""
    team = env.get("PUSHGW_APNS_TEAM_ID", "").strip()
    keys: dict[str, ApnsKey] = {}
    for name, prefix in (("production", "PUSHGW_APNS"), ("sandbox", "PUSHGW_APNS_SANDBOX")):
        path, key_id = env.get(f"{prefix}_KEY_FILE", "").strip(), env.get(f"{prefix}_KEY_ID", "").strip()
        if not path and not key_id:
            continue
        try:
            if not (path and key_id and team):
                raise ValueError("Team-ID, Key-ID oder Datei fehlt")
            key = serialization.load_pem_private_key(Path(path).read_bytes(), password=None)
            if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
                raise ValueError("kein P-256-Schlüssel")
        except (OSError, ValueError, TypeError) as e:
            log.error("APNs (%s) abgeschaltet: %s", name, e)
            continue
        keys[name] = ApnsKey(key_id, key)
    return Apns(team, keys) if keys else None
