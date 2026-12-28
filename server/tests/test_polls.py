"""Umfragen und Terminfindung über die HTTP-API (SPEC.md F-POLL-01…03, SPEC-v2 § 4.5): Rechte, Abstimmen mit
vollständiger Auswahl, Frist und Ende, Optionen ergänzen, Sichtbarkeit der Stimmen in RLS und Sync, Erinnerung,
Benachrichtigung „Neue Umfrage“ und Termin aus einer Terminfindung. Die Gleichheit von authz.py, RLS und Sync für den
Seed prüft test_contract.py (`seed polls`)."""

import threading
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from clubforge.chats import dm_id, event_chat_id, ride_chat_id
from clubforge.ids import stable, uuid7
from clubforge.notify import notifications
from clubforge.polls import close_due_polls, create_poll_reminders, vote_id

from .conftest import PERSONAS, POWERSYNC, token_for, without_seed
from .syncclient import sync_until

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
RUDEL: list[UUID] = []
EVENTS: list[UUID] = []
DMS: list[UUID] = []


def cmd(client, who: UUID, name: str, payload: dict, key: UUID | None = None):
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def ok(r):
    assert r.status_code == 202, r.text
    return r.json()["result"]


def code(r) -> str:
    return r.json().get("code", "")


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


def rows(owner, sql: str, **p) -> list:
    with owner.connect() as c:
        return c.execute(text(sql), p).all()


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        occ = "SELECT id FROM occurrence WHERE event_id = ANY(:e)"
        conv = (f"SELECT id FROM conversation WHERE rudel_id = ANY(:r) OR id = ANY(:d) OR occurrence_id IN ({occ}) "
                f"OR ride_id IN (SELECT id FROM ride WHERE occurrence_id IN ({occ}))")
        p = {"r": RUDEL, "d": without_seed(DMS), "e": EVENTS}
        rides = [r.id for r in c.execute(text(f"SELECT id FROM ride WHERE occurrence_id IN ({occ})"), p)]
        urls = [f"/chats/{r.id}" for r in c.execute(text(conv), p)]
        occs = [r.id for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), p)]
        urls += [f"/events/{o}" for o in occs]
        c.execute(text("DELETE FROM notification WHERE target_url = ANY(:u)"), {"u": urls})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = ANY(:u)"), {"u": urls})
        # erst die Termine sperren, wie überall: Der Worker schreibt ihre Zielgruppe vielleicht gerade noch
        c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e) ORDER BY id FOR UPDATE"), p)
        for sql in (f"DELETE FROM message_reaction WHERE conversation_id IN ({conv})",
                    f"DELETE FROM message WHERE conversation_id IN ({conv})",  # Umfragen per Kaskade
                    f"DELETE FROM conversation_participant WHERE conversation_id IN ({conv})",
                    f"DELETE FROM conversation WHERE id IN ({conv})",
                    f"DELETE FROM ride_passenger WHERE ride_id IN (SELECT id FROM ride WHERE occurrence_id IN ({occ}))",
                    f"DELETE FROM ride WHERE occurrence_id IN ({occ})",
                    "DELETE FROM commitment WHERE occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",  # noqa: E501
                    "DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_capability_grant WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel WHERE id = ANY(:r)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:r) OR aggregate_id = ANY(:d) "
                    "OR aggregate_id = ANY(:e)"):
            c.execute(text(sql), p)
        c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:o)"), {"o": occs + rides})


@pytest.fixture(scope="module")
def rudel(client) -> UUID:
    """Rudel „Pytest Umfragen“: Ada und Tom Admins, Mia und Ole Mitglieder (Eva und Pia nicht)."""
    rid = uuid7()
    RUDEL.append(rid)
    ok(cmd(client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Umfragen {str(rid)[-6:]}",
                                         "visibility": "open"}))
    for m in (TOM, MIA, OLE):
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
    return rid


@pytest.fixture(scope="module")
def channel(owner, rudel) -> UUID:
    return one(owner, "SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'channel'", r=rudel).id


def options(*labels: str) -> list[dict]:
    return [{"id": str(uuid7()), "label": label} for label in labels]


def create(client, who: UUID, conv: UUID, question: str = "Pytest-Frage?", opts: list[dict] | None = None,
           **extra):
    pid = uuid7()
    payload = {"id": str(pid), "conversation_id": str(conv), "question": question,
               "options": opts or options("Ja", "Nein", "Vielleicht"), **extra}
    return pid, payload, cmd(client, who, "poll.create", payload)


def poll_in(client, who: UUID, conv: UUID, **extra) -> tuple[UUID, list[UUID]]:
    pid, payload, r = create(client, who, conv, **extra)
    ok(r)
    return pid, [UUID(o["id"]) for o in payload["options"]]


def vote(client, who: UUID, pid: UUID, *choices, answers: tuple[str, ...] | None = None):
    picks = [{"option_id": str(o), **({"answer": answers[i]} if answers else {})} for i, o in enumerate(choices)]
    return cmd(client, who, "poll.vote", {"poll_id": str(pid), "choices": picks})


def counts(owner, pid: UUID) -> tuple[dict, int]:
    r = one(owner, "SELECT counts, voters FROM poll_result WHERE id = :p", p=pid)
    return {UUID(k): v for k, v in r.counts.items()}, r.voters


def make_occurrence(owner, rudel: UUID) -> UUID:
    """Termin des Rudels in fünf Tagen, angelegt von Tom."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(days=5)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, 'Pytest-Umfrage-Termin', :s, 60, 'rudel', :a)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "a": TOM})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": rudel})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    return oid


def as_member(api_engine, m: UUID, sql: str, **p) -> set:
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
        return {r[0] for r in c.execute(text(sql), p)}


def eventually_synced(m: UUID, table: str, want: set[str], absent: set[str] = frozenset(), timeout: float = 30):
    """PowerSync repliziert asynchron: so lange neu synchronisieren, bis `want` da und `absent` weg ist."""
    def done(r: dict, _: dict) -> bool:
        return want <= r[table] and not (absent & r[table])

    got = sync_until(POWERSYNC, token_for(m), done, timeout)[0][table]
    if want <= got and not (absent & got):
        return got
    raise AssertionError(f"{table} bei {m}: {got} (erwartet {want}, ohne {absent})")


# ---------------------------------------------------------------- IDs, Anlegen, Rechte


def test_vote_id_matches_the_app():
    """Denselben Wert prüft packages/core/src/ids.test.ts."""
    a, b, c = (UUID(f"0{x}000000-0000-4000-8000-00000000000{i}") for i, x in ((1, "a"), (2, "b"), (3, "c")))
    assert str(vote_id(a, b, c)) == "7f455342-cc97-5b57-a569-21784941b101"


def test_create_in_channel_is_a_message(client, owner, channel):
    pid, payload, r = create(client, MIA, channel, "Pytest: Wann trainieren wir?")
    key = UUID(r.request.headers["Idempotency-Key"])
    assert ok(r) == {"id": str(pid), "conversation_id": str(channel)}
    assert ok(cmd(client, MIA, "poll.create", payload, key)) == {"id": str(pid), "conversation_id": str(channel)}
    assert ok(cmd(client, MIA, "poll.create", payload))["duplicate"]  # gleiche ID, neuer Schlüssel
    assert code(cmd(client, TOM, "poll.create", payload)) == "conflict"
    msg = one(owner, "SELECT body, author_id, conversation_id FROM message WHERE id = :p", p=pid)
    assert (msg.body, msg.author_id, msg.conversation_id) == ("Pytest: Wann trainieren wir?", MIA, channel)
    p = one(owner, "SELECT rudel_id, conversation_id, kind, created_by FROM poll WHERE id = :p", p=pid)
    assert (p.conversation_id, p.kind, p.created_by) == (channel, "choice", MIA) and p.rudel_id is not None
    assert one(owner, "SELECT count(*) AS n FROM poll_option WHERE poll_id = :p AND rudel_id = :r",
               p=pid, r=p.rudel_id).n == 3
    assert counts(owner, pid) == ({}, 0)
    # Ereignis „Neue Umfrage“ statt „Neue Nachricht“ (keine doppelte Benachrichtigung)
    types = {r.type for r in rows(owner, "SELECT type FROM domain_event WHERE aggregate_id = :c "
                                         "AND payload->>'message_id' = :m", c=channel, m=str(pid))}
    assert types == {"PollCreated"}


def test_create_rights(client, owner, rudel, channel):
    assert create(client, EVA, channel)[2].status_code == 403  # kein Mitglied
    ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "POLL_CREATE",
                                                     "subjects": [{"type": "admins"}]}))
    try:
        assert code(create(client, MIA, channel)[2]) == "forbidden"
        ok(create(client, TOM, channel)[2])  # Rudel-Admins immer
    finally:
        ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "POLL_CREATE",
                                                         "subjects": [{"type": "all_members"}]}))
    # Schreibrecht zusätzlich nötig: im Kanal ohne CHANNEL_POST keine Umfrage
    ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "CHANNEL_POST",
                                                     "subjects": [{"type": "admins"}]}))
    try:
        assert code(create(client, MIA, channel)[2]) == "forbidden"
    finally:
        ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "CHANNEL_POST",
                                                         "subjects": [{"type": "all_members"}]}))
    # „Alle Mitglieder“: POLL_CREATE hat nur der Vorstand (SPEC.md § 4.2)
    alle = one(owner, "SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'channel'",
               r=stable("rudel", "alle")).id
    assert code(create(client, MIA, alle)[2]) == "forbidden"


def test_create_in_dm_and_event_chat(client, owner, rudel):
    """Direktnachricht und Event-Chat: Schreibrecht genügt, kein POLL_CREATE nötig."""
    d = uuid7()
    DMS.append(d)
    ok(cmd(client, MIA, "conversation.create_dm", {"id": str(d), "member_ids": [str(OLE), str(TOM)],
                                                     "subject": "Pytest Umfragen"}))
    pid, _ = poll_in(client, OLE, d, question="Pytest-DM-Frage?")
    assert one(owner, "SELECT participant_ids FROM poll WHERE id = :p", p=pid).participant_ids == sorted(
        [str(MIA), str(OLE), str(TOM)])
    assert create(client, EVA, d)[2].status_code == 403
    # Event-Chat entsteht mit der Umfrage (wie mit der ersten Nachricht)
    oid = make_occurrence(owner, rudel)
    chat = event_chat_id(oid)
    assert create(client, EVA, chat, occurrence_id=str(oid))[2].status_code == 404  # Termin nicht sichtbar
    pid, _ = poll_in(client, OLE, chat, occurrence_id=str(oid))
    p = one(owner, "SELECT aud_rudel FROM poll WHERE id = :p", p=pid)
    assert p.aud_rudel == [str(rudel)]


def test_create_validation(client, channel):
    assert create(client, MIA, channel, "x" * 201)[2].status_code == 422
    assert create(client, MIA, channel, opts=options("nur eine"))[2].status_code == 422
    assert create(client, MIA, channel, opts=options(*[f"O{i}" for i in range(21)]))[2].status_code == 422
    assert code(create(client, MIA, channel, opts=options("a", " "))[2]) == "invalid_command"
    dates = [{"id": str(uuid7()), "starts_at": "2030-12-01T10:00:00Z"} for _ in range(2)]
    assert create(client, MIA, channel, kind="scheduling", anonymous=True, opts=dates)[2].status_code == 422
    assert code(create(client, MIA, channel, kind="scheduling", opts=options("ohne Datum", "x"))[2]) == \
        "invalid_command"
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    assert code(create(client, MIA, channel, deadline=past)[2]) == "invalid_command"
    assert create(client, MIA, channel, remind_before_deadline=True)[2].status_code == 422  # ohne Frist


# ---------------------------------------------------------------- Abstimmen


def test_full_selection_replaces_and_single_choice(client, owner, channel):
    pid, (a, b, c) = poll_in(client, TOM, channel)
    assert code(vote(client, MIA, pid, a, b)) == "single_choice"
    ok(vote(client, MIA, pid, a))
    ok(vote(client, OLE, pid, a))
    assert counts(owner, pid) == ({a: {"yes": 2, "maybe": 0, "no": 0}}, 2)
    ok(vote(client, MIA, pid, b))  # ersetzt die bisherige Stimme
    assert {r.option_id for r in rows(owner, "SELECT option_id FROM poll_vote WHERE poll_id = :p AND member_id = :m",
                                      p=pid, m=MIA)} == {b}
    assert counts(owner, pid)[0] == {a: {"yes": 1, "maybe": 0, "no": 0}, b: {"yes": 1, "maybe": 0, "no": 0}}
    ok(vote(client, MIA, pid))  # leer: Stimme zurückziehen
    assert counts(owner, pid) == ({a: {"yes": 1, "maybe": 0, "no": 0}}, 1)
    assert code(vote(client, MIA, pid, a, answers=("maybe",))) == "invalid_command"  # Abstimmung kennt nur Ja
    assert code(vote(client, MIA, pid, uuid7())) == "invalid_command"
    assert vote(client, EVA, pid, a).status_code == 404  # sieht die Unterhaltung nicht
    # stabile IDs je (Umfrage, Person, Option)
    assert one(owner, "SELECT id FROM poll_vote WHERE poll_id = :p AND member_id = :m", p=pid, m=OLE).id == \
        vote_id(pid, OLE, a)


def test_multi_choice(client, owner, channel):
    pid, (a, b, c) = poll_in(client, TOM, channel, multi=True)
    ok(vote(client, MIA, pid, a, c))
    assert counts(owner, pid) == ({a: {"yes": 1, "maybe": 0, "no": 0}, c: {"yes": 1, "maybe": 0, "no": 0}}, 1)


def test_vote_rejected_after_close_and_deadline(client, owner, channel):
    pid, (a, *_) = poll_in(client, TOM, channel)
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert code(vote(client, MIA, pid, a)) == "poll_closed"
    pid, (a, *_) = poll_in(client, TOM, channel, deadline=(datetime.now(UTC) + timedelta(hours=30)).isoformat())
    ok(vote(client, MIA, pid, a))
    with owner.begin() as c:  # Frist abgelaufen, der Worker hat noch nicht beendet
        c.execute(text("UPDATE poll SET deadline = now() - interval '1 minute' WHERE id = :p"), {"p": pid})
    assert code(vote(client, MIA, pid)) == "poll_closed"
    with owner.begin() as c:
        assert close_due_polls(c, datetime.now(UTC), only=[pid]) == 1
        assert close_due_polls(c, datetime.now(UTC), only=[pid]) == 0
    p = one(owner, "SELECT closed_at, deadline FROM poll WHERE id = :p", p=pid)
    assert p.closed_at == p.deadline


def test_close_and_reopen_only_by_creator(client, owner, channel):
    pid, (a, *_) = poll_in(client, MIA, channel)
    # Rudel-Admins entfernen eine Umfrage nur über das Löschen der Nachricht
    assert code(cmd(client, TOM, "poll.close", {"poll_id": str(pid)})) == "forbidden"
    ok(cmd(client, MIA, "poll.close", {"poll_id": str(pid)}))
    assert ok(cmd(client, MIA, "poll.close", {"poll_id": str(pid)}))["duplicate"]
    assert code(cmd(client, TOM, "poll.reopen", {"poll_id": str(pid)})) == "forbidden"
    ok(cmd(client, MIA, "poll.reopen", {"poll_id": str(pid)}))
    ok(vote(client, OLE, pid, a))
    # Wieder öffnen nach abgelaufener Frist: die Frist entfällt, sonst wäre die Umfrage sofort wieder zu
    with owner.begin() as c:
        c.execute(text("UPDATE poll SET deadline = now() - interval '1 hour', closed_at = now() - interval '1 hour', "
                       "remind_before_deadline = true WHERE id = :p"), {"p": pid})
    ok(cmd(client, MIA, "poll.reopen", {"poll_id": str(pid)}))
    p = one(owner, "SELECT closed_at, deadline, remind_before_deadline FROM poll WHERE id = :p", p=pid)
    assert (p.closed_at, p.deadline, p.remind_before_deadline) == (None, None, False)
    ok(vote(client, OLE, pid))


def test_concurrent_votes_and_close(client, owner, channel):
    """Gleichzeitige Stimmen (auch derselben Person von zwei Geräten) und Beenden laufen nacheinander: Zahlen passen
    zu den Stimmen, bei Einfachauswahl bleibt je Person eine, und eine Stimme vor dem Beenden ist freigegeben."""
    pid, (a, b, _) = poll_in(client, TOM, channel, results_visibility="after_close")
    calls = [(MIA, "vote", a), (OLE, "vote", b), (ADA, "vote", a), (MIA, "vote", b), (TOM, "close", None)]
    results: dict[int, object] = {}

    def run_call(i: int, who: UUID, what: str, option: UUID | None):
        results[i] = (vote(client, who, pid, option) if what == "vote"
                      else cmd(client, who, "poll.close", {"poll_id": str(pid)}))

    with owner.connect() as lock:
        tx = lock.begin()
        lock.execute(text("SELECT 1 FROM poll WHERE id = :p FOR UPDATE"), {"p": pid})
        threads = [threading.Thread(target=run_call, args=(i, *c)) for i, c in enumerate(calls)]
        for t in threads:
            t.start()
        time.sleep(1.5)  # alle Anfragen hängen an der Sperre
        assert not results
        tx.commit()
        for t in threads:
            t.join(30)
    assert all(r.status_code == 202 or code(r) == "poll_closed" for r in results.values())
    votes = rows(owner, "SELECT member_id, option_id, revealed FROM poll_vote WHERE poll_id = :p", p=pid)
    per_person = {}
    for v in votes:
        per_person[v.member_id] = per_person.get(v.member_id, 0) + 1
    assert all(n == 1 for n in per_person.values())  # Einfachauswahl, auch von zwei Geräten
    assert all(v.revealed for v in votes)  # beendet: alle Stimmen freigegeben
    got, voters = counts(owner, pid)
    assert voters == len(per_person)
    assert {o: c["yes"] for o, c in got.items() if c["yes"]} == {
        o: n for o in {v.option_id for v in votes} if (n := sum(v.option_id == o for v in votes))}
    assert one(owner, "SELECT revealed FROM poll_result WHERE id = :p", p=pid).revealed


def test_no_votes_in_locked_topic_or_blocked_dm(client, owner, rudel):
    """Abstimmen und Optionen ergänzen wie Schreiben: nicht im gesperrten Thema, nicht in einer 1:1-Unterhaltung mit
    Blockade."""
    topic = uuid7()
    ok(cmd(client, TOM, "conversation.create_topic", {"id": str(topic), "rudel_id": str(rudel), "subject": "Pytest"}))
    pid, (a, *_) = poll_in(client, TOM, topic, allow_add_options=True)
    ok(cmd(client, TOM, "conversation.update", {"conversation_id": str(topic), "locked": True}))
    assert code(vote(client, MIA, pid, a)) == "locked"
    add = {"poll_id": str(pid), "option": {"id": str(uuid7()), "label": "Neu"}}
    assert code(cmd(client, MIA, "poll.add_option", add)) == "locked"
    d = dm_id(TOM, OLE)
    DMS.append(d)
    ok(cmd(client, TOM, "conversation.create_dm", {"id": str(d), "member_ids": [str(OLE)]}))
    pid, (a, *_) = poll_in(client, TOM, d)
    ok(cmd(client, TOM, "member.block", {"member_id": str(OLE)}))
    try:
        assert code(vote(client, OLE, pid, a)) == "blocked"
        ok(vote(client, TOM, pid, a))  # wer blockiert, stimmt weiter ab
    finally:
        ok(cmd(client, TOM, "member.unblock", {"member_id": str(OLE)}))
    ok(vote(client, OLE, pid, a))


def test_message_delete_removes_poll(client, owner, channel):
    pid, (a, *_) = poll_in(client, MIA, channel)
    ok(vote(client, OLE, pid, a))
    # Die Frage ist der Nachrichtentext: Bearbeiten würde Vorschau und Suche von der Umfrage lösen
    assert code(cmd(client, MIA, "message.edit", {"id": str(pid), "body": "Andere Frage?"})) == "is_poll"
    ok(cmd(client, TOM, "message.delete", {"id": str(pid)}))  # Moderation (Rudel-Admin)
    assert one(owner, "SELECT 1 AS x FROM poll WHERE id = :p", p=pid) is None
    assert one(owner, "SELECT count(*) AS n FROM poll_vote WHERE poll_id = :p", p=pid).n == 0
    assert vote(client, OLE, pid, a).status_code == 404


def test_add_option(client, owner, channel):
    pid, _ = poll_in(client, TOM, channel)
    new = lambda label: {"poll_id": str(pid), "option": {"id": str(uuid7()), "label": label}}  # noqa: E731
    assert code(cmd(client, MIA, "poll.add_option", new("Mia"))) == "forbidden"  # nicht erlaubt
    ok(cmd(client, TOM, "poll.add_option", new("Tom")))  # die anlegende Person immer
    pid, _ = poll_in(client, TOM, channel, allow_add_options=True, opts=options(*[f"O{i}" for i in range(19)]))
    payload = new("Neu von Mia")
    key = uuid7()
    ok(cmd(client, MIA, "poll.add_option", payload, key))
    assert ok(cmd(client, MIA, "poll.add_option", payload))["duplicate"]
    assert code(cmd(client, OLE, "poll.add_option", new("o3"))) == "too_many_options"  # höchstens 20
    assert one(owner, "SELECT count(*) AS n FROM poll_option WHERE poll_id = :p", p=pid).n == 20
    pid, _ = poll_in(client, TOM, channel, allow_add_options=True)
    assert code(cmd(client, MIA, "poll.add_option", new("ja"))) == "duplicate_option"
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert code(cmd(client, MIA, "poll.add_option", new("Später"))) == "poll_closed"


# ---------------------------------------------------------------- Sichtbarkeit (RLS und Sync)


def test_anonymous_votes_only_for_the_person(client, owner, api_engine, channel):
    """Anonym: Stimmen anderer gelangen weder über die API noch über den Sync an andere, die Zahlen schon."""
    pid, (a, b, _) = poll_in(client, TOM, channel, anonymous=True)
    ok(vote(client, MIA, pid, a))
    ok(vote(client, OLE, pid, b))
    mia_vote, ole_vote = str(vote_id(pid, MIA, a)), str(vote_id(pid, OLE, b))
    sql = "SELECT id FROM poll_vote WHERE poll_id = :p"
    assert as_member(api_engine, MIA, sql, p=pid) == {UUID(mia_vote)}
    assert as_member(api_engine, TOM, sql, p=pid) == set()  # auch die anlegende Person nicht
    assert as_member(api_engine, TOM, "SELECT id FROM poll_result WHERE id = :p", p=pid) == {pid}
    eventually_synced(OLE, "poll_vote", {ole_vote}, {mia_vote})
    eventually_synced(OLE, "poll_result", {str(pid)})
    eventually_synced(TOM, "poll_vote", set(), {mia_vote, ole_vote})


def test_after_close_hidden_until_closed(client, owner, api_engine, channel):
    """„Nach Ende“: vor dem Ende weder Stimmen anderer noch Zahlen im Sync, danach beides; wieder öffnen nimmt es
    zurück."""
    pid, (a, *_) = poll_in(client, TOM, channel, results_visibility="after_close")
    ok(vote(client, MIA, pid, a))
    mia_vote = str(vote_id(pid, MIA, a))
    assert as_member(api_engine, OLE, "SELECT id FROM poll_vote WHERE poll_id = :p", p=pid) == set()
    assert as_member(api_engine, OLE, "SELECT id FROM poll_result WHERE id = :p", p=pid) == set()
    eventually_synced(OLE, "poll", {str(pid)})
    eventually_synced(OLE, "poll_vote", set(), {mia_vote})
    eventually_synced(OLE, "poll_result", set(), {str(pid)})
    eventually_synced(MIA, "poll_vote", {mia_vote})  # die eigene Stimme immer
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    eventually_synced(OLE, "poll_vote", {mia_vote})
    eventually_synced(OLE, "poll_result", {str(pid)})
    ok(cmd(client, TOM, "poll.reopen", {"poll_id": str(pid)}))
    eventually_synced(OLE, "poll_vote", set(), {mia_vote})
    eventually_synced(OLE, "poll_result", set(), {str(pid)})


# ---------------------------------------------------------------- Geheime Wahl (Migration 0082)


def ballot(client, who: UUID, pid: UUID, option: UUID, key: UUID | None = None):
    return cmd(client, who, "poll.ballot", {"poll_id": str(pid), "option_id": str(option)}, key)


def test_geheime_wahl_zaehlt_erst_am_ende(client, owner, channel, api_engine):
    pid, (ja, nein, _) = poll_in(client, TOM, channel, secret=True)
    p = one(owner, "SELECT * FROM poll WHERE id = :p", p=pid)
    assert (p.secret, p.anonymous, p.results_visibility, p.multi) == (True, True, "after_close", False)
    key = uuid7()
    first = ok(ballot(client, MIA, pid, ja, key))
    assert first == {"poll_id": str(pid)} == ok(ballot(client, MIA, pid, ja, key))  # Wiederholung, keine zweite Stimme
    for other in (ja, nein):  # auch vom zweiten Gerät und auch für dieselbe Option
        assert code(ballot(client, MIA, pid, other)) == "already_voted"
    ok(ballot(client, OLE, pid, ja))
    ok(ballot(client, TOM, pid, nein))
    # Während der Wahl kennt niemand Zahlen, auch die Beteiligung nicht
    assert counts(owner, pid) == ({}, 0)
    assert as_member(api_engine, TOM, "SELECT id FROM poll_result WHERE id = :p", p=pid) == set()
    assert as_member(api_engine, TOM, "SELECT member_id FROM poll_ballot WHERE poll_id = :p", p=pid) == {TOM}
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert counts(owner, pid) == ({ja: {"yes": 2, "maybe": 0, "no": 0}, nein: {"yes": 1, "maybe": 0, "no": 0}}, 3)
    eventually_synced(OLE, "poll_result", {str(pid)})
    eventually_synced(OLE, "poll_ballot", {str(stable("poll_ballot", pid, OLE))},
                      {str(stable("poll_ballot", pid, m)) for m in (MIA, TOM)})


def test_geheime_wahl_steht_nirgends_mit_person(client, owner, channel):
    """Jede Zeile jeder Tabelle: nie die Person und ihre Wahl zusammen, auch nicht im Protokoll der Commands"""
    pid, (ja, nein, _) = poll_in(client, TOM, channel, secret=True)
    since = one(owner, "SELECT now() AS at").at
    ok(ballot(client, MIA, pid, ja))
    ok(ballot(client, OLE, pid, nein))
    assert code(ballot(client, OLE, pid, ja)) == "already_voted"
    tables = [r.name for r in rows(owner, """SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
                                          WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
                                            AND has_schema_privilege(schemaname, 'USAGE')""")]
    assert "public.poll_tally" in tables
    seen = set()
    with owner.connect() as c:
        for t in tables:
            for (row,) in c.execute(text(f"SELECT x::text FROM {t} x WHERE x::text LIKE :a OR x::text LIKE :b"),
                                    {"a": f"%{ja}%", "b": f"%{nein}%"}):
                seen.add(t)
                assert str(MIA) not in row and str(OLE) not in row, (t, row)
    assert seen == {"public.poll_option", "public.poll_tally"}
    assert not rows(owner, """SELECT 1 FROM domain_event WHERE occurred_at >= :s
                              AND payload::text LIKE :p AND actor_id = :m""", s=since, p=f"%{pid}%", m=MIA)
    # Summen ohne Zeitpunkt, Zettel ohne Zeitpunkt
    cols = {r.column_name for r in rows(owner, """SELECT column_name FROM information_schema.columns
                                                  WHERE table_name IN ('poll_ballot', 'poll_tally')""")}
    assert cols == {"id", "poll_id", "member_id", "option_id", "votes"}


def test_geheime_wahl_unter_drei_stimmen_ohne_ergebnis(client, owner, channel):
    pid, (ja, _, _) = poll_in(client, TOM, channel, secret=True)
    ok(ballot(client, MIA, pid, ja))
    ok(ballot(client, OLE, pid, ja))
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert counts(owner, pid) == ({}, 2)


def test_geheime_wahl_verbotene_wege(client, owner, channel, api_engine):
    pid, (ja, nein, _) = poll_in(client, TOM, channel, secret=True, deadline=(
        datetime.now(UTC) + timedelta(hours=1)).isoformat())
    # Apps vor 0.8.7: Ihre Stimme stünde mit Person in `poll_vote`
    assert code(vote(client, MIA, pid, ja)) == "secret_ballot"
    for who in (MIA, TOM):
        neu = {"poll_id": str(pid), "option": options("Neu")[0]}
        assert cmd(client, who, "poll.add_option", neu).status_code == 403
    assert ballot(client, EVA, pid, ja).status_code == 404  # sieht die Unterhaltung nicht
    assert ballot(client, MIA, pid, uuid7()).status_code == 422
    with api_engine.begin() as c:  # die Funktion prüft selbst, nicht nur der Command
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(EVA)})
        got = c.execute(text("SELECT cf_poll_cast(:i, :p, :o)"), {"i": uuid7(), "p": pid, "o": ja}).scalar()
        assert got == "invalid"
    for sql in ("SELECT 1 FROM poll_tally", "INSERT INTO poll_ballot (id, poll_id, member_id) VALUES (:p, :p, :m)"):
        with pytest.raises(ProgrammingError, match="permission denied"), api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
            c.execute(text(sql), {"p": pid, "m": MIA} if ":p" in sql else {})
    ok(ballot(client, MIA, pid, ja))
    with owner.begin() as c:
        c.execute(text("UPDATE poll SET deadline = now() - interval '1 second' WHERE id = :p"), {"p": pid})
    assert code(ballot(client, OLE, pid, nein)) == "poll_closed"  # zu spät
    with owner.begin() as c:
        close_due_polls(c, datetime.now(UTC), only=[pid])
    assert code(ballot(client, OLE, pid, nein)) == "poll_closed"
    # Wieder öffnen verriete über den Unterschied die nächste Stimme
    assert code(cmd(client, TOM, "poll.reopen", {"poll_id": str(pid)})) == "secret_ballot"
    normal, (x, _, _) = poll_in(client, TOM, channel, anonymous=True)
    assert ballot(client, MIA, normal, x).status_code == 422
    for extra in ({"multi": True}, {"allow_add_options": True}, {"kind": "scheduling"}):
        assert create(client, TOM, channel, secret=True, **extra)[2].status_code == 422


def test_geheime_wahl_gleichzeitig_nur_eine_stimme(client, owner, channel):
    pid, (ja, nein, _) = poll_in(client, TOM, channel, secret=True)
    out: list[int] = []
    threads = [threading.Thread(target=lambda o=o: out.append(ballot(client, MIA, pid, o).status_code))
               for o in (ja, nein, ja, nein)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(out) == [202, 409, 409, 409]
    assert one(owner, "SELECT sum(votes) AS n FROM poll_tally WHERE poll_id = :p", p=pid).n == 1


def test_geheime_wahl_erinnert_nur_wer_fehlt(client, owner, channel):
    now = datetime.now(UTC)
    pid, (ja, _, _) = poll_in(client, TOM, channel, secret=True, remind_before_deadline=True,
                              deadline=(now + timedelta(days=3)).isoformat())
    ok(ballot(client, MIA, pid, ja))
    with owner.begin() as c:
        create_poll_reminders(c, now + timedelta(days=2, hours=1), only=[pid])
    told = {r.member_id for r in rows(owner, "SELECT member_id FROM notification WHERE message_id = :p", p=pid)}
    assert OLE in told and MIA not in told


# ---------------------------------------------------------------- Benachrichtigungen


def run_event(owner, type_: str, aggregate_id: UUID, payload: dict, actor: UUID):
    ev = SimpleNamespace(id=uuid7(), type=type_, aggregate_type="conversation", aggregate_id=aggregate_id,
                         actor_id=actor, payload=payload)
    with owner.begin() as c:
        notifications(c, ev, datetime.now(UTC))
    return ev


def test_poll_new_goes_to_subscribers(client, owner, channel):
    """Wie eine neue Nachricht: im Kanal nur, wer „Alles“ gewählt hat; eigene Regel `poll_new`."""
    pid = uuid7()
    with owner.begin() as c:  # direkt einfügen: kein Ereignis, das der laufende Worker mitzählt
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:p, :c, :a, 'Pytest?')"),
                  {"p": pid, "c": channel, "a": TOM})
        c.execute(text("INSERT INTO poll (id, created_by, question, conversation_id) VALUES (:p, :a, 'Pytest?', :c)"),
                  {"p": pid, "a": TOM, "c": channel})
        c.execute(text("""INSERT INTO conversation_participant (id, conversation_id, member_id, notify_level)
                          VALUES (:i, :c, :m, 'all') ON CONFLICT (conversation_id, member_id)
                          DO UPDATE SET notify_level = 'all'"""),
                  {"i": stable("conversation_participant", channel, OLE), "c": channel, "m": OLE})
    try:
        ev = run_event(owner, "PollCreated", channel, {"message_id": str(pid), "poll_id": str(pid)}, TOM)
        bell = one(owner, "SELECT member_id, type, title, body FROM notification WHERE id = :i",
                   i=stable("notification", ev.id, OLE))
        assert (bell.member_id, bell.type, bell.body) == (OLE, "poll_new", "Pytest?")
        assert bell.title.endswith("hat eine Umfrage gestartet")
        assert one(owner, "SELECT count(*) AS n FROM notification WHERE id = :i",
                   i=stable("notification", ev.id, MIA)).n == 0  # Kanal-Standard: nur Erwähnungen
        assert one(owner, "SELECT count(*) AS n FROM notification_delivery WHERE member_id = :m "
                          "AND rule_key = 'poll_new' AND id = :i",
                   m=OLE, i=stable("delivery", ev.id, OLE, "poll_new", "push")).n == 1
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE conversation_participant SET notify_level = NULL "
                           "WHERE conversation_id = :c AND member_id = :m"), {"c": channel, "m": OLE})


def test_reminder_once_and_only_to_non_voters(client, owner, channel):
    deadline = datetime.now(UTC) + timedelta(hours=30)  # weit genug weg, damit der laufende Worker nicht erinnert
    pid, (a, *_) = poll_in(client, TOM, channel, deadline=deadline.isoformat(), remind_before_deadline=True)
    ok(vote(client, MIA, pid, a))
    fake_now = deadline - timedelta(hours=23)
    with owner.begin() as c:
        assert create_poll_reminders(c, deadline - timedelta(hours=25), only=[pid]) == 0  # noch zu früh
        assert create_poll_reminders(c, fake_now, only=[pid]) > 0
        assert create_poll_reminders(c, fake_now + timedelta(minutes=5), only=[pid]) == 0
    source = stable("poll_reminder", pid, one(owner, "SELECT deadline FROM poll WHERE id = :p", p=pid)
                    .deadline.isoformat())
    got = {r.member_id for r in rows(owner, "SELECT member_id FROM notification WHERE type = 'poll_reminder' "
                                            "AND id = ANY(:i)",
                                     i=[stable("notification", source, m) for m in (ADA, TOM, MIA, OLE)])}
    assert got == {ADA, OLE}  # nicht Mia (abgestimmt), nicht Tom (angelegt)


def test_reminder_hangs_on_message_and_has_no_preview_with_ttl(client, owner):
    """Wie „Neue Umfrage“: die Glocke hängt an der Nachricht (läuft sie ab, verschwindet sie), und in einer Unterhaltung
    mit Frist steht die Frage nicht in Push und Mail."""
    d = uuid7()
    DMS.append(d)
    ok(cmd(client, TOM, "conversation.create_dm", {"id": str(d), "member_ids": [str(MIA), str(OLE)],
                                                     "subject": "Pytest Frist"}))
    ok(cmd(client, TOM, "conversation.set_message_ttl", {"conversation_id": str(d), "ttl_days": 7}))
    deadline = datetime.now(UTC) + timedelta(hours=30)
    pid, _ = poll_in(client, TOM, d, question="Geheime Frage?", deadline=deadline.isoformat(),
                     remind_before_deadline=True)
    with owner.begin() as c:
        assert create_poll_reminders(c, deadline - timedelta(hours=23), only=[pid]) > 0
    bells = rows(owner, "SELECT member_id, message_id FROM notification WHERE type = 'poll_reminder' "
                        "AND target_url = :u", u=f"/chats/{d}")
    assert {b.member_id for b in bells} == {MIA, OLE} and {b.message_id for b in bells} == {pid}
    sent = rows(owner, "SELECT body, message_id FROM notification_delivery WHERE rule_key = 'poll_reminder' "
                       "AND target_url = :u AND channel IN ('push', 'mail')", u=f"/chats/{d}")
    assert sent and all(r.body is None and r.message_id == pid for r in sent)


# ---------------------------------------------------------------- Terminfindung


def wall(at: datetime) -> str:
    """Wandzeit der Option in Europe/Berlin: übernommene Zusagen gelten nur für deren Beginn."""
    return at.astimezone(ZoneInfo("Europe/Berlin")).strftime("%Y-%m-%dT%H:%M:00")


def test_scheduling_creates_event_with_commitments(client, owner, rudel, channel):
    day = (datetime.now(UTC) + timedelta(days=20)).replace(hour=16, minute=0, second=0, microsecond=0)
    opts = [{"id": str(uuid7()), "starts_at": (day + timedelta(days=i)).isoformat()} for i in range(2)]
    pid, (o1, o2) = poll_in(client, TOM, channel, kind="scheduling", opts=opts, question="Pytest-Terminfindung")
    ok(vote(client, MIA, pid, o1, o2, answers=("yes", "no")))
    ok(vote(client, OLE, pid, o1, o2, answers=("maybe", "yes")))
    ok(vote(client, ADA, pid, o1, answers=("yes",)))
    assert counts(owner, pid)[0][o1] == {"yes": 2, "maybe": 1, "no": 0}
    eid = uuid7()
    EVENTS.append(eid)
    event = {"id": str(eid), "title": "Pytest-Terminfindung", "local_start": wall(day),
             "duration_min": 90, "visibility": "rudel", "rudel_ids": [str(rudel)]}
    payload = {"poll_id": str(pid), "option_id": str(o1), "commit_yes": True, "event": event}
    assert code(cmd(client, MIA, "poll.create_event", payload)) == "forbidden"  # nur die anlegende Person
    res = ok(cmd(client, TOM, "poll.create_event", payload))
    assert res["committed"] == 2 and res["skipped"] == []
    occ = UUID(res["occurrence_id"])
    got = {(r.member_id, r.status, r.set_by) for r in rows(
        owner, "SELECT member_id, status, set_by FROM commitment WHERE occurrence_id = :o", o=occ)}
    assert got == {(MIA, "going", TOM), (ADA, "going", TOM)}
    assert TOM in {r.member_id for r in rows(owner, "SELECT member_id FROM event_responsible WHERE event_id = :e",
                                             e=eid)}
    changed = rows(owner, "SELECT payload FROM domain_event WHERE type = 'CommitmentChanged' AND aggregate_id = :o",
                   o=occ)
    assert {r.payload["member_id"] for r in changed} == {str(MIA), str(ADA)}


def test_scheduling_skips_voters_who_cannot_see_the_event(client, owner, rudel):
    """Terminfindung in einer Direktnachricht mit Eva (nicht im Rudel), Termin fürs Rudel: Eva wird übersprungen statt
    zugesagt, sonst sähe sie den Termin über die Zusage."""
    d = uuid7()
    DMS.append(d)
    ok(cmd(client, TOM, "conversation.create_dm", {"id": str(d), "member_ids": [str(MIA), str(EVA)],
                                                     "subject": "Pytest Termin"}))
    day = (datetime.now(UTC) + timedelta(days=25)).replace(hour=16, minute=0, second=0, microsecond=0)
    opts = [{"id": str(uuid7()), "starts_at": (day + timedelta(days=i)).isoformat()} for i in range(2)]
    pid, (o1, _) = poll_in(client, TOM, d, kind="scheduling", opts=opts, question="Pytest-Terminfindung")
    for m in (MIA, EVA):
        ok(vote(client, m, pid, o1, answers=("yes",)))
    eid = uuid7()
    EVENTS.append(eid)
    event = {"id": str(eid), "title": "Pytest-Termin für das Rudel", "local_start": wall(day),
             "duration_min": 60, "visibility": "rudel", "rudel_ids": [str(rudel)]}
    res = ok(cmd(client, TOM, "poll.create_event", {"poll_id": str(pid), "option_id": str(o1), "commit_yes": True,
                                                    "event": event}))
    assert res["committed"] == 1 and res["skipped"] == [str(EVA)]
    assert {r.member_id for r in rows(owner, "SELECT member_id FROM commitment WHERE occurrence_id = :o",
                                      o=UUID(res["occurrence_id"]))} == {MIA}


def test_scheduling_commit_needs_revealed_votes(client, rudel, channel):
    day = datetime.now(UTC) + timedelta(days=40)
    opts = [{"id": str(uuid7()), "starts_at": (day + timedelta(days=i)).isoformat()} for i in range(2)]
    pid, (o1, _) = poll_in(client, TOM, channel, kind="scheduling", opts=opts, results_visibility="after_close")
    eid = uuid7()
    EVENTS.append(eid)
    event = {"id": str(eid), "title": "Pytest-Termin", "local_start": day.strftime("%Y-%m-%dT10:00:00"),
             "duration_min": 60,
             "visibility": "rudel", "rudel_ids": [str(rudel)]}
    payload = {"poll_id": str(pid), "option_id": str(o1), "commit_yes": True, "event": event}
    assert code(cmd(client, TOM, "poll.create_event", payload)) == "poll_open"
    res = ok(cmd(client, TOM, "poll.create_event", {**payload, "commit_yes": False}))
    assert res["committed"] == 0


def test_poll_in_ride_chat(client, owner, api_engine, rudel):
    """Fahrt-Chat (Migration 0014) wie eine Direktnachricht: Beteiligte legen an und stimmen ab; wer zusteigt, sieht die
    bisherigen Umfragen, wer aussteigt, keine neuen und stimmt nicht mehr ab (F-RIDE-04 AK2)."""
    oid = make_occurrence(owner, rudel)
    start = one(owner, "SELECT start_at FROM occurrence WHERE id = :o", o=oid).start_at
    rid = uuid7()
    ok(cmd(client, TOM, "ride.offer", {"id": str(rid), "occurrence_id": str(oid), "seats": 3,
                                       "depart_at": (start - timedelta(hours=1)).isoformat(),
                                       "meeting_point": "Parkplatz Hallenbad"}))
    ok(cmd(client, MIA, "ride.join", {"ride_id": str(rid)}))
    chat = ride_chat_id(rid)
    assert code(create(client, OLE, chat, ride_id=str(rid))[2]) == "forbidden"  # sieht die Fahrt, fährt nicht mit
    first, (a, *_) = poll_in(client, MIA, chat, ride_id=str(rid))  # der Fahrt-Chat entsteht mit der Umfrage
    assert one(owner, "SELECT kind FROM conversation WHERE id = :c", c=chat).kind == "ride"
    ok(cmd(client, OLE, "ride.join", {"ride_id": str(rid)}))
    for r in rows(owner, "SELECT participant_ids FROM poll_option WHERE poll_id = :p", p=first):
        assert set(r.participant_ids) == {str(TOM), str(MIA), str(OLE)}
    ok(vote(client, OLE, first, a))
    ok(cmd(client, OLE, "ride.leave", {"ride_id": str(rid)}))
    deadline = datetime.now(UTC) + timedelta(hours=30)
    second, _ = poll_in(client, TOM, chat, deadline=deadline.isoformat(), remind_before_deadline=True)
    assert code(vote(client, OLE, first, a)) == "forbidden"
    seen = lambda m: as_member(api_engine, m, "SELECT id FROM poll WHERE conversation_id = :c", c=chat)  # noqa: E731
    assert seen(OLE) == {first}
    assert seen(MIA) == {first, second}
    assert seen(EVA) == set()
    # Wer wieder einsteigt, sieht die Umfrage aus der Zwischenzeit nicht und wird nicht an sie erinnert
    ok(cmd(client, OLE, "ride.join", {"ride_id": str(rid)}))
    assert seen(OLE) == {first}
    with owner.begin() as c:
        assert create_poll_reminders(c, deadline - timedelta(hours=23), only=[second]) > 0
    reminded = {r.member_id for r in rows(owner, "SELECT member_id FROM notification WHERE type = 'poll_reminder' "
                                                 "AND target_url = :u", u=f"/chats/{chat}")}
    assert reminded == {MIA}  # nicht Ole, nicht Tom (angelegt)
    # Wer angelegt hat und ausgestiegen ist, beendet nicht mehr
    ok(cmd(client, MIA, "ride.leave", {"ride_id": str(rid)}))
    assert code(cmd(client, MIA, "poll.close", {"poll_id": str(first)})) == "forbidden"
