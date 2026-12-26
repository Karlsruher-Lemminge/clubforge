"""Grenzen für Angemeldete in der App (`CF_APP_RATE_LIMIT`); Keys, Assistenten und Dienstkonten haben eigene."""

import math
import time
from collections.abc import Callable
from uuid import UUID

from .config import settings
from .errors import RateLimited
from .limits import RateLimit


class AppLimits:
    """Angemeldete in der App, je Person über alle Geräte: Anfragen insgesamt, davon Suchen und Nachrichten. Großzügig
    genug für jede Bedienung; gebremst werden Skripte und gekaperte Konten. Der Sync und `/auth/token` zählen nicht. Was
    offline entstand, geht nicht verloren: Die App wartet `Retry-After` ab und sendet weiter (`connector.ts`)."""

    def __init__(self, per_minute: int, clock: Callable[[], float] = time.monotonic) -> None:
        share = {"any": 1, "search": 5, "message": 10}
        self.kinds = {k: RateLimit(max(per_minute // n, 1), 60, clock) for k, n in share.items()} if per_minute else {}

    def check(self, kind: str, member: UUID) -> None:
        wait = self.kinds[kind].wait(str(member)) if kind in self.kinds else 0
        if wait:
            raise RateLimited("rate_limited", "Zu viele Anfragen. Bitte warte einen Moment.", math.ceil(wait))


check = AppLimits(settings.app_rate_limit).check
