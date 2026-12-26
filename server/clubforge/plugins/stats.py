"""Statistik für Plugin-Seiten (`stats.series`, `stats.commitments`; Schnittstellen § 9.3). Rechte und Rolle prüfen die
Funktionen der Migration 0085.

Niemand soll sich aus den Zahlen ablesen lassen, auch nicht als Differenz zweier Abfragen:

- Es gibt nur ganze, abgeschlossene Zeiträume.
- Grundlage ist der Wert einer Serie in einem Kalendermonat. Stehen weniger als fünf Personen dahinter, fehlt er.
  Quartale, Jahre und `totals` rechnen nur mit den Monatswerten, die auch einzeln zu sehen sind.
- `people` lässt sich nicht addieren und ist deshalb auf Fünfer abgerundet, Quoten auf Zehner."""

import hashlib
import hmac
from collections import defaultdict
from collections.abc import Iterable
from datetime import UTC, date, datetime, time, timedelta
from statistics import median_low
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import BaseModel
from sqlalchemy import Connection, text

from .. import club_config
from ..commands import COMMITMENT_RETENTION
from ..config import settings
from ..errors import Problem
from . import registry
from .bridge import make_cursor, parse_cursor
from .registry import Plugin
from .session import CurrentPluginUser, plugin_tx

router = APIRouter(prefix="/api/v1/plugins/{slug}/stats", tags=["plugins"])

MIN_PEOPLE = 5
LATE = timedelta(hours=24)
MAX_MONTHS = 36
MAX_ROWS = 5000
PAGE = 2000
MONTHS = {"month": 1, "quarter": 3, "year": 12}

Period = Literal["month", "quarter", "year"]


class Measures(BaseModel):
    period: str
    occurrences: int
    cancelled: int
    going: int | None
    people: int | None
    declined_late: int | None
    attended: int | None
    occupancy: int | None
    decline_rate: int | None
    attendance_rate: int | None
    lead_going: int | None
    lead_declined: int | None


class SeriesRow(Measures):
    event_id: UUID
    title: str
    rudel_ids: list[UUID]


class TotalRow(Measures):
    omitted: int


class SeriesOut(BaseModel):
    members: int
    attendance: bool
    rows: list[SeriesRow]
    totals: list[TotalRow]


class CommitmentRow(BaseModel):
    person: UUID
    occurrence_id: UUID
    event_id: UUID
    status: str
    previous: str | None
    at: datetime


class CommitmentsOut(BaseModel):
    rows: list[CommitmentRow]
    next_cursor: str | None
    restricted: int


def _month(value: str, period: Period) -> int:
    """Erster Monat als fortlaufende Zahl; die Form muss zu `period` passen"""
    try:
        if period == "year" and len(value) == 4 and value.isdecimal():
            return int(value) * 12
        if period == "quarter" and len(value) == 7 and value[4:6] == "-Q" and value[6] in "1234":
            return int(value[:4]) * 12 + (int(value[6]) - 1) * 3
        if period == "month" and len(value) == 7:
            d = date.fromisoformat(f"{value}-01")
            return d.year * 12 + d.month - 1
    except ValueError:
        pass
    raise Problem(422, "invalid_query", "from und to müssen zum Zeitraum passen: 2026-10, 2026-Q4 oder 2026")


def _start(month: int) -> datetime:
    if not 1900 * 12 <= month <= 9000 * 12:
        raise Problem(422, "invalid_query", "from und to müssen zum Zeitraum passen: 2026-10, 2026-Q4 oder 2026")
    return datetime.combine(date(month // 12, month % 12 + 1, 1), time(), ZoneInfo(settings.tz)).astimezone(UTC)


def _name(month: int, period: Period) -> str:
    y, m = divmod(month, 12)
    return {"month": f"{y}-{m + 1:02}", "quarter": f"{y}-Q{m // 3 + 1}", "year": str(y)}[period]


def span(period: Period, from_: str, to: str, now: datetime) -> tuple[int, int]:
    """Monate von einschließlich bis ausschließlich"""
    a, b = _month(from_, period), _month(to, period) + MONTHS[period]
    if not a < b <= a + MAX_MONTHS:
        raise Problem(422, "invalid_query", "Der Zeitraum darf höchstens 36 Monate lang sein")
    if _start(b) > now:
        raise Problem(422, "period_open", "Statistik gibt es nur für abgeschlossene Zeiträume")
    return a, b


class Cell:
    """Eine Serie in einem Monat. Nach `publish` steht nur noch darin, was auch einzeln zu sehen ist."""

    def __init__(self) -> None:
        self.held = self.cancelled = self.places = 0
        self.going = self.placed = self.late = self.declined = self.present = self.absent = 0
        self.crowd = {"present": 0, "absent": 0}  # Einträge ohne Person: mindestens so viele an einem Termin
        self.who: dict[str, set[int]] = defaultdict(set)
        self.lead_going: list[int] = []
        self.lead_declined: list[int] = []
        self.out: dict[str, Any] = {}

    def enough(self, *keys: str) -> bool:
        return all(max(len(self.who[k]), self.crowd.get(k, 0)) >= MIN_PEOPLE for k in keys)

    def publish(self, attendance: bool, kept: bool) -> None:
        o = self.out
        if not kept:  # die Zusagen selbst gibt es nicht mehr (Aufbewahrungsfrist)
            return
        if self.enough("going"):
            o["going"], o["people"] = self.going, self.who["going"]
            if self.places and self.enough("placed"):
                o["occupancy"] = (self.placed, self.places)
            if self.enough("declined"):
                o["decline_rate"] = (self.declined, self.declined + self.going)
        if self.enough("late"):
            o["declined_late"] = self.late
        if self.enough("lead_going"):
            o["lead_going"] = self.lead_going
        if self.enough("lead_declined"):
            o["lead_declined"] = self.lead_declined
        if attendance and self.enough("present"):
            o["attended"] = self.present
            if self.enough("absent"):
                o["attendance_rate"] = (self.present, self.present + self.absent)


def _merge(period: str, cells: Iterable[Cell]) -> dict[str, Any]:
    cells = list(cells)

    def values(key: str) -> list:
        return [c.out[key] for c in cells if key in c.out]

    def total(key: str) -> int | None:
        v = values(key)
        return sum(v) if v else None

    def rate(key: str) -> int | None:
        v = values(key)
        if not v:
            return None
        return min(100, int(10 * sum(a for a, _ in v) / sum(b for _, b in v) + 0.5) * 10)

    def middle(key: str) -> int | None:
        v = [d for x in values(key) for d in x]
        return median_low(v) if v else None

    people = values("people")
    return {"period": period, "occurrences": sum(c.held for c in cells), "cancelled": sum(c.cancelled for c in cells),
            "going": total("going"), "declined_late": total("declined_late"), "attended": total("attended"),
            "people": len(set().union(*people)) // MIN_PEOPLE * MIN_PEOPLE if people else None,
            "occupancy": rate("occupancy"), "decline_rate": rate("decline_rate"),
            "attendance_rate": rate("attendance_rate"),
            "lead_going": middle("lead_going"), "lead_declined": middle("lead_declined")}


def evaluate(occurrences: Iterable, people: Iterable, period: Period, attendance: bool,
             now: datetime) -> tuple[list[dict], list[dict]]:
    """Zeilen je Serie und Summen je Zeitraum aus den Zeilen der beiden Funktionen. Rein, ohne Datenbank."""
    tz = ZoneInfo(settings.tz)
    cells: dict[tuple[UUID, int], Cell] = defaultdict(Cell)
    where, series = {}, {}
    for o in sorted(occurrences, key=lambda x: (x.start_at, x.id)):
        day = o.start_at.astimezone(tz)
        cell = cells[o.event_id, day.year * 12 + day.month - 1]
        series[o.event_id] = o
        if o.cancelled:
            cell.cancelled += 1
            continue
        where[o.id] = (cell, o)
        cell.held += 1
        cell.places += o.capacity or 0
        cell.present += o.present
        cell.absent += o.absent
        cell.crowd = {"present": max(cell.crowd["present"], o.present), "absent": max(cell.crowd["absent"], o.absent)}
    for p in people:
        cell, o = where[p.occurrence_id]
        if p.status == "going":
            cell.going += 1
            cell.who["going"].add(p.person)
            if o.capacity:
                cell.placed += 1
                cell.who["placed"].add(p.person)
            if p.going_at:
                cell.lead_going.append(max(0, (o.start_at - p.going_at).days))
                cell.who["lead_going"].add(p.person)
        elif p.status == "declined":
            cell.declined += 1
            cell.who["declined"].add(p.person)
            if p.declined_at:
                cell.lead_declined.append(max(0, (o.start_at - p.declined_at).days))
                cell.who["lead_declined"].add(p.person)
                if p.was_going and p.declined_at > o.start_at - LATE:
                    cell.late += 1
                    cell.who["late"].add(p.person)
        if p.present is not None:
            key = "present" if p.present else "absent"
            setattr(cell, key, getattr(cell, key) + 1)
            cell.who[key].add(p.person)
    size = MONTHS[period]
    by_row, by_period, omitted = defaultdict(list), defaultdict(list), defaultdict(int)
    for (event, month), cell in cells.items():
        kept = _start(month) >= now - COMMITMENT_RETENTION
        cell.publish(attendance, kept)
        first = month // size * size
        by_row[first, event].append(cell)
        by_period[first].append(cell)
        if kept and "going" not in cell.out:
            omitted[first] += cell.held
    rows = [{"event_id": e, "title": series[e].title[:200], "rudel_ids": series[e].rudel_ids[:100],
             **_merge(_name(m, period), c)}
            for (m, e), c in sorted(by_row.items(), key=lambda x: (x[0][0], series[x[0][1]].title, x[0][1]))]
    totals = [{**_merge(_name(m, period), c), "omitted": omitted[m]} for m, c in sorted(by_period.items())]
    return rows, totals


def _role(conn: Connection, p: Plugin, member: UUID) -> None:
    allowed = set(p.manifest.stats.visible_to) if p.manifest.stats else set()
    if not registry.roles(conn, p.id, member) & allowed:
        raise Problem(403, "stats_forbidden", "Diese Statistik sehen nur bestimmte Rollen des Plugins")


def read_series(conn: Connection, p: Plugin, member: UUID, period: Period, from_: str, to: str, rudel: UUID | None,
                now: datetime) -> SeriesOut:
    _role(conn, p, member)
    a, b = span(period, from_, to, now)
    if rudel and not conn.execute(text("SELECT 1 FROM rudel WHERE id = :r AND visibility <> 'private'"),
                                  {"r": rudel}).scalar():
        raise Problem(422, "invalid_query", "Diese Gruppe gibt es nicht")
    q = {"p": p.id, "f": _start(a), "t": _start(b), "r": rudel}
    occurrences = conn.execute(text("SELECT * FROM cf_plugin_stats_occurrences(:p, :f, :t, :r)"), q).all()
    people = conn.execute(text("SELECT * FROM cf_plugin_stats_people(:p, :f, :t, :r)"), q).all()
    attendance = club_config.modules(club_config.load(conn))["attendance"]
    rows, totals = evaluate(occurrences, people, period, attendance, now)
    if len(rows) > MAX_ROWS:
        raise Problem(422, "invalid_query", "Zu viele Serien für einen Aufruf, bitte den Zeitraum verkürzen")
    members = conn.execute(text("SELECT count(*) FROM member WHERE listed" if rudel is None else
                                "SELECT member_count FROM rudel WHERE id = :r"), {"r": rudel}).scalar_one()
    return SeriesOut(members=members, attendance=attendance, rows=rows, totals=totals)


@router.get("/series", summary="Zahlen je Terminserie und Zeitraum (stats.series)")
def series(u: CurrentPluginUser, period: Period, from_: Annotated[str, Query(alias="from", max_length=7)],
           to: Annotated[str, Query(max_length=7)], rudel_id: UUID | None = None) -> SeriesOut:
    u.plugin.need("stats:read")
    with plugin_tx(u) as conn:
        return read_series(conn, u.plugin, u.member_id, period, from_, to, rudel_id, datetime.now(UTC))


def person_id(plugin: UUID, member: UUID) -> UUID:
    """Kennung nur für die Statistik: gerechnet statt gespeichert. Eine Zeile in `plugin_subject` hieße, dass das Plugin
    die Person kennt; dann bekäme es Nachrichten über sie, etwa beim Austritt."""
    key = hmac.new(settings.secret_key.encode(), b"clubforge-plugin-stats", hashlib.sha256).digest()
    return UUID(bytes=hmac.new(key, plugin.bytes + member.bytes, hashlib.sha256).digest()[:16], version=4)


@router.get("/commitments", summary="Verlauf der Zu- und Absagen ohne Namen (stats.commitments)")
def commitments(u: CurrentPluginUser, from_: Annotated[datetime, Query(alias="from")], to: datetime,
                cursor: Annotated[str | None, Query(max_length=500)] = None) -> CommitmentsOut:
    """Zu Terminen, die im Zeitraum beginnen; älteste Antwort zuerst."""
    u.plugin.need("stats:pseudonymous")
    if from_.tzinfo is None or to.tzinfo is None:
        raise Problem(422, "invalid_query", "from und to brauchen eine Zeitzone")
    if not timedelta(0) < to - from_ <= timedelta(days=400):
        raise Problem(422, "invalid_query", "Zeitraum zwischen 0 und 400 Tagen")
    after = parse_cursor(cursor) if cursor else (None, None)
    q = {"p": u.plugin.id, "f": from_, "t": to, "a": after[0], "i": after[1], "n": PAGE + 1}
    with plugin_tx(u) as conn:
        _role(conn, u.plugin, u.member_id)
        rows = conn.execute(text("""SELECT * FROM cf_plugin_stats_commitments(:p, :f, :t, CAST(:a AS timestamptz),
                                                                              CAST(:i AS uuid), :n)"""), q).all()
        restricted = conn.execute(text("SELECT cf_plugin_stats_restricted(:p, :f, :t)"), q).scalar_one()
    more, rows = len(rows) > PAGE, rows[:PAGE]
    return CommitmentsOut(
        rows=[CommitmentRow(person=person_id(u.plugin.id, r.member_id), occurrence_id=r.occurrence_id,
                            event_id=r.event_id, status=r.status, previous=r.previous, at=r.at) for r in rows],
        next_cursor=make_cursor(rows[-1].at, rows[-1].id) if more else None, restricted=restricted)
