"""Zahl am App-Symbol (Push § 2.3): dieselben Fälle wie `badge.test.ts` in core, hier gegen Postgres.

Alles in einer Transaktion als `cf_worker`, die am Ende zurückrollt: Es braucht nur eine migrierte Datenbank, keinen
Testverein, und nichts davon erreicht den Worker des Stacks."""

import json
import os
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from clubforge import badge
from clubforge.config import settings
from clubforge.ids import uuid7

CASES = json.loads((Path(__file__).parent / "badge_cases.json").read_text())["cases"]


@pytest.fixture(scope="module")
def engine():
    e = create_engine(settings.db_url.replace(f"{settings.db_user}:", "cf_worker:", 1).replace(
        settings.db_password, os.environ["CF_WORKER_DB_PASSWORD"], 1))
    yield e
    e.dispose()


@pytest.fixture
def conn(engine):
    with engine.connect() as c:
        yield c
        c.rollback()


def member(conn, name: str):
    mid = uuid7()
    conn.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status, first_login_at)
                         VALUES (:i, :n, :n, 'Badge', :e, 'active', now())"""),
                 {"i": mid, "n": name, "e": f"{mid}@example.org"})
    return mid


def conversation(conn, kind: str, me, other):
    cid = uuid7()
    if kind == "news":
        nid = uuid7()
        conn.execute(text("""INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
                             VALUES (:i, 'Badge', 'Badge', 'club', true, now(), :a)"""), {"i": nid, "a": other})
        conn.execute(text("INSERT INTO conversation (id, kind, news_post_id) VALUES (:i, 'news', :n)"),
                     {"i": cid, "n": nid})
    else:
        conn.execute(text("""INSERT INTO conversation (id, kind, participant_ids, created_by)
                             VALUES (:i, 'dm', CAST(:p AS jsonb), :o)"""),
                     {"i": cid, "p": json.dumps(sorted([str(me), str(other)])), "o": other})
    return cid


def participant(conn, cid, me, read=None, muted=False, archived=False):
    conn.execute(text("""INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at,
                                                               notify_level, archived)
                         VALUES (:i, :c, :m, :r, :l, :a)
                         ON CONFLICT (conversation_id, member_id) DO UPDATE SET last_read_at = excluded.last_read_at,
                           notify_level = excluded.notify_level, archived = excluded.archived"""),
                 {"i": uuid7(), "c": cid, "m": me, "r": read, "l": "muted" if muted else None, "a": archived})


def message(conn, cid, author, at, deleted=None, expires=None):
    mid = uuid7()
    conn.execute(text("""INSERT INTO message (id, conversation_id, author_id, source_name, body, created_at)
                         VALUES (:i, :c, :a, :n, 'x', :t)"""),
                 {"i": mid, "c": cid, "a": author, "n": None if author else "Plugin", "t": at})
    # `expires_at` setzt sonst der Trigger aus der Frist der Unterhaltung
    conn.execute(text("UPDATE message SET deleted_at = :d, expires_at = :e WHERE id = :i"),
                 {"d": deleted, "e": expires, "i": mid})
    return mid


def base(conn, me) -> int:
    """Im Testverein liest ein neues Mitglied schon die Kanäle aller; gemessen wird, was der Fall dazugibt."""
    return badge.unread(conn, me, now_of(conn))


def now_of(conn):
    return conn.execute(text("SELECT date_trunc('milliseconds', now())")).scalar_one()


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_cases(conn, case):
    now = now_of(conn)

    def at(minutes):
        return None if minutes is None else now + timedelta(minutes=minutes)

    me, other = member(conn, "Ich"), member(conn, "Andere")
    before = base(conn, me)
    ids = []
    for c in case["conversations"]:
        cid = conversation(conn, c.get("kind", "dm"), me, other)
        ids.append(cid)
        for m in c["messages"]:
            message(conn, cid, me if m.get("mine") else None if m.get("plugin") else other, at(m["at"]),
                    deleted=now if m.get("deleted") else None, expires=at(m.get("expires")))
        participant(conn, cid, me, at(c.get("read")), c.get("muted", False), c.get("archived", False))
    for n in case["bell"]:
        url = n.get("url") or (f"/chats/{ids[n['conversation']]}" if "conversation" in n else "/termine")
        conn.execute(text("""INSERT INTO notification (id, member_id, type, title, body, target_url, read_at,
                                                       created_at)
                             VALUES (:i, :m, :t, 't', 'b', :u, :r, :c)"""),
                     {"i": uuid7(), "m": me, "t": n["type"], "u": url, "r": now if n.get("read") else None,
                      "c": at(n["at"])})
    assert badge.unread(conn, me, now) - before == case["expect"]


def test_only_what_the_person_sees(conn):
    """Fremde Unterhaltungen zählen nicht, ebenso wenig Nachrichten aus der Zeit vor dem Beitritt zur Gruppen-DM."""
    now = now_of(conn)
    me, a, b = member(conn, "Ich"), member(conn, "A"), member(conn, "B")
    before = base(conn, me)
    foreign = conversation(conn, "dm", a, b)
    message(conn, foreign, a, now)
    own = conversation(conn, "dm", me, a)
    old = message(conn, own, a, now)
    conn.execute(text("UPDATE message SET participant_ids = CAST(:p AS jsonb) WHERE id = :i"),
                 {"p": json.dumps([str(a), str(b)]), "i": old})
    message(conn, own, a, now)
    assert badge.unread(conn, me, now) - before == 1
    assert conn.execute(text("SELECT current_setting('app.member_id', true)")).scalar_one() == ""


def test_read_marker_from_the_device_has_milliseconds(conn):
    """Das Gerät kennt den Zeitpunkt der Nachricht nur auf Millisekunden und meldet genau diesen als gelesen."""
    now = now_of(conn)
    me, other = member(conn, "Ich"), member(conn, "Andere")
    before = base(conn, me)
    cid = conversation(conn, "dm", me, other)
    message(conn, cid, other, now + timedelta(microseconds=456))
    participant(conn, cid, me, read=now)
    assert badge.unread(conn, me, now) - before == 0


def test_outside_the_window(conn):
    now = now_of(conn)
    me, other = member(conn, "Ich"), member(conn, "Andere")
    before = base(conn, me)
    mid = message(conn, conversation(conn, "dm", me, other), other, now - timedelta(days=100))
    conn.execute(text("UPDATE message SET in_window = false WHERE id = :i"), {"i": mid})
    assert badge.unread(conn, me, now) - before == 0
