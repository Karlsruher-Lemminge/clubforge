"""Selbstlöschende Nachrichten (SPEC.md F-CHAT-09): Rechte je Art, Frist ab Server-Eingang, Löschjob."""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import chats
from clubforge.chats import DmCreate, dm_id, event_chat_id
from clubforge.db import tx
from clubforge.ids import uuid7
from clubforge.worker import expire_messages

from .conftest import PERSONAS
from .test_chats import (  # noqa: F401
    DMS,
    _cleanup,
    auth,
    channel_of,
    cmd,
    code,
    new_topic,
    occurrence,
    ok,
    one,
    rudel,
    send,
)

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))


def set_ttl(client, who: UUID, conv: UUID, days: int | None, **extra):
    return cmd(client, who, "conversation.set_message_ttl", {"conversation_id": str(conv), "ttl_days": days, **extra})


def expiry(owner, mid: UUID):
    return one(owner, "SELECT expires_at, created_at FROM message WHERE id = :m", m=mid)


@pytest.fixture(scope="module")
def dm(client) -> UUID:
    d = dm_id(ADA, MIA)  # nicht die Seed-DMs: das Aufräumen von test_chats löscht alle DMS
    DMS.append(d)
    ok(cmd(client, ADA, "conversation.create_dm", {"id": str(d), "member_ids": [str(MIA)]}))
    return d


def test_rights_dm(client, owner, dm):
    assert code(set_ttl(client, MIA, dm, 3)) == "invalid_command"  # nur 1, 7, 30, 90, 365
    assert set_ttl(client, EVA, dm, 7).status_code == 404  # sieht die Unterhaltung nicht
    assert set_ttl(client, PIA, dm, 7).status_code == 404
    assert ok(set_ttl(client, ADA, dm, 7)) == {"ttl_days": 7}  # jede beteiligte Person
    assert ok(set_ttl(client, MIA, dm, None)) == {"ttl_days": None}
    assert set_ttl(client, OLE, dm, 7).status_code == 404


def test_rights_channel_and_topic(client, owner, rudel):
    chan = channel_of(owner, rudel)
    topic = new_topic(client, MIA, rudel)
    for conv in (chan, topic):
        assert code(set_ttl(client, MIA, conv, 7)) == "forbidden"  # Mitglied, kein Admin
        assert code(set_ttl(client, OLE, conv, 7)) == "forbidden"
        assert set_ttl(client, EVA, conv, 7).status_code == 404
        assert ok(set_ttl(client, TOM, conv, 30)) == {"ttl_days": 30}  # Rudel-Admin
        assert ok(set_ttl(client, ADA, conv, None)) == {"ttl_days": None}
    # auch Ersteller:in des Themas braucht dafür die Admin-Rolle
    assert code(set_ttl(client, MIA, topic, 1)) == "forbidden"


def test_rights_event_chat(client, owner, rudel, occurrence):
    chat = event_chat_id(occurrence)
    extra = {"occurrence_id": str(occurrence)}
    assert code(set_ttl(client, OLE, chat, 7, **extra)) == "forbidden"  # darf den Termin nicht bearbeiten
    assert ok(set_ttl(client, ADA, chat, 7, **extra)) == {"ttl_days": 7}  # Ada ist verantwortlich, legt den Chat an
    row = one(owner, "SELECT kind, message_ttl FROM conversation WHERE id = :c", c=chat)
    assert row.kind == "event" and row.message_ttl == timedelta(days=7)
    assert code(set_ttl(client, MIA, chat, None)) == "forbidden"
    assert set_ttl(client, EVA, chat, None).status_code == 404
    ok(set_ttl(client, ADA, chat, None))


def test_deadline_starts_at_server_receipt_and_is_fixed(client, owner, rudel):
    topic = new_topic(client, TOM, rudel, "Frist")
    before, _ = send(client, MIA, topic, "vorher")
    assert expiry(owner, before).expires_at is None  # Standard „aus“
    key = uuid7()
    assert ok(cmd(client, TOM, "conversation.set_message_ttl",
                  {"conversation_id": str(topic), "ttl_days": 1}, key)) == {"ttl_days": 1}
    ok(cmd(client, TOM, "conversation.set_message_ttl", {"conversation_id": str(topic), "ttl_days": 1}, key))  # Wdh.
    assert expiry(owner, before).expires_at is None  # gilt nur für danach eingehende Nachrichten
    one_day, _ = send(client, MIA, topic, "ein Tag")
    row = expiry(owner, one_day)
    assert row.expires_at - row.created_at == timedelta(days=1)
    assert abs((row.expires_at - datetime.now(UTC)) - timedelta(days=1)) < timedelta(minutes=1)
    # Änderung wirkt nicht rückwirkend
    ok(set_ttl(client, TOM, topic, 7))
    assert expiry(owner, one_day).expires_at == row.expires_at
    seven, _ = send(client, MIA, topic, "sieben Tage")
    r7 = expiry(owner, seven)
    assert r7.expires_at - r7.created_at == timedelta(days=7)
    # Bearbeiten verlängert die Frist nicht
    ok(cmd(client, MIA, "message.edit", {"id": str(seven), "body": "sieben Tage, bearbeitet"}))
    assert expiry(owner, seven).expires_at == r7.expires_at
    # unverändert: keine weitere Systemnachricht
    assert ok(set_ttl(client, TOM, topic, 7))["unchanged"]
    # Systemnachrichten: je Änderung eine (1 Tag, 7 Tage), laufen nie ab
    sysmsgs = [(r.body, r.expires_at, r.author_id) for r in owner.connect().execute(
        text("SELECT body, expires_at, author_id FROM message "
             "WHERE conversation_id = :c AND system_type = 'ttl_changed' ORDER BY created_at, id"), {"c": topic})]
    assert sysmsgs == [("1", None, TOM), ("7", None, TOM)]
    # ausschalten: neue Nachrichten ohne Frist
    ok(set_ttl(client, TOM, topic, None))
    off, _ = send(client, MIA, topic, "wieder ohne")
    assert expiry(owner, off).expires_at is None
    assert one(owner, "SELECT body FROM message WHERE conversation_id = :c AND system_type = 'ttl_changed' "
                      "ORDER BY created_at DESC, id DESC LIMIT 1", c=topic).body == "0"


def test_dm_default_ttl(monkeypatch, owner):
    monkeypatch.setattr(chats, "settings", SimpleNamespace(dm_default_ttl_days=30))
    d = dm_id(ADA, OLE)
    DMS.append(d)
    with tx(ADA) as conn:
        chats.dm_create(conn, ADA, DmCreate(id=d, member_ids=[OLE]))
    assert one(owner, "SELECT message_ttl FROM conversation WHERE id = :c", c=d).message_ttl == timedelta(days=30)


def test_history_hides_expired(client, owner, rudel):
    topic = new_topic(client, TOM, rudel, "Verlauf")
    ok(set_ttl(client, TOM, topic, 1))
    old, _ = send(client, MIA, topic, "abgelaufen")
    new, _ = send(client, MIA, topic, "gültig")
    with owner.begin() as c:
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": old})
    got = client.get(f"/api/v1/conversations/{topic}/messages", headers=auth(MIA)).json()["messages"]
    ids = {m["id"]: m for m in got}
    assert str(old) not in ids and str(new) in ids
    assert ids[str(new)]["expires_at"] and ids[str(new)]["system_type"] is None
    assert any(m["system_type"] == "ttl_changed" for m in got)


def test_expiry_job(client, owner, rudel):
    topic = new_topic(client, TOM, rudel, "Löschjob")
    ok(set_ttl(client, TOM, topic, 1))
    gone, _ = send(client, MIA, topic, "wird gelöscht")
    far, _ = send(client, OLE, topic, "weit zurück und abgelaufen")
    keep, _ = send(client, OLE, topic, "bleibt")
    reply, _ = send(client, MIA, topic, "Antwort auf die gelöschte", reply_to_id=str(gone))
    ok(cmd(client, OLE, "reaction.set", {"message_id": str(gone), "emoji": "👍", "on": True}))
    notif = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, body, target_url, message_id)
                          VALUES (:i, :m, 'MessagePosted', 'Ole hat dich erwähnt', 'wird gelöscht', :u, :msg)"""),
                  {"i": notif, "m": MIA, "u": f"/chats/{topic}", "msg": gone})
        c.execute(text("UPDATE message SET expires_at = now() - interval '2 hours' WHERE id = :m"), {"m": gone})
        # außerhalb des Sync-Fensters (in_window = false) muss der Job trotzdem greifen
        c.execute(text("""UPDATE message SET expires_at = now() - interval '1 minute', in_window = false,
                          created_at = now() - interval '200 days' WHERE id = :m"""), {"m": far})
    assert one(owner, "SELECT cf_before_message_expiry(ARRAY[]::uuid[]) AS x") is not None  # Haken für P6
    assert expire_messages() >= 2
    assert one(owner, "SELECT 1 AS x FROM message WHERE id = ANY(:i)", i=[gone, far]) is None  # hart, kein Platzhalter
    assert one(owner, "SELECT count(*) AS n FROM message_reaction WHERE message_id = :m", m=gone).n == 0
    assert one(owner, "SELECT 1 AS x FROM message WHERE id = :m", m=keep) is not None
    # Antwort zeigt ins Leere, bleibt aber erhalten
    r = one(owner, "SELECT reply_to_id, body FROM message WHERE id = :m", m=reply)
    assert r.reply_to_id == gone and r.body == "Antwort auf die gelöschte"
    # Glocke: Eintrag bleibt, Vorschau weg
    n = one(owner, "SELECT body, title FROM notification WHERE id = :i", i=notif)
    assert n is not None and n.body is None and n.title == "Ole hat dich erwähnt"
    ev = one(owner, """SELECT payload FROM domain_event WHERE type = 'MessagesExpired'
                       AND payload -> 'conversations' ? :c ORDER BY seq DESC LIMIT 1""", c=str(topic))
    assert ev is not None and ev.payload["count"] >= 2
    # Idempotenz: zweiter Lauf findet nichts mehr und erzeugt kein weiteres Ereignis
    count = one(owner, "SELECT count(*) AS n FROM domain_event WHERE type = 'MessagesExpired'").n
    assert expire_messages() == 0
    assert one(owner, "SELECT count(*) AS n FROM domain_event WHERE type = 'MessagesExpired'").n == count
    # Antworten auf eine gelöschte Nachricht sind nicht mehr möglich
    assert code(send(client, MIA, topic, "zu spät", reply_to_id=str(gone))[1]) == "invalid_command"


def test_system_messages_never_expire(client, owner, rudel):
    topic = new_topic(client, TOM, rudel, "System")
    ok(set_ttl(client, TOM, topic, 1))
    assert one(owner, "SELECT expires_at FROM message WHERE conversation_id = :c AND system_type = 'ttl_changed'",
               c=topic).expires_at is None


def test_search_skips_expired_and_system_messages(client, owner, rudel):
    topic = new_topic(client, TOM, rudel, "Suche")
    ok(set_ttl(client, TOM, topic, 1))
    word = f"zebrafink{uuid7().hex[:8]}"
    old, _ = send(client, MIA, topic, f"{word} abgelaufen")
    new, _ = send(client, MIA, topic, f"{word} gültig")

    def found(words_only: bool = True) -> set[str]:
        """Treffer mit dem Wort; mit Embedding-Dienst kommen sonst Nachrichten nur nach Bedeutung dazu."""
        r = client.get("/api/v1/search", params={"q": word}, headers=auth(MIA))
        return {h["id"] for h in r.json()["hits"]
                if h["type"] == "message" and not (words_only and h["match"] == "meaning")}

    assert {str(old), str(new)} <= found()
    with owner.begin() as c:  # abgelaufen, aber der Löschjob war noch nicht da
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": old})
    assert found() == {str(new)}
    assert str(old) not in found(words_only=False)
