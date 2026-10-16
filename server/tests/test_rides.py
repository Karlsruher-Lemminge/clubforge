"""Mitfahrten über die HTTP-API: anbieten, mitfahren, Plätze unter Konkurrenz, ändern, absagen, Terminabsage,
Benachrichtigungen und Fahrt-Chat (SPEC.md F-RIDE-01…04, SPEC-v2 § 4.5). Die Rechte-Gleichheit von authz.py, RLS und
Sync prüft test_contract.py anhand der Seed-Daten (`seed rides`).

Die Termine liegen im Rudel „schwimmen“ (Tom, Mia, Ole sind Mitglied, Eva und Pia nicht). Benachrichtigungen kommen
über den laufenden Worker (wait_dispatched) und werden nach Typ (Regel) und Person geprüft."""

import threading
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.chats import ride_chat_id
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for
from .test_chats import cmd, code, ok, one, send, wait_dispatched

TOM, MIA, OLE, EVA = (PERSONAS[k] for k in ("tom", "mia", "ole", "eva"))
EVENTS: list[UUID] = []


def test_ids_match_the_app():
    """Dieselben Werte prüft packages/core/src/ids.test.ts."""
    a, b = UUID("0a000000-0000-4000-8000-000000000001"), UUID("0b000000-0000-4000-8000-000000000002")
    assert str(ride_chat_id(a)) == "7178c206-0968-5060-bb58-dbd70b6fda67"
    assert str(stable("ride_passenger", a, b)) == "51fe6835-d073-5016-8562-418e4d4e6b6a"


@pytest.fixture(scope="module", autouse=True)
def _no_blocks(owner):
    """Blockaden zwischen den Personas, etwa übrig aus einem abgebrochenen E2E-Lauf, lassen Mitfahren mit
    ride_unavailable scheitern: für dieses Modul beiseitelegen, danach unverändert zurück (auch die aus dem Seed)."""
    ids = list(PERSONAS.values())
    with owner.begin() as c:
        saved = c.execute(text("DELETE FROM member_block WHERE member_id = ANY(:p) AND blocked_member_id = ANY(:p) "
                               "RETURNING id, member_id, blocked_member_id, created_at"), {"p": ids}).mappings().all()
    yield
    with owner.begin() as c:
        for r in saved:
            c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id, created_at) "
                           "VALUES (:id, :member_id, :blocked_member_id, :created_at) ON CONFLICT DO NOTHING"), dict(r))


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        occs = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
        rides = [r[0] for r in c.execute(text("SELECT id FROM ride WHERE occurrence_id = ANY(:o)"), {"o": occs})]
        convs = [r[0] for r in c.execute(text("SELECT id FROM conversation WHERE ride_id = ANY(:r)"), {"r": rides})]
        urls = [f"/termin/{o}" for o in occs] + [f"/chats/{x}" for x in convs]
        p = {"e": EVENTS, "o": occs, "r": rides, "c": convs, "u": urls}
        for sql in ("DELETE FROM notification WHERE target_url = ANY(:u)",
                    "DELETE FROM notification_delivery WHERE target_url = ANY(:u)",
                    "DELETE FROM message_reaction WHERE conversation_id = ANY(:c)",
                    "DELETE FROM message WHERE conversation_id = ANY(:c)",
                    "DELETE FROM conversation WHERE id = ANY(:c)",
                    "DELETE FROM ride_passenger WHERE ride_id = ANY(:r)",
                    "DELETE FROM ride WHERE id = ANY(:r)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_invitee WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:e) OR aggregate_id = ANY(:o) "
                    "OR aggregate_id = ANY(:r) OR aggregate_id = ANY(:c)"):
            c.execute(text(sql), p)


def make_occurrence(owner, hours: float = 72, participants: str = "all", invitees: tuple[UUID, ...] = ()) -> UUID:
    """Termin im Rudel „schwimmen“ (mit `invitees` privat), Beginn in `hours` Stunden, Tom verantwortlich."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(hours=hours)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, participants_visibility,
                                             created_by)
                          VALUES (:e, 'Pytest-Mitfahrt', :s, 60, :v, :pv, :tom)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "v": "private" if invitees else "rudel",
                   "pv": participants, "tom": TOM})
        if not invitees:
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": stable("rudel", "schwimmen")})
        for m in invitees:
            c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": m})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": TOM})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    return oid


def start_of(owner, oid: UUID) -> datetime:
    return one(owner, "SELECT start_at FROM occurrence WHERE id = :o", o=oid).start_at


def offer(client, owner, who: UUID, oid: UUID, seats: int = 2, rid: UUID | None = None, key: UUID | None = None,
          **extra):
    rid = rid or uuid7()
    depart = start_of(owner, oid) - timedelta(hours=1)
    payload = {"id": str(rid), "occurrence_id": str(oid), "depart_at": depart.isoformat(),
               "meeting_point": "Parkplatz Hallenbad", "seats": seats, **extra}
    return rid, cmd(client, who, "ride.offer", payload, key)


def join(client, who: UUID, rid: UUID, key: UUID | None = None):
    return cmd(client, who, "ride.join", {"ride_id": str(rid)}, key)


def passengers(owner, rid: UUID) -> set[UUID]:
    with owner.connect() as c:
        return {r[0] for r in c.execute(text("SELECT member_id FROM ride_passenger WHERE ride_id = :r"), {"r": rid})}


def events_of(owner, rid: UUID) -> list[str]:
    with owner.connect() as c:
        return [r[0] for r in c.execute(text("SELECT type FROM domain_event WHERE aggregate_id = :r ORDER BY seq"),
                                        {"r": rid})]


def others_in_rudel(owner, n: int) -> list[UUID]:
    with owner.connect() as c:
        return [r[0] for r in c.execute(
            text("""SELECT rm.member_id FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
                    WHERE rm.rudel_id = :r AND m.status = 'active' AND NOT (rm.member_id = ANY(:p))
                    ORDER BY rm.member_id LIMIT :n"""),
            {"r": stable("rudel", "schwimmen"), "p": list(PERSONAS.values()), "n": n})]


def bells(owner, oid: UUID, rule: str) -> dict[UUID, list[str]]:
    out: dict[UUID, list[str]] = {}
    with owner.connect() as c:
        for r in c.execute(text("SELECT member_id, body FROM notification WHERE target_url = :u AND type = :t"),
                           {"u": f"/termin/{oid}", "t": rule}):
            out.setdefault(r.member_id, []).append(r.body)
    return out


def wait_for(fn, timeout: float = 15.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if fn():
            return
        time.sleep(0.2)
    raise AssertionError("Zustand nicht rechtzeitig erreicht")


def as_member(api_engine, m: UUID, sql: str, **p) -> list:
    """Abfrage als cf_api im Kontext des Mitglieds (RLS)."""
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
        return c.execute(text(sql), p).all()


# ---------------------------------------------------------------- Anbieten (F-RIDE-01)


def test_offer_rights_and_idempotence(client, owner):
    oid = make_occurrence(owner)
    _, r = offer(client, owner, EVA, oid)
    assert r.status_code == 404  # Eva sieht den Termin nicht
    rid, key = uuid7(), uuid7()
    _, r = offer(client, owner, TOM, oid, rid=rid, key=key, note="  Platz für Ski  ", place_id=None)
    assert ok(r) == {"id": str(rid)}
    row = one(owner, "SELECT driver_id, seats, note, status, meeting_point FROM ride WHERE id = :r", r=rid)
    assert (row.driver_id, row.seats, row.note, row.status) == (TOM, 2, "Platz für Ski", "active")
    assert ok(offer(client, owner, TOM, oid, rid=rid, key=key)[1]) == {"id": str(rid)}  # gleicher Schlüssel
    assert ok(offer(client, owner, TOM, oid, rid=rid)[1])["duplicate"]  # gleiche ID, neuer Schlüssel
    assert code(offer(client, owner, MIA, oid, rid=rid)[1]) == "conflict"  # fremde ID
    # F-RIDE-01 AK2: höchstens eine aktive Fahrt je Person und Termin
    assert code(offer(client, owner, TOM, oid)[1]) == "already_driving"
    assert events_of(owner, rid) == ["RideOffered"]


def test_offer_validation_and_cancelled_occurrence(client, owner):
    oid = make_occurrence(owner)
    assert code(offer(client, owner, MIA, oid, seats=9)[1]) == "invalid_command"
    assert code(offer(client, owner, MIA, oid, seats=0)[1]) == "invalid_command"
    assert code(offer(client, owner, MIA, oid, meeting_point="   ")[1]) == "invalid_command"
    assert code(offer(client, owner, MIA, oid, note="x" * 301)[1]) == "invalid_command"
    naive = (start_of(owner, oid) - timedelta(hours=1)).replace(tzinfo=None).isoformat()
    assert code(offer(client, owner, MIA, oid, depart_at=naive)[1]) == "invalid_command"
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Test' WHERE id = :o"), {"o": oid})
    assert code(offer(client, owner, MIA, oid)[1]) == "occurrence_cancelled"


# ---------------------------------------------------------------- Mitfahren, aussteigen, entfernen (F-RIDE-02)


def test_join_leave_and_remove(client, owner):
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid, seats=2)
    ok(r)
    third = others_in_rudel(owner, 1)[0]
    assert join(client, EVA, rid).status_code == 404  # Eva sieht die Fahrt nicht
    assert code(join(client, TOM, rid)) == "own_ride"
    pid = ok(join(client, MIA, rid))["id"]
    assert pid == str(stable("ride_passenger", rid, MIA))
    assert ok(join(client, MIA, rid))["duplicate"]
    # Wer mitfährt, bietet zum selben Termin keine eigene Fahrt an
    assert code(offer(client, owner, MIA, oid)[1]) == "already_passenger"
    ok(join(client, OLE, rid))
    r = join(client, third, rid)
    assert (code(r), r.json()["detail"]) == ("ride_full", "Fahrt ist inzwischen voll")
    assert passengers(owner, rid) == {MIA, OLE}
    # F-RIDE-03 AK1: Plätze nicht unter die Mitfahrenden; ändern darf nur, wer fährt
    assert code(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "seats": 1})) == "seats_below_passengers"
    assert code(cmd(client, MIA, "ride.update", {"ride_id": str(rid), "seats": 3})) == "forbidden"
    # aussteigen und entfernen sind idempotent
    assert ok(cmd(client, MIA, "ride.leave", {"ride_id": str(rid)})) == {"left": True}
    assert ok(cmd(client, MIA, "ride.leave", {"ride_id": str(rid)})) == {"left": False}
    payload = {"ride_id": str(rid), "member_id": str(OLE)}
    assert code(cmd(client, OLE, "ride.remove_passenger", payload)) == "forbidden"
    assert ok(cmd(client, TOM, "ride.remove_passenger", payload)) == {"removed": True}
    assert ok(cmd(client, TOM, "ride.remove_passenger", payload)) == {"removed": False}
    assert passengers(owner, rid) == set()
    assert events_of(owner, rid) == ["RideOffered", "RidePassengerJoined", "RidePassengerJoined",
                                     "RidePassengerLeft", "RidePassengerRemoved"]


def test_join_replay_with_same_key_does_not_rebook(client, owner):
    """Gleicher Idempotency-Key: dieselbe Antwort, ohne den Platz erneut zu buchen."""
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid)
    ok(r)
    key = uuid7()
    first = ok(join(client, MIA, rid, key))
    ok(cmd(client, MIA, "ride.leave", {"ride_id": str(rid)}))
    assert ok(join(client, MIA, rid, key)) == first
    assert passengers(owner, rid) == set()


def test_concurrent_joins_for_the_last_seat(client, owner):
    """Sechs gleichzeitige Joins auf einen Platz: genau einer bekommt ihn, alle anderen „Fahrt ist inzwischen voll“.
    Die Fahrt ist dabei gesperrt, bis alle Anfragen warten (Platzvergabe nur auf dem Server, SPEC-v2 § 4.5)."""
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid, seats=1)
    ok(r)
    people = [MIA, OLE, *others_in_rudel(owner, 4)]
    results: dict[UUID, object] = {}
    with owner.connect() as lock:
        tx = lock.begin()
        lock.execute(text("SELECT 1 FROM ride WHERE id = :r FOR UPDATE"), {"r": rid})
        threads = [threading.Thread(target=lambda m=m: results.__setitem__(m, join(client, m, rid))) for m in people]
        for t in threads:
            t.start()
        time.sleep(1.5)  # alle Anfragen hängen an der Sperre
        assert not results
        tx.commit()
        for t in threads:
            t.join(30)
    assert sorted(r.status_code for r in results.values()) == [202] + [409] * 5
    assert {code(r) for r in results.values() if r.status_code == 409} == {"ride_full"}
    assert len(passengers(owner, rid)) == 1


# ---------------------------------------------------------------- Ändern und absagen (F-RIDE-03)


def test_update_and_cancel(client, owner):
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid, seats=3)
    ok(r)
    ok(join(client, MIA, rid))
    later = (start_of(owner, oid) - timedelta(minutes=30)).isoformat()
    res = ok(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "depart_at": later, "note": "Mit Dachbox",
                                              "seats": 3}))
    assert res == {"changed": ["depart_at", "note"]}
    assert ok(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "note": "Mit Dachbox"})) == {"changed": []}
    assert code(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "meeting_point": None})) == "invalid_command"
    assert code(cmd(client, MIA, "ride.cancel", {"ride_id": str(rid)})) == "forbidden"
    assert ok(cmd(client, TOM, "ride.cancel", {"ride_id": str(rid), "reason": "Auto kaputt"}))["status"] == "cancelled"
    assert ok(cmd(client, TOM, "ride.cancel", {"ride_id": str(rid)}))["duplicate"]
    row = one(owner, "SELECT status, cancel_reason, cancelled_at FROM ride WHERE id = :r", r=rid)
    assert (row.status, row.cancel_reason) == ("cancelled", "Auto kaputt") and row.cancelled_at is not None
    assert passengers(owner, rid) == {MIA}  # bleibt mit „abgesagt“ sichtbar (AK2)
    assert code(join(client, OLE, rid)) == "ride_cancelled"
    assert code(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "seats": 4})) == "ride_cancelled"
    # nach der Absage darf Tom wieder anbieten; Mia steckt nur noch in einer abgesagten Fahrt
    ok(offer(client, owner, TOM, oid)[1])
    ok(offer(client, owner, MIA, oid)[1])
    assert events_of(owner, rid) == ["RideOffered", "RidePassengerJoined", "RideUpdated", "RideCancelled"]


def test_occurrence_with_rides_cannot_be_deleted(client, owner):
    oid = make_occurrence(owner)
    ok(offer(client, owner, MIA, oid)[1])
    assert code(cmd(client, TOM, "occurrence.delete", {"occurrence_id": str(oid)})) == "has_dependencies"


def test_occurrence_cancel_marks_rides_and_informs_drivers(client, owner):
    """F-RIDE-03 AK3 über den Worker: Terminabsage → „Termin abgesagt“, Rücknahme → wieder aktiv. Fahrer:in und
    Mitfahrende bekommen die Terminabsage, auch ohne eigene Zusage (SPEC.md § 5)."""
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, MIA, oid)
    ok(r)
    ok(join(client, OLE, rid))
    status = lambda: one(owner, "SELECT status FROM ride WHERE id = :r", r=rid).status  # noqa: E731
    ok(cmd(client, TOM, "occurrence.cancel", {"occurrence_id": str(oid), "reason": "Halle belegt"}))
    wait_for(lambda: status() == "event_cancelled")
    wait_dispatched(owner, oid)
    got = bells(owner, oid, "occurrence_cancelled")
    assert set(got) == {MIA, OLE}
    assert "Deine Fahrt" in got[MIA][0] and "Deine Fahrt" not in got[OLE][0]
    assert code(join(client, others_in_rudel(owner, 1)[0], rid)) == "ride_cancelled"
    ok(cmd(client, TOM, "occurrence.uncancel", {"occurrence_id": str(oid)}))
    wait_for(lambda: status() == "active")
    wait_dispatched(owner, oid)
    assert set(bells(owner, oid, "occurrence_uncancelled")) == {MIA, OLE}


# ---------------------------------------------------------------- Benachrichtigungen (SPEC.md § 5)


def test_ride_notifications(client, owner):
    oid = make_occurrence(owner)
    third = others_in_rudel(owner, 1)[0]
    with owner.begin() as c:
        for m in (MIA, OLE, third, TOM):
            c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                              VALUES (:i, :o, :m, 'going', :m)"""),
                      {"i": stable("commitment", oid, m), "o": oid, "m": m})
    # Ole fährt schon bei jemand anderem mit, bekommt also keine „Neue Mitfahrt“
    other, r = offer(client, owner, third, oid, seats=1)
    ok(r)
    ok(join(client, OLE, other))
    rid, r = offer(client, owner, TOM, oid, seats=3)
    ok(r)
    wait_dispatched(owner, rid)
    # Zusage „dabei“ ohne eigene Fahrt: Mia; nicht Tom selbst, nicht die dritte Person (fährt), nicht Ole (fährt mit)
    news = bells(owner, oid, "carpool_new")
    assert {m for m, bodies in news.items() if any(b.startswith("Pytest-Mitfahrt: Tom fährt") for b in bodies)} == {MIA}
    ok(join(client, MIA, rid))
    ok(cmd(client, MIA, "ride.leave", {"ride_id": str(rid)}))
    ok(join(client, MIA, rid))
    wait_dispatched(owner, rid)
    joined = bells(owner, oid, "carpool_joined")
    assert len(joined[TOM]) == 3 and set(joined) == {TOM, third}  # die dritte Person: Oles Einstieg
    ok(cmd(client, TOM, "ride.update", {"ride_id": str(rid), "meeting_point": "Bahnhof"}))
    wait_dispatched(owner, rid)
    changed = bells(owner, oid, "carpool_changed")
    assert set(changed) == {MIA} and "ab Bahnhof" in changed[MIA][0]
    ok(cmd(client, third, "ride.remove_passenger", {"ride_id": str(other), "member_id": str(OLE)}))
    ok(cmd(client, TOM, "ride.cancel", {"ride_id": str(rid), "reason": "Krank"}))
    wait_dispatched(owner, rid)
    wait_dispatched(owner, other)
    cancelled = bells(owner, oid, "carpool_cancelled")
    assert set(cancelled) == {MIA, OLE} and "Krank" in cancelled[MIA][0]
    with owner.connect() as c:  # Abfahrt in 71 h: nicht dringend
        prio = {r[0] for r in c.execute(text("""SELECT priority FROM notification_delivery
                                                WHERE target_url = :u AND rule_key = 'carpool_cancelled'"""),
                                        {"u": f"/termin/{oid}"})}
    assert prio == {"normal"}


def test_cancel_soon_is_high_priority(client, owner):
    """Fahrt abgesagt / ich wurde entfernt: Priorität hoch, wenn die Abfahrt in weniger als 12 Stunden ist."""
    oid = make_occurrence(owner, hours=6)
    rid, r = offer(client, owner, TOM, oid)
    ok(r)
    ok(join(client, MIA, rid))
    ok(join(client, OLE, rid))
    ok(cmd(client, TOM, "ride.remove_passenger", {"ride_id": str(rid), "member_id": str(OLE)}))
    ok(cmd(client, TOM, "ride.cancel", {"ride_id": str(rid)}))
    wait_dispatched(owner, rid)
    with owner.connect() as c:
        rows = c.execute(text("""SELECT member_id, priority FROM notification_delivery
                                 WHERE target_url = :u AND rule_key = 'carpool_cancelled'"""),
                         {"u": f"/termin/{oid}"}).all()
    assert {m for m, _ in rows} == {MIA, OLE} and {p for _, p in rows} == {"high"}


# ---------------------------------------------------------------- Fahrt-Chat (F-RIDE-04)


def test_ride_chat_visibility_and_leaving(client, owner, api_engine):
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid, seats=3)
    ok(r)
    ok(join(client, MIA, rid))
    cid = ride_chat_id(rid)
    # nur Beteiligte legen den Chat an; Ole sieht die Fahrt, fährt aber (noch) nicht mit
    assert code(send(client, OLE, cid, ride_id=str(rid))[1]) == "forbidden"
    assert send(client, EVA, cid, ride_id=str(rid))[1].status_code == 404
    assert code(send(client, MIA, cid, ride_id=str(uuid7()))[1]) == "invalid_command"
    first, r = send(client, MIA, cid, "Wo treffen wir uns?", ride_id=str(rid))
    ok(r)
    assert one(owner, "SELECT kind, ride_id FROM conversation WHERE id = :c", c=cid) == ("ride", rid)
    # Wer neu einsteigt, liest den bisherigen Verlauf mit
    ok(join(client, OLE, rid))
    second, r = send(client, OLE, cid, "Bin dabei")
    ok(r)
    ok(cmd(client, OLE, "ride.leave", {"ride_id": str(rid)}))
    # AK2: Wer aussteigt, schreibt nicht mehr und bekommt keine neuen Nachrichten, die bisherigen bleiben lesbar
    assert code(send(client, OLE, cid, "Noch da?")[1]) == "forbidden"
    third, r = send(client, TOM, cid, "Dann zu zweit")
    ok(r)
    seen = lambda m: {x[0] for x in as_member(api_engine, m, "SELECT id FROM message WHERE conversation_id = :c",  # noqa: E731
                                               c=cid)}
    assert seen(OLE) == {first, second}
    assert seen(MIA) == {first, second, third}
    assert seen(EVA) == set()
    history = client.get(f"/api/v1/conversations/{cid}/messages",
                         headers={"Authorization": f"Bearer {token_for(OLE)}"}).json()["messages"]
    assert {UUID(m["id"]) for m in history} == {first, second}
    readers = {x[0] for x in owner.connect().execute(text("SELECT cf_conversation_readers(:c)"), {"c": cid})}
    assert readers == {TOM, MIA}
    # wieder einsteigen: die Nachricht aus der Zwischenzeit bleibt verborgen, neue kommen wieder an
    ok(join(client, OLE, rid))
    fourth, r = send(client, MIA, cid, "Willkommen zurück")
    ok(r)
    assert seen(OLE) == {first, second, fourth}
    # Benachrichtigung: Fahrt-Chat ist für alle Beteiligten abonniert (F-CHAT-01 „immer“)
    wait_dispatched(owner, cid)
    with owner.connect() as c:
        got = {r[0] for r in c.execute(text("""SELECT DISTINCT member_id FROM notification_delivery
                                               WHERE target_url = :u AND rule_key = 'chat_message'"""),
                                       {"u": f"/chats/{cid}"})}
    assert TOM in got


def test_ride_chat_ttl_by_driver_only(client, owner):
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid)
    ok(r)
    ok(join(client, MIA, rid))
    cid = ride_chat_id(rid)
    payload = {"conversation_id": str(cid), "ttl_days": 7, "ride_id": str(rid)}
    assert code(cmd(client, MIA, "conversation.set_message_ttl", payload)) == "forbidden"
    assert ok(cmd(client, TOM, "conversation.set_message_ttl", payload)) == {"ttl_days": 7}



# ---------------------------------------------------------------- Review (Migration 0019)


def test_own_ride_keeps_the_occurrence_visible(client, owner, api_engine):
    """Wer fährt oder mitfährt, sieht den Termin weiter, auch wenn die Einladung wegfällt (wie mit einer Zusage):
    Aussteigen, Ändern und Absagen gehen, Benachrichtigungen zum Termin kommen nur, solange die Person ihn sieht."""
    oid = make_occurrence(owner, invitees=(MIA, OLE))
    rid, r = offer(client, owner, MIA, oid)
    ok(r)
    ok(join(client, OLE, rid))
    with owner.begin() as c:
        c.execute(text("""DELETE FROM event_invitee WHERE member_id IN (:m, :o)
                          AND event_id = (SELECT event_id FROM occurrence WHERE id = :occ)"""),
                  {"m": MIA, "o": OLE, "occ": oid})
    sees = lambda m: bool(as_member(api_engine, m, "SELECT 1 FROM occurrence WHERE id = :o", o=oid))  # noqa: E731
    assert sees(MIA) and sees(OLE) and not sees(EVA)
    assert as_member(api_engine, OLE, "SELECT count(*) FROM event e JOIN occurrence o ON o.event_id = e.id "
                                      "WHERE o.id = :o", o=oid)[0][0] == 1
    aud = one(owner, "SELECT aud_always FROM occurrence WHERE id = :o", o=oid).aud_always
    assert {str(MIA), str(OLE)} <= set(aud)
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "location": "Halle Nord"}))
    wait_dispatched(owner, oid)
    assert {MIA, OLE} <= set(bells(owner, oid, "occurrence_changed"))
    ok(cmd(client, MIA, "ride.update", {"ride_id": str(rid), "seats": 3}))
    assert ok(cmd(client, OLE, "ride.leave", {"ride_id": str(rid)})) == {"left": True}
    assert not sees(OLE) and str(OLE) not in one(owner, "SELECT aud_always FROM occurrence WHERE id = :o",
                                                 o=oid).aud_always
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "location": "Halle Süd"}))
    wait_dispatched(owner, oid)
    changed = bells(owner, oid, "occurrence_changed")
    assert len(changed[MIA]) == 2 and len(changed[OLE]) == 1
    # Die abgesagte eigene Fahrt hält den Termin weiter, wie eine Absage als Zusage
    ok(cmd(client, MIA, "ride.cancel", {"ride_id": str(rid)}))
    assert sees(MIA)


def test_restricted_participants_hide_passengers(client, owner, api_engine):
    """Eingeschränkte Teilnehmerliste: die Fahrt und ihre Belegung sieht das Rudel, die Mitfahrenden nur
    Verantwortliche, die Person, die fährt, und die Mitfahrenden selbst."""
    oid = make_occurrence(owner, participants="responsible")
    rid, r = offer(client, owner, MIA, oid, seats=3)
    ok(r)
    ok(join(client, OLE, rid))
    third = others_in_rudel(owner, 1)[0]
    rows = lambda m: {x[0] for x in as_member(  # noqa: E731
        api_engine, m, "SELECT member_id FROM ride_passenger WHERE ride_id = :r", r=rid)}
    assert as_member(api_engine, third, "SELECT taken FROM ride WHERE id = :r", r=rid) == [(1,)]
    assert rows(third) == set()
    assert rows(MIA) == rows(TOM) == rows(OLE) == {OLE}
    ok(join(client, third, rid))
    assert rows(third) == {third} and rows(OLE) == {OLE} and rows(MIA) == {OLE, third}
    ok(cmd(client, OLE, "ride.leave", {"ride_id": str(rid)}))
    assert one(owner, "SELECT taken FROM ride WHERE id = :r", r=rid).taken == 1


def test_join_rejects_past_occurrence(client, owner):
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid)
    ok(r)
    with owner.begin() as c:
        c.execute(text("""UPDATE occurrence SET start_at = now() - interval '3 hours',
                          end_at = now() - interval '2 hours' WHERE id = :o"""), {"o": oid})
    assert code(join(client, MIA, rid)) == "occurrence_past"


def test_offer_waits_for_occurrence_lock(client, owner):
    """ride.offer sperrt den Termin: Eine gleichzeitige Absage wartet nicht ins Leere, sondern wird gesehen."""
    oid = make_occurrence(owner)
    result: list = []
    with owner.connect() as lock:
        tx = lock.begin()
        lock.execute(text("SELECT 1 FROM occurrence WHERE id = :o FOR UPDATE"), {"o": oid})
        t = threading.Thread(target=lambda: result.append(offer(client, owner, MIA, oid)[1]))
        t.start()
        time.sleep(1.5)
        assert not result
        lock.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Test' WHERE id = :o"),
                     {"o": oid})
        tx.commit()
        t.join(30)
    assert code(result[0]) == "occurrence_cancelled"


def test_one_role_per_occurrence_from_two_devices(client, owner):
    """Anbieten und Mitfahren gleichzeitig von zwei Geräten derselben Person: genau eins gelingt (F-RIDE-01 AK2)."""
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid)
    ok(r)
    results: dict[str, object] = {}
    with owner.connect() as lock:
        tx = lock.begin()
        lock.execute(text("SELECT pg_advisory_xact_lock(hashtext(:o), hashtext(:m))"), {"o": str(oid), "m": str(MIA)})
        threads = [threading.Thread(target=lambda: results.__setitem__("offer", offer(client, owner, MIA, oid)[1])),
                   threading.Thread(target=lambda: results.__setitem__("join", join(client, MIA, rid)))]
        for t in threads:
            t.start()
        time.sleep(1.5)
        assert not results
        tx.commit()
        for t in threads:
            t.join(30)
    assert sorted(r.status_code for r in results.values()) == [202, 409]
    assert {code(r) for r in results.values()} - {""} <= {"already_driving", "already_passenger"}


def test_concurrent_ride_commands_do_not_deadlock(client, owner):
    """Gleichzeitige Angebote, Mitfahrten und eine Zusage zum selben Termin schreiben alle dessen Zielgruppe neu:
    dieselbe Sperrreihenfolge (Termin, dann Fahrt), also keine Verklemmung."""
    oid = make_occurrence(owner)
    rid, r = offer(client, owner, TOM, oid, seats=4)
    ok(r)
    a, b, c, d = others_in_rudel(owner, 4)
    jobs = {"mia": lambda: offer(client, owner, MIA, oid)[1], "a": lambda: offer(client, owner, a, oid)[1],
            "ole": lambda: join(client, OLE, rid), "b": lambda: join(client, b, rid),
            "c": lambda: cmd(client, c, "commitment.set", {"occurrence_id": str(oid), "status": "going"}),
            "d": lambda: join(client, d, rid)}
    results: dict[str, object] = {}
    with owner.connect() as lock:
        tx = lock.begin()
        lock.execute(text("SELECT 1 FROM occurrence WHERE id = :o FOR UPDATE"), {"o": oid})
        threads = [threading.Thread(target=lambda k=k, f=f: results.__setitem__(k, f())) for k, f in jobs.items()]
        for t in threads:
            t.start()
        time.sleep(1.5)
        tx.commit()
        for t in threads:
            t.join(30)
    assert {k: r.status_code for k, r in results.items()} == {k: 202 for k in jobs}
    assert passengers(owner, rid) == {OLE, b, d}
    aud = set(one(owner, "SELECT aud_always FROM occurrence WHERE id = :o", o=oid).aud_always)
    assert {str(x) for x in (TOM, MIA, a, OLE, b, c, d)} <= aud


def test_blocked_people_do_not_ride_together(client, owner):
    """Blockade in einer der beiden Richtungen: kein Mitfahren (neutrale Meldung), keine „Neue Mitfahrt“ an die
    blockierende Person, kein „steigt aus“ an die Person, die fährt, wenn sie blockiert hat."""
    oid = make_occurrence(owner)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'going', :m)"""),
                  {"i": stable("commitment", oid, MIA), "o": oid, "m": MIA})
    blocks = [(MIA, TOM), (TOM, OLE)]
    try:
        with owner.begin() as c:
            c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :a, :b)"),
                      {"i": uuid7(), "a": MIA, "b": TOM})
        rid, r = offer(client, owner, TOM, oid)
        ok(r)
        wait_dispatched(owner, rid)
        assert MIA not in bells(owner, oid, "carpool_new")
        r = join(client, MIA, rid)
        assert (r.status_code, code(r), r.json()["detail"]) == (403, "ride_unavailable",
                                                                "Mitfahren ist bei dieser Fahrt nicht möglich")
        ok(join(client, OLE, rid))
        wait_dispatched(owner, rid)  # der Empfänger-Check liest die Blockade beim Verteilen, nicht beim Einsteigen
        with owner.begin() as c:
            c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :a, :b)"),
                      {"i": uuid7(), "a": TOM, "b": OLE})
        ok(cmd(client, OLE, "ride.leave", {"ride_id": str(rid)}))
        assert code(join(client, OLE, rid)) == "ride_unavailable"
        wait_dispatched(owner, rid)
        assert len(bells(owner, oid, "carpool_joined")[TOM]) == 1  # nur der Einstieg vor der Blockade
    finally:
        with owner.begin() as c:
            for a, b in blocks:
                c.execute(text("DELETE FROM member_block WHERE member_id = :a AND blocked_member_id = :b"),
                          {"a": a, "b": b})
