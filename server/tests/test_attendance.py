"""Anwesenheit (F-RSVP-06, Migration 0051, Modul `attendance`): wer abhaken und wer lesen darf, das Zeitfenster mit
offline erfassten Einträgen, die Zielgruppe bei wechselnden Verantwortlichen, Frist, Anonymisierung, Export und Archiv.
Die Gleichheit von RLS, Sync und Referenzmodell am Testverein prüft test_contract.py (`seed attendance`)."""

import json
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import club_admin, events, lifecycle
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, POWERSYNC, token_for
from .replication import wait_replicated
from .syncclient import initial_sync
from .test_chats import auth, cmd, code, ok, one

ADA, TOM, MIA, OLE, EVA, PIA = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole", "eva", "pia"))
SCHWIMMEN = stable("rudel", "schwimmen")
MODULES = stable("club_setting", "modules")
EVENTS: list[UUID] = []
MEMBERS: list[UUID] = []
HOUR = timedelta(hours=1)


@pytest.fixture(scope="module", autouse=True)
def _module_on(owner):
    """Modul einschalten, die übrigen Schalter bleiben; danach der Stand von vorher."""
    with owner.begin() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
        set_module(c, True)
    yield
    with owner.begin() as c:
        if before is None:
            c.execute(text("DELETE FROM club_setting WHERE key = 'modules'"))
        else:
            c.execute(text("UPDATE club_setting SET value = CAST(:v AS jsonb) WHERE key = 'modules'"),
                      {"v": json.dumps(before)})
    with owner.begin() as c:
        occs = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
        p = {"e": EVENTS, "o": occs, "m": MEMBERS}
        for sql in ("DELETE FROM attendance WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM attendance_total WHERE id = ANY(:o)",
                    "DELETE FROM attendance_withdrawn WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_responsible WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_invitee WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_membership WHERE member_id = ANY(:m)",
                    "DELETE FROM member WHERE id = ANY(:m)"):
            c.execute(text(sql), p)


def set_module(c, on: bool) -> None:
    c.execute(text("""INSERT INTO club_setting (id, key, value) VALUES (:i, 'modules', CAST(:v AS jsonb))
                      ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value,
                                                      updated_at = now()"""),
              {"i": MODULES, "v": json.dumps({"attendance": on})})


def make(owner, start: datetime, *, hours: float = 1, visibility: str = "rudel", responsible: UUID | None = TOM,
         created_by: UUID = TOM, invitees: tuple[UUID, ...] = ()) -> UUID:
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, 'Pytest-Anwesenheit', :s, 60, :v, :by)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "v": visibility, "by": created_by})
        if visibility == "rudel":
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": SCHWIMMEN})
        for m in invitees:
            c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": m})
        if responsible:
            c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": responsible})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=hours)})
    return oid


def now() -> datetime:
    return datetime.now(UTC)


def mark(client, who: UUID, oid: UUID, member: UUID, present: bool | None = True, at: datetime | None = None,
         key: UUID | None = None):
    payload = {"occurrence_id": str(oid), "member_id": str(member), "present": present}
    if at is not None:
        payload["marked_at"] = at.isoformat()
    return cmd(client, who, "attendance.set", payload, key)


def entries(owner, oid: UUID) -> dict[UUID, bool]:
    with owner.connect() as c:
        return {r.member_id: r.present for r in c.execute(
            text("SELECT member_id, present FROM attendance WHERE occurrence_id = :o"), {"o": oid})}


def readers(owner, api_engine, oid: UUID, people=(ADA, TOM, MIA, OLE, EVA, PIA)) -> set[UUID]:
    """Wer die Einträge anderer liest: RLS und aud_members (Sync) müssen dasselbe sagen."""
    rls = set()
    for m in people:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
            if c.execute(text("SELECT count(*) FROM attendance WHERE occurrence_id = :o AND member_id <> :m"),
                         {"o": oid, "m": m}).scalar():
                rls.add(m)
    with owner.connect() as c:
        aud = {UUID(x) for r in c.execute(text("SELECT aud_members FROM attendance WHERE occurrence_id = :o"),
                                          {"o": oid}) for x in r.aud_members}
    assert rls == aud & set(people), (rls, aud)
    return rls


def insert(c, oid: UUID, member: UUID, present: bool = True) -> None:
    c.execute(text("""INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at)
                      VALUES (:i, :o, :m, :p, :t, now())"""),
              {"i": stable("attendance", oid, member), "o": oid, "m": member, "p": present, "t": TOM})


def add_member(c, mid: UUID, name: str, status: str = "active") -> None:
    c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status)
                      VALUES (:i, :n, 'Pytest', 'Anwesenheit', :s)"""), {"i": mid, "n": name, "s": status})


# ---------------------------------------------------------------- Zielgruppe


def test_audience_follows_responsibles(owner, api_engine):
    """Verantwortliche am Event und am Einzeltermin, Admin-Recht und gelöschtes Event: Lesen und Sync folgen sofort."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    other = uuid7()
    MEMBERS.append(other)
    with owner.begin() as c:
        add_member(c, other, "Pytest Anwesend", "active")
        insert(c, oid, other)
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
    admins = {ADA}
    assert readers(owner, api_engine, oid) == admins | {TOM}

    def run(sql: str, **p) -> set[UUID]:
        with owner.begin() as c:
            c.execute(text(sql), {"o": oid, "e": eid, **p})
            if not c.execute(text("SELECT 1 FROM attendance WHERE occurrence_id = :o"), {"o": oid}).first():
                insert(c, oid, other)  # mit dem Event gelöscht; die Zielgruppe stimmt auch für eine neue Zeile
        return readers(owner, api_engine, oid)

    ins = "INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"
    assert run(ins, i=uuid7(), m=EVA) == admins | {TOM, EVA}
    assert run("UPDATE event_responsible SET member_id = :m WHERE event_id = :e", m=OLE) == admins | {OLE, EVA}
    assert run("DELETE FROM occurrence_responsible WHERE occurrence_id = :o") == admins | {OLE}
    try:
        assert run("UPDATE member SET is_club_admin = true WHERE id = :m", m=PIA) == admins | {OLE, PIA}
    finally:
        assert run("UPDATE member SET is_club_admin = false WHERE id = :m", m=PIA) == admins | {OLE}
    # Einzeltermin wandert in ein anderes Event (Serie geteilt): dessen Verantwortliche übernehmen
    target = make(owner, now() - 50 * HOUR, visibility="club", responsible=MIA)
    with owner.connect() as c:
        new = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": target}).scalar_one()
    assert run("UPDATE occurrence SET event_id = :n WHERE id = :o", n=new) == admins | {MIA}
    assert run("UPDATE event SET deleted_at = now() WHERE id = :n", n=new) == set()
    assert run("UPDATE event SET deleted_at = NULL WHERE id = :n", n=new) == admins | {MIA}


def test_admins_read_only_what_they_see(owner, api_engine):
    """Vereins-Admins sind keine stillen Mitleser (SPEC.md § 4.1): Einträge und Zahl nur zu Terminen, die sie sehen, und
    das folgt Einladung, Sichtbarkeit und Gruppe."""
    private = make(owner, now() - 2 * HOUR, visibility="private", invitees=(MIA,))
    group = make(owner, now() - 2 * HOUR)

    def ada_sees_total(oid: UUID) -> bool:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
            return bool(c.execute(text("SELECT 1 FROM attendance_total WHERE id = :o"), {"o": oid}).first())

    def check(oid: UUID, expected: bool) -> None:
        assert readers(owner, api_engine, oid) == ({ADA, TOM} if expected else {TOM})
        assert ada_sees_total(oid) is expected

    with owner.begin() as c:
        for oid in (private, group):
            insert(c, oid, MIA)
            c.execute(text("INSERT INTO attendance_total (id, present) VALUES (:o, 3)"), {"o": oid})
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": private}).scalar_one()
    p = {"i": uuid7(), "e": eid, "a": ADA, "r": SCHWIMMEN}
    for oid, on, off in (
            (private, "INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :a)",
             "DELETE FROM event_invitee WHERE id = :i"),
            (private, "UPDATE event SET visibility = 'club' WHERE id = :e",
             "UPDATE event SET visibility = 'private' WHERE id = :e"),
            (group, "INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :a)",
             "DELETE FROM rudel_membership WHERE id = :i")):
        check(oid, False)
        for sql, seen in ((on, True), (off, False)):
            with owner.begin() as c:
                c.execute(text(sql), {k: v for k, v in p.items() if f":{k}" in sql})
            check(oid, seen)


def race(owner, first: Callable, second: Callable, then: Callable = lambda c: None) -> None:
    """`second` läuft in einer eigenen Transaktion, während `first` noch offen ist; `then` danach in der ersten."""
    def other() -> None:
        with owner.begin() as c:
            second(c)

    with ThreadPoolExecutor(1) as pool, owner.connect() as c:
        with c.begin():
            first(c)
            running = pool.submit(other)
            time.sleep(0.7)
            then(c)
        running.result(timeout=30)


def lock(c, oid: UUID) -> None:
    c.execute(text("SELECT 1 FROM occurrence WHERE id = :o FOR UPDATE"), {"o": oid})  # wie attendance.set


@pytest.mark.parametrize(("change", "expected"), [
    ("DELETE FROM event_responsible WHERE event_id = :e", {ADA, PIA}),
    ("UPDATE event_responsible SET member_id = :eva WHERE event_id = :e", {ADA, PIA, EVA}),
    ("UPDATE member SET is_club_admin = false WHERE id = :pia", {ADA, TOM}),
    ("UPDATE member SET is_club_admin = true WHERE id = :ole", {ADA, TOM, PIA, OLE}),
])
def test_rights_change_while_marking(owner, api_engine, change, expected):
    """Verantwortung oder Admin-Recht wechselt, während die Transaktion des Abhakens noch offen ist: Der Wechsel sieht
    die Zeile nicht, muss also warten, sonst bliebe `aud_members` dauerhaft falsch."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    with owner.begin() as c:
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :m"), {"m": PIA})
    try:
        race(owner, lambda c: (lock(c, oid), insert(c, oid, MIA)),
             lambda c: c.execute(text(change), {k: v for k, v in {"e": eid, "eva": EVA, "pia": PIA, "ole": OLE}.items()
                                                if f":{k}" in change}))
        assert readers(owner, api_engine, oid) == expected
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET is_club_admin = false WHERE id = ANY(:m)"), {"m": [PIA, OLE]})


@pytest.mark.parametrize(("change", "expected"), [
    ("DELETE FROM occurrence_responsible WHERE occurrence_id = :o", {TOM}),
    ("UPDATE occurrence_responsible SET member_id = :pia WHERE occurrence_id = :o", {TOM, PIA}),
])
def test_deviating_responsible_changes_while_marking(owner, api_engine, change, expected):
    """Dasselbe für abweichende Verantwortliche. Sie sind hier auch eingeladen: Die Zielgruppe des Termins bleibt
    gleich, sein Trigger frischt die Anwesenheit also nicht ohnehin noch einmal auf."""
    oid = make(owner, now() - 2 * HOUR, visibility="private", invitees=(EVA, PIA))
    with owner.begin() as c:
        c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                  {"i": uuid7(), "o": oid, "m": EVA})
    race(owner, lambda c: (lock(c, oid), insert(c, oid, MIA)),
         lambda c: c.execute(text(change), {"o": oid} | ({"pia": PIA} if ":pia" in change else {})))
    # ob Ada als Vereins-Admin private Termine liest, prüft test_admins_read_only_what_they_see
    assert readers(owner, api_engine, oid) - {ADA} == expected


@pytest.mark.parametrize("moved", [False, True])
@pytest.mark.parametrize(("first", "expected"), [
    ("DELETE FROM event_responsible WHERE event_id = :e", {ADA}),
    ("UPDATE event_responsible SET member_id = :ole WHERE event_id = :e", {ADA, OLE}),
    ("DELETE FROM occurrence_responsible WHERE occurrence_id = :o", {ADA, TOM}),
])
def test_rights_change_while_rights_change(owner, api_engine, first, expected, moved):
    """Verantwortung und Admin-Recht wechseln gleichzeitig: Der zweite darf nicht mit dem alten Stand des ersten
    überschreiben. Auch bei einem verlegten Termin, der erst noch kommt."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    with owner.begin() as c:
        insert(c, oid, MIA)
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        if "occurrence_responsible" in first:
            c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                      {"i": uuid7(), "o": oid, "m": EVA})
        if moved:
            c.execute(text("""UPDATE occurrence SET start_at = now() + interval '5 days',
                                end_at = now() + interval '5 days 1 hour' WHERE id = :o"""), {"o": oid})
        c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :m"), {"m": PIA})
    p = {"e": eid, "o": oid, "ole": OLE}
    try:
        race(owner, lambda c: c.execute(text(first), {k: v for k, v in p.items() if f":{k}" in first}),
             lambda c: c.execute(text("UPDATE member SET is_club_admin = false WHERE id = :m"), {"m": PIA}))
        assert readers(owner, api_engine, oid) == expected
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET is_club_admin = false WHERE id = :m"), {"m": PIA})


@pytest.mark.parametrize("joins", [True, False])
def test_responsible_changes_while_admin_joins_or_leaves(owner, api_engine, joins):
    """Dasselbe, wenn gleichzeitig ein Vereins-Admin der Gruppe beitritt oder sie verlässt."""
    oid = make(owner, now() - 2 * HOUR)
    ins = "INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :a)"
    out = "DELETE FROM rudel_membership WHERE id = :i"
    p = {"i": uuid7(), "r": SCHWIMMEN, "a": ADA}
    with owner.begin() as c:
        insert(c, oid, MIA)
        if not joins:
            c.execute(text(ins), p)
    try:
        race(owner, lambda c: c.execute(text("""DELETE FROM event_responsible WHERE event_id =
                                                (SELECT event_id FROM occurrence WHERE id = :o)"""), {"o": oid}),
             lambda c: c.execute(text(ins), p) if joins else c.execute(text(out), {"i": p["i"]}))
        assert readers(owner, api_engine, oid) == ({ADA} if joins else set())
    finally:
        with owner.begin() as c:
            c.execute(text(out), {"i": p["i"]})


def test_event_deleted_while_marking(owner):
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    race(owner, lambda c: (lock(c, oid), insert(c, oid, MIA)),
         lambda c: c.execute(text("""UPDATE event SET deleted_at = now()
                                     WHERE id = (SELECT event_id FROM occurrence WHERE id = :o)"""), {"o": oid}))
    assert entries(owner, oid) == {}
    row = one(owner, "SELECT present, absent FROM attendance_total WHERE id = :o", o=oid)
    assert (row.present, row.absent) == (1, 0)


def test_marking_waits_for_event_deletion(owner, client):
    """Umgekehrt: Das Abhaken wartet auf das offene Löschen und trägt danach nichts mehr ein."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    result = []
    race(owner, lambda c: c.execute(text("""UPDATE event SET deleted_at = now()
                                            WHERE id = (SELECT event_id FROM occurrence WHERE id = :o)"""), {"o": oid}),
         lambda c: result.append(mark(client, TOM, oid, MIA)))
    assert code(result[0]) == "not_found" and entries(owner, oid) == {}


def test_event_deletion_takes_entries_along(owner, client):
    """Zu einem gelöschten Event kann niemand mehr berichtigen (Art. 16): Einträge und Rücknahmen gehen mit, die Zahl
    bleibt."""
    oid, other = (make(owner, now() - 50 * HOUR, visibility="club") for _ in range(2))
    ok(mark(client, TOM, oid, MIA))
    ok(mark(client, TOM, oid, OLE, False))
    ok(mark(client, TOM, oid, EVA))
    ok(mark(client, TOM, oid, EVA, None))
    ok(mark(client, TOM, other, MIA))
    eid = one(owner, "SELECT event_id FROM occurrence WHERE id = :o", o=oid).event_id
    ok(cmd(client, TOM, "event.delete", {"event_id": str(eid)}))
    assert entries(owner, oid) == {} and entries(owner, other) == {MIA: True}
    row = one(owner, """SELECT present, absent,
                               (SELECT count(*) FROM attendance_withdrawn WHERE occurrence_id = :o) AS w
                        FROM attendance_total WHERE id = :o""", o=oid)
    assert (row.present, row.absent, row.w) == (1, 1, 0)


def test_no_deadlock_with_responsible_change(owner):
    """Beide sperren zuerst den Termin, dann die Einträge."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    with owner.begin() as c:
        insert(c, oid, MIA)
    race(owner, lambda c: lock(c, oid),
         lambda c: c.execute(text("""UPDATE event_responsible SET member_id = :m
                                     WHERE event_id = (SELECT event_id FROM occurrence WHERE id = :o)"""),
                             {"o": oid, "m": EVA}),
         lambda c: c.execute(text("UPDATE attendance SET present = false WHERE occurrence_id = :o"), {"o": oid}))
    row = one(owner, "SELECT present, aud_members FROM attendance WHERE occurrence_id = :o", o=oid)
    assert row.present is False and str(EVA) in row.aud_members and str(TOM) not in row.aud_members


@pytest.mark.parametrize("write", ["commitment", "attendance"])
def test_no_deadlock_with_admin_withdrawal(owner, api_engine, write):
    """Admin-Recht entziehen sperrt die Admin-Zeilen, dann (Trigger der Anwesenheit) die Termine. Eine Zusage oder ein
    Abhaken hält den Termin schon und braucht für den Fremdschlüssel noch die Zeile eines Admins: Die darf dafür nicht
    gesperrt sein, sonst warten beide aufeinander."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :m"), {"m": PIA})

    def withdraw(_) -> None:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
            club_admin.member_set_club_admin(c, ADA, club_admin.MemberAdmin(member_id=PIA, admin=False))

    def write_for_admin(c) -> None:
        # erst weiter, wenn der Entzug wirklich auf diese Transaktion wartet, also die Admin-Zeilen schon hält
        pid, waiting = c.execute(text("SELECT pg_backend_pid()")).scalar_one(), False
        end = time.monotonic() + 20
        while not waiting and time.monotonic() < end:
            time.sleep(0.05)
            with owner.connect() as other:
                waiting = other.execute(text("""SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                                                               WHERE :p = ANY (pg_blocking_pids(pid)))"""),
                                        {"p": pid}).scalar_one()
        assert waiting, "der Entzug wartet nicht auf den Termin"
        if write == "attendance":
            insert(c, oid, ADA)
        else:
            c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                              VALUES (:i, :o, :m, 'going', :m)"""),
                      {"i": stable("commitment", oid, ADA), "o": oid, "m": ADA})

    try:
        race(owner, lambda c: lock(c, oid), withdraw, write_for_admin)
        assert one(owner, "SELECT is_club_admin FROM member WHERE id = :m", m=PIA).is_club_admin is False
        assert one(owner, f"SELECT count(*) AS n FROM {write} WHERE occurrence_id = :o", o=oid).n == 1
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET is_club_admin = false WHERE id = :m"), {"m": PIA})


def test_admin_change_skips_entries_outside_the_window(owner):
    """Ein neuer Admin schreibt nur Einträge im Sync-Fenster neu (sonst alle aus 24 Monaten); kommt ein Termin zurück
    ins Fenster, stimmt die Zielgruppe wieder."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    aud = "SELECT aud_members ? CAST(:m AS text) FROM attendance WHERE occurrence_id = :o"
    p = {"o": oid, "m": str(PIA)}
    with owner.connect() as c, c.begin() as t:
        insert(c, oid, MIA)
        c.execute(text("UPDATE occurrence SET in_window = false WHERE id = :o"), {"o": oid})
        c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :m"), {"m": PIA})
        assert c.execute(text(aud), p).scalar() is False
        c.execute(text("UPDATE occurrence SET in_window = true WHERE id = :o"), {"o": oid})
        assert c.execute(text(aud), p).scalar() is True
        t.rollback()


def test_sync_delivers_only_to_those_who_may(owner, client):
    """Auf dem Gerät: Tom alle Einträge, Mia nur den eigenen, Ole nichts; nie die Zielgruppe oder der Eingang."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    ok(mark(client, TOM, oid, MIA))
    ok(mark(client, TOM, oid, TOM, False))
    wait_replicated(owner, 60)
    mine = str(stable("attendance", oid, MIA))
    toms = str(stable("attendance", oid, TOM))
    for who, expected in ((TOM, {mine, toms}), (ADA, {mine, toms}), (MIA, {mine}), (OLE, set())):
        data: dict = {}
        rows, _ = initial_sync(POWERSYNC, token_for(who), data=data)
        assert rows.get("attendance", set()) & {mine, toms} == expected, who
        for i in expected:
            assert not {"aud_members", "in_window", "received_at"} & set(data["attendance"][i])
        assert "attendance_total" not in rows


def test_window_follows_the_occurrence(owner):
    """Verlässt der Termin das Sync-Fenster (worker.refresh_windows), gehen die Einträge anderer mit."""
    oid = make(owner, now() - 2 * HOUR)
    with owner.begin() as c:
        insert(c, oid, MIA)
    for in_window in (False, True):
        with owner.begin() as c:
            c.execute(text("UPDATE occurrence SET in_window = :w WHERE id = :o"), {"w": in_window, "o": oid})
            assert c.execute(text("SELECT in_window FROM attendance WHERE occurrence_id = :o"),
                             {"o": oid}).scalar_one() is in_window


# ---------------------------------------------------------------- Rechte und Modul


def test_who_may_mark(owner, client):
    """Verantwortliche (auch abweichende) und Vereins-Admins; Mitglieder nicht, auch nicht für sich selbst."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")  # Ada ist nicht in der Gruppe
    with owner.begin() as c:
        c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                  {"i": uuid7(), "o": oid, "m": EVA})
    assert code(mark(client, MIA, oid, MIA)) == "forbidden"
    assert entries(owner, oid) == {}
    for who, present in ((TOM, True), (EVA, False), (ADA, True)):
        assert ok(mark(client, who, oid, MIA, present)) == {
            "id": str(stable("attendance", oid, MIA)), "present": present, "stale": False}
        row = one(owner, "SELECT present, set_by FROM attendance WHERE occurrence_id = :o", o=oid)
        assert (row.present, row.set_by) == (present, who)


def test_rudel_admin_without_responsibility_may_not(owner, client):
    with owner.connect() as c:
        rudel_admin = c.execute(text("""SELECT m.id FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
                                        WHERE rm.rudel_id = :r AND rm.role = 'admin' AND NOT m.is_club_admin
                                          AND m.status = 'active' ORDER BY 1 LIMIT 1"""), {"r": SCHWIMMEN}).scalar_one()
    oid = make(owner, now() - 2 * HOUR, responsible=OLE, created_by=OLE)
    assert code(mark(client, rudel_admin, oid, MIA)) == "forbidden"


def test_admin_cannot_mark_what_they_cannot_see(owner, client):
    """Private Termine und solche fremder Gruppen sehen auch Vereins-Admins nicht (F-EVT-07)."""
    assert code(mark(client, ADA, make(owner, now() - 2 * HOUR), MIA)) == "not_found"
    oid = make(owner, now() - 2 * HOUR, visibility="private", invitees=(MIA,))
    assert code(mark(client, ADA, oid, MIA)) == "not_found"
    ok(mark(client, TOM, oid, MIA))


def test_module_off_keeps_entries(owner, client):
    oid = make(owner, now() - 2 * HOUR)
    ok(mark(client, TOM, oid, MIA))
    with owner.begin() as c:
        set_module(c, False)
    try:
        assert code(mark(client, TOM, oid, OLE)) == "module_disabled"
        assert archived(client, TOM, oid)["attendance"] is None
        assert entries(owner, oid) == {MIA: True}
    finally:
        with owner.begin() as c:
            set_module(c, True)


# ---------------------------------------------------------------- Wer lässt sich eintragen


def test_people_without_commitment(owner, client):
    """Ergänzen geht für alle, die den Termin sehen dürfen; andere, Unbekannte und Ausgetretene nicht."""
    oid = make(owner, now() - 2 * HOUR)
    assert code(mark(client, TOM, oid, EVA)) == "not_in_audience"  # nicht in der Gruppe
    assert code(mark(client, TOM, oid, uuid7())) == "not_in_audience"
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'declined', :m)"""),
                  {"i": stable("commitment", oid, EVA), "o": oid, "m": EVA})
    ok(mark(client, TOM, oid, EVA))  # hat abgesagt und kam doch
    ok(mark(client, TOM, oid, MIA))  # ohne Zusage, aber in der Gruppe
    private = make(owner, now() - 2 * HOUR, visibility="private", invitees=(PIA,))
    ok(mark(client, TOM, private, PIA))
    assert code(mark(client, TOM, private, MIA)) == "not_in_audience"
    club = make(owner, now() - 2 * HOUR, visibility="club")
    ok(mark(client, TOM, club, EVA))
    gone = uuid7()
    MEMBERS.append(gone)
    with owner.begin() as c:
        add_member(c, gone, "Pytest Weg", "inactive")
    assert code(mark(client, TOM, club, gone)) == "not_in_audience"


def test_take_back(owner, client):
    """`present: null` nimmt den Eintrag zurück, auch wenn es keinen gibt und die Person nicht mehr dazugehört."""
    oid = make(owner, now() - 2 * HOUR)
    ok(mark(client, TOM, oid, MIA))
    assert ok(mark(client, TOM, oid, MIA, None))["present"] is None
    assert entries(owner, oid) == {}
    ok(mark(client, TOM, oid, MIA, None))
    ok(mark(client, TOM, oid, EVA, None))


def test_cancelled_occurrence(owner, client):
    oid = make(owner, now() - 2 * HOUR)
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": oid})
    assert code(mark(client, TOM, oid, MIA)) == "occurrence_cancelled"


# ---------------------------------------------------------------- Zeitfenster


def test_window(owner, client):
    """Ab 60 Minuten vor Beginn bis 14 Tage nach dem Ende."""
    soon = timedelta(minutes=2)
    assert code(mark(client, TOM, make(owner, now() + HOUR + soon), MIA)) == "attendance_too_early"
    ok(mark(client, TOM, make(owner, now() + HOUR - soon), MIA))
    # mehrtägig: Es zählt das Ende
    ok(mark(client, TOM, make(owner, now() - timedelta(days=16), hours=49), MIA))
    ok(mark(client, TOM, make(owner, now() - timedelta(days=14) - HOUR + soon), MIA))
    assert code(mark(client, TOM, make(owner, now() - timedelta(days=14) - HOUR - soon), MIA)) == "attendance_closed"


def test_offline_marks_count_from_capture(owner, client):
    """Offline erfasst: Der Zeitpunkt der Erfassung zählt, Eingang und Erfassung stehen beide in der Zeile."""
    oid = make(owner, now() - timedelta(days=17))
    at = now() - timedelta(days=5)
    ok(mark(client, TOM, oid, MIA, at=at))
    row = one(owner, "SELECT marked_at, received_at FROM attendance WHERE occurrence_id = :o", o=oid)
    assert abs(row.marked_at - at) < timedelta(seconds=1)
    assert now() - row.received_at < timedelta(minutes=1)
    # ebenso spät eingetroffen, aber erst nach Ablauf erfasst
    assert code(mark(client, TOM, oid, OLE, at=now() - timedelta(days=1))) == "attendance_closed"


def test_window_cannot_be_bypassed(owner, client):
    """Eine verstellte Uhr hilft höchstens sieben Tage: danach nimmt der Server nichts mehr an. In die Zukunft oder vor
    die Öffnung datieren geht nicht."""
    old = make(owner, now() - timedelta(days=22, hours=2))
    assert code(mark(client, TOM, old, MIA, at=now() - timedelta(days=20))) == "attendance_closed"
    future = make(owner, now() + timedelta(days=3))
    assert code(mark(client, TOM, future, MIA, at=now() + timedelta(days=3))) == "attendance_too_early"
    running = make(owner, now() - HOUR, hours=2)
    assert code(mark(client, TOM, running, MIA, at=now() - 3 * HOUR)) == "attendance_too_early"
    ok(mark(client, TOM, running, MIA, at=now() + 3 * HOUR))  # Uhr geht vor: gekappt, nicht verloren
    assert one(owner, "SELECT marked_at FROM attendance WHERE occurrence_id = :o", o=running).marked_at <= now()
    r = cmd(client, TOM, "attendance.set", {"occurrence_id": str(running), "member_id": str(MIA), "present": True,
                                            "marked_at": "2026-01-01T10:00:00"})
    assert code(r) == "invalid_command"  # ohne Zeitzone


@pytest.mark.parametrize("state", ["cancelled", "moved", "closed"])
def test_correct_existing_entries_any_time(owner, client, state):
    """Berichtigung (Art. 16 DSGVO): Ein vorhandener Eintrag lässt sich auch nach Absage, Verlegung und Fristende ändern
    und löschen; neue gehen dann nicht."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    ok(mark(client, TOM, oid, MIA))
    change = {"cancelled": "cancelled_at = now()",
              "moved": "start_at = now() + interval '5 days', end_at = now() + interval '5 days 1 hour'",
              "closed": "start_at = now() - interval '60 days', end_at = now() - interval '59 days'"}[state]
    refused = {"cancelled": "occurrence_cancelled", "moved": "attendance_too_early",
               "closed": "attendance_closed"}[state]
    with owner.begin() as c:
        c.execute(text(f"UPDATE occurrence SET {change} WHERE id = :o"), {"o": oid})
        if state == "closed":
            c.execute(text("UPDATE attendance SET marked_at = now() - interval '59 days' WHERE occurrence_id = :o"),
                      {"o": oid})
    assert code(mark(client, TOM, oid, OLE)) == refused
    assert code(mark(client, MIA, oid, MIA, None)) == "forbidden"
    ok(mark(client, ADA, oid, MIA, False))
    assert entries(owner, oid) == {MIA: False}
    ok(mark(client, TOM, oid, MIA, None))
    assert entries(owner, oid) == {}
    assert code(mark(client, TOM, oid, MIA)) == refused


def test_older_mark_after_take_back(owner, client, api_engine):
    """Eine Rücknahme gilt auch gegen ältere Einträge, die erst danach eintreffen; ein späterer trägt wieder ein."""
    oid = make(owner, now() - 3 * HOUR, visibility="club")
    ok(mark(client, ADA, oid, MIA, True, at=now() - timedelta(minutes=30)))
    ok(mark(client, TOM, oid, MIA, None, at=now() - timedelta(minutes=10)))
    r = ok(mark(client, ADA, oid, MIA, True, at=now() - timedelta(minutes=20)))
    assert (r["present"], r["stale"]) == (None, True) and entries(owner, oid) == {}
    count = text("SELECT count(*) FROM attendance_withdrawn WHERE occurrence_id = :o")
    for who, n in ((TOM, 1), (ADA, 1), (MIA, 0)):
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            assert c.execute(count, {"o": oid}).scalar() == n
    ok(mark(client, ADA, oid, MIA, True, at=now() - timedelta(minutes=5)))
    assert entries(owner, oid) == {MIA: True}
    with owner.connect() as c:
        assert c.execute(count, {"o": oid}).scalar() == 0


def test_take_back_without_entry_counts(owner, client):
    """Eine Rücknahme gilt auch, wenn sie vor dem Eintrag eintrifft oder keiner mehr da ist; die späteste zählt."""
    oid = make(owner, now() - 3 * HOUR, visibility="club")

    def at(minutes: int) -> datetime:
        return now() - timedelta(minutes=minutes)

    ok(mark(client, TOM, oid, MIA, None, at=at(20)))
    assert ok(mark(client, ADA, oid, MIA, at=at(30)))["stale"] is True
    ok(mark(client, TOM, oid, MIA, None, at=at(5)))
    ok(mark(client, ADA, oid, MIA, None, at=at(15)))
    assert ok(mark(client, ADA, oid, MIA, at=at(10)))["stale"] is True and entries(owner, oid) == {}
    ok(mark(client, ADA, oid, MIA, at=at(2)))
    assert entries(owner, oid) == {MIA: True}


def test_take_back_without_entry_notes_only_what_could_count(owner, client):
    """Vermerkt wird nur, wogegen noch ein älterer Eintrag käme: nicht nach der Frist, nicht für Unbeteiligte."""
    old = make(owner, now() - timedelta(days=30), visibility="club")
    private = make(owner, now() - 2 * HOUR, visibility="private", invitees=(MIA,))
    ok(mark(client, TOM, old, MIA, None))
    ok(mark(client, TOM, private, OLE, None))
    ok(mark(client, TOM, private, uuid7(), None))
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM attendance_withdrawn WHERE occurrence_id = ANY(:o)"),
                         {"o": [old, private]}).scalar() == 0


def test_withdrawals_are_forgotten(owner, client):
    """Gemerkt nur, solange noch ältere Einträge angenommen würden; beim Anonymisieren sofort."""
    oid = make(owner, now() - 2 * HOUR)
    ok(mark(client, TOM, oid, MIA))
    ok(mark(client, TOM, oid, MIA, None))
    count = text("SELECT count(*) FROM attendance_withdrawn WHERE occurrence_id = :o")
    with owner.connect() as c, c.begin() as t:
        lifecycle.retention(c, now() + timedelta(days=20))
        assert c.execute(count, {"o": oid}).scalar() == 1
        lifecycle.retention(c, now() + timedelta(days=22))
        assert c.execute(count, {"o": oid}).scalar() == 0
        t.rollback()
    assert "attendance_withdrawn" in lifecycle.OWN_ROWS


def test_later_capture_wins(owner, client):
    """Zwei Verantwortliche: Es gilt die spätere Erfassung, nicht der spätere Eingang."""
    oid = make(owner, now() - 3 * HOUR, visibility="club")
    ok(mark(client, TOM, oid, MIA, True, at=now() - timedelta(minutes=10)))
    assert ok(mark(client, ADA, oid, MIA, False, at=now() - timedelta(minutes=30))) == {
        "id": str(stable("attendance", oid, MIA)), "present": True, "stale": True}
    assert ok(mark(client, ADA, oid, MIA, None, at=now() - timedelta(minutes=30)))["stale"] is True
    assert entries(owner, oid) == {MIA: True}
    ok(mark(client, ADA, oid, MIA, False, at=now() - timedelta(minutes=5)))
    assert entries(owner, oid) == {MIA: False}


def test_idempotent_and_same_id_as_app(owner, client):
    oid = make(owner, now() - 2 * HOUR)
    key = uuid7()
    first = ok(mark(client, TOM, oid, MIA, key=key))
    ok(mark(client, TOM, oid, MIA, False))
    assert ok(mark(client, TOM, oid, MIA, key=key)) == first
    assert entries(owner, oid) == {MIA: False}
    # denselben Wert prüft packages/core/src/ids.test.ts
    a, b = UUID("0a000000-0000-4000-8000-000000000001"), UUID("0b000000-0000-4000-8000-000000000002")
    assert str(stable("attendance", a, b)) == "69e33baf-df65-51dd-9afb-5bef3c5a5366"


def test_occurrence_with_attendance_is_not_deleted(owner, client, api_engine):
    """Auch wenn niemand zugesagt hat: Löschen verlöre die Einträge, Absagen geht."""
    oid = make(owner, now() - 2 * HOUR)
    ok(mark(client, TOM, oid, MIA))
    assert code(cmd(client, TOM, "occurrence.delete", {"occurrence_id": str(oid)})) == "has_dependencies"
    # Serienabgleich: bekommt es auch gesagt, wer die Einträge nicht lesen darf, und sagt dann ab statt zu löschen
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(OLE)})
        eid = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": oid}).scalar_one()
        assert c.execute(text("SELECT count(*) FROM attendance WHERE occurrence_id = :o"), {"o": oid}).scalar() == 0
        assert [e.has_dependencies for e in events.existing(c, eid)] == [True]


# ---------------------------------------------------------------- Frist, Anonymisierung, Export, Archiv


def total(c, oid: UUID) -> tuple | None:
    r = c.execute(text("SELECT present, absent FROM attendance_total WHERE id = :o"), {"o": oid}).one_or_none()
    return tuple(r) if r else None


def test_retention_keeps_only_the_number(owner):
    """24 Monate nach dem Termin bleibt die Zahl; ein zweiter Lauf ändert nichts. Alles zurückgerollt."""
    old, recent = make(owner, now() - timedelta(days=731)), make(owner, now() - timedelta(days=729))
    with owner.connect() as c:
        t = c.begin()
        try:
            for oid in (old, recent):
                insert(c, oid, MIA)
                insert(c, oid, OLE)
                insert(c, oid, EVA, False)
            assert lifecycle.retention(c)["attendance"] >= 3
            assert total(c, old) == (2, 1) and total(c, recent) is None
            count = text("SELECT count(*) FROM attendance WHERE occurrence_id = :o")
            assert c.execute(count, {"o": old}).scalar() == 0
            assert c.execute(count, {"o": recent}).scalar() == 3
            lifecycle.retention(c)
            assert total(c, old) == (2, 1)
        finally:
            t.rollback()


def test_anonymize_keeps_the_number_once(owner):
    """Austritt: Die Einträge der Person gehen, die Zahl bleibt und wächst nach der Frist nicht doppelt."""
    mid, oid = uuid7(), make(owner, now() - timedelta(days=100))
    with owner.connect() as c:
        t = c.begin()
        try:
            add_member(c, mid, "Pytest Austritt", "active")
            insert(c, oid, mid)
            insert(c, oid, MIA, False)
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :i"), {"i": mid})
            c.execute(text("UPDATE member SET deactivated_at = now() - interval '31 days' WHERE id = :i"), {"i": mid})
            assert lifecycle.anonymize_member(c, mid) is not None
            assert c.execute(text("SELECT count(*) FROM attendance WHERE member_id = :i"), {"i": mid}).scalar() == 0
            assert total(c, oid) == (1, 0)
            lifecycle.retention(c, now() + timedelta(days=700))
            assert total(c, oid) == (1, 1)
        finally:
            t.rollback()


def test_export_contains_own_entries_only(owner, client):
    oid = make(owner, now() - 2 * HOUR)
    ok(mark(client, TOM, oid, MIA))
    ok(mark(client, TOM, oid, OLE, False))
    with owner.connect() as c:
        rows = [r for r in lifecycle.build_export(c, MIA)["anwesenheit.json"] if r["termin"] == "Pytest-Anwesenheit"]
        want = c.execute(text("SELECT count(*) FROM attendance a JOIN occurrence o ON o.id = a.occurrence_id "
                              "WHERE a.member_id = :m AND o.event_id = ANY(:e)"), {"m": MIA, "e": EVENTS}).scalar()
    assert len(rows) == want >= 1
    assert set(rows[0]) == {"termin", "start_at", "anwesend", "erfasst_am", "eingegangen_am"}
    assert "anwesenheit.json" in lifecycle.README


def archived(client, who: UUID, oid: UUID) -> dict:
    r = client.get(f"/api/v1/calendar/occurrences/{oid}", headers=auth(who))
    assert r.status_code == 200, r.text
    return r.json()


def test_archive_shows_the_number_to_those_who_may(owner, client):
    """Zahl aus Einträgen und den schon gelöschten; andere sehen auch keine Null."""
    oid = make(owner, now() - 2 * HOUR, visibility="club")
    assert archived(client, TOM, oid)["attendance"] is None  # nichts eingetragen
    ok(mark(client, TOM, oid, MIA))
    with owner.begin() as c:
        c.execute(text("INSERT INTO attendance_total (id, present, absent) VALUES (:o, 4, 1)"), {"o": oid})
    for who in (TOM, ADA):
        assert archived(client, who, oid)["attendance"] == {"present": 5, "absent": 1}
    for who in (MIA, OLE):
        assert archived(client, who, oid)["attendance"] is None


def test_table_rights(owner):
    """Frist und Anonymisierung laufen als cf_worker; die Zahl liest die API nur, der Sync gar nicht."""
    with owner.connect() as c:
        def may(role: str, table: str, right: str) -> bool:
            return c.execute(text("SELECT has_table_privilege(:r, :t, :p)"),
                             {"r": role, "t": table, "p": right}).scalar()

        assert all(may("cf_worker", t, r) for t, r in (("attendance", "SELECT"), ("attendance", "DELETE"),
                                                       ("attendance_total", "INSERT"), ("attendance_total", "UPDATE")))
        assert may("cf_api", "attendance_total", "SELECT")
        assert not any(may("cf_api", "attendance_total", r) for r in ("INSERT", "UPDATE", "DELETE"))
        assert not may("cf_powersync", "attendance_total", "SELECT")
        published = c.execute(text("SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync'")).scalars()
        assert {"attendance"} == {t for t in published if t.startswith("attendance")}
