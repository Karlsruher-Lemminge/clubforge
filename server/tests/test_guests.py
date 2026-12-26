"""Gäste zur Zusage (SPEC.md F-RSVP-04) mit Limit und Warteliste (F-RSVP-03 AK1, AK3): Gäste belegen Plätze, ohne
„Dabei“ entfallen sie, nachgerückt wird, wer mit seinen Gästen passt. Dazu Zählung und Nachrücken bei einer
Teilnehmerliste nur für Verantwortliche (Commands laufen unter RLS). Die Rechte-Gleichheit prüft test_contract.py
anhand der Seed-Daten (`seed maintenance`)."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.commands import guest_id
from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_chats import cmd, code, ok, one

TOM = PERSONAS["tom"]
EVENTS: list[UUID] = []


def test_guest_ids_match_the_app():
    """Denselben Wert prüft packages/core/src/ids.test.ts."""
    a, b = UUID("0a000000-0000-4000-8000-000000000001"), UUID("0b000000-0000-4000-8000-000000000002")
    assert str(guest_id(a, b, 1)) == "97022995-5657-5c88-9e8e-0e1a8f7a464d"


@pytest.fixture(scope="module")
def members(owner) -> list[UUID]:
    """Fünf aktive Mitglieder ohne Verantwortung für die Testtermine (Tom ist verantwortlich)."""
    with owner.connect() as c:
        return [r.id for r in c.execute(text("""SELECT id FROM member WHERE status = 'active' AND id <> :t
                                                ORDER BY id LIMIT 5"""), {"t": TOM})]


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        occs = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
        p = {"e": EVENTS, "o": occs, "u": [f"/termin/{o}" for o in occs]}
        for sql in ("DELETE FROM notification WHERE target_url = ANY(:u)",
                    "DELETE FROM notification_delivery WHERE target_url = ANY(:u)",
                    "DELETE FROM commitment_guest WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)",
                    "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_invitee WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:e) OR aggregate_id = ANY(:o)"):
            c.execute(text(sql), p)


def make_occurrence(owner, capacity: int | None, invitees: list[UUID], *, guests: bool = True, max_guests: int = 2,
                    pv: str = "all") -> UUID:
    """Privater Termin (Eingeladene), Tom verantwortlich, Beginn in drei Tagen."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(days=3)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, capacity, created_by,
                                             allow_guests, max_guests, participants_visibility)
                          VALUES (:e, 'Pytest-Gäste', :s, 60, 'private', :cap, :tom, :g, :mg, :pv)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "cap": capacity, "tom": TOM, "g": guests,
                   "mg": max_guests, "pv": pv})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": TOM})
        for m in invitees:
            c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": m})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
        c.execute(text("INSERT INTO occurrence_stats (id) VALUES (:o)"), {"o": oid})
    return oid


def rsvp(client, who: UUID, oid: UUID, status: str, guests: list[str] | None = None):
    payload: dict = {"occurrence_id": str(oid), "status": status}
    if guests is not None:
        payload["guests"] = [{"name": g} for g in guests]
    return cmd(client, who, "commitment.set", payload)


def state(owner, oid: UUID) -> dict:
    with owner.connect() as c:
        rows = c.execute(text("""SELECT c.member_id, c.status, c.waitlist_pos,
                                        (SELECT count(*) FROM commitment_guest g WHERE g.commitment_id = c.id) AS g
                                 FROM commitment c WHERE c.occurrence_id = :o"""), {"o": oid}).all()
    return {r.member_id: (r.status, r.waitlist_pos, r.g) for r in rows}


def stats(owner, oid: UUID):
    return tuple(one(owner, "SELECT going, waitlist, guests FROM occurrence_stats WHERE id = :o", o=oid))


def test_guests_allowed_and_validated(owner, client, members):
    """AK1: Name Pflicht, Notiz optional, nur wenn erlaubt, höchstens max_guests, nur mit „Dabei“."""
    a = members[0]
    closed = make_occurrence(owner, None, [a], guests=False)
    assert code(rsvp(client, a, closed, "going", ["Robin"])) == "guests_not_allowed"
    oid = make_occurrence(owner, None, [a], max_guests=1)
    assert code(rsvp(client, a, oid, "going", ["Robin", "Kim"])) == "guests_not_allowed"
    assert code(rsvp(client, a, oid, "maybe", ["Robin"])) == "guests_not_allowed"
    r = cmd(client, a, "commitment.set", {"occurrence_id": str(oid), "status": "going",
                                          "guests": [{"name": "  "}]})
    assert r.status_code == 422
    res = ok(cmd(client, a, "commitment.set", {"occurrence_id": str(oid), "status": "going",
                                               "guests": [{"name": " Robin ", "note": "Probetraining"}]}))
    assert (res["status"], res["guests"]) == ("going", 1)
    g = one(owner, "SELECT id, name, note, pos, host_member_id FROM commitment_guest WHERE occurrence_id = :o", o=oid)
    assert (g.id, g.name, g.note, g.pos, g.host_member_id) == (guest_id(oid, a, 0), "Robin", "Probetraining", 0, a)
    # ohne Angabe bleiben die Gäste (z. B. Kommentar ändern), aus „Dabei“ wird nichts anderes
    assert ok(rsvp(client, a, oid, "going"))["guests"] == 1


def test_guests_per_occurrence(owner, client, members):
    """A4: Ein Termin weicht vom Event ab (erlauben, verbieten, eigene Höchstzahl); null gilt wieder wie das Event.
    Nur wer den Termin bearbeiten darf; schon angemeldete Gäste bleiben."""
    a = members[0]
    oid = make_occurrence(owner, None, [a], guests=False)
    assert code(rsvp(client, a, oid, "going", ["Robin"])) == "guests_not_allowed"
    assert code(cmd(client, a, "occurrence.update", {"occurrence_id": str(oid), "allow_guests": True})) == "forbidden"
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "allow_guests": True, "max_guests": 3}))
    assert one(owner, "SELECT allow_guests_override, max_guests_override FROM occurrence WHERE id = :o",
               o=oid) == (True, 3)
    assert ok(rsvp(client, a, oid, "going", ["Robin", "Kim", "Sam"]))["guests"] == 3
    assert code(rsvp(client, a, oid, "going", ["Robin", "Kim", "Sam", "Alex"])) == "guests_not_allowed"
    # wieder wie das Event (keine Gäste): neue Gäste abgelehnt, die angemeldeten bleiben
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "allow_guests": None, "max_guests": None}))
    assert one(owner, "SELECT allow_guests_override, max_guests_override FROM occurrence WHERE id = :o",
               o=oid) == (None, None)
    assert code(rsvp(client, a, oid, "going", ["Robin"])) == "guests_not_allowed"
    assert state(owner, oid)[a] == ("going", None, 3)

    # Event erlaubt Gäste, dieser Termin nicht
    other = make_occurrence(owner, None, [a], max_guests=2)
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(other), "allow_guests": False}))
    assert code(rsvp(client, a, other, "going", ["Robin"])) == "guests_not_allowed"
    r = cmd(client, TOM, "occurrence.update", {"occurrence_id": str(other), "max_guests": 11})
    assert r.status_code == 422


def test_guests_count_against_capacity(owner, client, members):
    """F-RSVP-03 AK1: belegt = Dabei + Gäste; Warteliste, wenn Person und Gäste nicht mehr passen."""
    a, b = members[:2]
    oid = make_occurrence(owner, 3, [a, b])
    assert ok(rsvp(client, a, oid, "going", ["Robin", "Kim"]))["status"] == "going"
    assert stats(owner, oid) == (1, 0, 2)
    r = ok(rsvp(client, b, oid, "going"))
    assert (r["status"], r["waitlist_pos"]) == ("waitlist", 1)
    # weniger Gäste: der Platz geht an die Warteliste
    assert ok(rsvp(client, a, oid, "going", ["Robin"]))["status"] == "going"
    assert state(owner, oid)[b] == ("going", None, 0)
    assert stats(owner, oid) == (2, 0, 1)


def test_more_guests_when_full_is_rejected(owner, client, members):
    a, b = members[:2]
    oid = make_occurrence(owner, 2, [a, b])
    ok(rsvp(client, a, oid, "going"))
    ok(rsvp(client, b, oid, "going"))
    r = rsvp(client, a, oid, "going", ["Robin"])
    assert r.status_code == 409 and code(r) == "guests_full"
    assert state(owner, oid)[a] == ("going", None, 0)  # der eigene Platz bleibt
    with owner.connect() as c:  # davon erfährt die Person auch, wenn sie beim Senden nicht hinschaut
        assert c.execute(text("""SELECT payload ->> 'outcome' FROM domain_event WHERE aggregate_id = :o
                                 AND type = 'CommitmentRejected'"""), {"o": oid}).scalars().all() == ["guests_full"]


def test_withdrawal_drops_guests(owner, client, members):
    """AK3: Nehme ich meine Zusage zurück, entfallen auch meine Gäste."""
    a = members[0]
    oid = make_occurrence(owner, None, [a])
    ok(rsvp(client, a, oid, "going", ["Robin", "Kim"]))
    ok(rsvp(client, a, oid, "declined"))
    assert state(owner, oid)[a] == ("declined", None, 0)
    assert ok(rsvp(client, a, oid, "going"))["guests"] == 0
    assert stats(owner, oid) == (1, 0, 0)


def test_promotion_skips_who_does_not_fit(owner, client, members):
    """F-RSVP-03 AK3: Es rückt die erste Person nach, die mit ihren Gästen passt, sonst die nächste."""
    a, b, c, d = members[:4]
    oid = make_occurrence(owner, 3, [a, b, c, d])
    ok(rsvp(client, a, oid, "going"))
    ok(rsvp(client, b, oid, "going", ["Robin"]))
    assert ok(rsvp(client, c, oid, "going", ["Kim", "Jo"]))["waitlist_pos"] == 1  # braucht 3 Plätze
    assert ok(rsvp(client, d, oid, "going"))["waitlist_pos"] == 2  # braucht 1
    ok(rsvp(client, b, oid, "declined"))  # 2 frei: c passt nicht, d schon
    s = state(owner, oid)
    assert s[d] == ("going", None, 0) and s[c] == ("waitlist", 1, 2)
    ok(rsvp(client, a, oid, "declined"))  # 2 frei, c braucht 3
    assert state(owner, oid)[c] == ("waitlist", 1, 2)
    ok(rsvp(client, d, oid, "declined"))  # 3 frei
    assert state(owner, oid)[c] == ("going", None, 2)
    assert stats(owner, oid) == (1, 0, 2)
    with owner.connect() as conn:
        promoted = conn.execute(text("""SELECT payload->>'member_id' FROM domain_event
                                        WHERE type = 'WaitlistPromoted' AND aggregate_id = :o ORDER BY seq"""),
                                {"o": oid}).scalars().all()
    assert promoted == [str(d), str(c)]


def promoted(owner, oid: UUID) -> list[str]:
    with owner.connect() as conn:
        return conn.execute(text("""SELECT payload->>'member_id' FROM domain_event
                                    WHERE type = 'WaitlistPromoted' AND aggregate_id = :o ORDER BY seq"""),
                            {"o": oid}).scalars().all()


def test_raising_the_limit_promotes(owner, client, members):
    """F-RSVP-03 AK5: Erhöhen Verantwortliche das Limit am Termin oder an der Serie, rücken entsprechend viele nach;
    Senken nimmt niemandem den bestätigten Platz."""
    a, b, c, d = members[:4]
    oid = make_occurrence(owner, 1, [a, b, c, d])
    ok(rsvp(client, a, oid, "going"))
    for m in (b, c, d):
        assert ok(rsvp(client, m, oid, "going"))["status"] == "waitlist"
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "capacity": 2}))
    s = state(owner, oid)
    assert s[b] == ("going", None, 0) and s[c] == ("waitlist", 1, 0) and s[d] == ("waitlist", 2, 0)
    assert stats(owner, oid) == (2, 2, 0) and promoted(owner, oid) == [str(b)]
    ok(cmd(client, TOM, "occurrence.update", {"occurrence_id": str(oid), "capacity": 1}))  # überbucht
    assert state(owner, oid)[b] == ("going", None, 0) and stats(owner, oid) == (2, 2, 0)

    series = make_occurrence(owner, 1, [a, b, c, d])
    ok(rsvp(client, a, series, "going"))
    for m in (b, c):
        ok(rsvp(client, m, series, "going"))
    ev = one(owner, """SELECT e.id, e.local_start, e.generation FROM event e JOIN occurrence o ON o.event_id = e.id
                       WHERE o.id = :o""", o=series)
    fields = {"title": "Pytest-Gäste", "local_start": ev.local_start.isoformat(), "duration_min": 60,
              "visibility": "private", "invitee_ids": [str(m) for m in (a, b, c, d)], "responsible_ids": [str(TOM)],
              "capacity": 3, "allow_guests": True, "max_guests": 2}
    ok(cmd(client, TOM, "event.update", {"event_id": str(ev.id), "generation": ev.generation, "fields": fields}))
    s = state(owner, series)
    assert s[b] == ("going", None, 0) and s[c] == ("going", None, 0)
    assert stats(owner, series) == (3, 0, 0) and promoted(owner, series) == [str(b), str(c)]


def test_restricted_list_counts_everyone(owner, client, members):
    """Teilnehmerliste nur für Verantwortliche: Limit, Warteliste, Nachrücken und Belegung zählen alle Zusagen,
    auch die, die die handelnde Person unter RLS nicht sieht."""
    a, b, c = members[:3]
    oid = make_occurrence(owner, 2, [a, b, c], pv="responsible")
    ok(rsvp(client, a, oid, "going"))
    ok(rsvp(client, b, oid, "going"))
    r = ok(rsvp(client, c, oid, "going", ["Robin"]))
    assert (r["status"], r["waitlist_pos"]) == ("waitlist", 1)
    assert r["stats"]["going"] == 2
    ok(rsvp(client, a, oid, "declined"))
    ok(rsvp(client, b, oid, "declined"))  # jetzt passen c und Gast
    assert state(owner, oid)[c] == ("going", None, 1)
    assert stats(owner, oid) == (1, 0, 1)


def test_guest_visibility_follows_commitment(owner, api_engine, client, members):
    """RLS: Gäste sieht, wer die Zusage sieht; bei eingeschränkter Liste nur Verantwortliche und die Person selbst."""
    a, b = members[:2]
    oid = make_occurrence(owner, None, [a, b], pv="responsible")
    ok(rsvp(client, a, oid, "going", ["Robin"]))
    ok(rsvp(client, b, oid, "going"))

    def seen(m: UUID) -> int:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
            return c.execute(text("SELECT count(*) FROM commitment_guest WHERE occurrence_id = :o"),
                             {"o": oid}).scalar_one()

    assert (seen(a), seen(b), seen(TOM)) == (1, 0, 1)


def test_guest_names_removed_after_three_months(owner, client, members):
    """SPEC.md § 10: Gästenamen 3 Monate nach dem Termin; die Zahl der Gäste bleibt."""
    from clubforge.worker import refresh_windows

    a = members[0]
    oid = make_occurrence(owner, None, [a])
    ok(cmd(client, a, "commitment.set", {"occurrence_id": str(oid), "status": "going",
                                         "guests": [{"name": "Robin", "note": "Probetraining"}]}))
    with owner.begin() as c:
        c.execute(text("""UPDATE occurrence SET start_at = now() - interval '4 months',
                                                end_at = now() - interval '4 months' + interval '1 hour'
                          WHERE id = :o"""), {"o": oid})
    refresh_windows()
    g = one(owner, "SELECT name, note FROM commitment_guest WHERE occurrence_id = :o", o=oid)
    assert (g.name, g.note) == ("Gast", None)
