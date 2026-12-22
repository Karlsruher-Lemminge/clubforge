"""Was das Push-Gateway gerade kann (`GET /v1/info`), für das Manifest (`push_gateway_transports`).

Die App bietet Mitteilungen auf dem Handy nur an, wenn das Gateway den Transport ihrer Plattform hat. Die Instanz fragt
stündlich nach; kommt beim Gateway ein Konto bei Apple oder Google dazu, muss kein Verein etwas umstellen. Der Stand
liegt nur im Speicher der API. Das Manifest wartet nie auf das Gateway.
"""

import json
import logging
import threading
import time
from collections.abc import Callable

import httpx

from .config import settings
from .push import gateway_host

log = logging.getLogger("clubforge.push_gateway")

KNOWN = ("apns", "fcm")  # `ws` setzt die Desktop-App voraus, dort braucht niemand die Auskunft
EVERY = 3600.0
RETRY = 300.0
KEEP = 24 * 3600.0  # so lange gilt der letzte Stand, wenn das Gateway nicht antwortet
MAX_BYTES = 10_000


class BadAnswer(Exception):
    """Unbrauchbare Antwort; steht nur im Protokoll."""


class Poller:
    def __init__(self, url: str, clock: Callable[[], float] = time.monotonic) -> None:
        self.url, self._clock = url.rstrip("/"), clock
        self._state: tuple[float, list[str]] | None = None  # Zeitpunkt, Transporte
        self._failing = False

    def transports(self) -> list[str]:
        state = self._state
        return list(state[1]) if state and self._clock() - state[0] < KEEP else []

    def _fetch(self) -> list[str]:
        with httpx.stream("GET", f"{self.url}/v1/info", timeout=10, follow_redirects=False) as r:
            if r.status_code == 404:
                return []  # Gateway vor 0.8.0: nur Desktop
            if r.status_code != 200:
                raise BadAnswer(f"HTTP {r.status_code}")
            body = b""
            for chunk in r.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise BadAnswer("Antwort zu groß")
        data = json.loads(body)
        found = data.get("transports") if isinstance(data, dict) else None
        if not isinstance(found, list):
            raise BadAnswer("Antwort ohne transports")
        return [t for t in KNOWN if t in found]

    def refresh(self) -> bool:
        try:
            found = self._fetch()
        except (httpx.HTTPError, BadAnswer, ValueError) as e:
            if not self._failing:  # eine Störung einmal melden, nicht alle fünf Minuten
                log.warning("Push-Gateway nicht abgefragt: %s: %s", type(e).__name__, str(e)[:100])
            self._failing = True
            return False
        if self._state is None or self._state[1] != found:
            log.info("Push-Gateway stellt zu über: %s", ", ".join(found) or "nur Desktop-App")
        self._state, self._failing = (self._clock(), found), False
        return True

    def run(self, stop: threading.Event) -> None:
        while not stop.is_set():
            try:
                ok = self.refresh()
            except Exception:  # noqa: BLE001 – der Faden soll weiterlaufen
                log.exception("Abfrage des Push-Gateways")
                ok = False
            stop.wait(EVERY if ok else RETRY)


poller = Poller(settings.push_gateway)


def start(stop: threading.Event) -> None:
    """Nur mit einem Gateway, dem auch `push.endpoint_allowed` traut (https, Port 443)."""
    if gateway_host():
        threading.Thread(target=poller.run, args=(stop,), name="push-gateway", daemon=True).start()
