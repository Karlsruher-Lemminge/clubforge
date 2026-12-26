"""Termine, die ein Dienstkonto oder Plugin anlegt und pflegt (`events:write`, Migration 0074, docs/api/integration.md).

Der Dienst nennt den ganzen Stand unter einem eigenen Schlüssel (`PUT`), der Server gleicht ab. Es ist derselbe
Terminkern wie für Personen (events.py); hier steht nur, was für einen Dienst anders ist:

- **Hand gewinnt, je Feld.** Was eine Person geändert hat (`event.hand`, `occurrence.hand`, von Triggern gemerkt),
  bleibt; die Antwort nennt es in `skipped_fields`. Tag, Wiederholung und Ende gehören zusammen: Ist eins davon von Hand
  geändert, gelten alle drei, sonst entstünde aus zwei halben Regeln eine dritte. Gelöschtes bleibt gelöscht.
- **Gleicher Stand schreibt nichts:** kein Ereignis, keine Mitteilung, kein Eintrag im Audit-Log.
- **Notbremse:** Eine Änderung, die künftige Termine absagt, verschiebt oder löscht, zählt einmal, mit Antworten je
  Termin. Ab `HEAVY_PER_HOUR` in einer Stunde ist das Schreiben gesperrt, bis ein Vereins-Admin es freigibt.
- **`dry_run`** läuft ganz durch und wird dann zurückgerollt, damit die Vorschau nie etwas anderes sagt.

Private Gruppen und Termine gibt es für einen Dienst nicht: Als Ziel antworten sie wie unbekannte, und ein Termin, den
der Verein dorthin verlegt hat, gilt als vom Verein übernommen (`removed_by_club`)."""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import Path, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator
from sqlalchemy import Connection, text

from . import audit, club_config, events
from .db import engine
from .errors import Problem, say, say_group
from .ids import uuid7
from .integrations import CurrentIntegration, Integration, api, itx
from .outbox import Via, emit, via
from .plugins import registry
from .recurrence import to_utc
from .series import SERIES_CHANGED, Plan

MAX_UPCOMING = 500
WRITES_PER_MINUTE = 60
NEW_PER_DAY = 200
HEAVY_PER_HOUR = 30
RELEASE = timedelta(hours=1)  # so lange gilt eine Freigabe
BUNDLE, BUNDLE_MAX = timedelta(minutes=10), timedelta(minutes=30)
SERIES = ("local_start", "rrule", "until_local")
# Einzeltermin ohne Serie: Was am Termin von Hand geändert ist, gilt für das Event
OF_DATE = {"title": ("title",), "location": ("location",), "description": ("description",), "capacity": ("capacity",),
           "time": ("local_start", "duration_min"), "responsible_ids": ("responsible_ids",)}
TZ = ZoneInfo(events.TZ)

Key = Annotated[str, Path(min_length=1, max_length=100, pattern=r"^[^\x00-\x1f\x7f]+$",
                          description="Eigener Schlüssel, eindeutig je Dienstkonto, ohne Personendaten")]
DryRun = Annotated[bool, Query(description="Nichts schreiben, nur die Antwort")]


class ServiceEvent(events.SharedFields):
    """Ganzer Stand eines Termins oder einer Serie. Was fehlt, bekommt seinen Standard."""

    model_config = ConfigDict(extra="forbid")
    visibility: Literal["club", "rudel"]
    responsible_ids: list[UUID] = Field(default_factory=list, max_length=20,
                                        description="Dienstkonto: Mitglieds-IDs (members:read), Plugin: Kennungen")
    quiet: bool = Field(default=False, description="Nur beim Anlegen: keine Mitteilungen, für den ersten Import")

    @model_validator(mode="after")
    def _ends(self) -> "ServiceEvent":
        if self.rrule and self.until_local is None and "COUNT=" not in self.rrule:
            raise ValueError("Eine Serie braucht ein Ende: until_local oder COUNT")
        if self.visibility == "club" and self.rudel_ids:
            raise ValueError("rudel_ids nur mit visibility rudel")
        return self


class ServiceDate(BaseModel):
    """Ganzer Stand eines Termins der Serie. Was fehlt, folgt der Serie."""

    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=120)
    location: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=10_000)
    capacity: int | None = Field(default=None, ge=1, le=10_000)
    local_start: datetime | None = None
    duration_min: int | None = Field(default=None, ge=1, le=20_160)
    responsible_ids: list[UUID] = Field(default_factory=list, max_length=20)
    cancelled: bool = False
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] | None = None

    @field_validator("local_start")
    @classmethod
    def _naive(cls, v: datetime | None) -> datetime | None:
        return None if v is None else events.wall_time(v)

    @model_validator(mode="after")
    def _reason(self) -> "ServiceDate":
        if self.cancelled != (self.reason is not None):
            raise ValueError("reason genau dann, wenn cancelled")
        return self


class EventResult(BaseModel):
    event_id: UUID
    result: Literal["created", "updated", "unchanged", "cancelled", "deleted"]
    skipped_fields: list[str] = Field(description="Von Hand geändert, deshalb nicht übernommen")
    unknown_people: list[UUID] = Field(description="Aus `responsible_ids`, aber nicht eingetragen")
    occurrences: int = Field(description="Künftige, nicht abgesagte Termine")
    changes: dict[str, int] = Field(description="Künftige Termine: new, moved, removed, cancelled, restored")
    heavy: int = Field(description="Zählt so viel für die Notbremse")


class DateResult(BaseModel):
    event_id: UUID
    occurrence_id: UUID
    result: Literal["updated", "unchanged"]
    skipped_fields: list[str]
    unknown_people: list[UUID]


class OwnDate(BaseModel):
    date: date
    occurrence_id: UUID
    hand: list[str]


class OwnEvent(BaseModel):
    key: str
    event_id: UUID
    from_date: date | None = Field(description="Teil einer geteilten Serie ab diesem Tag")
    title: str
    state: Literal["active", "withdrawn", "removed_by_club"]
    hand: list[str] = Field(description="Von Hand geänderte Felder")
    dates: list[OwnDate] = Field(description="Einzelne Termine mit von Hand geänderten Feldern")
    removed_dates: list[date] = Field(description="Einzeln gelöscht")


class OwnEvents(BaseModel):
    events: list[OwnEvent]
    next_cursor: UUID | None


class BulkChange(Problem):
    def __init__(self) -> None:
        super().__init__(429, "bulk_change", "Zu viele Absagen, Verschiebungen oder Löschungen in einer Stunde. "
                                             "Weiter geht es erst, wenn ein Vereins-Admin das freigibt")


class EventLimit(Problem):
    def __init__(self, detail: str, retry_after: int) -> None:
        super().__init__(429, "event_limit", detail)
        self.retry_after = retry_after


async def _limited(_, exc: Exception) -> JSONResponse:
    assert isinstance(exc, (EventLimit, BulkChange))
    headers = {"Retry-After": str(exc.retry_after)} if isinstance(exc, EventLimit) else {}
    return JSONResponse(exc.body(), status_code=429, media_type="application/problem+json", headers=headers)


api.add_exception_handler(EventLimit, _limited)
api.add_exception_handler(BulkChange, _limited)


class _Rollback(Exception):
    pass


@dataclass
class Run:
    """Ein Aufruf: Transaktion, Handelnder und was er bewirkt hat"""

    conn: Connection
    i: Integration
    plugin: registry.Plugin | None
    today: date
    skipped: set[str] = field(default_factory=set)
    unknown: list[UUID] = field(default_factory=list)
    changes: dict[str, int] = field(default_factory=lambda: dict.fromkeys(
        ("new", "moved", "removed", "cancelled", "restored"), 0))
    heavy: int = 0
    created: bool = False
    changed: bool = False

    def count(self, plan: Plan, had: dict[UUID, events.Existing]) -> None:
        self.changes["new"] += len(plan.insert)
        self.changes["moved"] += len(plan.retime)
        self.changes["removed"] += len(plan.delete)
        self.changes["cancelled"] += len(plan.cancel)
        self.changes["restored"] += len(plan.revive)
        self.weigh([had[o] for o in [*(o for o, _ in plan.retime), *plan.delete, *plan.cancel]])

    def weigh(self, hit: list) -> None:
        now = datetime.now(UTC)
        ahead = [e for e in hit if e.end_at > now]
        if ahead:
            self.heavy += max(1, sum(e.has_dependencies for e in ahead))


@contextmanager
def _run(i: Integration, key: str, dry_run: bool) -> Iterator[Run]:
    """Rahmen jedes Schreibens: Recht, Sperre je Konto, Mengen, Notbremse, Herkunft der Ereignisse."""
    i.need("events:write")
    tripped = False
    try:
        with itx(i) as conn:
            # je Konto, nicht je Schlüssel: Die Mengen zählen über alle
            conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('service_events'), hashtext(:a))"),
                         {"a": str(i.account_id)})
            plugin = registry.by_account(conn, i.account_id)
            state = conn.execute(text("SELECT * FROM cf_service_event_state()")).one()
            if state.blocked:
                raise BulkChange()
            run = Run(conn, i, plugin, events.berlin_today())
            token = via.set(Via("service", i.account_id, _name(run), "events:write", "event", i.account_id))
            try:
                yield run
            finally:
                via.reset(token)
            if run.changed:
                _limits(run, state)
                if not state.released and state.heavy + run.heavy >= HEAVY_PER_HOUR and run.heavy:
                    tripped = True
                    raise BulkChange()
                conn.execute(text("INSERT INTO event_source_write (account_id, created, heavy) VALUES (:a, :c, :h)"),
                             {"a": i.account_id, "c": run.created, "h": run.heavy})
            if dry_run:
                raise _Rollback()
    except _Rollback:
        pass
    except BulkChange:
        if tripped and not dry_run:  # in eigener Transaktion: Die des Aufrufs ist zurückgerollt
            _block(i, key)
        raise


def _name(run: Run) -> str:
    return run.plugin.name.de if run.plugin else run.i.name


def _limits(run: Run, state) -> None:
    if state.minute >= WRITES_PER_MINUTE:
        raise EventLimit(say("detail.event_limit_minute", "Höchstens {max} Änderungen an Terminen je Minute",
                             max=WRITES_PER_MINUTE), 60)
    if run.created and state.created >= NEW_PER_DAY:
        raise EventLimit(say("detail.event_limit_day", "Höchstens {max} neue Termine am Tag", max=NEW_PER_DAY), 3600)
    if run.created and state.upcoming >= MAX_UPCOMING:
        raise EventLimit(say("detail.event_limit_upcoming", "Höchstens {max} künftige Termine je Dienstkonto",
                             max=MAX_UPCOMING), 86_400)


def _block(i: Integration, key: str) -> None:
    with itx(i) as conn:
        if conn.execute(text("SELECT cf_service_events_block()")).scalar_one():
            plugin = registry.by_account(conn, i.account_id)
            emit(conn, "ServiceEventsBlocked", "service_account", i.account_id, None,
                 {"name": plugin.name.model_dump(exclude_none=True) if plugin else {"de": i.name},
                  "plugin": plugin is not None})
            audit.write(conn, None, "integration.events.block", "service_account", i.account_id, after={"key": key},
                        note=i.label)


# ---------------------------------------------------------------- Stand lesen


def _parts(run: Run, key: str) -> list[Any]:
    """Alle Events zu diesem Schlüssel, auch gelöschte, der älteste Teil einer geteilten Serie zuerst"""
    return list(run.conn.execute(text("""
        SELECT e.*, s.from_date, s.withdrawn_at,
               e.deleted_at IS NULL AND cf_integration_owner_ok('event', e.id)
                 AND (CAST(:p AS uuid) IS NULL OR cf_plugin_service_owner(:p, 'event', e.id)) AS live
        FROM event_source s JOIN event e ON e.id = s.event_id
        WHERE s.account_id = :a AND s.key = :k ORDER BY s.from_date NULLS FIRST, e.id FOR UPDATE OF e"""),
        {"a": run.i.account_id, "k": key, "p": run.plugin and run.plugin.id}).all())


def _live(parts: list[Any]) -> list[Any]:
    """Teile, die der Dienst noch pflegt. Wirft, wenn der Verein den Termin gelöscht oder übernommen hat; leer heißt:
    Es gibt keinen oder der Dienst hat ihn selbst zurückgezogen."""
    live = [p for p in parts if p.live]
    if not live and any(p.deleted_at is None or p.withdrawn_at is None for p in parts):
        raise Problem(409, "removed_by_club", "Der Verein hat diesen Termin gelöscht oder übernommen")
    return live


def _links(conn: Connection, event_id: UUID, table: str, col: str) -> list[UUID]:
    return list(conn.execute(text(f"SELECT {col} FROM {table} WHERE event_id = :e ORDER BY {col}"),
                             {"e": event_id}).scalars())


def _fields_of(conn: Connection, ev) -> events.EventFields:
    """Gespeicherter Stand, ungeprüft: Er kann älter sein als heutige Grenzen."""
    raw = {k: getattr(ev, k) for k in events.EventFields.model_fields if hasattr(ev, k)}
    rule = events.rsvp_opens_of(ev)
    if ev.rrule is None and (o := conn.execute(text("SELECT * FROM occurrence WHERE event_id = :e"),
                                               {"e": ev.id}).first()) is not None:
        # Ohne Serie ändert die App am Einzeltermin: Verglichen wird, was man dort sieht
        raw |= {k: v for k in ("title", "location", "description", "capacity")
                if (v := getattr(o, f"{k}_override")) is not None}
        if o.start_overridden:
            raw |= {"local_start": o.start_at.astimezone(TZ).replace(tzinfo=None),
                    "duration_min": int((o.end_at - o.start_at).total_seconds() // 60)}
    return events.EventFields.model_construct(
        set(events.EventFields.model_fields),
        **{**raw, "rsvp_opens": rule and events.RsvpOpens(**rule),
           "rudel_ids": _links(conn, ev.id, "event_rudel", "rudel_id"),
           "invitee_ids": _links(conn, ev.id, "event_invitee", "member_id"),
           "responsible_ids": _links(conn, ev.id, "event_responsible", "member_id")})


def _hand(conn: Connection, ev) -> tuple[set[str], bool]:
    """Von Hand geänderte Felder des Events; dazu, ob ein Termin ohne Serie von Hand abgesagt ist"""
    hand, cancelled = set(ev.hand), False
    if ev.rrule is None:
        for (at_date,) in conn.execute(text("SELECT hand FROM occurrence WHERE event_id = :e"), {"e": ev.id}):
            cancelled |= "cancelled" in at_date
            hand |= {f for h in at_date for f in OF_DATE.get(h, ())}
    if hand & set(SERIES):
        hand |= set(SERIES)
    return hand, cancelled


def _same(name: str, a, b) -> bool:
    if name in ("rudel_ids", "responsible_ids"):
        return set(a) == set(b)
    if name in ("description", "location"):
        return (a or None) == (b or None)
    return a == b


# ---------------------------------------------------------------- Eingaben prüfen


def _check_targets(run: Run, body: ServiceEvent) -> None:
    if body.visibility == "club":
        run.i.need("events:write:club")
        if run.i.rudel_id is not None:
            raise Problem(403, "forbidden", say_group(
                "detail.service_events_group_only", "Dieses Dienstkonto ist auf {a.acc} beschränkt"))
        return
    ids = set(body.rudel_ids)
    ok = set(run.conn.execute(text("""
        SELECT g FROM cf_service_live_groups(:i) g WHERE cf_integration_owner_ok('rudel', g)
          AND (CAST(:p AS uuid) IS NULL OR cf_plugin_service_owner(:p, 'rudel', g))"""),
        {"i": list(ids), "p": run.plugin and run.plugin.id}).scalars())
    if ids - ok:
        raise Problem(422, "invalid_rudel", say_group(
            "detail.integration_group_unknown", "{one} unbekannt oder für dieses Dienstkonto nicht erlaubt"))


def _people(run: Run, ids: list[UUID], rudel_ids: list[UUID] | None) -> list[UUID]:
    """Verantwortliche als Mitglieder. Wer nicht (mehr) geht, fehlt in der Antwort unter `unknown_people`, ohne Grund:
    Ein Fehler hielte sonst den ganzen Termin auf, sobald jemand austritt oder die Zustimmung entzieht."""
    if not ids:
        return []
    known: dict[UUID, UUID] = {}
    if run.plugin is None:
        run.i.need("members:read")
        known = {i: i for i in ids}
    else:
        for i in dict.fromkeys(ids):
            if (m := registry.known_member(run.conn, run.plugin.id, i)) is not None:
                known[i] = m
    ok = set(run.conn.execute(text("SELECT cf_service_responsible(:i, :r)"),
                              {"i": list(known.values()), "r": rudel_ids}).scalars())
    run.unknown = [i for i in dict.fromkeys(ids) if known.get(i) not in ok]
    return [known[i] for i in dict.fromkeys(ids) if known.get(i) in ok]


def _wanted(run: Run, body: ServiceEvent) -> events.EventFields:
    raw = {k: getattr(body, k) for k in events.SharedFields.model_fields}
    if body.rsvp_deadline_min is None:
        raw["rsvp_deadline_min"] = club_config.rsvp_deadline_min(club_config.load(run.conn))
    if body.rsvp_opens is not None and body.rsvp_opens.lead_min(body.local_start) <= raw["rsvp_deadline_min"]:
        raise Problem(422, "invalid_input", "Der Zusagebeginn muss vor dem Anmeldeschluss liegen")
    return events.EventFields.model_construct(
        set(events.EventFields.model_fields), **{**raw, "place_id": None, "invitee_ids": [], "responsible_ids": []})


# ---------------------------------------------------------------- Anlegen, ändern, zurückziehen


def _merge(run: Run, body: ServiceEvent, want: events.EventFields, people: list[UUID] | None, cur: events.EventFields,
           hand: set[str], *, first: bool) -> tuple[events.EventFields, list[str]]:
    """Stand nach diesem Aufruf und die Felder, die sich ändern. `first`: Der Dienst nennt nur diesen Teil einer
    geteilten Serie, für die übrigen gelten seine Angaben zur Serie nicht (dort steht sie auf „von Hand“)."""
    out, changed = {}, []
    given = body.model_fields_set
    for name in events.SharedFields.model_fields:
        if name == "visibility":
            continue
        old, new = getattr(cur, name), getattr(want, name) if name != "responsible_ids" else people
        same = _same(name, old, new) and (name != "rudel_ids" or cur.visibility == want.visibility)
        if same or name in hand:
            if not same and name in given and (first or name not in SERIES):
                run.skipped.add(name)
            continue
        out[name] = new
        changed.append(name)
    if "rudel_ids" in out:
        out["visibility"] = want.visibility
    if "location" in out:
        out["place_id"] = None
    merged = cur.model_copy(update=out)
    if merged.rsvp_opens is not None and \
            merged.rsvp_opens.lead_min(merged.local_start) <= (merged.rsvp_deadline_min or 0):
        # nur durch die Mischung mit Feldern von Hand möglich: lieber sofort offen als ein abgelehnter Abgleich
        run.skipped.add("rsvp_opens")
        merged = merged.model_copy(update={"rsvp_opens": None})
        changed = [c for c in changed if c != "rsvp_opens"] + (["rsvp_opens"] if cur.rsvp_opens else [])
    return merged, changed


def _create(run: Run, key: str, body: ServiceEvent, want: events.EventFields) -> UUID:
    conn, eid = run.conn, uuid7()
    if body.rrule is None and to_utc(body.local_start, TZ) <= datetime.now(UTC):
        raise Problem(422, "event_past", "Der Termin liegt in der Vergangenheit")
    want = want.model_copy(update={"responsible_ids": _people(
        run, body.responsible_ids, body.rudel_ids if body.visibility == "rudel" else None)})
    # Reihenfolge: Erst die Bindung macht das Event für den Dienst sichtbar (Policy), davor geht nur INSERT
    conn.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, source_name)
                         VALUES (:id, :t, :s, :d, :v, NULL, :n)"""),
                 {"id": eid, "t": want.title, "s": want.local_start, "d": want.duration_min, "v": want.visibility,
                  "n": _name(run)})
    conn.execute(text("""INSERT INTO event_source (event_id, account_id, key, plugin_slug) VALUES (:e, :a, :k, :s)"""),
                 {"e": eid, "a": run.i.account_id, "k": key, "s": run.plugin and run.plugin.slug})
    responsible = events.write_fields(conn, eid, want)
    plan = events.materialize(conn, eid, None, run.today)
    now = datetime.now(UTC)
    if not any(o.end_at > now for o in plan.insert):
        raise Problem(422, "no_occurrences", "Die Regel erzeugt keinen Termin")
    run.count(plan, {})
    run.created = run.changed = True
    emit(conn, "EventCreated", "event", eid, None, {"occurrences": len(plan.insert), "quiet": body.quiet})
    if not body.quiet:
        events.emit_responsible(conn, None, eid, responsible)
    return eid


def _update(run: Run, ev, body: ServiceEvent, want: events.EventFields, *, first: bool) -> list[str]:
    conn = run.conn
    cur = _fields_of(conn, ev)
    hand, hand_cancelled = _hand(conn, ev)
    rudel = cur.rudel_ids if "rudel_ids" in hand else want.rudel_ids
    club = (cur if "rudel_ids" in hand else want).visibility == "club"
    people = _people(run, body.responsible_ids, None if club else rudel)
    merged, changed = _merge(run, body, want, people, cur, hand, first=first)
    now = datetime.now(UTC)
    had = events.existing(conn, ev.id)
    revive = [e for e in had if ev.rrule is None and ev.withdrawn_at and e.cancelled and not hand_cancelled]
    if not changed and not (ev.withdrawn_at and revive):
        return []
    if ev.rrule is None and not any(e.end_at > now for e in had):
        if ev.removed_dates and not had:
            raise Problem(409, "removed_by_club", "Der Verein hat diesen Termin gelöscht oder übernommen")
        raise Problem(409, "event_past", "Der Termin ist schon vorbei und lässt sich nicht mehr ändern")
    if merged.rrule is None and "local_start" in changed and to_utc(merged.local_start, TZ) <= now:
        raise Problem(422, "event_past", "Der Termin liegt in der Vergangenheit")
    if ev.rrule is None:  # `merged` enthält schon, was am Einzeltermin steht; dort überdeckte es das Neue
        # Auch der Tag folgt dem Einzeltermin, sonst meldete der Abgleich eine Verlegung, die keine ist
        conn.execute(text("""UPDATE occurrence SET title_override = NULL, location_override = NULL,
                               description_override = NULL, capacity_override = NULL, start_overridden = false,
                               original_local_date = CASE WHEN start_overridden
                                 THEN (start_at AT TIME ZONE :tz)::date ELSE original_local_date END
                             WHERE event_id = :e"""), {"e": ev.id, "tz": TZ.key})
    plan = events.apply_fields(conn, None, ev, merged, cur, run.today)
    run.count(plan, {e.id: e for e in had})
    for e in revive:
        events.set_cancelled(conn, None, e.id, ev.id, None)
        run.changes["restored"] += 1
    conn.execute(text("UPDATE event_source SET withdrawn_at = NULL WHERE event_id = :e"), {"e": ev.id})
    run.changed = True
    return changed or ["cancelled"]


def _upcoming(conn: Connection, ids: list[UUID]) -> int:
    return conn.execute(text("""SELECT count(*) FROM occurrence WHERE event_id = ANY(:e) AND end_at > now()
                                AND cancelled_at IS NULL"""), {"e": ids}).scalar_one()


def _result(run: Run, event_id: UUID, ids: list[UUID], result: str) -> EventResult:
    return EventResult(event_id=event_id, result=result, skipped_fields=sorted(run.skipped),  # type: ignore[arg-type]
                       unknown_people=run.unknown, occurrences=_upcoming(run.conn, ids), changes=run.changes,
                       heavy=run.heavy)


def _audit(run: Run, what: str, event_id: UUID, key: str, after: dict, before: dict | None = None) -> None:
    audit.write(run.conn, None, f"integration.event.{what}", "event", event_id, before=before,
                after={"account_id": run.i.account_id, "key": key, **after}, note=run.i.label)


LIMITED: dict[int | str, dict[str, Any]] = {
    409: {"description": "Vom Verein gelöscht oder übernommen (removed_by_club), vorbei (event_past)"},
    429: {"description": "Mengen erschöpft (event_limit, mit Retry-After) oder Notbremse (bulk_change)"}}


@api.get("/events/own", summary="Eigene Termine mit Schlüssel und Änderungen von Hand (events:write)")
def own_events(i: CurrentIntegration, cursor: UUID | None = None,
               limit: Annotated[int, Query(ge=1, le=500)] = 100) -> OwnEvents:
    """Nach ID geordnet. `next_cursor` steht da, wenn Einträge fehlen."""
    i.need("events:write")
    with itx(i) as conn:
        plugin = registry.by_account(conn, i.account_id)
        rows = conn.execute(text("""
            SELECT s.key, s.event_id, s.from_date, e.title, e.hand, e.removed_dates, e.deleted_at, s.withdrawn_at,
                   cf_integration_owner_ok('event', e.id)
                     AND (CAST(:p AS uuid) IS NULL OR cf_plugin_service_owner(:p, 'event', e.id)) AS live
            FROM event_source s JOIN event e ON e.id = s.event_id
            WHERE s.account_id = :a AND (CAST(:c AS uuid) IS NULL OR s.event_id > :c)
            ORDER BY s.event_id LIMIT :n"""),
            {"a": i.account_id, "c": cursor, "n": limit + 1, "p": plugin and plugin.id}).all()
        page = rows[:limit]
        dates: dict[UUID, list[OwnDate]] = {}
        for o in conn.execute(text("""SELECT id, event_id, original_local_date AS day, hand FROM occurrence
                                      WHERE event_id = ANY(:e) AND hand <> '{}' ORDER BY start_at"""),
                              {"e": [r.event_id for r in page if r.live]}):
            dates.setdefault(o.event_id, []).append(OwnDate(date=o.day, occurrence_id=o.id, hand=sorted(o.hand)))
    return OwnEvents(
        events=[OwnEvent(key=r.key, event_id=r.event_id, from_date=r.from_date,
                         # Was der Verein in einen privaten Bereich verlegt hat, liest der Dienst nicht mehr. Von einem
                         # gelöschten kennt er den Titel nur, wenn es noch sein eigener ist
                         title=r.title if r.live or (r.deleted_at and "title" not in r.hand) else "",
                         state="withdrawn" if r.withdrawn_at else "active" if r.live else "removed_by_club",
                         hand=sorted(r.hand), dates=dates.get(r.event_id, []), removed_dates=sorted(r.removed_dates))
                for r in page],
        next_cursor=page[-1].event_id if len(rows) > limit else None)


@api.put("/events/{key}", summary="Eigenen Termin oder eigene Serie anlegen oder auf diesen Stand bringen "
                                  "(events:write)", responses=LIMITED)
def put_event(key: Key, body: ServiceEvent, i: CurrentIntegration, dry_run: DryRun = False) -> EventResult:
    """Gleicher Stand ergibt `unchanged` und löst nichts aus. Von Hand geänderte Felder bleiben (`skipped_fields`)."""
    with _run(i, key, dry_run) as run:
        want = _wanted(run, body)
        parts = _live(_parts(run, key))
        if not parts or not all("rudel_ids" in p.hand for p in parts):
            _check_targets(run, body)
        if not parts:
            eid = _create(run, key, body, want)
            _audit(run, "create", eid, key, {"title": body.title, "occurrences": run.changes["new"]})
            return _done(run, eid, [eid], "created")
        for n, ev in enumerate(parts):
            if changed := _update(run, ev, body, want, first=n == 0):
                _audit(run, "update", ev.id, key, {"fields": changed, **run.changes},
                       before={"title": ev.title, "local_start": ev.local_start.isoformat()})
        return _done(run, parts[0].id, [p.id for p in parts], "updated" if run.changed else "unchanged")


def _done(run: Run, event_id: UUID, ids: list[UUID], result: str) -> EventResult:
    return _result(run, event_id, ids, result)


def withdraw(run: Run, ev) -> str | None:
    """Einen Termin zurückziehen: ohne Antworten löschen, sonst künftige absagen. Vergangenes bleibt."""
    conn, now = run.conn, datetime.now(UTC)
    had = events.existing(conn, ev.id)
    ahead = [e for e in had if e.end_at > now and not e.cancelled]
    begun = [e for e in had if e.start_at <= now]
    if not begun and not any(e.has_dependencies for e in had):
        run.weigh(had)
        run.changes["removed"] += len(had)
        conn.execute(text("UPDATE event SET deleted_at = now(), generation = generation + 1 WHERE id = :e"),
                     {"e": ev.id})
        emit(conn, "EventDeleted", "event", ev.id, None, {})
        result = "deleted"
    elif not ahead:
        return None
    elif ev.rrule is None:
        run.weigh(ahead)
        run.changes["cancelled"] += len(ahead)
        for e in ahead:
            events.set_cancelled(conn, None, e.id, ev.id, f"Abgesagt über {_name(run)}"[:200])
        result = "cancelled"
    else:
        # Das Ende der Serie hält auch den nächtlichen Lauf davon ab, neue Termine anzulegen. Hat der heutige schon
        # begonnen, bleibt er
        today = any(e.original_local_date == run.today for e in begun)
        until = run.today if today else run.today - timedelta(days=1)
        conn.execute(text("""UPDATE event SET until_local = :u, generation = generation + 1, updated_at = now()
                             WHERE id = :e"""), {"u": until, "e": ev.id})
        plan = events.materialize(conn, ev.id, None, until + timedelta(days=1))
        run.count(plan, {e.id: e for e in had})
        emit(conn, "SeriesEnded", "event", ev.id, None, plan.summary())
        result = "cancelled"
    conn.execute(text("UPDATE event_source SET withdrawn_at = now() WHERE event_id = :e"), {"e": ev.id})
    run.changed = True
    return result


@api.delete("/events/{key}", summary="Eigenen Termin zurückziehen (events:write)", responses=LIMITED)
def delete_event(key: Key, i: CurrentIntegration, dry_run: DryRun = False) -> EventResult:
    """Ohne Antworten wird er gelöscht, sonst werden die künftigen Termine abgesagt; Vergangenes bleibt. Ein späteres
    `PUT` mit demselben Schlüssel nimmt die Absage zurück oder legt neu an."""
    with _run(i, key, dry_run) as run:
        parts = _parts(run, key)
        if not parts:
            raise Problem(404, "not_found", "Termin nicht gefunden")
        live = [p for p in _live(parts) if p.withdrawn_at is None]
        done = {}
        for ev in live:
            if (what := withdraw(run, ev)) is not None:
                done[ev.id] = what
                _audit(run, "withdraw", ev.id, key, {"result": what, **run.changes}, before={"title": ev.title})
        result = "unchanged" if not done else "cancelled" if "cancelled" in done.values() else "deleted"
        return _result(run, (live or parts)[0].id, [p.id for p in live], result)


# ---------------------------------------------------------------- Einzelne Termine einer Serie


@api.put("/events/{key}/dates/{day}", summary="Einen Termin der eigenen Serie ändern oder absagen (events:write)",
         responses=LIMITED)
def put_date(key: Key, day: date, body: ServiceDate, i: CurrentIntegration, dry_run: DryRun = False) -> DateResult:
    """`day` ist der Tag aus der Regel, auch wenn der Termin verschoben wurde. Was fehlt, folgt wieder der Serie. Ein
    Termin ohne Serie nimmt hier nur Absage und Verantwortliche an."""
    with _run(i, key, dry_run) as run:
        parts = _live(_parts(run, key))
        conn = run.conn
        occ = conn.execute(text("""
            SELECT o.*, cf_occurrence_has_deps(o.id) AS has_dependencies FROM occurrence o
            WHERE o.event_id = ANY(:e) AND o.original_local_date = :d FOR UPDATE OF o"""),
            {"e": [p.id for p in parts], "d": day}).first()
        if occ is None:
            if any(day in p.removed_dates for p in parts):
                raise Problem(409, "removed_by_club", "Der Verein hat diesen Termin gelöscht oder übernommen")
            raise Problem(404, "not_found", "Termin nicht gefunden")
        ev = next(p for p in parts if p.id == occ.event_id)
        single = {"title", "location", "description", "capacity", "local_start", "duration_min"}
        if ev.rrule is None and body.model_fields_set & single:
            raise Problem(422, "single_event", "Der Termin gehört zu keiner Serie, bitte den Termin selbst ändern")
        fields = _change_date(run, ev, occ, body)
        if fields:
            _audit(run, "date", ev.id, key, {"date": day.isoformat(), "fields": fields})
        return DateResult(event_id=ev.id, occurrence_id=occ.id, result="updated" if run.changed else "unchanged",
                          skipped_fields=sorted(run.skipped), unknown_people=run.unknown)


def _change_date(run: Run, ev, occ, body: ServiceDate) -> list[str]:
    conn, hand = run.conn, set(occ.hand)

    def takes(name: str, given: bool) -> bool:
        """Von Hand geändert: bleibt, und die Antwort sagt es, wenn der Dienst etwas anderes will"""
        if name in hand and given:
            run.skipped.add(name)
        return name not in hand

    cmd: dict[str, Any] = {}
    if ev.rrule is not None:
        for name in ("title", "location", "description", "capacity"):
            new = getattr(body, name)
            if not _same(name, getattr(occ, f"{name}_override"), new) and takes(name, new is not None):
                cmd[name] = new
        rule = next(iter(events.rule_of(ev).expand(occ.original_local_date, occ.original_local_date)), None)
        start, end = (rule.start_at, rule.end_at) if rule else (occ.start_at, occ.end_at)
        moved = body.local_start is not None or body.duration_min is not None
        if moved:
            local = body.local_start or start.astimezone(TZ).replace(tzinfo=None)
            minutes = body.duration_min or int((end - start).total_seconds() // 60)
            start = to_utc(local, TZ)
            end = max(to_utc(local + timedelta(minutes=minutes), TZ), start + timedelta(minutes=1))
        if (occ.start_at, occ.end_at) != (start, end) and takes("time", moved):
            cmd["time"] = (start, end, moved)
    rudel = _links(conn, ev.id, "event_rudel", "rudel_id") if ev.visibility == "rudel" else None
    people = _people(run, body.responsible_ids, rudel)
    have = set(conn.execute(text("SELECT member_id FROM occurrence_responsible WHERE occurrence_id = :o"),
                            {"o": occ.id}).scalars())
    set_people = set(people) != have and takes("responsible_ids", bool(body.responsible_ids))
    # „Serie geändert“ ist keine Absage des Dienstes, sondern folgt der Regel
    by_series = occ.cancelled_at is not None and occ.cancel_reason == SERIES_CHANGED
    want_reason = body.reason if body.cancelled else None
    set_cancel = not by_series and (occ.cancelled_at is not None, occ.cancel_reason) != (body.cancelled, want_reason) \
        and takes("cancelled", True)
    changed = [*cmd, *(["responsible_ids"] if set_people else []), *(["cancelled"] if set_cancel else [])]
    if not changed:
        return []
    now = datetime.now(UTC)
    if occ.end_at <= now:
        raise Problem(409, "event_past", "Der Termin ist schon vorbei und lässt sich nicht mehr ändern")
    if "time" in cmd and cmd["time"][0] <= now:
        raise Problem(422, "event_past", "Der Termin liegt in der Vergangenheit")
    if cmd:
        events.change_occurrence(conn, None, ev, occ.id, cmd)
    if set_people:
        events.set_responsibles(conn, None, ev.id, occ.id, people)
    if set_cancel and body.cancelled and occ.cancelled_at is not None:  # nur ein anderer Grund
        conn.execute(text("UPDATE occurrence SET cancel_reason = :r, updated_at = now() WHERE id = :o"),
                     {"r": want_reason, "o": occ.id})
    elif set_cancel:
        events.set_cancelled(conn, None, occ.id, ev.id, want_reason)
    if "time" in cmd or (set_cancel and body.cancelled and occ.cancelled_at is None):
        run.heavy += 1
    run.changed = True
    return changed


# ---------------------------------------------------------------- Verwaltung


def release(conn: Connection, account_id: UUID) -> bool:
    """Notbremse lösen (Vereins-Admin): Bis zum Ende der Freigabe zählt sie nicht."""
    return bool(conn.execute(text("""UPDATE service_account SET events_blocked_at = NULL, events_released_until = :u
                                     WHERE id = :a AND events_blocked_at IS NOT NULL"""),
                             {"a": account_id, "u": datetime.now(UTC) + RELEASE}).rowcount)


def let_go(conn: Connection, account_id: UUID, *, cancel: bool) -> int:
    """Konto oder Plugin wird entfernt: Termine behalten oder künftige zurückziehen, dann die Bindung lösen. Handelt
    ein Vereins-Admin; der Kontext des Kontos kommt dazu, weil Admins Termine fremder Gruppen sonst nicht sehen. Was der
    Verein in einen privaten Bereich verlegt hat, gehört ihm und bleibt."""
    n = 0
    if cancel:
        a = conn.execute(text("SELECT id, name, scopes, rudel_id FROM service_account WHERE id = :a"),
                         {"a": account_id}).one()
        conn.execute(text("SELECT set_config('app.integration_id', :a, true)"), {"a": str(account_id)})
        run = Run(conn, Integration(a.id, a.id, a.name, tuple(a.scopes), a.rudel_id),
                  registry.by_account(conn, account_id), events.berlin_today())
        for ev in conn.execute(text("""SELECT e.*, s.withdrawn_at FROM event_source s JOIN event e ON e.id = s.event_id
                                       WHERE s.account_id = :a AND e.deleted_at IS NULL
                                         AND (e.visibility = 'club' OR (e.visibility = 'rudel' AND EXISTS (
                                           SELECT 1 FROM cf_service_live_groups(ARRAY(
                                             SELECT rudel_id FROM event_rudel WHERE event_id = e.id)))))
                                       ORDER BY e.id
                                       FOR UPDATE OF e"""), {"a": account_id}).all():
            n += withdraw(run, ev) is not None
        conn.execute(text("SELECT set_config('app.integration_id', '', true)"))
    conn.execute(text("UPDATE event_source SET account_id = NULL WHERE account_id = :a"), {"a": account_id})
    return n


def unbound(conn: Connection, slug: str) -> int:
    """Frühere Termine eines entfernten Plugins, die noch kein Konto pflegt (Vereins-Admin)"""
    return conn.execute(text("""SELECT count(*) FROM event_source WHERE account_id IS NULL AND plugin_slug = :s"""),
                        {"s": slug}).scalar_one()


def adopt(conn: Connection, slug: str, account_id: UUID) -> int:
    return conn.execute(text("""UPDATE event_source SET account_id = :a WHERE account_id IS NULL AND plugin_slug = :s
                                  AND NOT EXISTS (SELECT 1 FROM event_source x WHERE x.account_id = :a
                                                  AND x.key = event_source.key)"""),
                        {"a": account_id, "s": slug}).rowcount


def collect_responsible(conn: Connection, ev) -> None:
    """Consumer: Verantwortliche, die ein Dienst einträgt, sammeln. Ein Saisonplan ergäbe sonst je Termin eine
    Meldung."""
    v = ev.payload.get("via") or {}
    if ev.type == "ResponsibleAssigned" and v.get("kind") == "service":
        conn.execute(text("""INSERT INTO responsible_pending
                               (id, account_id, name, member_id, event_id, occurrence_id, at)
                             SELECT :id, :a, :n, :m, e.id, o.id, :at FROM event e
                             LEFT JOIN occurrence o ON o.id = CAST(:o AS uuid)
                             WHERE e.id = :e AND e.deleted_at IS NULL ON CONFLICT (id) DO NOTHING"""),
                     {"id": ev.id, "a": v["id"], "n": v["name"], "m": ev.payload["member_id"], "at": ev.occurred_at,
                      "e": ev.payload["event_id"], "o": ev.payload.get("occurrence_id")})


def bundle_once(now: datetime | None = None, only: UUID | None = None) -> int:
    """Je Person und Dienst eine Meldung, sobald `BUNDLE` nichts mehr dazukam, spätestens nach `BUNDLE_MAX`. Wer
    inzwischen nicht mehr eingetragen ist, zählt nicht. `only`: ein Konto (Tests)"""
    now = now or datetime.now(UTC)
    n = 0
    with engine.begin() as conn:
        due = conn.execute(text("""SELECT account_id, member_id, min(name) AS name FROM responsible_pending
                                   WHERE CAST(:o AS uuid) IS NULL OR account_id = :o
                                   GROUP BY account_id, member_id HAVING max(at) <= :quiet OR min(at) <= :late"""),
                           {"quiet": now - BUNDLE, "late": now - BUNDLE_MAX, "o": only}).all()
        for d in due:
            rows = conn.execute(text("""DELETE FROM responsible_pending WHERE account_id = :a AND member_id = :m
                                        RETURNING event_id, occurrence_id"""),
                                {"a": d.account_id, "m": d.member_id}).all()
            still = conn.execute(text("""
                SELECT DISTINCT x.event_id, x.occurrence_id FROM unnest(CAST(:e AS uuid[]), CAST(:o AS uuid[]))
                  AS x(event_id, occurrence_id) JOIN event e ON e.id = x.event_id AND e.deleted_at IS NULL
                WHERE CASE WHEN x.occurrence_id IS NULL THEN EXISTS (
                        SELECT 1 FROM event_responsible r WHERE r.event_id = x.event_id AND r.member_id = :m)
                      ELSE EXISTS (SELECT 1 FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
                                   WHERE r.occurrence_id = x.occurrence_id AND r.member_id = :m AND o.end_at > :now
                                     AND o.cancelled_at IS NULL) END
                ORDER BY 1, 2"""), {"e": [r.event_id for r in rows], "o": [r.occurrence_id for r in rows],
                                    "m": d.member_id, "now": now}).all()
            if still:
                emit(conn, "ResponsiblesBundled", "event", still[0].event_id, None,
                     {"member_id": d.member_id, "event_id": still[0].event_id, "occurrence_id": still[0].occurrence_id,
                      "count": len(still), "name": d.name})
                n += 1
    return n


def housekeeping(conn: Connection, now: datetime) -> None:
    conn.execute(text("DELETE FROM event_source_write WHERE at < :t"), {"t": now - timedelta(days=2)})


