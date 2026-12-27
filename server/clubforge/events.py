"""Termine und Serien: Commands und Vorschau (SPEC.md F-EVT-03…08, SPEC-v2 § 4.5).

Alle Event-Commands sind online-only: Die Serienlogik läuft nur auf dem Server (series.py). `event.update`
verlangt die `generation` aus der Vorschau; hat sich das Event inzwischen geändert, gibt es `conflict`.
"""

import re
from datetime import date, datetime, time, timedelta
from typing import Any, Literal, Self
from uuid import UUID
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr
from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import Connection, text

from . import audit, authz, club_config, meeting
from .auth import CurrentPrincipal
from .config import settings
from .db import tx
from .errors import Problem
from .ids import stable
from .meeting import Meeting
from .outbox import emit
from .recurrence import to_utc
from .series import SERIES_CHANGED, Existing, Plan, Rule, reconcile, split_rules

router = APIRouter(prefix="/api/v1")

TZ = "Europe/Berlin"
FREQS = ("DAILY", "WEEKLY", "MONTHLY", "YEARLY")
# Plausibler Bereich für Wandzeiten: Weit entfernte Jahre lassen dateutil Millionen Schritte rechnen (Serie ab Jahr 1)
# oder laufen bei der Dauer über (Jahr 9999)
YEARS = (1970, 2100)
MAX_INTERVAL, MAX_COUNT = 999, 1000
_DAY = re.compile(r"^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$")
_MONTH_DAYS = (31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)  # Schaltjahr: der 29.2. kommt vor


def berlin_today() -> date:
    return datetime.now(ZoneInfo(TZ)).date()


# ---------------------------------------------------------------- Eingaben


def _ints(raw: str, lo: int, hi: int, zero: bool = False) -> list[int]:
    try:
        out = [int(x) for x in raw.split(",")]
    except ValueError:
        raise ValueError("Wiederholung nicht unterstützt") from None
    if any(not lo <= abs(x) <= hi or (x == 0 and not zero) for x in out):
        raise ValueError("Wiederholung nicht unterstützt")
    return out


def _check_parts(parts: dict[str, str]) -> None:
    """Nur Regeln, die in absehbarer Zeit einen Termin ergeben. dateutil prüft `UNTIL` nur an Treffern: Eine Regel ohne
    Treffer (30. Februar, BYSETPOS=5 bei DAILY) läuft bis ins Jahr 9999 und kostet Sekunden je Anfrage."""
    freq = parts["FREQ"]
    if "INTERVAL" in parts:
        _ints(parts["INTERVAL"], 1, MAX_INTERVAL)
    if "COUNT" in parts:
        _ints(parts["COUNT"], 1, MAX_COUNT)
    months = _ints(parts["BYMONTH"], 1, 12) if "BYMONTH" in parts else list(range(1, 13))
    days = [_DAY.match(d) for d in parts.get("BYDAY", "").split(",")] if "BYDAY" in parts else []
    if any(m is None for m in days):
        raise ValueError("Wiederholung nicht unterstützt")
    ordinals = [int(m.group(1)) for m in days if m.group(1)]
    # Ordnungszahlen (1MO, -1FR) nur monatlich bzw. jährlich, innerhalb eines Monats höchstens die fünfte
    limit = 53 if freq == "YEARLY" and "BYMONTH" not in parts else 5
    if ordinals and (freq not in ("MONTHLY", "YEARLY") or any(not 1 <= abs(o) <= limit for o in ordinals)):
        raise ValueError("Wiederholung nicht unterstützt")
    if "BYMONTHDAY" in parts:
        monthdays = _ints(parts["BYMONTHDAY"], 1, 31)
        if freq == "WEEKLY" or ordinals:
            raise ValueError("Wiederholung nicht unterstützt")
        if not any(abs(d) <= _MONTH_DAYS[m - 1] for m in months for d in monthdays):
            raise ValueError("Die Wiederholung ergibt keinen Termin")
    if "BYSETPOS" in parts:
        if freq not in ("MONTHLY", "YEARLY") or not days or ordinals or "BYMONTHDAY" in parts:
            raise ValueError("Wiederholung nicht unterstützt")
        # jeder Wochentag kommt in jedem Monat mindestens viermal vor, im Jahr mindestens 52-mal: so trifft jede Periode
        per = 4 if freq == "MONTHLY" or "BYMONTH" in parts else 52
        _ints(parts["BYSETPOS"], 1, per * len(days))


def check_rrule(v: str | None) -> str | None:
    """Teilmenge von RFC 5545 (F-EVT-03 AK3): FREQ, INTERVAL, BYDAY, BYMONTHDAY, BYSETPOS, BYMONTH, COUNT."""
    if not v:
        return None
    parts = dict(p.split("=", 1) for p in v.upper().split(";") if "=" in p)
    if parts.get("FREQ") not in FREQS or set(parts) - {"FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYSETPOS",
                                                       "BYMONTH", "COUNT"}:
        raise ValueError("Wiederholung nicht unterstützt")
    _check_parts(parts)
    start = datetime(2026, 1, 1)
    try:
        rule = rrulestr(v.upper(), dtstart=start)  # wirft bei ungültiger Regel
    except (ValueError, TypeError):
        raise ValueError("Wiederholung nicht unterstützt") from None
    # Nach den Grenzen oben trifft jede Regel spätestens nach 28 Jahren (29.2. an einem Wochentag); das Fenster
    # schließt auch Regeln aus, die erst danach wieder einen Termin hätten
    first = next(iter(rule.replace(count=None)), None)
    if first is None or first.year > start.year + 28:
        raise ValueError("Die Wiederholung ergibt keinen Termin")
    return v.upper()


def wall_time(v: datetime) -> datetime:
    """Wandzeit Europe/Berlin ohne Zeitzone, auf Minuten, im plausiblen Bereich."""
    if v.tzinfo is not None:
        raise ValueError("local_start ist Wandzeit ohne Zeitzone")
    if not YEARS[0] <= v.year <= YEARS[1]:
        raise ValueError("Das Datum liegt außerhalb des erlaubten Bereichs")
    return v.replace(second=0, microsecond=0)


def same_rule(a: str | None, b: str | None, start: datetime) -> bool:
    """Dieselbe Wiederholung, anders geschrieben. Das Formular baut die Regel neu; ohne den Vergleich gälte die Serie
    eines Dienstes schon nach einem geänderten Titel als von Hand geändert."""
    def parts(v: str | None) -> dict[str, Any]:
        p: dict[str, Any] = dict(x.split("=", 1) for x in (v or "").upper().split(";") if "=" in x)
        if p.get("INTERVAL") == "1":
            del p["INTERVAL"]
        if p.get("FREQ") == "WEEKLY":
            own = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")[start.weekday()]
            p["BYDAY"] = frozenset(p.get("BYDAY", own).split(","))
        elif p.get("FREQ") == "MONTHLY" and "BYDAY" not in p:
            p.setdefault("BYMONTHDAY", str(start.day))
        return p

    return parts(a) == parts(b)


class RsvpOpens(BaseModel):
    """Zusagebeginn (Migration 0073) in einer von zwei Formen: Minuten vor dem Beginn, oder ein Tag davor mit Uhrzeit
    in Ortszeit. Nur die zweite trifft „Sonntag 20:00“ auch über die Zeitumstellung hinweg."""

    model_config = ConfigDict(extra="forbid")
    minutes_before: int | None = Field(default=None, ge=1, le=60 * 24 * 90)
    days_before: int | None = Field(default=None, ge=0, le=90)
    time: str | None = Field(default=None, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")

    @model_validator(mode="after")
    def _one_form(self) -> "RsvpOpens":
        by_day = self.days_before is not None
        if by_day != (self.time is not None) or by_day == (self.minutes_before is not None):
            raise ValueError("Zusagebeginn: entweder minutes_before oder days_before mit time")
        return self

    def lead_min(self, local_start: datetime) -> int:
        """Vorlauf vor dem Beginn in Minuten, in Wandzeit gerechnet"""
        if self.minutes_before is not None:
            return self.minutes_before
        assert self.days_before is not None and self.time is not None
        day = datetime.combine(local_start.date() - timedelta(days=self.days_before), time.fromisoformat(self.time))
        return int((local_start - day).total_seconds() // 60)


class SharedFields(BaseModel):
    """Stammdaten, die Personen und Dienste (`service_events.py`) nennen"""

    title: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=10_000)
    location: str | None = Field(default=None, max_length=200)
    all_day: bool = False
    local_start: datetime  # Wandzeit Europe/Berlin, ohne Zeitzone
    duration_min: int = Field(ge=1, le=20_160)  # höchstens 14 Tage (F-EVT-03 AK6)
    rrule: str | None = Field(default=None, max_length=200)
    until_local: date | None = None
    visibility: Literal["club", "rudel", "private"]
    rudel_ids: list[UUID] = Field(default_factory=list, max_length=20)
    responsible_ids: list[UUID] = Field(default_factory=list, max_length=20)
    capacity: int | None = Field(default=None, ge=1, le=10_000)
    min_participants: int | None = Field(default=None, ge=1, le=10_000)
    waitlist: bool = True
    allow_maybe: bool = True
    rsvp_deadline_min: int | None = Field(default=0, ge=0, le=60 * 24 * 60)  # None: Vereinsstandard, sonst 0
    # Fehlt das Feld, bleibt die Regel: Apps vor 0.8.4 kennen sie nicht und löschten sie sonst bei jedem Bearbeiten
    rsvp_opens: RsvpOpens | None = None
    allow_decline_after_deadline: bool = True
    participants_visibility: Literal["all", "responsible"] = "all"
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    allow_guests: bool = False  # F-RSVP-04
    max_guests: int = Field(default=1, ge=1, le=10)

    @field_validator("local_start")
    @classmethod
    def _naive(cls, v: datetime) -> datetime:
        return wall_time(v)

    @field_validator("rrule")
    @classmethod
    def _rrule(cls, v: str | None) -> str | None:
        return check_rrule(v)

    @model_validator(mode="after")
    def _targets(self) -> Self:
        if self.visibility == "rudel" and not self.rudel_ids:
            raise ValueError(f"Mindestens {settings.club.group.a['nom']} wählen")
        if self.until_local and self.until_local < self.local_start.date():
            raise ValueError("Ende der Serie liegt vor dem Beginn")
        if self.until_local and self.until_local.year > YEARS[1]:
            raise ValueError("Das Datum liegt außerhalb des erlaubten Bereichs")
        return self


class EventFields(SharedFields):
    place_id: UUID | None = None
    meeting: Meeting | None = None  # fehlt bei Apps vor 0.8.7: dann bleibt es, wie es ist
    invitee_ids: list[UUID] = Field(default_factory=list, max_length=500)

    def rule(self) -> Rule:
        return Rule(self.local_start, self.duration_min, self.rrule, TZ, self.until_local)


class EventCreate(EventFields):
    id: UUID


class EventUpdate(BaseModel):
    event_id: UUID
    generation: int
    scope: Literal["all", "this_and_following"] = "all"
    occurrence_id: UUID | None = None  # Ab diesem Termin teilen (this_and_following)
    fields: EventFields


class EventRef(BaseModel):
    event_id: UUID


class OccurrenceUpdate(BaseModel):
    occurrence_id: UUID
    title: str | None = Field(default=None, max_length=120)
    location: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=10_000)
    # null: wie die Serie; false: dieses Mal kein Videotreffen
    meeting: Meeting | Literal[False] | None = None
    capacity: int | None = Field(default=None, ge=1, le=10_000)
    # Gäste abweichend vom Event (F-RSVP-04, A4); ausdrücklich null = wieder wie das Event
    allow_guests: bool | None = None
    max_guests: int | None = Field(default=None, ge=1, le=10)
    local_start: datetime | None = None
    duration_min: int | None = Field(default=None, ge=1, le=20_160)

    @field_validator("local_start")
    @classmethod
    def _naive(cls, v: datetime | None) -> datetime | None:
        # Wie EventFields: ein Wert mit Offset landete sonst still 1–2 h verschoben (to_utc ersetzt die Zone)
        return None if v is None else wall_time(v)


class OccurrenceCancel(BaseModel):
    occurrence_id: UUID
    reason: str = Field(min_length=1, max_length=200)


class OccurrenceRef(BaseModel):
    occurrence_id: UUID


class OccurrenceSetResponsibles(BaseModel):
    occurrence_id: UUID
    member_ids: list[UUID] = Field(max_length=20)


# ---------------------------------------------------------------- Rechte (SPEC.md § 4.3)


def _all_members_rudel(conn: Connection) -> UUID:
    return conn.execute(text("SELECT id FROM rudel WHERE kind = 'all_members' LIMIT 1")).scalar_one()


def can_create(conn: Connection, actor: UUID, f: EventFields, existing: frozenset[UUID] = frozenset()) -> bool:
    if authz.db_is_club_admin(conn, actor):
        return True
    match f.visibility:
        case "club":
            return authz.db_has_capability(conn, actor, _all_members_rudel(conn), "EVENT_CREATE")
        case "rudel":
            # F-EVT-07 AK4: die Capability in einem Ziel-Rudel genügt, jedes weitere Ziel nur, wenn die Person dort
            # Mitglied ist (Entscheidung 2026-10-27: keine Termine in fremde, auch private Rudel). Ziele, die beim
            # Bearbeiten schon dran sind (`existing`), wurden beim Anlegen geprüft.
            cap = {r for r in f.rudel_ids if authz.db_has_capability(conn, actor, r, "EVENT_CREATE")}
            rest = [r for r in f.rudel_ids if r not in cap and r not in existing]
            mine = set(conn.execute(text("""SELECT rudel_id FROM rudel_membership
                                            WHERE member_id = :m AND rudel_id = ANY(:r)"""),
                                    {"m": actor, "r": rest}).scalars()) if rest else set()
            return bool(cap) and all(r in mine for r in rest)
        case _:  # privat: wer in irgendeinem eigenen Rudel Termine anlegen darf
            return bool(conn.execute(text("""SELECT 1 FROM rudel_membership rm
                                             WHERE rm.member_id = :m AND cf_has_capability(
                                                 :m, rm.rudel_id, 'EVENT_CREATE'
                                             )
                                             LIMIT 1"""), {"m": actor}).first())


def _is_target_rudel_admin(conn: Connection, actor: UUID, event_id: UUID) -> bool:
    return bool(conn.execute(text("""SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                                     WHERE er.event_id = :e AND rm.member_id = :m AND rm.role = 'admin' LIMIT 1"""),
                             {"e": event_id, "m": actor}).first())


def rsvp_opens_of(row) -> dict | None:
    """Regel aus den Spalten eines Events, wie sie `rsvp_opens` annimmt"""
    if row.rsvp_open_min is not None:
        return {"minutes_before": row.rsvp_open_min}
    return None if row.rsvp_open_days is None else {"days_before": row.rsvp_open_days, "time": row.rsvp_open_time}


def event_row(conn: Connection, event_id: UUID):
    return _event(conn, event_id)


def can_edit_event(conn: Connection, actor: UUID, ev) -> bool:
    return (ev.created_by == actor or authz.db_is_responsible(conn, actor, ev.id)
            or _is_target_rudel_admin(conn, actor, ev.id) or authz.db_is_club_admin(conn, actor))


def can_edit_occurrence(conn: Connection, actor: UUID, ev, occurrence_id: UUID) -> bool:
    return can_edit_event(conn, actor, ev) or bool(conn.execute(
        text("SELECT 1 FROM occurrence_responsible WHERE occurrence_id = :o AND member_id = :m"),
        {"o": occurrence_id, "m": actor}).first())


def can_change_visibility(conn: Connection, actor: UUID, ev) -> bool:
    return ev.created_by == actor or _is_target_rudel_admin(conn, actor, ev.id) or authz.db_is_club_admin(conn, actor)


def _event(conn: Connection, event_id: UUID, lock: bool = False):
    row = conn.execute(text(f"""SELECT id, title, local_start, duration_min, rrule, tzid, until_local, visibility,
                                       created_by, generation, deleted_at, series_parent_id
                                FROM event WHERE id = :e AND deleted_at IS NULL {'FOR UPDATE' if lock else ''}"""),
                       {"e": event_id}).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Termin nicht gefunden")
    return row


def _occurrence(conn: Connection, occurrence_id: UUID, lock: bool = False):
    row = conn.execute(text(f"""SELECT o.id, o.event_id, o.original_local_date, o.start_at, o.end_at, o.cancelled_at
                                FROM occurrence o JOIN event e ON e.id = o.event_id
                                WHERE o.id = :o AND e.deleted_at IS NULL {'FOR UPDATE OF o' if lock else ''}"""),
                       {"o": occurrence_id}).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Termin nicht gefunden")
    return row


# ---------------------------------------------------------------- Materialisieren


def rule_of(ev) -> Rule:
    return Rule(ev.local_start, ev.duration_min, ev.rrule, ev.tzid, ev.until_local)


def existing(conn: Connection, event_id: UUID) -> list[Existing]:
    rows = conn.execute(text("""
        SELECT o.id, o.original_local_date, o.start_at, o.end_at, o.start_overridden,
               o.cancelled_at IS NOT NULL AS cancelled, o.cancel_reason,
               cf_occurrence_has_deps(o.id) AS deps  -- am RLS vorbei: Nicht jede:r sieht hier die Zusagen
        FROM occurrence o WHERE o.event_id = :e ORDER BY o.original_local_date"""), {"e": event_id}).all()
    return [Existing(r.id, r.original_local_date, r.start_at, r.end_at, r.start_overridden, r.deps, r.cancelled,
                     r.cancel_reason) for r in rows]


def apply_plan(conn: Connection, event_id: UUID, plan: Plan, actor: UUID | None) -> None:
    """Setzt einen Plan aus series.reconcile in SQL um (Referenz: series.apply)."""
    if plan.delete:
        conn.execute(text("DELETE FROM occurrence_stats WHERE id = ANY(:ids)"), {"ids": plan.delete})
        conn.execute(text("DELETE FROM occurrence WHERE id = ANY(:ids)"), {"ids": plan.delete})
    for oid in plan.cancel:
        conn.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = :r, updated_at = now() WHERE id = :o"),  # noqa: E501
                     {"o": oid, "r": SERIES_CHANGED})
        emit(
            conn, "OccurrenceCancelled", "occurrence", oid, actor, {"reason": SERIES_CHANGED, "event_id": str(event_id)}
        )
    for oid in plan.revive:
        conn.execute(text("UPDATE occurrence SET cancelled_at = NULL, cancel_reason = NULL, updated_at = now() WHERE id = :o"),  # noqa: E501
                     {"o": oid})
        emit(conn, "OccurrenceUncancelled", "occurrence", oid, actor, {"event_id": str(event_id)})
    was = {r.id: [r.start_at.isoformat(), r.end_at.isoformat()] for r in conn.execute(
        text("SELECT id, start_at, end_at FROM occurrence WHERE id = ANY(:ids)"),
        {"ids": [oid for oid, _ in plan.retime]})} if plan.retime else {}
    for oid, occ in plan.retime:
        conn.execute(text("""UPDATE occurrence SET original_local_date = :d, start_at = :s, end_at = :e,
                               updated_at = now(),
                               in_window = (:s >= now() - interval '30 days' AND :s < now() + interval '12 months')
                             WHERE id = :o"""),
                     {"o": oid, "d": occ.original_local_date, "s": occ.start_at, "e": occ.end_at})
        emit(conn, "OccurrenceRescheduled", "occurrence", oid, actor,
             {"start_at": occ.start_at.isoformat(), "end_at": occ.end_at.isoformat(), "old": was.get(oid),
              "event_id": str(event_id)})
    for occ in plan.insert:
        conn.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
                             VALUES (:id, :e, :d, :s, :end,
                                     (:s >= now() - interval '30 days' AND :s < now() + interval '12 months'))"""),
                     {"id": stable("occurrence", event_id, occ.original_local_date), "e": event_id,
                      "d": occ.original_local_date, "s": occ.start_at, "end": occ.end_at})
    if plan.insert:
        # Für „über neue Termine dieser Serie benachrichtigen“ (F-NOT-02 AK4)
        first = min(plan.insert, key=lambda o: o.start_at)
        emit(conn, "OccurrencesAdded", "event", event_id, actor,
             {"event_id": str(event_id), "count": len(plan.insert), "first_start": first.start_at.isoformat(),
              "first_occurrence_id": str(stable("occurrence", event_id, first.original_local_date))})


def _reconcile(conn: Connection, event_id: UUID, rule: Rule, current: list[Existing], today: date) -> Plan:
    """Soll/Ist-Abgleich ohne die einzeln gelöschten Termine, die sonst der nächste Lauf wieder anlegte"""
    plan = reconcile(rule, current, today)
    if plan.insert:
        gone = set(conn.execute(text("SELECT unnest(removed_dates) FROM event WHERE id = :e"),
                                {"e": event_id}).scalars())
        plan.insert = [o for o in plan.insert if o.original_local_date not in gone]
    return plan


def materialize(conn: Connection, event_id: UUID, actor: UUID | None = None, today: date | None = None) -> Plan:
    ev = _event(conn, event_id)
    plan = _reconcile(conn, event_id, rule_of(ev), existing(conn, event_id), today or berlin_today())
    apply_plan(conn, event_id, plan, actor)
    return plan


# ---------------------------------------------------------------- Stammdaten schreiben


def _set_links(conn: Connection, table: str, parent_col: str, parent: UUID, col: str, ids: list[UUID]) -> list[UUID]:
    """Verknüpfungen auf genau `ids` setzen, Rückgabe: die neu hinzugekommenen. Ohne ON CONFLICT: Das prüft auch die
    SELECT-Policy, und ein gerade angelegtes Event ist für die anlegende Person erst sichtbar, wenn seine Rudel
    eingetragen sind."""
    conn.execute(text(f"DELETE FROM {table} WHERE {parent_col} = :p AND NOT ({col} = ANY(:ids))"),
                 {"p": parent, "ids": ids})
    have = set(conn.execute(text(f"SELECT {col} FROM {table} WHERE {parent_col} = :p"), {"p": parent}).scalars())
    added = [i for i in dict.fromkeys(ids) if i not in have]
    for i in added:
        conn.execute(text(f"INSERT INTO {table} (id, {parent_col}, {col}) VALUES (:id, :p, :x)"),
                     {"id": stable(table, parent, i), "p": parent, "x": i})
    return added


def _require_listed(conn: Connection, ids: list[UUID]) -> None:
    """Neu Eingeladene und Verantwortliche müssen für andere sichtbar sein (aktiv und, wenn der Verein es verlangt,
    schon einmal angemeldet; `member.listed`, Migration 0047). Bestehende Einträge bleiben."""
    if ids and conn.execute(text("SELECT count(*) FROM cf_plugin_listed(:i)"),
                            {"i": ids}).scalar_one() != len(set(ids)):
        raise Problem(404, "not_found", "Person nicht gefunden")


def emit_responsible(conn: Connection, actor: UUID | None, event_id: UUID, member_ids: list[UUID],
                      occurrence_id: UUID | None = None) -> None:
    """„Als Verantwortliche:r eingetragen“ (SPEC.md § 5): ein Ereignis je neu eingetragener Person."""
    for m in member_ids:
        if m != actor:
            emit(conn, "ResponsibleAssigned", "event", event_id, actor,
                 {"member_id": m, "event_id": str(event_id), "occurrence_id": occurrence_id and str(occurrence_id)})


def _changes(**fields: tuple[Any, Any]) -> dict[str, list]:
    """Vorher und nachher für den Änderungsverlauf (event_history.py), nur was sich unterscheidet"""
    return {f: [old, new] for f, (old, new) in fields.items() if old != new}


def _emit_location_change(conn: Connection, actor: UUID | None, event_id: UUID, old: str | None,
                          new: str | None) -> None:
    """Neuer Ort für die künftigen Termine einer Serie: ein Ereignis je Änderung, nicht je Termin (gebündelt)."""
    # Zieht ein Link aus „Ort“ in sein eigenes Feld um, hat sich für niemanden der Ort geändert
    old, new = meeting.split(None, old).location, meeting.split(None, new).location
    if old != new:
        emit(conn, "EventLocationChanged", "event", event_id, actor, {"old": old, "new": new})


def _write_links(conn: Connection, event_id: UUID, f: EventFields) -> list[UUID]:
    """Gruppen, Eingeladene und Verantwortliche; Rückgabe: neu eingetragene Verantwortliche"""
    added: list[UUID] = []
    for table, col, ids in (("event_rudel", "rudel_id", f.rudel_ids if f.visibility == "rudel" else []),
                            ("event_invitee", "member_id", f.invitee_ids if f.visibility == "private" else []),
                            ("event_responsible", "member_id", f.responsible_ids)):
        new = _set_links(conn, table, "event_id", event_id, col, ids)
        if col == "member_id":
            _require_listed(conn, new)
        if table == "event_responsible":
            added = new
    return added


def write_fields(conn: Connection, event_id: UUID, f: EventFields) -> list[UUID]:
    """Schreibt die Stammdaten; Rückgabe: neu eingetragene Verantwortliche."""
    if f.place_id is not None and conn.execute(text("SELECT 1 FROM place WHERE id = :p"),
                                               {"p": f.place_id}).first() is None:
        raise Problem(422, "invalid_command", "Unbekannter Vereinsort")
    deadline = f.rsvp_deadline_min
    if deadline is None:  # ältere Apps schicken null, wenn das Formular keinen Wert hatte
        deadline = club_config.rsvp_deadline_min(club_config.load(conn))
    if f.rsvp_opens is not None and f.rsvp_opens.lead_min(f.local_start) <= deadline:
        raise Problem(422, "invalid_command", "Der Zusagebeginn muss vor dem Anmeldeschluss liegen")
    done = conn.execute(text("""
        UPDATE event SET title = :title, description = :description, location = :location, place_id = :place_id,
          all_day = :all_day, local_start = :local_start, duration_min = :duration_min, rrule = :rrule,
          until_local = :until_local, visibility = :visibility, capacity = :capacity,
          min_participants = :min_participants, waitlist = :waitlist,
          allow_maybe = :allow_maybe, rsvp_deadline_min = :rsvp_deadline_min,
          allow_decline_after_deadline = :allow_decline_after_deadline,
          participants_visibility = :participants_visibility, color = :color,
          allow_guests = :allow_guests, max_guests = :max_guests, updated_at = now()
        WHERE id = :id"""), {**f.model_dump(exclude={"rudel_ids", "invitee_ids", "responsible_ids", "rsvp_opens",
                                                     "meeting"}),
                             "id": event_id, "rsvp_deadline_min": deadline})
    if done.rowcount != 1:  # unter RLS unsichtbar: lieber ablehnen als still nichts schreiben
        raise Problem(404, "not_found", "Termin nicht gefunden")
    if "rsvp_opens" in f.model_fields_set:
        o = f.rsvp_opens or RsvpOpens.model_construct(minutes_before=None, days_before=None, time=None)
        conn.execute(text("""UPDATE event SET rsvp_open_min = :m, rsvp_open_days = :d, rsvp_open_time = :t
                             WHERE id = :id"""),
                     {"m": o.minutes_before, "d": o.days_before, "t": o.time, "id": event_id})
    if isinstance(f, EventFields) and "meeting" in f.model_fields_set:
        conn.execute(text("UPDATE event SET meeting = CAST(:v AS jsonb) WHERE id = :id"),
                     {"v": meeting.to_db(f.meeting), "id": event_id})
    return _write_links(conn, event_id, f)


def event_create(conn: Connection, actor: UUID, cmd: EventCreate) -> dict:
    if conn.execute(text("SELECT 1 FROM event WHERE id = :e"), {"e": cmd.id}).first():
        raise Problem(409, "conflict", "ID bereits vergeben")
    if not can_create(conn, actor, cmd):
        raise Problem(403, "forbidden", "Du darfst hier keine Termine anlegen")
    conn.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                         VALUES (:id, :t, :s, :d, :v, :by)"""),
                 {"id": cmd.id, "t": cmd.title, "s": cmd.local_start, "d": cmd.duration_min, "v": cmd.visibility,
                  "by": actor})
    responsible = write_fields(conn, cmd.id, cmd)
    plan = materialize(conn, cmd.id, actor)
    if not plan.insert:
        raise Problem(422, "no_occurrences", "Die Regel erzeugt keinen Termin")
    emit(conn, "EventCreated", "event", cmd.id, actor, {"occurrences": len(plan.insert)})
    emit_responsible(conn, actor, cmd.id, responsible)
    return {"event_id": str(cmd.id), "occurrences": len(plan.insert)}


def _check_generation(ev, generation: int) -> None:
    if ev.generation != generation:
        raise Problem(409, "conflict", "Der Termin wurde inzwischen geändert – bitte Vorschau neu laden")


def _plans_for_update(conn: Connection, ev, cmd: EventUpdate, today: date) -> tuple[str, list[tuple[UUID, Plan]]]:
    """Berechnet, was ein event.update auslösen würde (für Vorschau und Ausführung)."""
    current = existing(conn, ev.id)
    at = None
    if cmd.scope == "this_and_following" and ev.rrule:
        if cmd.occurrence_id is None:
            raise Problem(422, "invalid_command", "occurrence_id fehlt")
        at = next((e.original_local_date for e in current if e.id == cmd.occurrence_id), None)
        if at is None:
            raise Problem(404, "not_found", "Termin gehört nicht zu dieser Serie")
        first = min(e.original_local_date for e in current)
        if at <= max(first, today):
            at = None  # ab dem ersten künftigen Termin: entspricht „alle“
    if at is None:
        return "all", [(ev.id, _reconcile(conn, ev.id, cmd.fields.rule(), current, today))]
    old, new = split_rules(rule_of(ev), at, cmd.fields.rule())
    return "split", [
        (ev.id, _reconcile(conn, ev.id, old, [e for e in current if e.original_local_date < at], today)),
        (stable("event-split", ev.id, at),
         _reconcile(conn, ev.id, new, [e for e in current if e.original_local_date >= at], today)),
    ]


def _promote_after_limit(conn: Connection, actor: UUID | None, *, event_id: UUID | None = None,
                         occurrence_id: UUID | None = None) -> None:
    """F-RSVP-03 AK5: Limit geändert: Wartende rücken nach, so weit es jetzt passt (auch nach dem Anmeldeschluss, die
    Änderung ist ein Schritt der Verantwortlichen). Unter derselben Zeilensperre auf dem Termin wie commitment.set;
    künftige, nicht abgesagte Termine, in fester Reihenfolge gesperrt."""
    from .commands import _promote_waitlist, _recount  # commands importiert dieses Modul

    rows = conn.execute(text("""SELECT o.id, coalesce(o.capacity_override, e.capacity) AS capacity
                                FROM occurrence o JOIN event e ON e.id = o.event_id
                                WHERE (o.event_id = :e OR o.id = :o) AND o.cancelled_at IS NULL AND o.start_at > now()
                                ORDER BY o.id FOR UPDATE OF o"""), {"e": event_id, "o": occurrence_id}).all()
    for r in rows:
        if _promote_waitlist(conn, r.id, r.capacity, actor):
            _recount(conn, r.id)


def _check_audience_change(conn: Connection, actor: UUID, ev, f: EventFields) -> None:
    """Sichtbarkeit, Ziel-Rudel und Eingeladene sind die Zielgruppe: Wer sie ändert, braucht das Recht zum Ändern der
    Sichtbarkeit (Verantwortliche nicht, SPEC.md § 4.3) und dasselbe Recht wie beim Anlegen mit der neuen Zielgruppe
    (F-EVT-07 AK4); sonst ließe sich ein privater Termin per Update zum Vereinstermin machen."""
    old_rudel = set(conn.execute(text("SELECT rudel_id FROM event_rudel WHERE event_id = :e"), {"e": ev.id}).scalars())
    old_invitees = set(conn.execute(text("SELECT member_id FROM event_invitee WHERE event_id = :e"),
                                    {"e": ev.id}).scalars())
    new_rudel = set(f.rudel_ids) if f.visibility == "rudel" else set()
    new_invitees = set(f.invitee_ids) if f.visibility == "private" else set()
    if (f.visibility, new_rudel, new_invitees) == (ev.visibility, old_rudel, old_invitees):
        return
    if not can_change_visibility(conn, actor, ev):
        raise Problem(403, "forbidden", "Die Sichtbarkeit dürfen nur Ersteller:in und Admins ändern")
    if not can_create(conn, actor, f, frozenset(old_rudel)):
        raise Problem(403, "forbidden", "Für diese Zielgruppe darfst du keine Termine anlegen")


def apply_fields(conn: Connection, actor: UUID | None, ev, f: EventFields, old, today: date) -> Plan:
    """Stammdaten für das ganze Event setzen, mit allen Folgen; die Rechte prüft, wer aufruft. `old`: Titel, Ort und
    Limit vorher."""
    old_title, old_location, old_capacity = old.title, old.location, old.capacity
    responsible = write_fields(conn, ev.id, f)
    conn.execute(text("UPDATE event SET generation = generation + 1 WHERE id = :e"), {"e": ev.id})
    plan = materialize(conn, ev.id, actor, today)
    emit(conn, "EventUpdated", "event", ev.id, actor,
         {"scope": "all", "changes": _changes(title=(old_title, f.title), capacity=(old_capacity, f.capacity)),
          **plan.summary()})
    _emit_location_change(conn, actor, ev.id, old_location, f.location)
    emit_responsible(conn, actor, ev.id, responsible)
    if f.capacity != old_capacity:
        _promote_after_limit(conn, actor, event_id=ev.id)
    return plan


def _split_source(conn: Connection, old: UUID, new: UUID, at: date) -> None:
    """Serie eines Dienstes geteilt: Beide Teile behalten Namen und Schlüssel. Was die Person im neuen Teil anders
    wollte, gilt als von Hand geändert, dazu Tag, Wiederholung und Ende; `source_name` kommt erst jetzt dazu, sonst
    hielten die Trigger schon das Anlegen für Handarbeit."""
    conn.execute(text("""
        UPDATE event n SET source_name = o.source_name,
          hand = CASE WHEN o.source_name IS NULL THEN '{}' ELSE ARRAY(
            SELECT DISTINCT h FROM unnest(o.hand || ARRAY['local_start', 'rrule', 'until_local'] || array_remove(ARRAY[
              CASE WHEN n.title IS DISTINCT FROM o.title THEN 'title' END,
              CASE WHEN nullif(n.description, '') IS DISTINCT FROM nullif(o.description, '') THEN 'description' END,
              CASE WHEN nullif(n.location, '') IS DISTINCT FROM nullif(o.location, '')
                     OR n.place_id IS DISTINCT FROM o.place_id THEN 'location' END,
              CASE WHEN n.all_day <> o.all_day THEN 'all_day' END,
              CASE WHEN n.duration_min <> o.duration_min THEN 'duration_min' END,
              CASE WHEN n.visibility <> o.visibility OR ARRAY(SELECT rudel_id FROM event_rudel WHERE event_id = n.id
                     ORDER BY 1) <> ARRAY(SELECT rudel_id FROM event_rudel WHERE event_id = o.id ORDER BY 1)
                   THEN 'rudel_ids' END,
              CASE WHEN ARRAY(SELECT member_id FROM event_responsible WHERE event_id = n.id ORDER BY 1)
                     <> ARRAY(SELECT member_id FROM event_responsible WHERE event_id = o.id ORDER BY 1)
                   THEN 'responsible_ids' END,
              CASE WHEN n.capacity IS DISTINCT FROM o.capacity THEN 'capacity' END,
              CASE WHEN n.min_participants IS DISTINCT FROM o.min_participants THEN 'min_participants' END,
              CASE WHEN n.waitlist <> o.waitlist THEN 'waitlist' END,
              CASE WHEN n.allow_maybe <> o.allow_maybe THEN 'allow_maybe' END,
              CASE WHEN n.rsvp_deadline_min IS DISTINCT FROM o.rsvp_deadline_min THEN 'rsvp_deadline_min' END,
              CASE WHEN (n.rsvp_open_min, n.rsvp_open_days, n.rsvp_open_time)
                     IS DISTINCT FROM (o.rsvp_open_min, o.rsvp_open_days, o.rsvp_open_time) THEN 'rsvp_opens' END,
              CASE WHEN n.allow_decline_after_deadline <> o.allow_decline_after_deadline
                   THEN 'allow_decline_after_deadline' END,
              CASE WHEN n.participants_visibility <> o.participants_visibility THEN 'participants_visibility' END,
              CASE WHEN n.color IS DISTINCT FROM o.color THEN 'color' END,
              CASE WHEN n.allow_guests <> o.allow_guests THEN 'allow_guests' END,
              CASE WHEN n.max_guests <> o.max_guests THEN 'max_guests' END], NULL)) h ORDER BY h) END
        FROM event o WHERE n.id = :n AND o.id = :o"""), {"n": new, "o": old})
    conn.execute(text("""INSERT INTO event_source (event_id, account_id, key, plugin_slug, from_date)
                         SELECT :n, account_id, key, plugin_slug, :at FROM event_source WHERE event_id = :o"""),
                 {"n": new, "o": old, "at": at})


def event_update(conn: Connection, actor: UUID, cmd: EventUpdate) -> dict:
    ev = _event(conn, cmd.event_id, lock=True)
    _check_generation(ev, cmd.generation)
    if not can_edit_event(conn, actor, ev):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    _check_audience_change(conn, actor, ev, cmd.fields)
    if same_rule(cmd.fields.rrule, ev.rrule, ev.local_start):
        cmd = cmd.model_copy(update={"fields": cmd.fields.model_copy(update={"rrule": ev.rrule})})
    today = berlin_today()
    mode, plans = _plans_for_update(conn, ev, cmd, today)
    before_row = conn.execute(text("SELECT title, location, capacity FROM event WHERE id = :e"), {"e": ev.id}).one()
    if mode == "all":
        plan = apply_fields(conn, actor, ev, cmd.fields, before_row, today)
        return {"event_id": str(ev.id), "mode": mode, **plan.summary()}
    (_, _), (new_id, _) = plans
    at = next(e.original_local_date for e in existing(conn, ev.id) if e.id == cmd.occurrence_id)
    old_rule, new_rule = split_rules(rule_of(ev), at, cmd.fields.rule())
    # Neue Serie anlegen, bestehende Termine ab `at` wechseln dorthin (Identität bleibt, F-EVT-05 AK3)
    conn.execute(text("""INSERT INTO event
                             (id, title, local_start, duration_min, visibility, created_by, series_parent_id,
                              rsvp_open_min, rsvp_open_days, rsvp_open_time, meeting)
                         SELECT :id, :t, :s, :d, :v, :by, :parent, rsvp_open_min, rsvp_open_days, rsvp_open_time,
                                meeting
                         FROM event WHERE id = :e"""),
                 {"id": new_id, "t": cmd.fields.title, "s": new_rule.local_start, "d": cmd.fields.duration_min,
                  "v": cmd.fields.visibility, "by": ev.created_by, "parent": ev.series_parent_id or ev.id, "e": ev.id})
    before = set(conn.execute(text("SELECT member_id FROM event_responsible WHERE event_id = :e"),
                              {"e": ev.id}).scalars())
    # Erst die Verknüpfungen: Hat jemand anderes die Serie angelegt, ist der neue Teil unter RLS vorher nicht sichtbar
    responsible = _write_links(conn, new_id, cmd.fields)
    write_fields(conn, new_id, cmd.fields.model_copy(update={"local_start": new_rule.local_start}))
    conn.execute(text("UPDATE occurrence SET event_id = :n WHERE event_id = :e AND original_local_date >= :at"),
                 {"n": new_id, "e": ev.id, "at": at})
    conn.execute(text("UPDATE event SET until_local = :u, generation = generation + 1, updated_at = now() WHERE id = :e"),  # noqa: E501
                 {"u": old_rule.until_local, "e": ev.id})
    conn.execute(text("""UPDATE event n SET removed_dates = o.removed_dates FROM event o
                         WHERE n.id = :n AND o.id = :e AND o.removed_dates <> '{}'"""), {"n": new_id, "e": ev.id})
    _split_source(conn, ev.id, new_id, at)
    p_old = materialize(conn, ev.id, actor, today)
    p_new = materialize(conn, new_id, actor, today)
    emit(conn, "EventSplit", "event", ev.id, actor,
         {"new_event_id": str(new_id), "at": at.isoformat(),
          "changes": _changes(title=(before_row.title, cmd.fields.title),
                              capacity=(before_row.capacity, cmd.fields.capacity))})
    _emit_location_change(conn, actor, new_id, before_row.location, cmd.fields.location)
    emit_responsible(conn, actor, new_id, [m for m in responsible if m not in before])
    if cmd.fields.capacity != before_row.capacity:
        _promote_after_limit(conn, actor, event_id=new_id)
    total = {k: p_old.summary()[k] + p_new.summary()[k] for k in p_old.summary()}
    return {"event_id": str(new_id), "mode": mode, **total}


def event_end_series(conn: Connection, actor: UUID, cmd: EventRef) -> dict:
    """„Serie beenden“ (F-EVT-05 AK6): Ende = heute; künftige Termine entfallen bzw. werden abgesagt."""
    ev = _event(conn, cmd.event_id, lock=True)
    if not can_edit_event(conn, actor, ev):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    today = berlin_today()
    conn.execute(text("UPDATE event SET until_local = :u, generation = generation + 1, updated_at = now() WHERE id = :e"),  # noqa: E501
                 {"u": today, "e": ev.id})
    plan = materialize(conn, ev.id, actor, today + timedelta(days=1))
    emit(conn, "SeriesEnded", "event", ev.id, actor, plan.summary())
    return plan.summary()


def event_delete(conn: Connection, actor: UUID, cmd: EventRef) -> dict:
    ev = _event(conn, cmd.event_id, lock=True)
    if not can_edit_event(conn, actor, ev):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht löschen")
    today = berlin_today()
    if any(e.has_dependencies and e.original_local_date >= today for e in existing(conn, ev.id)):
        raise Problem(409, "has_dependencies",
                      "Es gibt schon Zusagen oder Mitfahrten – stattdessen absagen bzw. Serie beenden")
    conn.execute(text("UPDATE event SET deleted_at = now(), generation = generation + 1 WHERE id = :e"), {"e": ev.id})
    emit(conn, "EventDeleted", "event", ev.id, actor, {})
    return {"event_id": str(ev.id)}


# ---------------------------------------------------------------- Einzelner Termin (F-EVT-04)


OVERRIDES = {"title": "title_override", "location": "location_override", "description": "description_override",
             "capacity": "capacity_override", "allow_guests": "allow_guests_override",
             "max_guests": "max_guests_override", "meeting": "meeting_override"}


def change_occurrence(conn: Connection, actor: UUID | None, ev, occurrence_id: UUID,
                      change: dict[str, Any]) -> list[str]:
    """Abweichungen eines Termins setzen; `time` ist (Beginn, Ende, weicht von der Serie ab). Rechte prüft, wer
    aufruft."""
    if not change:
        return []
    now = text("""SELECT o.start_at, o.end_at, coalesce(o.title_override, e.title) AS title,
                         coalesce(o.location_override, e.location) AS location,
                         coalesce(o.capacity_override, e.capacity) AS capacity
                  FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o""")
    old = conn.execute(now, {"o": occurrence_id}).one()
    sets, params = ["modified = true", "updated_at = now()"], {"o": occurrence_id}
    for f, value in change.items():
        if f == "time":
            sets += ["start_at = :s", "end_at = :e", "start_overridden = :ov",
                     "in_window = (:s >= now() - interval '30 days' AND :s < now() + interval '12 months')"]
            params |= dict(zip(("s", "e", "ov"), value, strict=True))
        else:
            sets.append(f"{OVERRIDES[f]} = CAST(:{f} AS jsonb)" if f == "meeting" else f"{OVERRIDES[f]} = :{f}")
            params[f] = value
    conn.execute(text(f"UPDATE occurrence SET {', '.join(sets)} WHERE id = :o"), params)
    changed = list(change)
    new = conn.execute(now, {"o": occurrence_id}).one()
    diff = _changes(title=(old.title, new.title), location=(old.location, new.location),
                    capacity=(old.capacity, new.capacity),
                    time=([old.start_at.isoformat(), old.end_at.isoformat()],
                          [new.start_at.isoformat(), new.end_at.isoformat()]))
    emit(conn, "OccurrenceChanged", "occurrence", occurrence_id, actor,
         {"fields": changed, "changes": diff, "event_id": str(ev.id)})
    if "capacity" in change:
        _promote_after_limit(conn, actor, occurrence_id=occurrence_id)
    return changed


def set_cancelled(conn: Connection, actor: UUID | None, occurrence_id: UUID, event_id: UUID,
                  reason: str | None) -> None:
    """Termin absagen (mit Grund) oder die Absage zurücknehmen (`None`)"""
    conn.execute(text("""UPDATE occurrence
                         SET cancelled_at = CASE WHEN CAST(:r AS text) IS NULL THEN NULL ELSE now() END,
                           cancel_reason = :r, updated_at = now() WHERE id = :o"""), {"o": occurrence_id, "r": reason})
    payload = {"event_id": str(event_id)}
    if reason is None:
        emit(conn, "OccurrenceUncancelled", "occurrence", occurrence_id, actor, payload)
    else:
        emit(conn, "OccurrenceCancelled", "occurrence", occurrence_id, actor, {"reason": reason, **payload})


def set_responsibles(conn: Connection, actor: UUID | None, event_id: UUID, occurrence_id: UUID,
                     member_ids: list[UUID]) -> None:
    added = _set_links(conn, "occurrence_responsible", "occurrence_id", occurrence_id, "member_id", member_ids)
    _require_listed(conn, added)
    emit(conn, "OccurrenceChanged", "occurrence", occurrence_id, actor,
         {"fields": ["responsibles"], "event_id": str(event_id)})
    emit_responsible(conn, actor, event_id, added, occurrence_id)


def occurrence_update(conn: Connection, actor: UUID, cmd: OccurrenceUpdate) -> dict:
    occ = _occurrence(conn, cmd.occurrence_id, lock=True)
    ev = _event(conn, occ.event_id)
    if not can_edit_occurrence(conn, actor, ev, occ.id):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    change: dict[str, Any] = {f: getattr(cmd, f) for f in OVERRIDES if f in cmd.model_fields_set}
    if "meeting" in change:
        change["meeting"] = "{}" if cmd.meeting is False else meeting.to_db(cmd.meeting)
    if cmd.local_start is not None or cmd.duration_min is not None:
        tz = ZoneInfo(ev.tzid)
        local = (cmd.local_start or occ.start_at.astimezone(tz).replace(tzinfo=None)).replace(second=0, microsecond=0)
        minutes = cmd.duration_min or int((occ.end_at - occ.start_at).total_seconds() // 60)
        start = to_utc(local, tz)
        end = max(to_utc(local + timedelta(minutes=minutes), tz), start + timedelta(minutes=1))
        change["time"] = (start, end, True)
    return {"changed": change_occurrence(conn, actor, ev, occ.id, change)}


def occurrence_cancel(conn: Connection, actor: UUID, cmd: OccurrenceCancel) -> dict:
    occ = _occurrence(conn, cmd.occurrence_id, lock=True)
    if not can_edit_occurrence(conn, actor, _event(conn, occ.event_id), occ.id):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht absagen")
    if occ.cancelled_at is None:
        set_cancelled(conn, actor, occ.id, occ.event_id, cmd.reason)
    return {"cancelled": True}


def occurrence_uncancel(conn: Connection, actor: UUID, cmd: OccurrenceRef) -> dict:
    occ = _occurrence(conn, cmd.occurrence_id, lock=True)
    if not can_edit_occurrence(conn, actor, _event(conn, occ.event_id), occ.id):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht ändern")
    if occ.cancelled_at is not None:
        set_cancelled(conn, actor, occ.id, occ.event_id, None)
    return {"cancelled": False}


def occurrence_delete(conn: Connection, actor: UUID, cmd: OccurrenceRef) -> dict:
    occ = _occurrence(conn, cmd.occurrence_id, lock=True)
    if not can_edit_occurrence(conn, actor, _event(conn, occ.event_id), occ.id):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht löschen")
    if conn.execute(text("SELECT cf_occurrence_has_attendance(:o)"), {"o": occ.id}).scalar():
        raise Problem(409, "has_dependencies", "Anwesenheit ist schon eingetragen – stattdessen absagen")
    if conn.execute(text("SELECT cf_occurrence_has_deps(:o)"), {"o": occ.id}).scalar():
        raise Problem(409, "has_dependencies", "Es gibt schon Zusagen oder Mitfahrten – stattdessen absagen")
    # Vor dem Löschen: Wer nur für diesen Termin verantwortlich ist, sieht das Event danach vielleicht nicht mehr (RLS)
    conn.execute(text("UPDATE event SET removed_dates = removed_dates || CAST(:d AS date) WHERE id = :e"),
                 {"d": occ.original_local_date, "e": occ.event_id})
    conn.execute(text("DELETE FROM occurrence_stats WHERE id = :o"), {"o": occ.id})
    conn.execute(text("DELETE FROM occurrence WHERE id = :o"), {"o": occ.id})
    emit(conn, "OccurrenceDeleted", "occurrence", occ.id, actor, {"event_id": str(occ.event_id)})
    return {"deleted": True}


def occurrence_set_responsibles(conn: Connection, actor: UUID, cmd: OccurrenceSetResponsibles) -> dict:
    occ = _occurrence(conn, cmd.occurrence_id, lock=True)
    if not can_edit_occurrence(conn, actor, _event(conn, occ.event_id), occ.id):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    set_responsibles(conn, actor, occ.event_id, occ.id, cmd.member_ids)
    return {"responsibles": [str(m) for m in cmd.member_ids]}


def event_follow_source(conn: Connection, actor: UUID, cmd: EventRef) -> dict:
    """„Wieder vom Dienst pflegen lassen“: Änderungen von Hand gelten nicht mehr als solche. Einzelne Termine folgen
    gleich wieder der Serie, das Übrige ändert erst der nächste Abgleich; der Dienst erfährt es über `EventUpdated`.
    Abgesagte und gelöschte Termine bleiben es: Dafür gibt es eigene Knöpfe."""
    ev = _event(conn, cmd.event_id, lock=True)
    if not can_edit_event(conn, actor, ev):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    source = conn.execute(text("SELECT source_name, hand FROM event WHERE id = :e"), {"e": ev.id}).one()
    bound = conn.execute(text("SELECT 1 FROM event_source WHERE event_id = :e AND account_id IS NOT NULL"),
                         {"e": ev.id}).first()
    if source.source_name is None or bound is None:
        raise Problem(409, "no_source", "Diesen Termin pflegt kein Dienst")
    conn.execute(text("UPDATE event SET hand = '{}' WHERE id = :e"), {"e": ev.id})
    rows = conn.execute(text("SELECT id, hand FROM occurrence WHERE event_id = :e AND hand <> '{}' AND end_at > now()"),
                        {"e": ev.id}).all()
    for o in rows:
        if ev.rrule is not None:
            sets = [f"{OVERRIDES[f]} = NULL" for f in o.hand if f in OVERRIDES]
            sets += ["start_overridden = false"] * ("time" in o.hand)
            if sets:
                conn.execute(text(f"UPDATE occurrence SET {', '.join(sets)}, updated_at = now() WHERE id = :o"),
                             {"o": o.id})
        if "responsible_ids" in o.hand:
            conn.execute(text("DELETE FROM occurrence_responsible WHERE occurrence_id = :o"), {"o": o.id})
    if ev.rrule is not None:
        materialize(conn, ev.id, actor)
    # zuletzt: Bis hierher haben die Trigger mitgeschrieben
    conn.execute(text("""UPDATE occurrence SET hand = array(SELECT 'cancelled'::text WHERE 'cancelled' = ANY (hand))
                         WHERE id = ANY(:o)"""), {"o": [o.id for o in rows]})
    emit(conn, "EventUpdated", "event", ev.id, actor, {"scope": "source"})
    audit.write(conn, actor, "event.follow_source", "event", ev.id, before={"hand": source.hand},
                note=source.source_name)
    return {"event_id": str(ev.id)}


HANDLERS = {
    "event.follow_source": (EventRef, event_follow_source),
    "event.create": (EventCreate, event_create),
    "event.update": (EventUpdate, event_update),
    "event.end_series": (EventRef, event_end_series),
    "event.delete": (EventRef, event_delete),
    "occurrence.update": (OccurrenceUpdate, occurrence_update),
    "occurrence.cancel": (OccurrenceCancel, occurrence_cancel),
    "occurrence.uncancel": (OccurrenceRef, occurrence_uncancel),
    "occurrence.delete": (OccurrenceRef, occurrence_delete),
    "occurrence.set_responsibles": (OccurrenceSetResponsibles, occurrence_set_responsibles),
}


# ---------------------------------------------------------------- Lesen und Vorschau (REST, ändert nichts)


@router.get("/events/{event_id}")
def get_event(event_id: UUID, p: CurrentPrincipal) -> dict:
    """Vollständige Stammdaten zum Bearbeiten (Rudel, Eingeladene und Verantwortliche werden nicht synchronisiert)."""
    with tx(p.member_id) as conn:  # RLS: nur sichtbare Events
        ev = conn.execute(text("""SELECT id, title, description, location, place_id, meeting, all_day, local_start,
                                         duration_min,
                                         rrule, until_local, visibility, capacity, waitlist, allow_maybe,
                                         rsvp_deadline_min, allow_decline_after_deadline, participants_visibility,
                                         min_participants, color, generation, created_by, series_parent_id,
                                         allow_guests, max_guests, rsvp_open_min, rsvp_open_days, rsvp_open_time
                                  FROM event WHERE id = :e AND deleted_at IS NULL"""), {"e": event_id}).one_or_none()
        if ev is None:
            raise Problem(404, "not_found", "Termin nicht gefunden")
        rel = {k: [str(x) for (x,) in conn.execute(text(q), {"e": event_id}).all()] for k, q in (
            ("rudel_ids", "SELECT rudel_id FROM event_rudel WHERE event_id = :e"),
            ("invitee_ids", "SELECT member_id FROM event_invitee WHERE event_id = :e"),
            ("responsible_ids", "SELECT member_id FROM event_responsible WHERE event_id = :e"))}
        src = conn.execute(text("""SELECT e.source_name AS name, s.account_id IS NOT NULL AS active,
                                            e.hand || ARRAY(SELECT h FROM occurrence o, unnest(o.hand) h
                                                            WHERE o.event_id = e.id AND o.end_at > now()) AS hand
                                     FROM event e LEFT JOIN event_source s ON s.event_id = e.id
                                     WHERE e.id = :e AND e.source_name IS NOT NULL"""), {"e": event_id}).one_or_none()
        can_edit = can_edit_event(conn, p.member_id, ev)
        if not can_edit:  # private Ziele nennt der Server nur, wer dazugehört (0045)
            rel["rudel_ids"] = [str(r) for r in authz.db_visible_rudel(conn, [UUID(r) for r in rel["rudel_ids"]])]
    out = {k: (str(v) if isinstance(v, UUID) else v.isoformat() if hasattr(v, "isoformat") else v)
           for k, v in ev._mapping.items()}
    source = src and {"name": src.name, "active": src.active, "hand": sorted(set(src.hand) - {"cancelled"})}
    return {**out, **rel, "rsvp_opens": rsvp_opens_of(ev), "can_edit": can_edit, "source": source}


class RulePreviewIn(BaseModel):
    local_start: datetime
    duration_min: int = Field(ge=1, le=20_160)
    rrule: str | None = None
    until_local: date | None = None

    @field_validator("local_start")
    @classmethod
    def _range(cls, v: datetime) -> datetime:
        return wall_time(v.replace(tzinfo=None))


@router.post("/events/preview-rule")
def preview_rule(_: CurrentPrincipal, body: RulePreviewIn) -> dict:
    """Die nächsten fünf Termine einer Regel (F-EVT-03 AK4)."""
    try:
        rr = check_rrule(body.rrule)
    except ValueError as e:
        raise Problem(422, "invalid_rule", str(e)) from None
    rule = Rule(body.local_start.replace(tzinfo=None), body.duration_min, rr, TZ, body.until_local)
    start = max(body.local_start.date(), berlin_today())
    occs = rule.expand(start, start + timedelta(days=3 * 366))[:5]
    return {"next": [o.start_at.isoformat() for o in occs]}


class ChangePreviewIn(BaseModel):
    scope: Literal["all", "this_and_following"] = "all"
    occurrence_id: UUID | None = None
    fields: EventFields


@router.post("/events/{event_id}/preview-change")
def preview_change(event_id: UUID, p: CurrentPrincipal, body: ChangePreviewIn) -> dict:
    """event.preview_change (SPEC-v2 § 4.5): Folgen einer Änderung für den Dialog vor dem Speichern."""
    with tx(p.member_id) as conn:
        ev = _event(conn, event_id)
        if not can_edit_event(conn, p.member_id, ev):
            raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
        cmd = EventUpdate(event_id=event_id, generation=ev.generation, scope=body.scope,
                          occurrence_id=body.occurrence_id, fields=body.fields)
        mode, plans = _plans_for_update(conn, ev, cmd, berlin_today())
    summary = {k: sum(pl.summary()[k] for _, pl in plans) for k in Plan().summary()}
    return {"generation": ev.generation, "mode": mode, **summary}


def materialize_all(conn: Connection) -> int:
    """Nächtlich im Worker: Horizont von 18 Monaten nachziehen."""
    n = 0
    for (eid,) in conn.execute(text("SELECT id FROM event WHERE deleted_at IS NULL AND rrule IS NOT NULL")).all():
        n += len(materialize(conn, eid).insert)
    return n

