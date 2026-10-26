"""Härtung des Workers (Review 2026-10): ein kaputtes Ereignis hält den Verteiler nicht an, Jobs der Hauptschleife
scheitern einzeln, die Zustellung prüft vor dem Senden erneut, ob die Person die Nachricht noch lesen darf, und
Benachrichtigungen nennen keine privaten Gruppen.

Die Consumer laufen hier mit eigenem Namen im Testprozess (`dispatch_once` mit eigenem Dict); der Worker des Stacks
kennt sie nicht und fasst ihre Offsets nicht an.
"""

# ruff: noqa: F811  (importierte Fixtures aus test_chats und test_delivery werden als Parameter genutzt)

import json
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import text

from clubforge import worker
from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_chats import RUDEL, _cleanup, channel_of, rudel  # noqa: F401
from .test_delivery import _clean, go, join, make_delivery, member, row  # noqa: F401
from .test_notifications import DAY, clear, make_event, post, run

TOM, MIA, OLE = PERSONAS["tom"], PERSONAS["mia"], PERSONAS["ole"]


# ---------------------------------------------------------------- Verteiler


def _emit(owner, kind: str) -> UUID:
    """Wie outbox.emit, aber mit bekannter ID."""
    eid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload)
                          VALUES (:id, 'PytestPoison', 'member', :a, CAST(:p AS jsonb))"""),
                  {"id": eid, "a": MIA, "p": json.dumps({"kind": kind})})
    return eid


def visible(owner, eid: UUID, timeout: float = 10) -> None:
    """Der Verteiler liest nur Ereignisse, deren Transaktion älter ist als alle laufenden (pg_snapshot_xmin)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with owner.connect() as c:
            if c.execute(text("""SELECT txid < pg_snapshot_xmin(pg_current_snapshot()) FROM domain_event
                                 WHERE id = :e"""), {"e": eid}).scalar():
                return
        time.sleep(0.1)
    raise AssertionError("Ereignis wird nicht sichtbar")


def test_poison_event_is_retried_then_skipped_and_other_consumers_keep_running(owner):
    """Wirft ein Consumer bei einem Ereignis, bleibt sein Offset davor stehen (bis zu MAX_ATTEMPTS Durchläufe), der
    andere Consumer arbeitet weiter; danach wird das Ereignis übersprungen und in event_dead_letter vermerkt."""
    a, b = f"pytest-poison-a-{uuid4().hex[:6]}", f"pytest-poison-b-{uuid4().hex[:6]}"
    seen_a: list[UUID] = []
    seen_b: list[UUID] = []

    def boom_on_bad(conn, ev):
        if ev.type == "PytestPoison" and ev.payload.get("kind") == f"bad-{a}":
            raise RuntimeError("kaputtes Ereignis")
        seen_a.append(ev.id)

    consumers = {a: boom_on_bad, b: lambda conn, ev: seen_b.append(ev.id)}
    try:
        worker.dispatch_once(consumers)  # legt die Offsets „ab jetzt“ an
        bad, good = _emit(owner, f"bad-{a}"), _emit(owner, "good")
        visible(owner, good)
        for attempt in range(1, worker.MAX_ATTEMPTS):
            worker.dispatch_once(consumers)
            assert good not in seen_a, "der Offset darf nicht über das kaputte Ereignis springen"
            assert good in seen_b and bad in seen_b, "der andere Consumer muss weiterlaufen"
            with owner.connect() as c:
                assert c.execute(text("SELECT attempts FROM event_dead_letter WHERE consumer = :c AND event_id = :e"),
                                 {"c": a, "e": bad}).scalar() == attempt
        worker.dispatch_once(consumers)  # letzter Versuch: übersprungen, das nächste Ereignis kommt dran
        assert good in seen_a and bad not in seen_a
        with owner.connect() as c:
            dl = c.execute(text("SELECT attempts, error FROM event_dead_letter WHERE consumer = :c AND event_id = :e"),
                           {"c": a, "e": bad}).one()
        assert dl.attempts == worker.MAX_ATTEMPTS and "kaputtes Ereignis" in dl.error
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM event_dead_letter WHERE consumer = ANY(:c)"), {"c": [a, b]})
            c.execute(text("DELETE FROM event_consumer_offset WHERE consumer = ANY(:c)"), {"c": [a, b]})
            c.execute(text("DELETE FROM domain_event WHERE type = 'PytestPoison'"))


def test_failed_attempt_rolls_back_the_consumers_writes(owner):
    """Ein Datenbankfehler im Consumer bricht die Transaktion des Stapels nicht ab: der Savepoint je Ereignis nimmt ihn
    zurück, der Fehlversuch wird trotzdem vermerkt."""
    name = f"pytest-poison-tx-{uuid4().hex[:6]}"
    marker = f"pytest-poison-{uuid4().hex[:8]}"

    def half_then_boom(conn, ev):
        if ev.type == "PytestPoison" and ev.payload.get("kind") == marker:
            conn.execute(text("SELECT 1/0"))  # Datenbankfehler: ohne Savepoint wäre die Transaktion verloren

    try:
        worker.dispatch_once({name: half_then_boom})
        ev = _emit(owner, marker)
        visible(owner, ev)
        worker.dispatch_once({name: half_then_boom})
        with owner.connect() as c:
            assert c.execute(text("SELECT attempts FROM event_dead_letter WHERE consumer = :c AND event_id = :e"),
                             {"c": name, "e": ev}).scalar() == 1
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM event_dead_letter WHERE consumer = :c"), {"c": name})
            c.execute(text("DELETE FROM event_consumer_offset WHERE consumer = :c"), {"c": name})
            c.execute(text("DELETE FROM domain_event WHERE type = 'PytestPoison'"))


def test_one_failing_job_does_not_stop_the_main_loop(monkeypatch):
    """Ein Fehler in einem stündlichen Job hält Erinnerungen und Verteiler nicht auf (früher brach tick() ab)."""
    calls: list[str] = []

    def boom():
        raise RuntimeError("Job kaputt")

    for name in ("expire_messages", "extend_series", "refresh_windows", "_housekeeping", "polls_once", "purge_files",
                 "digest_once", "moderation_once", "publish_due"):
        monkeypatch.setattr(worker, name, boom)
    monkeypatch.setattr(worker, "reminders_once", lambda: calls.append("reminders"))
    monkeypatch.setattr(worker, "dispatch_once", lambda: calls.append("dispatch") or 0)
    worker.tick({})
    assert calls == ["reminders", "dispatch"]


# ---------------------------------------------------------------- Zustellung: erneute Prüfung vor dem Senden


def test_delivery_rechecks_that_the_message_is_still_readable(owner, member, rudel):
    """Ruhezeit und „nur wenn ungelesen“ verzögern um Stunden: wer inzwischen nicht mehr mitlesen darf, die Nachricht
    gemeldet ist oder die verfassende Person blockiert hat, bekommt keinen Text mehr."""
    chan = channel_of(owner, rudel)
    mid = post(owner, chan, MIA, "nur fürs Rudel")
    gone = make_delivery(owner, member, message_id=mid, conversation_id=chan)
    go(gone)
    assert (row(owner, gone).status, row(owner, gone).reason) == ("suppressed", "not_visible")

    join(owner, rudel, member)
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": member})
    fine = make_delivery(owner, member, message_id=mid, conversation_id=chan)
    go(fine)
    assert row(owner, fine).reason == "no_device"  # Vorprüfung bestanden, nur kein Gerät

    with owner.begin() as c:
        c.execute(text("UPDATE message SET moderation_state = 'under_review' WHERE id = :m"), {"m": mid})
    try:
        review = make_delivery(owner, member, "mail", message_id=mid, conversation_id=chan)
        go(review)
        assert row(owner, review).reason == "under_review"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE message SET moderation_state = 'none' WHERE id = :m"), {"m": mid})

    with owner.begin() as c:
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :b)"),
                  {"i": uuid7(), "m": member, "b": MIA})
    try:
        blocked = make_delivery(owner, member, message_id=mid, conversation_id=chan)
        go(blocked)
        assert row(owner, blocked).reason == "blocked"
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_block WHERE member_id = :m AND blocked_member_id = :b"),
                      {"m": member, "b": MIA})


# ---------------------------------------------------------------- Inhalte der Benachrichtigungen


def test_new_event_names_private_groups_only_to_their_members(owner, rudel):
    """CLAUDE.md: Ziel-Rudel verraten IDs privater Gruppen, nie deren Namen. Mia ist nur im offenen Rudel, Ole auch im
    privaten."""
    secret = uuid7()
    RUDEL.append(secret)
    name = f"Geheimrunde {str(secret)[-6:]}"
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel (id, name, slug, visibility) VALUES (:r, :n, :s, 'private')"""),
                  {"r": secret, "n": name, "s": f"pytest-geheim-{str(secret)[-12:]}"})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)"),
                  {"i": uuid7(), "r": secret, "m": OLE})
    eid, oid = make_event(owner, rudel, DAY + timedelta(days=5), "Pytest-Geheimziel")  # räumt test_chats._cleanup ab
    with owner.begin() as c:
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": secret})
    url = f"/termin/{oid}"
    try:
        run(owner, "EventCreated", eid, {"occurrences": 1}, TOM)
        with owner.connect() as c:
            body = dict(c.execute(text("SELECT member_id, body FROM notification WHERE target_url = :u"),
                                  {"u": url}).all())
        assert MIA in body and OLE in body
        assert name not in body[MIA]
        assert name in body[OLE]
    finally:
        clear(owner, url)


def test_reaction_push_has_no_text_for_self_deleting_messages(owner, rudel):
    """Reaktion auf eine selbstlöschende Nachricht: Glocke und Zustellung ohne Nachrichtentext (wie bei `_chat`)."""
    chan = channel_of(owner, rudel)
    mid = post(owner, chan, MIA, "verschwindet bald")
    with owner.begin() as c:
        c.execute(text("UPDATE message SET expires_at = now() + interval '1 day' WHERE id = :m"), {"m": mid})
        c.execute(text("""INSERT INTO message_reaction (id, message_id, member_id, emoji)
                          VALUES (:i, :m, :o, '👍')"""), {"i": uuid7(), "m": mid, "o": OLE})
        c.execute(text("""INSERT INTO notification_pref (id, member_id, event_type, push, mail, bell)
                          VALUES (:i, :m, 'reaction', true, null, null)
                          ON CONFLICT (member_id, event_type) DO UPDATE SET push = true"""),
                  {"i": uuid7(), "m": MIA})
    url = f"/chats/{chan}"
    try:
        run(owner, "ReactionAdded", mid, {"message_id": str(mid)}, OLE)
        with owner.connect() as c:
            bodies = c.execute(text("""SELECT body FROM notification_delivery WHERE message_id = :m
                                       AND rule_key = 'reaction'"""), {"m": mid}).scalars().all()
        assert bodies and all(b is None for b in bodies)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM notification_pref WHERE member_id = :m AND event_type = 'reaction'"),
                      {"m": MIA})
        clear(owner, url)


# ---------------------------------------------------------------- Anonymisierung


def test_anonymize_drops_responsibility_and_invitations_for_upcoming_events(owner, monkeypatch):
    """„Ehemaliges Mitglied“ bleibt nicht als Verantwortliche:r oder Eingeladene:r künftiger Termine stehen; vergangene
    Termine behalten den (dann pseudonymen) Eintrag."""
    from clubforge import lifecycle

    monkeypatch.setattr(lifecycle.audit, "write", lambda *a, **k: None)
    mid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status, joined_year)
                          VALUES (:id, 'Paula Gehtweg', 'Paula', 'Gehtweg', :e, 'active', 2020)"""),
                  {"id": mid, "e": f"pytest.gehtweg.{str(mid)[-8:]}@example.net"})
    now = datetime.now(UTC)
    past, past_occ = make_event(owner, None, now - timedelta(days=3), "Pytest-Vorbei", visibility="private",
                                responsible=(mid,))
    future, future_occ = make_event(owner, None, now + timedelta(days=10), "Pytest-Bald", visibility="private",
                                    responsible=(mid,))
    try:
        with owner.begin() as c:
            for e in (past, future):
                c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                          {"i": uuid7(), "e": e, "m": mid})
            for o in (past_occ, future_occ):
                c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                          {"i": uuid7(), "o": o, "m": mid})
            c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' "
                           "WHERE id = :m"), {"m": mid})
            assert lifecycle.anonymize_member(c, mid) is not None
        with owner.connect() as c:
            def has(table: str, col: str, val: UUID) -> bool:
                return bool(c.execute(text(f"SELECT 1 FROM {table} WHERE {col} = :v AND member_id = :m"),
                                      {"v": val, "m": mid}).first())

            assert not has("event_responsible", "event_id", future) and has("event_responsible", "event_id", past)
            assert not has("event_invitee", "event_id", future) and has("event_invitee", "event_id", past)
            assert (not has("occurrence_responsible", "occurrence_id", future_occ)
                    and has("occurrence_responsible", "occurrence_id", past_occ))
    finally:
        with owner.begin() as c:
            for t in ("event_invitee", "event_responsible", "occurrence_responsible", "member_email"):
                c.execute(text(f"DELETE FROM {t} WHERE member_id = :m"), {"m": mid})
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = :m"), {"m": mid})
            c.execute(text("DELETE FROM member WHERE id = :m"), {"m": mid})
