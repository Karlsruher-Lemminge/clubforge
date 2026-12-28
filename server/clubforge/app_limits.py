"""Grenzen für Angemeldete in der App (`CF_APP_RATE_LIMIT`); Keys, Assistenten und Dienstkonten haben eigene."""

import math
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from uuid import UUID

from .config import settings
from .errors import RateLimited
from .limits import RateLimit

# Was Mitteilungen auslöst oder viel Arbeit macht: Serien legen Hunderte Termine an, Kürzen rechnet die GPX-Datei neu
COMMANDS = {"message.send": "message", "poll.create": "message", "conversation.set_message_ttl": "message",
            "message.edit": "message",
            "event.create": "heavy", "event.update": "heavy",
            "occurrence.cancel": "heavy", "occurrence.uncancel": "heavy", "occurrence.update": "heavy",
            "occurrence.set_responsibles": "heavy", "event.end_series": "heavy", "event.follow_source": "heavy",
            "ride.offer": "heavy", "ride.update": "heavy", "ride.cancel": "heavy", "ride.join": "heavy",
            "ride.leave": "heavy", "ride.remove_passenger": "heavy",
            "rudel.join": "heavy", "rudel.leave": "heavy", "news.publish": "heavy", "report.create": "heavy",
            "poll.create_event": "heavy", "route.update": "heavy"}
_route = threading.Lock()


@contextmanager
def one_route() -> Iterator[None]:
    """Kürzen liest S3 und rechnet, während Zeile und Verbindung belegt sind: nur eines zur Zeit, ohne zu warten. Sonst
    belegte eine Person alle Verbindungen der API. Vor `run`, damit die Absage nicht als Ergebnis im Protokoll steht."""
    if not _route.acquire(blocking=False):
        raise RateLimited("rate_limited", "Zu viele Anfragen. Bitte warte einen Moment.", 2)
    try:
        yield
    finally:
        _route.release()


class AppLimits:
    """Angemeldete in der App, je Person über alle Geräte: Anfragen insgesamt, davon Suchen, Nachrichten und
    aufwendige Commands. Großzügig genug für jede Bedienung; gebremst werden Skripte und gekaperte Konten. Der Sync
    und `/auth/token` zählen nicht. Was offline entstand, geht nicht verloren: Die App wartet `Retry-After` ab und
    sendet weiter (`connector.ts`)."""

    def __init__(self, per_minute: int, clock: Callable[[], float] = time.monotonic) -> None:
        share = {"any": 1, "search": 5, "message": 10, "heavy": 30}
        self.kinds = ({k: RateLimit(max(per_minute // n, 1), 60, clock) for k, n in share.items()}
                      if per_minute else {})

    def check(self, kind: str, member: UUID) -> None:
        wait = self.kinds[kind].wait(str(member)) if kind in self.kinds else 0
        if wait:
            raise RateLimited("rate_limited", "Zu viele Anfragen. Bitte warte einen Moment.", math.ceil(wait))


check = AppLimits(settings.app_rate_limit).check
