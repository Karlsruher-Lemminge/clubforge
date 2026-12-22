"""Weiterreichen an Apple und Google: sofort im Aufruf der Instanz, ohne die Nachricht abzulegen. So liegt kein Inhalt
auf der Platte, und die Instanz erfährt das Ergebnis gleich (Entwurf Push § 2.2)."""

import asyncio
import time
from collections.abc import Callable

from .provider import Provider, Push, Result, log
from .store import Device, Store, Target

TIMEOUT = 5.0  # die Instanz wartet zehn Sekunden (push.send_push)
# Schweigt ein Anbieter, wartet die Instanz bei jeder Nachricht das ganze Zeitlimit, und auch ihre Mails warten mit.
# Nach so vielen Zeitüberschreitungen in Folge antwortet das Gateway eine Weile sofort; danach prüft ein Versuch.
MAX_TIMEOUTS = 3
PAUSE = 30.0


class Breaker:
    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock, self._timeouts, self._until = clock, 0, 0.0

    def allow(self) -> bool:
        if self._timeouts < MAX_TIMEOUTS:
            return True
        now = self._clock()
        if now < self._until:
            return False
        self._until = now + PAUSE  # dieser Aufruf ist der Probeversuch, die übrigen warten sein Ergebnis ab
        return True

    def note(self, timeout: bool) -> None:
        self._timeouts = self._timeouts + 1 if timeout else 0
        if self._timeouts >= MAX_TIMEOUTS:
            self._until = self._clock() + PAUSE


class Relay:
    def __init__(self, store: Store, apns: Provider | None, fcm: Provider | None, timeout: float = TIMEOUT,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.store, self.timeout = store, timeout
        self.providers = {name: p for name, p in (("apns", apns), ("fcm", fcm)) if p is not None}
        self._breakers = {name: Breaker(clock) for name in self.providers}

    def transports(self) -> list[str]:
        return ["ws", *(name for name, p in self.providers.items() if p.production)]

    def ready(self, target: Target) -> bool:
        p = self.providers.get(target.transport)
        return p is not None and p.ready(target)

    async def send(self, device: Device, push: Push | None) -> Result:
        """`push=None`: Test-Mitteilung. Nimmt der Anbieter das Ziel an, gilt das Gerät als bestätigt; erklärt er es für
        ungültig, ist es danach gelöscht."""
        target = device.target
        if target is None or not self.ready(target):
            return Result("unavailable", "transport_unavailable", config=True)
        breaker = self._breakers[target.transport]
        if not breaker.allow():
            return Result("unavailable", "paused", retry_after=int(PAUSE))
        try:
            async with asyncio.timeout(self.timeout):
                res = await self.providers[target.transport].send(target, push)
        except TimeoutError:
            log.warning("%s: keine Antwort in %g s", target.transport, self.timeout)
            breaker.note(timeout=True)
            return Result("unavailable", "timeout", timeout=True)
        except Exception as e:  # noqa: BLE001 – ein Fehler hier darf nie wie ein erloschenes Gerät aussehen
            log.error("%s: %s", target.transport, type(e).__name__)
            return Result("unavailable", type(e).__name__)
        breaker.note(res.timeout)
        if res.status == "ok" and (not device.confirmed or res.environment != target.environment):
            self.store.confirm(device.id, target.target, res.environment or target.environment)
        if res.status == "gone" and not self.store.drop_target(device.id, target.target) and \
                self.store.device(device.id) is not None:
            return Result("unavailable", "target_changed")  # Token-Wechsel während des Sendens: gleich noch einmal
        return res

    async def aclose(self) -> None:
        for p in self.providers.values():
            await p.aclose()
