"""Unterhaltungen über die HTTP-API: Themen, Event-Chats, Direktnachrichten, Erwähnungen, Bearbeiten/Löschen,
Lesestand, Blockieren, Verlauf (SPEC.md F-CHAT, SPEC-v2 § 4.5). Die Rechte-Gleichheit von authz.py, RLS und Sync
prüft test_contract.py anhand der Seed-Daten (`seed chats`)."""

import importlib.util
import json
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from clubforge.chats import dm_id, event_chat_id
from clubforge.ids import stable, uuid7
from clubforge.notify import notifications

from .conftest import PERSONAS, SEED_DMS, token_for, without_seed

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
RUDEL: list[UUID] = []
MIGRATIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
EVENTS: list[UUID] = []
DMS: list[UUID] = []
BLOCKS: list[tuple[UUID, UUID]] = []


def test_ids_match_the_app():
    """Dieselben Werte prüft packages/core/src/ids.test.ts: Gerät und Server erzeugen dieselbe ID."""
    a, b = UUID("0a000000-0000-4000-8000-000000000001"), UUID("0b000000-0000-4000-8000-000000000002")
    assert str(dm_id(a, b)) == "5297bb73-8a45-5df1-ab94-564ec14aba2a" and dm_id(b, a) == dm_id(a, b)
    assert str(event_chat_id(a)) == "2f8dbdff-6703-53c4-9a44-d38aa3cb3023"
    assert str(stable("conversation_participant", a, b)) == "c7e9f13c-c902-55e6-a176-c6c8be3d2d6c"
    assert str(stable("member_block", a, b)) == "f2c5166f-80e6-58e8-8451-32c1bf63b8a8"


def cmd(client, who: UUID, name: str, payload: dict, key: UUID | None = None):
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def ok(r):
    assert r.status_code == 202, r.text
    return r.json()["result"]


def code(r) -> str:
    return r.json().get("code", "")


def wait_dispatched(owner, aggregate: UUID, timeout: float = 15.0) -> None:
    """Wartet, bis der laufende Worker alle Ereignisse der Unterhaltung verteilt hat (sonst zählt er später mit), auch
    an die Webhooks: Jeder Consumer hat seine eigene Transaktion, `webhooks` kommt nach `notifications`."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        with owner.connect() as c:
            behind = c.execute(text("""SELECT count(*) FROM domain_event e WHERE e.aggregate_id = :a AND EXISTS (
                                         SELECT 1 FROM unnest(ARRAY['notifications', 'webhooks']) n(consumer)
                                         WHERE NOT EXISTS (SELECT 1 FROM event_consumer_offset o
                                                           WHERE o.consumer = n.consumer
                                                             AND (o.last_txid, o.last_seq) >= (e.txid, e.seq)))"""),
                               {"a": aggregate}).scalar_one()
        if not behind:
            return
        time.sleep(0.2)
    raise AssertionError("Worker hat die Ereignisse nicht rechtzeitig verteilt")


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        conv = ("SELECT id FROM conversation WHERE rudel_id = ANY(:r) OR id = ANY(:d) "
                "OR occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))")
        p = {"r": RUDEL, "d": without_seed(DMS), "e": EVENTS}
        # Glocken-Einträge des Workers zu diesen Unterhaltungen (Erwähnungen, Direktnachrichten)
        urls = [f"/chats/{r.id}" for r in c.execute(text(f"SELECT id FROM conversation WHERE id IN ({conv})"), p)]
        c.execute(text("DELETE FROM notification WHERE target_url = ANY(:u)"), {"u": urls})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = ANY(:u)"), {"u": urls})
        # erst die Termine sperren, wie überall: Der Worker schreibt ihre Zielgruppe vielleicht gerade noch
        c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e) ORDER BY id FOR UPDATE"), p)
        for sql in (f"DELETE FROM message_reaction WHERE conversation_id IN ({conv})",
                    f"DELETE FROM message WHERE conversation_id IN ({conv})",
                    f"DELETE FROM conversation WHERE id IN ({conv})",
                    "DELETE FROM commitment WHERE occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",  # noqa: E501
                    "DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",
                    "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                    "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                    "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM rudel_capability_grant WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel_membership WHERE rudel_id = ANY(:r)",
                    "DELETE FROM rudel WHERE id = ANY(:r)",
                    "DELETE FROM domain_event WHERE aggregate_id = ANY(:r) OR aggregate_id = ANY(:d)"):
            c.execute(text(sql), p)
        for a, b in BLOCKS:
            c.execute(
                text("DELETE FROM member_block WHERE member_id = :a AND blocked_member_id = :b"), {"a": a, "b": b}
            )


@pytest.fixture(scope="module")
def rudel(client) -> UUID:
    """Rudel „Pytest Chats“: Ada Admin, Tom Admin, Mia und Ole Mitglieder (Eva und Pia nicht)."""
    rid = uuid7()
    RUDEL.append(rid)
    ok(
        cmd(
            client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Chats {str(rid)[-6:]}", "visibility": "open"}
        )
    )
    for m in (TOM, MIA, OLE):
        ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
    return rid


def channel_of(owner, rid: UUID) -> UUID:
    return one(owner, "SELECT id FROM conversation WHERE rudel_id = :r AND kind = 'channel'", r=rid).id


def send(client, who: UUID, conv: UUID, body: str = "hallo", **extra):
    mid = uuid7()
    r = cmd(client, who, "message.send", {"id": str(mid), "conversation_id": str(conv), "body": body, **extra})
    return mid, r


def new_topic(client, who: UUID, rid: UUID, subject="Thema", **extra) -> UUID:
    tid = uuid7()
    ok(
        cmd(
            client, who, "conversation.create_topic",
            {"id": str(tid), "rudel_id": str(rid), "subject": subject, **extra}
        )
    )
    return tid


# ---------------------------------------------------------------- Kanal und Themen


def test_channel_post_needs_capability(client, owner, rudel):
    _, r = send(client, MIA, channel_of(owner, rudel))
    assert r.status_code == 202
    # „Alle Mitglieder“: laut Standard-Grants schreibt nur der Vorstand (F-RUD-06, SPEC.md § 4.2)
    alle = channel_of(owner, stable("rudel", "alle"))
    assert code(send(client, MIA, alle)[1]) == "forbidden"
    assert send(client, ADA, alle)[1].status_code == 202
    with owner.begin() as c:  # die Testnachricht der Vorsitzenden wieder entfernen
        c.execute(text("DELETE FROM message WHERE conversation_id = :c AND author_id = :a AND body = 'hallo'"),
                  {"c": alle, "a": ADA})


def test_topic_create_and_idempotence(client, owner, rudel):
    tid, key = uuid7(), uuid7()
    payload = {"id": str(tid), "rudel_id": str(rudel), "subject": "Trainingsplan"}
    ok(cmd(client, MIA, "conversation.create_topic", payload, key))
    assert ok(cmd(client, MIA, "conversation.create_topic", payload, key)) == {"id": str(tid)}  # gleicher Schlüssel
    assert ok(cmd(client, MIA, "conversation.create_topic", payload))["duplicate"]  # gleiche ID, neuer Schlüssel
    assert one(owner, "SELECT count(*) AS n FROM conversation WHERE id = :i", i=tid).n == 1
    row = one(owner, "SELECT kind, rudel_id, created_by, subject FROM conversation WHERE id = :i", i=tid)
    assert (row.kind, row.rudel_id, row.created_by, row.subject) == ("topic", rudel, MIA, "Trainingsplan")
    # Lesestand-Zeilen für alle Mitglieder des Rudels (Trigger), nicht für Fremde
    members = {r.member_id for r in owner.connect().execute(
        text("SELECT member_id FROM conversation_participant WHERE conversation_id = :c"), {"c": tid})}
    assert members == {ADA, TOM, MIA, OLE}
    # fremde ID mit anderem Absender: Konflikt statt Übernahme
    assert code(cmd(client, TOM, "conversation.create_topic", payload)) == "conflict"


def test_topic_create_rights(client, owner, rudel):
    p = lambda: {"id": str(uuid7()), "rudel_id": str(rudel), "subject": "x"}  # noqa: E731
    assert cmd(client, EVA, "conversation.create_topic", p()).status_code == 404  # kein Mitglied
    alle = stable("rudel", "alle")
    assert code(cmd(client, MIA, "conversation.create_topic", {**p(), "rudel_id": str(alle)})) == "forbidden"
    # Kapazität weg → keine Themen (Grant nur für Admins)
    ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "TOPIC_CREATE",
                                                     "subjects": [{"type": "admins"}]}))
    try:
        assert code(cmd(client, MIA, "conversation.create_topic", p())) == "forbidden"
        ok(cmd(client, TOM, "conversation.create_topic", p()))
    finally:
        ok(cmd(client, ADA, "rudel.set_capabilities", {"rudel_id": str(rudel), "capability": "TOPIC_CREATE",
                                                         "subjects": [{"type": "all_members"}]}))


def test_topic_admins_only_and_locked(client, rudel):
    tid = new_topic(client, TOM, rudel, "Ankündigungen", admins_only_post=True)
    assert code(send(client, MIA, tid)[1]) == "forbidden"
    assert send(client, TOM, tid)[1].status_code == 202
    # sperren: nur Rudel-Admins (F-CHAT-07 AK2); gesperrt schreibt niemand mehr
    assert code(cmd(client, MIA, "conversation.update", {"conversation_id": str(tid), "locked": True})) == "forbidden"
    ok(cmd(client, TOM, "conversation.update", {"conversation_id": str(tid), "locked": True}))
    assert code(send(client, TOM, tid)[1]) == "locked"
    ok(
        cmd(
            client, TOM, "conversation.update",
            {"conversation_id": str(tid), "locked": False, "admins_only_post": False}
        )
    )
    assert send(client, MIA, tid)[1].status_code == 202
    # Betreff ändern darf die Ersteller:in oder ein Admin
    mine = new_topic(client, MIA, rudel, "Alt")
    ok(cmd(client, MIA, "conversation.update", {"conversation_id": str(mine), "subject": "Neu"}))
    assert code(
        cmd(client, OLE, "conversation.update", {"conversation_id": str(mine), "subject": "Fremd"})
    ) == "forbidden"


def test_topic_invisible_to_non_members(client, rudel):
    tid = new_topic(client, MIA, rudel)
    assert code(send(client, EVA, tid)[1]) == "forbidden"
    assert cmd(client, EVA, "conversation.update", {"conversation_id": str(tid), "subject": "x"}).status_code == 404
    assert client.get(f"/api/v1/conversations/{tid}/messages", headers=auth(EVA)).status_code == 404


def auth(who: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(who)}"}


# ---------------------------------------------------------------- Event-Chat


@pytest.fixture(scope="module")
def occurrence(owner, rudel) -> UUID:
    """Termin des Test-Rudels (sichtbar für Mitglieder), Ada verantwortlich."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(days=4)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, 'Pytest-Chattermin', :s, 60, 'rudel', :a)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "a": ADA})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": rudel})
        c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": eid, "m": ADA})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    return oid


def test_event_chat_lifecycle(client, owner, occurrence):
    chat = event_chat_id(occurrence)
    # entsteht erst mit der ersten Nachricht
    assert one(owner, "SELECT 1 AS x FROM conversation WHERE id = :c", c=chat) is None
    # falsche ID, nicht sichtbarer Termin, Nicht-Mitglied
    assert code(send(client, MIA, uuid7(), occurrence_id=str(occurrence))[1]) == "invalid_command"
    assert send(client, OLE, chat, occurrence_id=str(occurrence))[1].status_code == 202  # Ole ist im Rudel
    assert send(client, EVA, chat, occurrence_id=str(occurrence))[1].status_code == 404
    assert send(client, MIA, chat)[1].status_code == 202  # existiert jetzt, occurrence_id nicht mehr nötig
    # @alle gibt es nur in Kanal/Thema
    assert code(send(client, ADA, chat, "@alle", mention_all=True)[1]) == "forbidden"
    row = one(owner, "SELECT kind, occurrence_id, rudel_id, aud_rudel FROM conversation WHERE id = :c", c=chat)
    assert (row.kind, row.occurrence_id, row.rudel_id) == ("event", occurrence, None) and row.aud_rudel
    assert one(owner, "SELECT count(*) AS n FROM conversation WHERE occurrence_id = :o", o=occurrence).n == 1
    # Nachrichten übernehmen die Zielgruppe des Termins
    assert one(owner, "SELECT count(*) AS n FROM message WHERE conversation_id = :c AND aud_rudel = CAST(:a AS jsonb)",
               c=chat, a=json.dumps(row.aud_rudel)).n == 2
    assert client.get(f"/api/v1/conversations/{chat}/messages", headers=auth(EVA)).status_code == 404


def test_event_chat_concurrent_first_messages(client, owner):
    """Zwei gleichzeitige erste Nachrichten: genau ein Chat, beide Nachrichten kommen an."""
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC) + timedelta(days=6)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                          VALUES (:e, 'Pytest-Wettlauf', :s, 60, 'club', :a)"""),
                  {"e": eid, "s": start.replace(tzinfo=None), "a": ADA})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                          VALUES (:o, :e, :d, :s, :end)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=1)})
    chat, results = event_chat_id(oid), []

    def go(who):
        results.append(send(client, who, chat, occurrence_id=str(oid))[1])

    threads = [threading.Thread(target=go, args=(w,)) for w in (MIA, PIA, EVA)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert [r.status_code for r in results] == [202, 202, 202], [r.text for r in results]
    assert one(owner, "SELECT count(*) AS n FROM message WHERE conversation_id = :c", c=chat).n == 3


def test_event_chat_follows_audience(client, owner, occurrence):
    """Ändert sich die Zielgruppe des Termins (Zusage von Pia), zieht die Unterhaltung nach."""
    chat = event_chat_id(occurrence)
    before = one(owner, "SELECT aud_always FROM conversation WHERE id = :c", c=chat).aud_always
    assert str(PIA) not in before
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'going', :m)"""), {"i": uuid7(), "o": occurrence, "m": PIA})
    row = one(owner, "SELECT aud_always FROM conversation WHERE id = :c", c=chat)
    assert str(PIA) in row.aud_always
    msg = one(owner, "SELECT aud_always FROM message WHERE conversation_id = :c LIMIT 1", c=chat)
    assert str(PIA) in msg.aud_always
    # Pia sieht den Termin über ihre Zusage und darf im Chat schreiben, Eva weiterhin nicht
    assert send(client, PIA, chat)[1].status_code == 202
    assert code(send(client, EVA, chat)[1]) == "forbidden"


# ---------------------------------------------------------------- Direktnachrichten


def test_cleanup_spares_seed_dms(owner):
    """Die Seed-Direktnachrichten gibt es (SEED_DMS stimmt mit `seed chats` überein), Tests können sie nicht anlegen,
    und das Aufräumen lässt sie stehen. Sonst fehlt z. B. E2E 12 nach der Server-Suite die Unterhaltung Mia–Ole."""
    with owner.connect() as c:
        found = set(c.execute(text("SELECT id FROM conversation WHERE kind = 'dm' AND id = ANY(:i)"),
                              {"i": list(SEED_DMS)}).scalars())
    assert found == SEED_DMS, SEED_DMS - found
    # in jeder darf man schreiben: Gruppen mit berechneter ID lehnt `_check_can_post` ab
    with owner.connect() as c:
        assert c.execute(text("""SELECT count(*) FROM conversation WHERE kind = 'dm' AND id = ANY(:i)
                                 AND substr(id::text, 15, 1) = '5' AND jsonb_array_length(participant_ids) > 2"""),
                         {"i": list(SEED_DMS)}).scalar_one() == 0
    with pytest.raises(AssertionError, match="Seed"):
        new_dm(None, MIA, [OLE])
    other = uuid7()
    with pytest.warns(UserWarning, match="Seed"):
        assert without_seed([*SEED_DMS, other]) == [other]


def new_dm(client, who: UUID, others: list, subject: str | None = None) -> tuple[UUID, "object"]:
    cid = dm_id(who, others[0]) if len(others) == 1 else uuid7()
    assert cid not in SEED_DMS, "Seed-Unterhaltung: eine eigene anlegen (Gruppe oder anderes Paar)"
    DMS.append(cid)
    payload = {"id": str(cid), "member_ids": [str(o) for o in others]}
    if subject:
        payload["subject"] = subject
    return cid, cmd(client, who, "conversation.create_dm", payload)


def test_dm_one_to_one_is_reused(client, owner):
    cid, r = new_dm(client, MIA, [EVA])
    assert ok(r) == {"id": str(cid)}
    # die andere Seite beginnt dieselbe Unterhaltung: gleiche ID, kein zweiter Datensatz
    assert dm_id(EVA, MIA) == cid
    again = cmd(client, EVA, "conversation.create_dm", {"id": str(cid), "member_ids": [str(MIA)]})
    assert ok(again)["duplicate"]
    # falsche ID für 1:1 wird abgelehnt
    assert code(
        cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": [str(EVA)]})
    ) == "invalid_command"
    row = one(owner, "SELECT participant_ids, kind, rudel_id FROM conversation WHERE id = :c", c=cid)
    assert set(row.participant_ids) == {str(MIA), str(EVA)} and row.kind == "dm" and row.rudel_id is None
    mid, r = send(client, MIA, cid, "Hallo Eva")
    assert r.status_code == 202
    msg = one(owner, "SELECT participant_ids FROM message WHERE id = :m", m=mid)
    assert set(msg.participant_ids) == {str(MIA), str(EVA)}
    assert send(client, EVA, cid, "Hallo Mia")[1].status_code == 202
    # Unbeteiligte sehen nichts und können nichts schreiben
    assert code(send(client, OLE, cid)[1]) == "forbidden"
    assert client.get(f"/api/v1/conversations/{cid}/messages", headers=auth(OLE)).status_code == 404
    assert len(client.get(f"/api/v1/conversations/{cid}/messages", headers=auth(EVA)).json()["messages"]) == 2


def test_nobody_reserves_a_computable_id(client, owner):
    """Die ID einer Einzelunterhaltung kann jede:r ausrechnen. Als Gruppe vorab angelegt, läse die Person dort mit."""
    theirs = dm_id(OLE, EVA)
    for payload in ({"id": str(theirs), "member_ids": [str(OLE), str(EVA)]},
                    {"id": str(uuid4()), "member_ids": [str(OLE), str(EVA)]}):
        assert code(cmd(client, MIA, "conversation.create_dm", payload)) == "invalid_command"
    topic = {"id": str(theirs), "rudel_id": str(stable("rudel", "schwimmen")), "subject": "Pytest"}
    assert code(cmd(client, MIA, "conversation.create_topic", topic)) == "invalid_command"
    # Altbestand: eine solche Gruppe gilt nicht als die Einzelunterhaltung
    if one_or_none(owner, theirs) is None:
        with owner.begin() as c:
            c.execute(text("""INSERT INTO conversation (id, kind, created_by, participant_ids)
                              VALUES (:c, 'dm', :m, CAST(:p AS jsonb))"""),
                      {"c": theirs, "m": MIA, "p": json.dumps(sorted(map(str, (MIA, OLE, EVA))))})
        try:
            r = cmd(client, OLE, "conversation.create_dm", {"id": str(theirs), "member_ids": [str(EVA)]})
            assert r.status_code == 409 and code(r) == "conflict"
            assert code(send(client, OLE, theirs, "Nur für dich")[1]) == "conflict"
        finally:
            with owner.begin() as c:
                c.execute(text("DELETE FROM conversation WHERE id = :c"), {"c": theirs})


def one_or_none(owner, cid: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT 1 FROM conversation WHERE id = :c"), {"c": cid}).first()


def test_dm_validation(client):
    assert code(
        cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": [str(MIA), str(OLE)]})
    ) == "invalid_command"
    many = [str(m) for m in list(PERSONAS.values())] + [str(uuid7()) for _ in range(5)]
    assert cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": many}).status_code == 422
    ghost = uuid7()
    assert cmd(
        client, MIA, "conversation.create_dm", {"id": str(dm_id(MIA, ghost)), "member_ids": [str(ghost)]}
    ).status_code == 404
    assert cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": []}).status_code == 422


def test_block_prevents_direct_messages(client, owner):
    """Ole blockiert Eva (Seed): Eva kann Ole keine DM mehr beginnen (F-CHAT-06 AK3); Ole darf Eva schreiben."""
    cid, r = new_dm(client, EVA, [OLE])
    assert r.status_code == 403 and code(r) == "blocked"
    assert one(owner, "SELECT 1 AS x FROM conversation WHERE id = :c", c=cid) is None
    # Blockade nach bestehender 1:1: Senden wird abgelehnt
    cid, r = new_dm(client, TOM, [EVA])
    ok(r)
    assert send(client, EVA, cid)[1].status_code == 202
    ok(cmd(client, TOM, "member.block", {"member_id": str(EVA)}))
    BLOCKS.append((TOM, EVA))
    assert ok(cmd(client, TOM, "member.block", {"member_id": str(EVA)}))["blocked"]  # idempotent
    assert code(send(client, EVA, cid)[1]) == "blocked"
    assert send(client, TOM, cid)[1].status_code == 202
    # Blockaden sieht nur die blockierende Person (RLS)
    assert one(
        owner, "SELECT count(*) AS n FROM member_block WHERE blocked_member_id = :e AND member_id = :t", e=EVA, t=TOM
    ).n == 1
    ok(cmd(client, TOM, "member.unblock", {"member_id": str(EVA)}))
    assert send(client, EVA, cid)[1].status_code == 202
    assert cmd(client, TOM, "member.block", {"member_id": str(TOM)}).status_code == 422


def test_group_dm_add_leave(client, owner):
    cid, r = new_dm(client, MIA, [OLE, PIA], "Wochenende")
    ok(r)
    assert one(owner, "SELECT subject FROM conversation WHERE id = :c", c=cid).subject == "Wochenende"
    assert send(client, PIA, cid)[1].status_code == 202
    # Person hinzufügen: darf nur, wer drin ist
    assert cmd(
        client, EVA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(TOM)]}
    ).status_code == 404
    assert ok(
        cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(TOM)]})
    )["participants"] == 4
    assert ok(
        cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(TOM)]})
    )["duplicate"]
    # Standard: Tom sieht den bisherigen Verlauf nicht, neue Nachrichten schon (Migration 0044)
    assert client.get(f"/api/v1/conversations/{cid}/messages", headers=auth(TOM)).json()["messages"] == []
    assert one(owner, "SELECT count(*) AS n FROM message WHERE conversation_id = :c AND participant_ids ? :t",
               c=cid, t=str(TOM)).n == 0
    assert send(client, OLE, cid, "Hallo Tom")[1].status_code == 202
    assert [m["body"] for m in client.get(f"/api/v1/conversations/{cid}/messages",
                                          headers=auth(TOM)).json()["messages"]] == ["Hallo Tom"]
    # Blockiert Eva die Hinzufügende, darf sie sie nicht hinzufügen
    with owner.begin() as c:
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :e, :m)"),
                  {"i": uuid7(), "e": EVA, "m": MIA})
    BLOCKS.append((EVA, MIA))
    assert code(
        cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(EVA)]})
    ) == "blocked"
    # Verlassen: danach keine Rechte mehr
    assert ok(cmd(client, PIA, "conversation.leave", {"conversation_id": str(cid)}))["participants"] == 3
    assert code(send(client, PIA, cid)[1]) == "forbidden"
    assert cmd(client, PIA, "conversation.leave", {"conversation_id": str(cid)}).status_code == 404
    # 1:1 lässt sich nicht verlassen oder erweitern
    one_id, r = new_dm(client, PIA, [TOM])
    ok(r)
    assert code(cmd(client, PIA, "conversation.leave", {"conversation_id": str(one_id)})) == "not_a_group"
    assert code(
        cmd(client, PIA, "conversation.add_participants", {"conversation_id": str(one_id), "member_ids": [str(OLE)]})
    ) == "not_a_group"


@pytest.fixture
def dm_history_on(client, owner):
    """Vereinseinstellung „Neue Personen sehen den bisherigen Verlauf“ für einen Test an, danach wie vorher."""
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'chats'")
    ok(cmd(client, ADA, "config.set", {"key": "chats", "value": {"dm_history_for_new": True}}))
    yield
    if before is None:
        ok(cmd(client, ADA, "config.unset", {"key": "chats"}))
    else:
        ok(cmd(client, ADA, "config.set", {"key": "chats", "value": before.value}))


def test_group_dm_shares_history_when_the_club_wants(client, owner, dm_history_on):
    cid, r = new_dm(client, MIA, [OLE, PIA], "Mit Verlauf")
    ok(r)
    mid, r = send(client, PIA, cid, "Vorher")
    ok(r)
    ok(cmd(client, MIA, "reaction.set", {"message_id": str(mid), "emoji": "👍", "on": True}))
    ok(cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(TOM)]}))
    assert [m["body"] for m in client.get(f"/api/v1/conversations/{cid}/messages",
                                          headers=auth(TOM)).json()["messages"]] == ["Vorher"]
    assert one(owner, "SELECT participant_ids ? :t AS ok FROM message_reaction WHERE message_id = :m",
               m=mid, t=str(TOM)).ok
    # Verlassen nimmt auch hier alle Nachrichten mit
    ok(cmd(client, PIA, "conversation.leave", {"conversation_id": str(cid)}))
    assert not one(owner, "SELECT participant_ids ? :p AS ok FROM message WHERE id = :m", m=mid, p=str(PIA)).ok


def test_group_dm_without_history_keeps_reactions_with_the_message(client, owner):
    cid, r = new_dm(client, MIA, [OLE, PIA], "Ohne Verlauf")
    ok(r)
    mid, r = send(client, PIA, cid, "Vorher")
    ok(r)
    ok(cmd(client, MIA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(TOM)]}))
    ok(cmd(client, OLE, "reaction.set", {"message_id": str(mid), "emoji": "👍", "on": True}))
    row = one(owner, "SELECT participant_ids AS p FROM message_reaction WHERE message_id = :m", m=mid)
    assert str(TOM) not in row.p and str(OLE) in row.p
    # Wer verlässt, verliert auch die alten Nachrichten; die anderen behalten sie
    ok(cmd(client, PIA, "conversation.leave", {"conversation_id": str(cid)}))
    p = one(owner, "SELECT participant_ids AS p FROM message WHERE id = :m", m=mid).p
    assert sorted(p) == sorted([str(MIA), str(OLE)])


def test_group_dm_limit(client, owner):
    """Höchstens 10 Personen (F-CHAT-06): 9 anlegen, die 11. wird abgelehnt."""
    with owner.connect() as c:
        others = [r.id for r in c.execute(text("""SELECT id FROM member WHERE status = 'active' AND id <> ALL(:p)
                                                  ORDER BY id LIMIT 11"""), {"p": list(PERSONAS.values())})]
    cid, r = new_dm(client, ADA, [str(o) for o in others[:8]])
    ok(r)  # Ada + 8 = 9
    ok(cmd(client, ADA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(others[8])]}))
    r = cmd(client, ADA, "conversation.add_participants", {"conversation_id": str(cid), "member_ids": [str(others[9])]})
    assert r.status_code == 422 and code(r) == "too_many_participants"
    assert one(owner, "SELECT jsonb_array_length(participant_ids) AS n FROM conversation WHERE id = :c", c=cid).n == 10


# ---------------------------------------------------------------- Erwähnungen, Bearbeiten, Löschen


def test_mentions(client, owner, rudel):
    chan = channel_of(owner, rudel)
    mid, r = send(client, MIA, chan, "@Ole Offline schau mal", mention_ids=[str(OLE)])
    ok(r)
    assert one(owner, "SELECT mention_ids FROM message WHERE id = :m", m=mid).mention_ids == [str(OLE)]
    # liest den Kanal nicht
    assert code(send(client, MIA, chan, "@Eva", mention_ids=[str(EVA)])[1]) == "invalid_mention"
    assert code(send(client, MIA, chan, "@alle", mention_all=True)[1]) == "forbidden"  # kein MENTION_ALL
    mid, r = send(client, ADA, chan, "@alle Training fällt aus", mention_all=True)
    ok(r)
    wait_dispatched(owner, chan)
    assert one(owner, "SELECT mention_ids FROM message WHERE id = :m", m=mid).mention_ids == ["*"]
    # Benachrichtigung: erwähnte Person bekommt einen Glocken-Eintrag, nicht die Autorin
    ev = SimpleNamespace(id=uuid7(), type="MessagePosted", payload={"message_id": str(mid)})
    with owner.begin() as c:
        notifications(c, ev)
        got = {r.member_id for r in c.execute(text("SELECT member_id FROM notification WHERE target_url = :u"),
                                              {"u": f"/chats/{chan}"})}
        c.execute(text("DELETE FROM notification WHERE target_url = :u"), {"u": f"/chats/{chan}"})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = :u"), {"u": f"/chats/{chan}"})
    assert got == {TOM, MIA, OLE}


def test_dm_notification_respects_mute(client, owner):
    """Direktnachricht: Push-Auftrag (keine Glocke, SPEC.md § 5) für die übrigen Beteiligten, nicht bei „Stumm“."""
    # Ada und Ole: ein Paar, das E2E-Tests nicht benutzen (deren Einträge würden mitgezählt)
    cid, r = new_dm(client, ADA, [OLE])
    ok(r)
    ok(cmd(client, OLE, "conversation.set_muted", {"conversation_id": str(cid), "muted": True}))
    mid, r = send(client, ADA, cid, "Ping")
    ok(r)
    wait_dispatched(owner, cid)
    ev = SimpleNamespace(id=uuid7(), type="MessagePosted", payload={"message_id": str(mid)})

    def deliveries() -> int:
        with owner.begin() as c:
            notifications(c, ev)
            n = c.execute(text("SELECT count(*) FROM notification_delivery WHERE target_url = :u AND member_id = :m"),
                          {"u": f"/chats/{cid}", "m": OLE}).scalar_one()
            c.execute(text("DELETE FROM notification_delivery WHERE target_url = :u"), {"u": f"/chats/{cid}"})
            c.execute(text("DELETE FROM notification WHERE target_url = :u"), {"u": f"/chats/{cid}"})
        return n

    assert deliveries() == 0
    ok(cmd(client, OLE, "conversation.set_muted", {"conversation_id": str(cid), "muted": False}))
    assert deliveries() == 1


def test_edit_and_delete(client, owner, rudel):
    chan = channel_of(owner, rudel)
    mid, r = send(client, MIA, chan, "Fehlerhaft")
    ok(r)
    assert code(cmd(client, OLE, "message.edit", {"id": str(mid), "body": "gehackt"})) == "forbidden"
    ok(cmd(client, MIA, "message.edit", {"id": str(mid), "body": "Korrigiert"}))
    row = one(owner, "SELECT body, edited_at FROM message WHERE id = :m", m=mid)
    assert row.body == "Korrigiert" and row.edited_at is not None
    assert cmd(client, EVA, "message.edit", {"id": str(mid), "body": "x"}).status_code == 404
    # Löschen: Autor:in und Rudel-Admin, andere nicht; weich, der Text wandert in deleted_body
    assert code(cmd(client, OLE, "message.delete", {"id": str(mid)})) == "forbidden"
    ok(cmd(client, TOM, "message.delete", {"id": str(mid)}))
    row = one(owner, "SELECT body, deleted_body, deleted_at, deleted_by FROM message WHERE id = :m", m=mid)
    assert (row.body, row.deleted_body, row.deleted_by) == ("", "Korrigiert", TOM) and row.deleted_at is not None
    assert ok(cmd(client, MIA, "message.delete", {"id": str(mid)}))["duplicate"]
    assert code(cmd(client, MIA, "message.edit", {"id": str(mid), "body": "doch noch"})) == "message_deleted"
    # in der Verlaufsliste fehlt der Text
    hist = client.get(f"/api/v1/conversations/{chan}/messages", headers=auth(MIA)).json()["messages"]
    gone = next(m for m in hist if m["id"] == str(mid))
    assert gone["body"] == "" and gone["deleted_at"].endswith("Z")
    # eigene Nachricht löschen darf auch ein Mitglied
    mine, r = send(client, OLE, chan, "weg damit")
    ok(r)
    ok(cmd(client, OLE, "message.delete", {"id": str(mine)}))


def test_reply_must_stay_in_conversation(client, owner, rudel):
    chan = channel_of(owner, rudel)
    first, r = send(client, MIA, chan, "Frage")
    ok(r)
    ok(send(client, OLE, chan, "Antwort", reply_to_id=str(first))[1])
    other = new_topic(client, MIA, rudel, "Anderes Thema")
    assert code(send(client, OLE, other, "falsch", reply_to_id=str(first))[1]) == "invalid_command"


# ---------------------------------------------------------------- Lesestand und Verlauf


def test_mark_read_only_moves_forward(client, owner, rudel):
    tid = new_topic(client, MIA, rudel, "Lesestand")
    ids = [send(client, MIA, tid, f"Nachricht {i}")[0] for i in range(3)]
    with owner.connect() as c:
        times = [c.execute(text("SELECT created_at FROM message WHERE id = :m"), {"m": m}).scalar_one() for m in ids]
    ok(cmd(client, OLE, "conversation.mark_read", {"conversation_id": str(tid), "last_read_message_id": str(ids[1])}))
    # zurück: ignoriert
    ok(cmd(client, OLE, "conversation.mark_read", {"conversation_id": str(tid), "last_read_message_id": str(ids[0])}))
    row = one(owner, "SELECT last_read_message_id, last_read_at FROM conversation_participant "
                     "WHERE conversation_id = :c AND member_id = :m", c=tid, m=OLE)
    assert row.last_read_message_id == ids[1] and row.last_read_at == times[1]
    ok(cmd(client, OLE, "conversation.mark_read", {"conversation_id": str(tid), "last_read_message_id": str(ids[2])}))
    assert one(owner, "SELECT last_read_message_id AS m FROM conversation_participant "
                      "WHERE conversation_id = :c AND member_id = :o", c=tid, o=OLE).m == ids[2]
    # Nachricht aus anderer Unterhaltung oder unsichtbar
    assert cmd(
        client, OLE, "conversation.mark_read", {"conversation_id": str(tid), "last_read_message_id": str(uuid7())}
    ).status_code == 404
    assert cmd(
        client, EVA, "conversation.mark_read", {"conversation_id": str(tid), "last_read_message_id": str(ids[0])}
    ).status_code == 404
    ok(cmd(client, OLE, "conversation.archive_for_me", {"conversation_id": str(tid), "archived": True}))
    assert one(
        owner, "SELECT archived FROM conversation_participant WHERE conversation_id = :c AND member_id = :o", c=tid,
        o=OLE
    ).archived


def test_history_cursor(client, owner, rudel):
    tid = new_topic(client, MIA, rudel, "Verlauf")
    base = datetime.now(UTC) - timedelta(days=200)
    ids = []
    with owner.begin() as c:  # Nachrichten außerhalb des Sync-Fensters (älter als 90 Tage)
        for i in range(7):
            mid = uuid7()
            ids.append(mid)
            c.execute(text("""INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                              VALUES (:i, :c, :a, :b, :t, false)"""),
                      {"i": mid, "c": tid, "a": MIA, "b": f"alt {i}", "t": base + timedelta(minutes=i)})
    page = client.get(f"/api/v1/conversations/{tid}/messages", params={"limit": 3}, headers=auth(OLE)).json()
    assert [m["body"] for m in page["messages"]] == ["alt 6", "alt 5", "alt 4"] and page["has_more"]
    last = page["messages"][-1]
    assert last["created_at"].endswith("Z") and "." in last["created_at"] and last["display_name"]
    page2 = client.get(f"/api/v1/conversations/{tid}/messages",
                       params={"limit": 3, "before": last["created_at"], "before_id": last["id"]},
                       headers=auth(OLE)).json()
    assert [m["body"] for m in page2["messages"]] == ["alt 3", "alt 2", "alt 1"] and page2["has_more"]
    page3 = client.get(f"/api/v1/conversations/{tid}/messages",
                       params={
                           "limit": 3, "before": page2["messages"][-1]["created_at"],
                           "before_id": page2["messages"][-1]["id"]
                       },
                       headers=auth(OLE)).json()
    assert [m["body"] for m in page3["messages"]] == ["alt 0"] and not page3["has_more"]
    assert client.get(f"/api/v1/conversations/{tid}/messages", headers={}).status_code in (401, 403)

    # Sprung aus der Suche: lückenlos ab dem Cursor bis zur Nachricht, dazu `limit` ältere
    cursor = {"before": last["created_at"], "before_id": last["id"]}
    jump = client.get(f"/api/v1/conversations/{tid}/messages",
                      params={"limit": 1, **cursor, "until_id": str(ids[2])}, headers=auth(OLE)).json()
    assert [m["body"] for m in jump["messages"]] == ["alt 3", "alt 2", "alt 1"] and jump["has_more"] and jump["reached"]
    full = client.get(f"/api/v1/conversations/{tid}/messages", params={"limit": 5, "until_id": str(ids[1])},
                      headers=auth(OLE)).json()
    assert [m["body"] for m in full["messages"]] == [f"alt {i}" for i in range(6, -1, -1)] and not full["has_more"]
    gone = client.get(f"/api/v1/conversations/{tid}/messages", params={"until_id": str(uuid7())}, headers=auth(OLE))
    assert gone.status_code == 404 and gone.json()["code"] == "message_not_found"


# ---------------------------------------------------------------- Reaktionen: höchstens eine pro Person (0031)


def react(client, who: UUID, mid: UUID, emoji: str, on: bool = True, key: UUID | None = None):
    return ok(cmd(client, who, "reaction.set", {"message_id": str(mid), "emoji": emoji, "on": on}, key=key))


def reactions(owner, mid: UUID) -> dict[UUID, str]:
    with owner.connect() as c:
        return dict(c.execute(text("SELECT member_id, emoji FROM message_reaction WHERE message_id = :m"),
                              {"m": mid}).all())


def test_another_reaction_replaces_the_previous(client, owner, rudel):
    mid, r = send(client, TOM, channel_of(owner, rudel), "Reaktionen bitte")
    ok(r)
    react(client, MIA, mid, "👍")
    react(client, OLE, mid, "👍")
    react(client, MIA, mid, "❤️")
    assert reactions(owner, mid) == {MIA: "❤️", OLE: "👍"}
    one_row = one(owner, "SELECT id FROM message_reaction WHERE message_id = :m AND member_id = :a", m=mid, a=MIA)
    assert one_row.id == stable("reaction", mid, MIA, "❤️")  # stabile ID wie auf dem Gerät
    react(client, MIA, mid, "👍", on=False)  # zurücknehmen einer nicht (mehr) gesetzten: nichts passiert
    assert reactions(owner, mid) == {MIA: "❤️", OLE: "👍"}
    react(client, MIA, mid, "❤️", on=False)  # dieselbe noch einmal tippen nimmt sie zurück
    assert reactions(owner, mid) == {OLE: "👍"}


def test_reaction_commands_in_any_order_and_repeated(client, owner, rudel):
    """Offline-Warteschlange: Wiederholungen (gleicher Idempotency-Key) und Umsortierung geben ein festes Ergebnis,
    der zuletzt angewendete Command gewinnt."""
    chan = channel_of(owner, rudel)
    for order in (["👍", "😂"], ["😂", "👍"]):
        mid, r = send(client, TOM, chan, f"Reihenfolge {order[0]}")
        ok(r)
        keys = {e: uuid7() for e in order}
        for _ in range(2):
            for e in order:
                react(client, MIA, mid, e, key=keys[e])
        assert reactions(owner, mid) == {MIA: order[-1]}
        react(client, MIA, mid, order[0])  # derselbe Command später noch einmal angewendet
        assert reactions(owner, mid) == {MIA: order[0]}


def test_changing_the_reaction_notifies_only_once(client, owner, rudel):
    """Ein Wechsel ist keine neue Reaktion: ein Ereignis, ein Glocken-Eintrag, ein Zustellauftrag."""
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification_pref (id, member_id, event_type, push, bell)
                          VALUES (:i, :m, 'reaction', true, true)"""),
                  {"i": stable("notification_pref", TOM, "reaction"), "m": TOM})
    try:
        mid, r = send(client, TOM, channel_of(owner, rudel), "Wechsel")
        ok(r)
        for e in ("👍", "❤️", "😂"):
            react(client, MIA, mid, e)
        wait_dispatched(owner, mid)
        added = one(owner, """SELECT count(*) AS n FROM domain_event
                              WHERE aggregate_id = :m AND type = 'ReactionAdded'""", m=mid).n
        bells = one(owner, "SELECT count(*) AS n FROM notification WHERE message_id = :m AND member_id = :t",
                    m=mid, t=TOM).n
        pushes = one(owner, """SELECT count(*) AS n FROM notification_delivery
                               WHERE message_id = :m AND member_id = :t AND rule_key = 'reaction'""", m=mid, t=TOM).n
        assert (added, bells, pushes) == (1, 1, 1)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM notification_pref WHERE id = :i"),
                      {"i": stable("notification_pref", TOM, "reaction")})


def test_migration_keeps_the_newest_reaction(client, owner, rudel):
    """0031 bereinigt Altbestand: je Person bleibt die jüngste Reaktion (bei gleicher Zeit die größere ID), dann
    UNIQUE (Nachricht, Person). Läuft in einer Transaktion, die am Ende verworfen wird."""
    spec = importlib.util.spec_from_file_location("m0031", MIGRATIONS / "0031_one_reaction.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    mid, r = send(client, TOM, channel_of(owner, rudel), "Altbestand")
    ok(r)
    t = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [(MIA, "👍", t), (MIA, "❤️", t + timedelta(minutes=1)), (OLE, "👍", t), (OLE, "😂", t), (ADA, "💪", t)]
    with owner.connect() as c:
        c.execute(text("""ALTER TABLE message_reaction DROP CONSTRAINT message_reaction_message_id_member_id_key,
                          ADD CONSTRAINT message_reaction_message_id_member_id_emoji_key
                          UNIQUE (message_id, member_id, emoji)"""))
        for who, e, at in rows:
            c.execute(text("""INSERT INTO message_reaction (id, message_id, member_id, emoji, created_at)
                              VALUES (:i, :m, :w, :e, :t)"""),
                      {"i": stable("reaction", mid, who, e), "m": mid, "w": who, "e": e, "t": at})
        for table, col in m.TABLES:
            c.execute(text(m.dedupe(table, col)))
        c.execute(text("""ALTER TABLE message_reaction DROP CONSTRAINT message_reaction_message_id_member_id_emoji_key,
                          ADD CONSTRAINT message_reaction_message_id_member_id_key UNIQUE (message_id, member_id)"""))
        got = dict(c.execute(text("SELECT member_id, emoji FROM message_reaction WHERE message_id = :m"),
                             {"m": mid}).all())
        c.rollback()
    ole = max(("👍", "😂"), key=lambda e: stable("reaction", mid, OLE, e))
    assert got == {MIA: "❤️", OLE: ole, ADA: "💪"}


def test_participant_rows_are_private(api_engine, owner, rudel):
    """Lesestand sieht nur die Person selbst (F-CHAT-04 AK3: keine Lesebestätigungen)."""
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        rows = c.execute(text("SELECT DISTINCT member_id FROM conversation_participant")).all()
        blocks = c.execute(text("SELECT DISTINCT member_id FROM member_block")).all()
    assert {r.member_id for r in rows} <= {MIA} and {r.member_id for r in blocks} <= {MIA}


def test_leaving_rudel_drops_read_state(client, owner, rudel):
    chan = channel_of(owner, rudel)
    assert one(
        owner, "SELECT 1 AS x FROM conversation_participant WHERE conversation_id = :c AND member_id = :m", c=chan,
        m=OLE
    )
    ok(cmd(client, OLE, "rudel.leave", {"rudel_id": str(rudel)}))
    assert one(
        owner, "SELECT 1 AS x FROM conversation_participant WHERE conversation_id = :c AND member_id = :m", c=chan,
        m=OLE
    ) is None
    assert code(send(client, OLE, chan)[1]) == "forbidden"
