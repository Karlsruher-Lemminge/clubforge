"""Weiterreichen an Apple und Google: sofort im Aufruf der Instanz, ohne die Nachricht abzulegen. So liegt kein Inhalt
auf der Platte, und die Instanz erfährt das Ergebnis gleich (Entwurf Push § 2.2)."""

import asyncio

from .provider import Provider, Push, Result, log
from .store import Device, Store, Target

TIMEOUT = 5.0  # die Instanz wartet zehn Sekunden (push.send_push)


class Relay:
    def __init__(self, store: Store, apns: Provider | None, fcm: Provider | None, timeout: float = TIMEOUT) -> None:
        self.store, self.timeout = store, timeout
        self.providers = {name: p for name, p in (("apns", apns), ("fcm", fcm)) if p is not None}

    def transports(self) -> list[str]:
        return ["ws", *self.providers]

    def ready(self, target: Target) -> bool:
        p = self.providers.get(target.transport)
        return p is not None and p.ready(target)

    async def send(self, device: Device, push: Push | None) -> Result:
        """`push=None`: Test-Mitteilung. Nimmt der Anbieter das Ziel an, gilt das Gerät als bestätigt; erklärt er es für
        ungültig, ist es danach gelöscht."""
        target = device.target
        if target is None or not self.ready(target):
            return Result("unavailable", "transport_unavailable", config=True)
        try:
            async with asyncio.timeout(self.timeout):
                res = await self.providers[target.transport].send(target, push)
        except TimeoutError:
            log.warning("%s: keine Antwort in %g s", target.transport, self.timeout)
            return Result("unavailable", "timeout")
        except Exception as e:  # noqa: BLE001 – ein Fehler hier darf nie wie ein erloschenes Gerät aussehen
            log.error("%s: %s", target.transport, type(e).__name__)
            return Result("unavailable", type(e).__name__)
        if res.status == "ok" and (not device.confirmed or res.environment != target.environment):
            self.store.confirm(device.id, target.target, res.environment or target.environment)
        if res.status == "gone" and not self.store.drop_target(device.id, target.target) and \
                self.store.device(device.id) is not None:
            return Result("unavailable", "target_changed")  # Token-Wechsel während des Sendens: gleich noch einmal
        return res

    async def aclose(self) -> None:
        for p in self.providers.values():
            await p.aclose()
