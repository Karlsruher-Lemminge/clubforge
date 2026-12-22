"""Gemeinsames der Anbieter Apple (`apns.py`) und Google (`fcm.py`): was gesendet wird und was dabei herauskam."""

import logging
import re
import time
from dataclasses import dataclass
from typing import Literal, Protocol

import httpx

from .store import Target

log = logging.getLogger("clubforge.pushgw")
# httpx schreibt jede Adresse mit; die von Apple enthält das Gerätetoken
logging.getLogger("httpx").setLevel(logging.WARNING)

ATTEMPT_TIMEOUT = 4.0  # ein Versuch; das Zeitlimit über alles setzt relay.py
ALARM_EVERY = 600

Status = Literal["ok", "gone", "throttled", "unavailable"]


@dataclass(frozen=True)
class Push:
    """Eine Nachricht der Instanz; `body` ist der verschlüsselte Inhalt (`aes128gcm`) und bleibt unverändert."""

    endpoint_id: str
    body: bytes
    ttl: int
    urgency: str = "normal"
    topic: str | None = None


@dataclass(frozen=True)
class Result:
    """`gone` nur, wenn der Anbieter das Ziel ausdrücklich für ungültig erklärt: Danach ist das Gerät gelöscht. Alles
    Unklare ist `unavailable`, `config` heißt: liegt an uns, nicht am Gerät."""

    status: Status
    reason: str = ""
    retry_after: int = 60
    config: bool = False
    timeout: bool = False  # keine Antwort bekommen
    environment: str | None = None  # bei ok: Umgebung, in der das Ziel gilt


class Provider(Protocol):
    production: bool  # erreicht Apps aus den Stores

    def ready(self, target: Target) -> bool: ...

    async def send(self, target: Target, push: Push | None) -> Result:
        """`push=None`: Test-Mitteilung, die auf dem Gerät nicht zu sehen ist."""
        ...

    async def aclose(self) -> None: ...


def clean(reason: object) -> str:
    """Grund aus der Antwort eines Anbieters fürs Protokoll."""
    return re.sub(r"[^A-Za-z0-9_ .-]", "", str(reason or ""))[:80]


def retry_after(res: httpx.Response, least: int = 60) -> int:
    v = res.headers.get("retry-after", "")
    return min(max(int(v), least), 3600) if v.isascii() and v.isdigit() else least


def json_object(res: httpx.Response) -> dict:
    try:
        data = res.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


class Alarm:
    """Konfigurationsfehler ins Protokoll, denselben höchstens alle zehn Minuten."""

    def __init__(self, provider: str) -> None:
        self.provider, self.last = provider, {}

    def __call__(self, reason: str) -> None:
        now = time.monotonic()
        if now - self.last.get(reason, -ALARM_EVERY) >= ALARM_EVERY:
            self.last[reason] = now
            log.error("%s lehnt das Gateway ab (Einrichtung prüfen): %s", self.provider, reason)


class Connection:
    """HTTP/2-Verbindung zu einem Anbieter; Apple will eine dauerhafte. Eine tote (NAT, GOAWAY) ersetzt httpx nach dem
    ersten Fehler, deshalb genügt ein zweiter Versuch. Nach einem Zeitlimit keiner: Die Nachricht kann angekommen sein,
    und die Instanz versucht es selbst wieder."""

    def __init__(self, base_url: str, *, http1: bool, verify=True) -> None:
        self.base_url, self.http1, self.verify = base_url, http1, verify
        self._client: httpx.AsyncClient | None = None

    async def post(self, path: str, **kw) -> httpx.Response:
        if self._client is None:  # erst hier: in der Ereignisschleife des Dienstes
            self._client = httpx.AsyncClient(base_url=self.base_url, http1=self.http1, http2=True, verify=self.verify,
                                             timeout=ATTEMPT_TIMEOUT, follow_redirects=False, trust_env=False,
                                             limits=httpx.Limits(max_connections=20, keepalive_expiry=600))
        try:
            return await self._client.post(path, **kw)
        except httpx.TimeoutException:
            raise
        except httpx.TransportError:
            return await self._client.post(path, **kw)

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None
