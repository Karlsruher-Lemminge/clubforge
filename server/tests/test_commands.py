"""Commands über die HTTP-API: Plätze, Warteliste, Nebenläufigkeit, Idempotenz (SPEC-v2 § 2.5, § 5.2)."""

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for


def make_occurrence(owner, capacity: int | None, members: list[UUID]) -> UUID:
    """Neuer Termin im Rudel „Schwimmen Frühgruppe“ mit den gegebenen Mitgliedern im Rudel."""
    eid, oid = uuid7(), uuid7()
    start = datetime.now(UTC) + timedelta(days=3)
    with owner.begin() as c:
        rudel = c.execute(text("SELECT id FROM rudel WHERE slug = 'schwimmen'")).scalar_one()
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, capacity, created_by)
                          VALUES (:e, 'Pytest-Termin', :s, 60, 'rudel', :cap, :tom)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "cap": capacity, "tom": PERSONAS["tom"]})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": rudel})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": PERSONAS["tom"]})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
        for m in members:
            c.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)
                              ON CONFLICT DO NOTHING"""), {"i": uuid7(), "r": rudel, "m": m})
    return oid


def commit(client, token: str, oid: UUID, status: str, key: UUID | None = None, member: UUID | None = None):
    payload = {"occurrence_id": str(oid), "status": status}
    if member:
        payload["member_id"] = str(member)
    return client.post("/api/v1/commands/commitment.set", json=payload,
                       headers={"Authorization": f"Bearer {token}", "Idempotency-Key": str(key or uuid7())})


@pytest.fixture(scope="module")
def swarm_members(owner) -> list[UUID]:
    with owner.connect() as c:
        return [r.id for r in c.execute(text("SELECT id FROM member WHERE status = 'active' ORDER BY id LIMIT 50"))]


def test_swarm_respects_capacity(owner, client, swarm_members):
    """50 gleichzeitige Zusagen bei Limit 16: genau 16 dabei, 34 auf der Warteliste, Positionen 1…34."""
    oid = make_occurrence(owner, 16, swarm_members)
    tokens = [token_for(m) for m in swarm_members]
    with ThreadPoolExecutor(max_workers=50) as pool:
        results = list(pool.map(lambda t: commit(client, t, oid, "going"), tokens))
    assert all(r.status_code == 202 for r in results), [r.text for r in results if r.status_code != 202][:3]
    with owner.connect() as c:
        rows = c.execute(text("SELECT status, waitlist_pos FROM commitment WHERE occurrence_id = :o"), {"o": oid}).all()
        stats = c.execute(text("SELECT going, waitlist FROM occurrence_stats WHERE id = :o"), {"o": oid}).one()
    assert sum(r.status == "going" for r in rows) == 16
    assert sorted(r.waitlist_pos for r in rows if r.status == "waitlist") == list(range(1, 35))
    assert (stats.going, stats.waitlist) == (16, 34)


def test_waitlist_promotion(owner, client, swarm_members):
    a, b, c_ = swarm_members[:3]
    oid = make_occurrence(owner, 2, [a, b, c_])
    ta, tb, tc = token_for(a), token_for(b), token_for(c_)
    assert commit(client, ta, oid, "going").json()["result"]["status"] == "going"
    assert commit(client, tb, oid, "going").json()["result"]["status"] == "going"
    r = commit(client, tc, oid, "going").json()["result"]
    assert (r["status"], r["waitlist_pos"]) == ("waitlist", 1)
    commit(client, ta, oid, "declined")
    with owner.connect() as conn:
        status = conn.execute(text("SELECT status FROM commitment WHERE occurrence_id = :o AND member_id = :m"),
                              {"o": oid, "m": c_}).scalar_one()
        promoted = conn.execute(text("""SELECT count(*) FROM domain_event WHERE type = 'WaitlistPromoted'
                                        AND aggregate_id = :o"""), {"o": oid}).scalar_one()
    assert status == "going" and promoted == 1


def test_idempotent_retry(owner, client, swarm_members):
    """Dieselbe Offline-Wiederholung (gleicher Idempotency-Key) zweimal und gleichzeitig: ein Effekt."""
    m = swarm_members[5]
    oid = make_occurrence(owner, 1, [m])
    t, key = token_for(m), uuid7()
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: commit(client, t, oid, "going", key), range(4)))
    assert {r.status_code for r in results} == {202}
    assert all(r.json() == results[0].json() for r in results)  # inhaltlich; jsonb ordnet Schlüssel um
    with owner.connect() as c:
        events = c.execute(text("""SELECT count(*) FROM domain_event WHERE type = 'CommitmentChanged'
                                   AND aggregate_id = :o"""), {"o": oid}).scalar_one()
    assert events == 1


def test_rejection_is_stable(owner, client, swarm_members):
    """Fachliche Ablehnung (Termin abgesagt) wird protokolliert; die Wiederholung bekommt dieselbe Antwort."""
    m = swarm_members[6]
    oid = make_occurrence(owner, None, [m])
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now() WHERE id = :o"), {"o": oid})
    t, key = token_for(m), uuid7()
    r1, r2 = commit(client, t, oid, "going", key), commit(client, t, oid, "going", key)
    assert r1.status_code == r2.status_code == 409
    assert r1.json()["code"] == r2.json()["code"] == "occurrence_cancelled"


def test_not_visible_is_404(owner, client):
    """Termin eines privaten Rudels, in dem Eva nicht ist: wie nicht vorhanden (RLS)."""
    with owner.connect() as c:
        oid = c.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                WHERE e.title = 'Kassenprüfung' LIMIT 1""")).scalar_one()
    r = commit(client, token_for(PERSONAS["eva"]), oid, "going")
    assert r.status_code == 404


def test_set_for_other_creates_notification(owner, client, swarm_members):
    """Verantwortliche:r setzt eine Zusage für jemand anderen → Glocke (Outbox → Worker), SPEC.md § 5."""
    m = swarm_members[7]
    oid = make_occurrence(owner, None, [m])
    r = commit(client, token_for(PERSONAS["tom"]), oid, "going", member=m)
    assert r.status_code == 202, r.text
    r2 = commit(client, token_for(swarm_members[8]), oid, "going", member=m)
    assert r2.status_code == 403
    for _ in range(50):
        with owner.connect() as c:
            n = c.execute(text("""SELECT count(*) FROM notification WHERE member_id = :m
                                  AND target_url = :u"""), {"m": m, "u": f"/termin/{oid}"}).scalar_one()
        if n:
            break
        time.sleep(0.2)
    assert n == 1


def test_replay_creates_no_duplicates(owner):
    from clubforge import worker

    # Erst alles verteilen, was der laufende Worker noch nicht erreicht hat: Ereignisse, die zwischen „vorher“ und
    # dem Abspielen erstmals verteilt würden, sind keine Dubletten und ließen den Zähler sonst steigen.
    while worker.dispatch_once():
        pass
    # Empfänger ergeben sich beim Abspielen aus dem heutigen Stand: Wird ein Termin nachträglich für mehr Personen
    # sichtbar (test_events: Rudel → Verein), bekommen die Neuen jetzt einen Eintrag. Das ist keine Dublette; Dublette
    # heißt: dieselbe Person bekommt zum selben Ziel und Typ einen zweiten Eintrag.
    q = text("SELECT id, member_id, type, target_url, title, created_at FROM notification")
    with owner.begin() as c:
        before = c.execute(q).all()
        c.execute(
            text("UPDATE event_consumer_offset SET last_txid = '0', last_seq = 0 WHERE consumer = 'notifications'")
        )
    while worker.dispatch_once():
        pass
    with owner.connect() as c:
        after = c.execute(q).all()
    seen_ids = {r.id for r in before}
    seen = {(r.member_id, r.type, r.target_url) for r in before}
    dup = [r for r in after if r.id not in seen_ids and (r.member_id, r.type, r.target_url) in seen]
    assert not dup, f"{len(dup)} Dubletten beim Abspielen, z. B. {dup[:3]}"
