"""Serien nach Wandzeit in Europe/Berlin (F-EVT-03, F-EVT-06), Teilmenge von RFC 5545.

Im Spike nur das Erzeugen der Termine eines Fensters; Teilen und Kürzen von Serien folgen in Phase 2.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr


@dataclass(frozen=True)
class Occ:
    original_local_date: date
    start_at: datetime  # UTC
    end_at: datetime


def to_utc(local: datetime, tz: ZoneInfo) -> datetime:
    """Lokale Wandzeit → UTC. Nicht existierende Zeiten (Umstellung im März) rücken um die Lücke vor,
    doppelte Zeiten (Oktober) nehmen das erste Vorkommen (F-EVT-06 AK3).

    zoneinfo mit fold=0 rechnet in beiden Fällen mit dem Offset vor der Umstellung: 02:30 im März wird
    02:30+01:00 = 03:30 MESZ, 02:30 im Oktober wird das erste 02:30 (MESZ)."""
    return local.replace(tzinfo=tz, fold=0).astimezone(UTC)


def day_range(start_at: datetime, end_at: datetime, tzid: str) -> tuple[date, date]:
    """Ganztägiger Termin als Tage in der Zeitzone des Termins, der zweite ausgeschlossen (so wollen es iCalendar und
    Google). Ein Ende um 0 Uhr zählt nicht als weiterer Tag."""
    tz = ZoneInfo(tzid)
    last = (end_at - timedelta(seconds=1)).astimezone(tz).date()
    return start_at.astimezone(tz).date(), last + timedelta(days=1)


def expand(local_start: datetime, duration_min: int, rrule: str | None, tzid: str, window_from: date,
           window_to: date, until_local: date | None = None) -> list[Occ]:
    tz = ZoneInfo(tzid)
    duration = timedelta(minutes=duration_min)
    if not rrule:
        starts = [local_start] if window_from <= local_start.date() <= window_to else []
    else:
        rule = rrulestr(rrule, dtstart=local_start)
        end = datetime.combine(min(window_to, until_local or window_to), time.max)
        starts = rule.between(datetime.combine(window_from, time.min), end, inc=True)
    out: list[Occ] = []
    seen: set[date] = set()
    for s in starts:
        if s.date() in seen:  # höchstens ein Termin pro Kalendertag (F-EVT-03 AK6)
            continue
        seen.add(s.date())
        start = to_utc(s, tz)
        end = to_utc(s + duration, tz)
        out.append(Occ(s.date(), start, max(end, start + timedelta(minutes=1))))
    return out
