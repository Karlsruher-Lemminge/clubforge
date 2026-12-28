"""Sammlungen, die mit Terminen einer Gruppe verknüpft sind (SPEC-verknuepfte-sammlungen.md).

Eine Veranstaltung (`link.kind: event`) schreibt den Termin in derselben Transaktion, mit den Rechten der Person. Die
Eintragungen (`signup`) überträgt der Worker (`consume`): Wer andere austrägt oder den Tag festlegt, darf deren Zusagen
nicht selbst setzen. Zurück geht es genauso: Zusage, Absage und Änderungen am Termin ziehen im Plan nach. Beide
Richtungen vergleichen erst und schreiben nur, was abweicht, sonst liefen sie im Kreis."""

import re
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from .. import authz, club_config, events
from ..errors import Problem, say
from ..ids import uuid7
from ..outbox import emit
from ..service_events import TZ, _fields_of
from .manifest import Collection, EventLink, Manifest, SignupLink
from .record_schema import validate

CHANGED = "PluginSignupChanged"
REMIND = "PluginLinkReminder"
DEFAULT_MIN = 120  # Beginn ohne Ende
DAY_MIN = 24 * 60
TIME = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
REASON = "Neuer Tag noch offen"
REMOVED = "Veranstaltung entfernt"


def _value(data: dict, field: str | None):
    return data.get(field) if field is not None else None


def _date(raw) -> date | None:
    return date.fromisoformat(raw) if raw else None


def _invalid(message: str) -> Problem:
    return Problem(422, "invalid_period", message)


def _clock(raw) -> time | None:
    if raw and not TIME.fullmatch(raw):
        raise _invalid("Eine Uhrzeit hat die Form 09:30")
    return time.fromisoformat(raw) if raw else None


def when(x: EventLink, data: dict) -> tuple[datetime, int, bool] | None:
    """Beginn (Wandzeit), Dauer in Minuten und ganztägig; None, solange der Tag offen ist."""
    day = _date(_value(data, x.start_date))
    start, end = _clock(_value(data, x.start_time)), _clock(_value(data, x.end_time))
    last = _date(_value(data, x.end_date))
    if end is not None and start is None:
        raise _invalid("Zum Ende fehlt der Beginn")
    if day is None:
        if last is not None:
            raise _invalid("Zum letzten Tag fehlt der erste")
        return None
    if last is not None and last < day:
        raise _invalid("Das Ende liegt vor dem Beginn")
    if start is None:
        return datetime.combine(day, time()), ((last or day) - day).days * DAY_MIN + DAY_MIN, True
    begin = datetime.combine(day, start)
    if end is None:
        if last is not None and last != day:
            raise _invalid("Bei mehreren Tagen fehlt die Uhrzeit am letzten")
        return begin, DEFAULT_MIN, False
    minutes = int((datetime.combine(last or day, end) - begin).total_seconds() // 60)
    if minutes <= 0:
        raise _invalid("Das Ende liegt vor dem Beginn")
    return begin, minutes, False


def _event_of(conn: Connection, record: UUID):
    return conn.execute(text("""SELECT e.*, o.id AS occurrence_id, o.cancelled_at, o.start_at, o.end_at
                                FROM plugin_link l JOIN event e ON e.id = l.event_id AND e.deleted_at IS NULL
                                LEFT JOIN LATERAL (SELECT * FROM occurrence WHERE event_id = e.id
                                                   ORDER BY start_at DESC LIMIT 1) o ON true
                                WHERE l.record_id = :r"""), {"r": record}).one_or_none()


def _wanted(x: EventLink, data: dict, plan: tuple[datetime, int, bool]) -> dict:
    out = {"title": str(data[x.title])[:120], "local_start": plan[0], "duration_min": plan[1], "all_day": plan[2]}
    if x.place is not None:
        out |= {"location": (_value(data, x.place) or None)}
    if x.minimum is not None:
        out |= {"min_participants": _value(data, x.minimum) or None}
    return out


def _same(cur: events.EventFields, want: dict) -> bool:
    return all((getattr(cur, k) or None) == (v or None) for k, v in want.items())


def _announce(conn: Connection, actor: UUID | None, event: UUID, m: Manifest, name: str, record: UUID) -> None:
    """Wer sich vor dem festen Tag eingetragen hat, sagt mit ihm zu."""
    for other, c in m.collections.items():
        if isinstance(c.link, SignupLink) and c.link.collection == name:
            for member in conn.execute(text("""SELECT DISTINCT author_id FROM plugin_record WHERE collection = :c
                                                 AND data->>CAST(:f AS text) = :r AND author_id IS NOT NULL"""),
                                       {"c": other, "f": c.link.record, "r": str(record)}).scalars():
                _signal(conn, actor, event, record, member)


def _signal(conn: Connection, actor: UUID | None, event: UUID, record: UUID, member: UUID) -> None:
    emit(conn, CHANGED, "event", event, actor, {"record_id": str(record), "member_id": str(member)})


def _put_event(conn: Connection, actor: UUID, m: Manifest, name: str, x: EventLink, rec, before: dict | None) -> None:
    plan, ev = when(x, rec.data), _event_of(conn, rec.id)
    if ev is None:
        if plan is None or conn.execute(text("SELECT 1 FROM plugin_link WHERE record_id = :r"), {"r": rec.id}).first():
            return  # Tag offen, oder der Termin wurde in der App gelöscht: Er kommt nicht von selbst zurück
        eid = uuid7()
        events.event_create(conn, actor, events.EventCreate(
            id=eid, visibility="rudel", rudel_ids=[rec.owner.id],
            rsvp_deadline_min=club_config.rsvp_deadline_min(club_config.load(conn)), **_wanted(x, rec.data, plan)))
        conn.execute(text("INSERT INTO plugin_link (record_id, event_id) VALUES (:r, :e)"), {"r": rec.id, "e": eid})
        _announce(conn, actor, eid, m, name, rec.id)
        return
    if not events.can_edit_event(conn, actor, ev):
        raise Problem(403, "forbidden", "Du darfst diesen Termin nicht bearbeiten")
    if plan is None:
        if ev.cancelled_at is None and ev.occurrence_id is not None:
            events.set_cancelled(conn, actor, ev.occurrence_id, ev.id, REASON)
        return
    cur, want = _fields_of(conn, ev), _wanted(x, rec.data, plan)
    if not _same(cur, want):
        # wie service_events._update: Was am Einzeltermin steht, überdeckte sonst das Neue
        conn.execute(text("""UPDATE occurrence SET title_override = NULL, location_override = NULL,
                               description_override = NULL, capacity_override = NULL, start_overridden = false,
                               original_local_date = CASE WHEN start_overridden
                                 THEN (start_at AT TIME ZONE :tz)::date ELSE original_local_date END
                             WHERE event_id = :e"""), {"e": ev.id, "tz": TZ.key})
        if "location" in want and (cur.location or None) != want["location"]:
            want |= {"place_id": None}
        events.apply_fields(conn, actor, ev, cur.model_copy(update=want), cur, events.berlin_today())
    if ev.cancelled_at is not None and before is not None and _value(before, x.start_date) is None:
        again = _event_of(conn, rec.id)
        if again.cancelled_at is not None and again.occurrence_id is not None:
            events.set_cancelled(conn, actor, again.occurrence_id, ev.id, None)
        _announce(conn, actor, ev.id, m, name, rec.id)


def _target(conn: Connection, m: Manifest, x: SignupLink, data: dict, group: UUID):
    r = conn.execute(text("""SELECT r.id, r.data, l.event_id FROM plugin_record r
                             LEFT JOIN plugin_link l ON l.record_id = r.id
                             WHERE r.id = CAST(:r AS uuid) AND r.collection = :c AND r.owner_id = :g"""),
                     {"r": data[x.record], "c": x.collection, "g": group}).one_or_none()
    if r is None:
        raise Problem(422, "unknown_event", "Diese Veranstaltung gibt es nicht mehr")
    link = m.collections[x.collection].link
    assert isinstance(link, EventLink)
    return r, link


def _check_signup(conn: Connection, plugin: UUID, m: Manifest, name: str, x: SignupLink, rec) -> UUID | None:
    """Einmal je Person, Plätze je Aufgabe (unter dem Lock aus records); Rückgabe: der Termin, falls es ihn gibt"""
    r, _ = _target(conn, m, x, rec.data, rec.owner.id)
    others = conn.execute(text("""SELECT author_id, data FROM plugin_record WHERE plugin_id = :p AND collection = :c
                                    AND data->>CAST(:f AS text) = :r AND id <> :i"""),
                          {"p": plugin, "c": name, "f": x.record, "r": str(r.id), "i": rec.id}).all()
    if any(o.author_id == rec.author for o in others):
        raise Problem(409, "limit_reached", "Du bist hier schon eingetragen", limit="signup")
    role = _value(rec.data, x.role)
    most = r.data.get(x.max_by_role[role]) if role in x.max_by_role else None
    if most is not None and sum(_value(o.data, x.role) == role for o in others) >= most:
        raise Problem(409, "limit_reached", say("detail.signup_role_full",
                                                "Mehr als {max} gehen für diese Aufgabe nicht", max=most), limit="role")
    return r.event_id


def written(conn: Connection, who, name: str, c: Collection, rec, before: dict | None) -> None:
    """Nach dem Anlegen oder Ändern eines Datensatzes (`records.create`/`update`)."""
    m, x = who.plugin.manifest, c.link
    if isinstance(x, EventLink):
        _put_event(conn, who.member_id, m, name, x, rec, before)
    elif isinstance(x, SignupLink):
        if before is not None and before[x.record] != rec.data[x.record]:
            raise Problem(422, "unknown_event", "Eine Eintragung wechselt nicht zu einer anderen Veranstaltung")
        event = _check_signup(conn, who.plugin.id, m, name, x, rec)
        if event is not None and before is None:
            _signal(conn, who.member_id, event, UUID(rec.data[x.record]), rec.author)


def _group_admin(conn: Connection, member: UUID, group: UUID) -> bool:
    return bool(conn.execute(text("""SELECT 1 FROM rudel_membership
                                     WHERE rudel_id = :g AND member_id = :m AND role = 'admin'"""),
                             {"g": group, "m": member}).first()) or authz.db_is_club_admin(conn, member)


def _too_late(days: int) -> Problem:
    return Problem(409, "decline_closed", say("detail.decline_closed",
                                              "Weniger als {days} Tage vorher trägt dich nur noch ein Admin aus",
                                              days=days), days=days)


def deleting(conn: Connection, who, c: Collection, rec) -> None:
    """Vor dem Löschen: Austragen nur bis zur Frist; mit der Veranstaltung gehen Termin und Eintragungen."""
    m, x = who.plugin.manifest, c.link
    if isinstance(x, SignupLink):
        r = conn.execute(text("""SELECT r.data, l.event_id FROM plugin_record r
                                 LEFT JOIN plugin_link l ON l.record_id = r.id WHERE r.id = CAST(:r AS uuid)"""),
                         {"r": rec.data[x.record]}).one_or_none()
        if r is None:
            return
        link = m.collections[x.collection].link
        assert isinstance(link, EventLink)
        day, days = _date(_value(r.data, link.start_date)), link.decline_until_days
        if day is not None and days is not None and events.berlin_today() > day - timedelta(days=days) \
                and not _group_admin(conn, who.member_id, rec.owner.id):
            raise _too_late(days)
        if r.event_id is not None and rec.author is not None:
            _signal(conn, who.member_id, r.event_id, UUID(rec.data[x.record]), rec.author)
    elif isinstance(x, EventLink):
        ev = _event_of(conn, rec.id)
        if ev is not None and ev.cancelled_at is None and ev.occurrence_id is not None \
                and ev.end_at > datetime.now(UTC):
            if not events.can_edit_event(conn, who.member_id, ev):
                raise Problem(403, "forbidden", "Du darfst diesen Termin nicht absagen")
            events.set_cancelled(conn, who.member_id, ev.occurrence_id, ev.id, REMOVED)
        emit(conn, "PluginLinkRemoved", "plugin", who.plugin.id, who.member_id, {"record_id": str(rec.id)})


def check_decline(conn: Connection, actor: UUID, occurrence: UUID, member: UUID, status: str) -> None:
    """Dieselbe Frist für die Absage in der App (`commitment.set`)."""
    if status == "going" or member != actor:
        return
    r = conn.execute(text("""SELECT cf_link_decline_days(o.event_id) AS days, o.start_at,
                               (SELECT rudel_id FROM event_rudel er WHERE er.event_id = o.event_id LIMIT 1) AS rudel,
                               EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = o.id AND c.member_id = :m
                                         AND c.status = 'going') AS going
                             FROM occurrence o WHERE o.id = :o AND o.cancelled_at IS NULL"""),
                     {"o": occurrence, "m": member}).one_or_none()
    if r is None or r.days is None or not r.going:
        return
    if events.berlin_today() > r.start_at.astimezone(TZ).date() - timedelta(days=r.days) \
            and not _group_admin(conn, actor, r.rudel):
        raise _too_late(r.days)


def facts(conn: Connection, m: Manifest, records: list) -> dict[UUID, dict]:
    """Was eine Seite zu verknüpften Datensätzen zusätzlich erfährt: den Termin oder den Namen, beides steht für
    dieselben Leute auch am Termin."""
    events_, names = [], {}
    for r in records:
        link = m.collections[r.collection].link if r.collection in m.collections else None
        if isinstance(link, EventLink):
            events_.append(r.id)
        elif isinstance(link, SignupLink) and r.author is not None:
            names[r.id] = r.author
    out: dict[UUID, dict] = {}
    if events_:
        for e in conn.execute(text("""SELECT l.record_id, o.id, o.cancelled_at FROM plugin_link l
                                      JOIN event e ON e.id = l.event_id AND e.deleted_at IS NULL
                                      JOIN occurrence o ON o.event_id = e.id
                                      WHERE l.record_id = ANY(:r) ORDER BY o.start_at"""), {"r": events_}):
            out[e.record_id] = {"event": {"path": f"/events/{e.id}", "cancelled": e.cancelled_at is not None}}
    if names:
        shown = {r.id: r.display_name for r in conn.execute(
            text("SELECT id, display_name FROM member WHERE id = ANY(:m)"), {"m": list(set(names.values()))})}
        out |= {rid: {"name": shown[a]} for rid, a in names.items() if a in shown}
    return out


# ---------------------------------------------------------------- Worker


def _linked(conn: Connection, *, event: UUID | None = None, record: UUID | None = None, lock: bool = False):
    """`lock` nur, wer danach keinen Termin sperrt: Beim Löschen sperrt die API erst den Termin, dann den Datensatz."""
    r = conn.execute(text(f"""SELECT r.id, r.plugin_id, r.collection, r.owner_id, r.data, r.version, r.updated_at,
                               l.event_id, v.manifest
                             FROM plugin_record r LEFT JOIN plugin_link l ON l.record_id = r.id
                             JOIN plugin p ON p.id = r.plugin_id AND p.status = 'enabled'
                             JOIN plugin_version v ON v.id = p.active_version
                             WHERE r.id = :r OR l.event_id = :e {'FOR UPDATE OF r' if lock else ''}"""),
                     {"r": record, "e": event}).first()
    if r is None:
        return None
    m = Manifest.model_validate(r.manifest)
    c = m.collections.get(r.collection)
    return (r, m, c.link) if c is not None and isinstance(c.link, EventLink) else None


def _signups(m: Manifest, name: str) -> list[tuple[str, SignupLink]]:
    return [(k, c.link) for k, c in m.collections.items()
            if isinstance(c.link, SignupLink) and c.link.collection == name]


def _entry(conn: Connection, plugin: UUID, name: str, x: SignupLink, record: UUID, member: UUID):
    return conn.execute(text("""SELECT id, updated_at FROM plugin_record WHERE plugin_id = :p AND collection = :c
                                  AND data->>CAST(:f AS text) = :r AND author_id = :m LIMIT 1"""),
                        {"p": plugin, "c": name, "f": x.record, "r": str(record), "m": member}).one_or_none()


def _to_event(conn: Connection, ev) -> None:
    """Eintragung → Zusage. Es zählt, was jetzt im Plan steht, nicht, was das Ereignis meldete."""
    from ..commands import CommitmentSet, commitment_set  # importiert über records dieses Modul

    found = _linked(conn, record=UUID(ev.payload["record_id"]))
    occ = conn.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                               WHERE e.id = :e AND o.cancelled_at IS NULL AND o.end_at > now()
                               ORDER BY o.start_at LIMIT 1"""), {"e": ev.aggregate_id}).scalar()
    member = UUID(ev.payload["member_id"])
    if found is None or occ is None:
        return
    r, m, _ = found
    going = any(_entry(conn, r.plugin_id, k, x, r.id, member) for k, x in _signups(m, r.collection))
    now = conn.execute(text("SELECT status FROM commitment WHERE occurrence_id = :o AND member_id = :m"),
                       {"o": occ, "m": member}).scalar()
    if going == (now in ("going", "waitlist")) or (not going and now is None):
        return
    try:
        with conn.begin_nested():
            commitment_set(conn, member, CommitmentSet(occurrence_id=occ, status="going" if going else "declined"))
    except Problem:  # Anmeldeschluss vorbei oder voll: Der Plan bleibt, wie die Gruppe ihn führt
        return
    conn.execute(text("UPDATE commitment SET set_by = :a WHERE occurrence_id = :o AND member_id = :m"),
                 {"a": ev.actor_id, "o": occ, "m": member})


def _from_commitment(conn: Connection, ev) -> None:
    member = UUID(ev.payload["member_id"])
    event = conn.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": ev.aggregate_id}).scalar()
    found = _linked(conn, event=event) if event is not None else None
    if found is None:
        return
    r, m, _ = found
    now = conn.execute(text("SELECT status, updated_at FROM commitment WHERE occurrence_id = :o AND member_id = :m"),
                       {"o": ev.aggregate_id, "m": member}).one_or_none()
    for name, x in _signups(m, r.collection):
        have = _entry(conn, r.plugin_id, name, x, r.id, member)
        if now is not None and now.status in ("going", "waitlist"):
            if have is None and conn.execute(text("""SELECT 1 FROM rudel_membership
                                                     WHERE rudel_id = :g AND member_id = :m"""),
                                             {"g": r.owner_id, "m": member}).first():
                data = {x.record: str(r.id)} | ({x.role: x.default_role} if x.role is not None else {})
                _insert(conn, r.plugin_id, name, r.owner_id, member, data)
        elif have is not None and (now is None or now.updated_at > have.updated_at):
            # Steht im Plan etwas Neueres, ist dessen Übertragung noch unterwegs
            conn.execute(text("DELETE FROM plugin_record WHERE id = :i"), {"i": have.id})


def _insert(conn: Connection, plugin: UUID, name: str, group: UUID, member: UUID, data: dict) -> None:
    from .records import _dump

    body = _dump(data)
    conn.execute(text("""INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id, author_id, data,
                                                    bytes)
                         VALUES (:i, :p, :c, 'rudel', :o, :a, CAST(:d AS jsonb), :b)"""),
                 {"i": uuid7(), "p": plugin, "c": name, "o": group, "a": member, "d": body, "b": len(body.encode())})


def _from_event(conn: Connection, event: UUID) -> None:
    """In der App geändert: Titel, Ort und Zeit in den Plan. Passt etwas nicht ins Schema, bleibt der Plan."""
    from .records import _dump

    found = _linked(conn, event=event, lock=True)
    ev = _event_of(conn, found[0].id) if found else None
    if found is None or ev is None or ev.cancelled_at is not None:
        return
    r, m, x = found
    cur, plan = _fields_of(conn, ev), when(x, r.data)
    if plan is None or _same(cur, _wanted(x, r.data, plan)):
        return
    end = cur.local_start + timedelta(minutes=cur.duration_min)
    last = (end - timedelta(minutes=1) if cur.all_day else end).date()  # ganztägig endet es um Mitternacht danach
    new = {x.title: cur.title, x.place: cur.location, x.start_date: cur.local_start.date().isoformat(),
           x.start_time: None if cur.all_day else cur.local_start.strftime("%H:%M"),
           x.end_date: None if last == cur.local_start.date() else last.isoformat(),
           x.end_time: None if cur.all_day else end.strftime("%H:%M")}
    if x.minimum is not None and cur.min_participants:
        new[x.minimum] = cur.min_participants
    data = {k: v for k, v in (r.data | {k: v for k, v in new.items() if k is not None}).items() if v is not None}
    if data == r.data or validate(m.collections[r.collection].schema_, data):
        return
    body = _dump(data)
    conn.execute(text("""UPDATE plugin_record SET data = CAST(:d AS jsonb), bytes = :b, version = version + 1,
                           updated_at = now() WHERE id = :i"""), {"d": body, "b": len(body.encode()), "i": r.id})


def _removed(conn: Connection, ev) -> None:
    """Veranstaltung gelöscht: Ihre Eintragungen gehen mit."""
    raw = conn.execute(text("""SELECT v.manifest FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                               WHERE p.id = :p"""), {"p": ev.aggregate_id}).scalar()
    for name, c in (Manifest.model_validate(raw).collections if raw else {}).items():
        if isinstance(c.link, SignupLink):
            conn.execute(text("""DELETE FROM plugin_record WHERE plugin_id = :p AND collection = :c
                                   AND data->>CAST(:f AS text) = :r"""),
                         {"p": ev.aggregate_id, "c": name, "f": c.link.record, "r": ev.payload["record_id"]})


def consume(conn: Connection, ev) -> None:
    if ev.type == CHANGED:
        _to_event(conn, ev)
    elif ev.type == "CommitmentChanged":
        _from_commitment(conn, ev)
    elif ev.type == "EventUpdated":
        _from_event(conn, ev.aggregate_id)
    elif ev.type in ("OccurrenceChanged", "OccurrenceRescheduled") and ev.payload.get("event_id"):
        _from_event(conn, UUID(str(ev.payload["event_id"])))
    elif ev.type == "PluginLinkRemoved":
        _removed(conn, ev)


def _plugins(conn: Connection) -> list[tuple]:
    rows = conn.execute(text("""SELECT p.id, p.private_group, v.manifest FROM plugin p
                                JOIN plugin_version v ON v.id = p.active_version
                                JOIN rudel r ON r.id = p.private_group AND r.archived_at IS NULL
                                WHERE p.status = 'enabled' AND v.manifest->>'private_group' = 'true'""")).all()
    return [(r.id, r.private_group, Manifest.model_validate(r.manifest)) for r in rows]


def hourly(conn: Connection, now: datetime) -> int:
    """Eintragungen von Leuten, die die Gruppe verlassen haben, und fällige Erinnerungen; Rückgabe: Erinnerungen"""
    if not club_config.modules(club_config.load(conn))["integrations"]:
        return 0
    n, today = 0, now.astimezone(TZ).date()
    for plugin, group, m in _plugins(conn):
        for name, c in m.collections.items():
            if not isinstance(c.link, EventLink):
                continue
            for r in conn.execute(text("""SELECT r.id, r.data, l.event_id, o.cancelled_at FROM plugin_record r
                                          LEFT JOIN plugin_link l ON l.record_id = r.id
                                          LEFT JOIN occurrence o ON o.event_id = l.event_id
                                          WHERE r.plugin_id = :p AND r.collection = :c"""),
                                  {"p": plugin, "c": name}).all():
                day = _date(_value(r.data, c.link.start_date))
                if day is not None and day < today:
                    continue
                count = 0
                for other, x in _signups(m, name):
                    key = {"p": plugin, "c": other, "f": x.record, "r": str(r.id), "g": group}
                    conn.execute(text("""DELETE FROM plugin_record s WHERE s.plugin_id = :p AND s.collection = :c
                                           AND s.data->>CAST(:f AS text) = :r AND NOT EXISTS (
                                             SELECT 1 FROM rudel_membership rm
                                             WHERE rm.rudel_id = :g AND rm.member_id = s.author_id)"""), key)
                    count += conn.execute(text("""SELECT count(*) FROM plugin_record WHERE plugin_id = :p
                                                    AND collection = :c AND data->>CAST(:f AS text) = :r"""),
                                          key).scalar_one()
                n += _remind(conn, c.link, r, count, day, today)
    return n


def _remind(conn: Connection, x: EventLink, r, count: int, day: date | None, today: date) -> int:
    missing = (_value(r.data, x.minimum) or 0) - count
    if day is None or r.event_id is None or r.cancelled_at is not None or missing <= 0 or day <= today:
        return 0
    due = [d for d in x.remind_days if (day - today).days <= d]
    if not due:
        return 0
    # Nur die knappste fällige verschickt etwas: Wer spät einträgt, bekommt nicht alle auf einmal
    fresh = [d for d in due if conn.execute(text("""INSERT INTO plugin_link_reminder (record_id, days, day)
                                                    VALUES (:r, :n, :d) ON CONFLICT DO NOTHING RETURNING days"""),
                                            {"r": r.id, "n": d, "d": day}).first()]
    if min(due) not in fresh:
        return 0
    emit(conn, REMIND, "event", r.event_id, None, {"missing": missing})
    return 1
