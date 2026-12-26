"""Plugins im Gruppenkanal (Migration 0086, `plugins/chat.py`): schreiben nur in freigegebenen Kanälen, lesen nur, was
sie anspricht, und für Personen erkennbar, meldbar und löschbar wie jede Nachricht."""

import os
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.pool import NullPool

from clubforge import integrations, webhooks
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.notify_recipients import Ctx, _chat
from clubforge.plugins import chat

from .test_chats import _cleanup, auth, channel_of, cmd, code, ok, one, rudel, send, wait_dispatched  # noqa: F401
from .test_plugins_registry import ADA, MIA, OLE, _clean, example, insert, restrict, slug  # noqa: F401

SCOPES = ["chat:write", "chat:mentions"]
NAME = "Hallen-Helfer"


def execute(owner, sql: str, **p) -> None:
    with owner.begin() as c:
        c.execute(text(sql), p)


@pytest.fixture
def bot(client, owner, slug, rudel):  # noqa: F811
    doc = example("auslagen", slug, scopes=SCOPES, optional_scopes=[], webhooks=["BotMentioned"], notices=[])
    doc["name"] = {"de": NAME, "en": "Hall Helper"}
    pid, aid = insert(owner, doc, SCOPES, groups=(rudel,))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)

    def call(method: str, path: str, **kw):
        return client.request(method, f"/api/v1/integration/plugin{path}", headers={"Authorization": f"Bearer {raw}"},
                              **kw)

    def write(conv, body="Halle 2 ist frei", key=None, **more):
        return call("POST", "/messages", json={"conversation_id": str(conv), "text": body, "key": key or str(uuid7()),
                                               **more})

    yield SimpleNamespace(id=pid, account=aid, call=call, write=write, channel=channel_of(owner, rudel))
    execute(owner, "DELETE FROM report WHERE target_id IN (SELECT id FROM message WHERE source_plugin_id = :p)", p=pid)
    execute(owner, "DELETE FROM domain_event WHERE type = 'BotMentioned' AND payload->>'plugin_id' = :p", p=str(pid))


def mentions(owner, mid: UUID) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT id, type, aggregate_id, actor_id, payload FROM domain_event
                                 WHERE type = 'BotMentioned' AND aggregate_id = :m"""), {"m": mid}).all()


def build(bot, ev) -> dict | None:
    """Mit den Rechten des Workers, der die Meldung im Betrieb baut"""
    e = create_engine(settings.db_url.replace(f"{settings.db_user}:", "cf_worker:", 1).replace(
        settings.db_password, os.environ["CF_WORKER_DB_PASSWORD"], 1), poolclass=NullPool)
    with e.connect() as c:
        return webhooks.PLUGIN_CATALOG["BotMentioned"].build(c, ev, webhooks.Account(bot.account, SCOPES, None, bot.id))


def test_schreiben_unter_eigenem_namen(client, owner, bot):
    r = bot.write(bot.channel, "Halle 2 ist **frei**", key="a")
    assert r.status_code == 201, r.text
    mid = r.json()["id"]
    again = bot.write(bot.channel, "anders", key="a")
    assert (again.status_code, again.json()) == (200, {"id": mid, "duplicate": True})
    row = one(owner, """SELECT author_id, source_name, source_plugin_id, body, rudel_id FROM message
                        WHERE id = :m""", m=mid)
    assert (row.author_id, row.source_name, row.source_plugin_id, row.body) == (None, NAME, bot.id,
                                                                               "Halle 2 ist **frei**")
    assert row.rudel_id is not None  # Bucket der Gruppe, wie jede Nachricht im Kanal
    m = client.get(f"/api/v1/conversations/{bot.channel}/messages", headers=auth(MIA)).json()["messages"][0]
    assert (m["id"], m["author_id"], m["source_name"], m["display_name"]) == (mid, None, NAME, NAME)


def test_alter_schluessel_bleibt_eine_wiederholung(owner, bot):
    mid = bot.write(bot.channel, "gestern", key="alt").json()["id"]
    execute(owner, "UPDATE message SET created_at = now() - interval '3 days' WHERE id = :m", m=mid)
    again = bot.write(bot.channel, "heute", key="alt")
    assert (again.status_code, again.json()) == (200, {"id": mid, "duplicate": True})


def test_nur_freigegebene_kanaele(client, owner, bot, rudel):  # noqa: F811
    assert [c["conversation_id"] for c in bot.call("GET", "/channels").json()] == [str(bot.channel)]
    other = one(owner, "SELECT id FROM conversation WHERE kind = 'channel' AND rudel_id <> :r LIMIT 1", r=rudel).id
    topic = uuid7()
    ok(cmd(client, ADA, "conversation.create_topic",
           {"id": str(topic), "rudel_id": str(rudel), "subject": "Nur Personen"}))
    dm = one(owner, "SELECT id FROM conversation WHERE kind = 'dm' LIMIT 1").id
    for conv in (other, topic, dm, uuid7()):
        r = bot.write(conv)
        assert (r.status_code, code(r)) == (404, "channel_not_found"), conv
    execute(owner, "UPDATE rudel SET visibility = 'private' WHERE id = :r", r=rudel)
    try:
        assert bot.call("GET", "/channels").json() == []
        assert bot.write(bot.channel).status_code == 404
    finally:
        execute(owner, "UPDATE rudel SET visibility = 'open' WHERE id = :r", r=rudel)


def test_ohne_recht_geht_nichts(owner, bot):
    execute(owner, "UPDATE plugin SET scopes = '{}' WHERE id = :p", p=bot.id)
    execute(owner, "UPDATE service_account SET scopes = '{}' WHERE id = :a", a=bot.account)
    for r in (bot.write(bot.channel), bot.call("GET", "/channels"), bot.call("GET", f"/messages/{uuid7()}"),
              bot.call("DELETE", f"/messages/{uuid7()}")):
        assert (r.status_code, code(r)) == (403, "missing_scope")


@pytest.mark.parametrize("body, hit", [
    (f"@{NAME} ist heute frei?", True), (f"Hallo @{NAME.lower()}, ist frei?", True), ("@Hall Helper?", True),
    (f"{NAME} hat recht", False), (f"@{NAME}s Antwort", False), (f"post@{NAME}", False), ("ist heute frei?", False),
])
def test_nur_wer_es_anspricht_wird_gelesen(client, owner, bot, body, hit):
    mid, r = send(client, ADA, bot.channel, body)
    ok(r)
    evs = mentions(owner, mid)
    assert len(evs) == hit
    got = bot.call("GET", f"/messages/{mid}")
    assert got.status_code == (200 if hit else 404), got.text
    if hit:
        assert (got.json()["text"], got.json()["reply_to_id"]) == (body, None)
        data = build(bot, evs[0])
        assert {k: str(v) for k, v in data.items() if k != "person"} == {
            "message_id": str(mid), "conversation_id": str(bot.channel), "rudel_id": got.json()["rudel_id"]}
        assert data["person"] != ADA  # Kennung je Plugin, nie die Mitglieds-ID
        assert "text" not in data


def test_vorschlag_und_kennung_in_der_nachricht(client, owner, bot):
    found = client.get(f"/api/v1/conversations/{bot.channel}/plugins", headers=auth(ADA)).json()
    assert {"id": str(bot.id), "name": {"de": NAME, "en": "Hall Helper"}} in found
    mid, r = send(client, ADA, bot.channel, "schau mal", mention_ids=[str(bot.id)])
    ok(r)
    assert one(owner, "SELECT mention_ids FROM message WHERE id = :m", m=mid).mention_ids == [str(bot.id)]
    assert len(mentions(owner, mid)) == 1
    restrict(owner, bot.id, MIA)  # für Ada nicht freigegeben: kein Vorschlag, keine Meldung
    assert client.get(f"/api/v1/conversations/{bot.channel}/plugins", headers=auth(ADA)).json() == []
    mid, r = send(client, ADA, bot.channel, f"@{NAME} hallo")
    ok(r)
    assert mentions(owner, mid) == []


def test_antwort_hin_und_zurueck(client, owner, bot):
    q, r = send(client, ADA, bot.channel, f"@{NAME} frei?")
    ok(r)
    a = bot.write(bot.channel, "Ja", reply_to_id=str(q)).json()["id"]
    with owner.connect() as c:
        ev = SimpleNamespace(id=uuid7(), aggregate_id=bot.channel, actor_id=None, payload={"message_id": a})
        out = _chat(Ctx(c, ev, datetime.now(UTC)))
        assert [(n.member_id, NAME in n.title) for n in out["mention"]] == [(ADA, True)]
        c.execute(text("INSERT INTO plugin_mute (plugin_id, member_id) VALUES (:p, :m)"), {"p": bot.id, "m": ADA})
        assert _chat(Ctx(c, ev, datetime.now(UTC)))["mention"] == []
        c.rollback()
    back, r = send(client, ADA, bot.channel, "danke", reply_to_id=a)
    ok(r)
    assert len(mentions(owner, back)) == 1
    assert bot.call("GET", f"/messages/{back}").json()["reply_to_id"] == a
    # auf fremde Nachrichten, die es nicht ansprechen, antwortet es nicht
    plain, r = send(client, ADA, bot.channel, "unter uns")
    ok(r)
    assert code(bot.write(bot.channel, "misch mich ein", reply_to_id=str(plain))) == "channel_not_found"


def test_ein_plugin_ruft_nie_ein_plugin(owner, bot):
    mid = bot.write(bot.channel, f"@{NAME} noch einmal").json()["id"]
    assert mentions(owner, mid) == []
    assert bot.call("GET", f"/messages/{mid}").status_code == 404


def test_geloeschte_frage_ist_weg(client, owner, bot):
    mid, r = send(client, ADA, bot.channel, f"@{NAME} vertraulich")
    ok(r)
    ok(cmd(client, ADA, "message.delete", {"id": str(mid)}))
    assert bot.call("GET", f"/messages/{mid}").status_code == 404
    assert build(bot, mentions(owner, mid)[0]) is None


def test_melden_entfernen_und_selbst_loeschen(client, owner, bot):
    mid = bot.write(bot.channel, "Unsinn").json()["id"]
    assert cmd(client, MIA, "message.edit", {"id": mid, "body": "x"}).status_code == 403
    assert cmd(client, MIA, "message.delete", {"id": mid}).status_code == 403
    r = ok(cmd(client, MIA, "report.create", {"target_type": "message", "target_id": mid, "reason": "spam"}))
    rid = UUID(r["id"])
    rep = one(owner, "SELECT target_author_id, snapshot FROM report WHERE id = :r", r=rid)
    assert rep.target_author_id is None and rep.snapshot["author_name"] == NAME
    assert client.get(f"/api/v1/reports/{rid}", headers=auth(ADA)).status_code == 200
    ok(cmd(client, ADA, "message.delete", {"id": mid}))  # Moderation der Gruppe
    own = bot.write(bot.channel, "Falsch").json()["id"]
    assert bot.call("DELETE", f"/messages/{own}").status_code == 204
    assert bot.call("DELETE", f"/messages/{own}").status_code == 404
    person, r = send(client, ADA, bot.channel, f"@{NAME} bleibt")
    ok(r)
    assert bot.call("DELETE", f"/messages/{person}").status_code == 404
    assert one(owner, "SELECT body, deleted_body FROM message WHERE id = :m", m=own) == ("", "Falsch")
    wait_dispatched(owner, bot.channel)


def test_mengen(owner, bot):
    """Die Nachrichten stehen schon in der Datenbank: Die API läuft im eigenen Container mit ihrer echten Grenze."""
    execute(owner, """INSERT INTO message (id, conversation_id, source_plugin_id, source_name, body, created_at)
                      SELECT gen_random_uuid(), :c, :p, :n, 'x', now() - interval '1 minute'
                      FROM generate_series(1, :count)""",
            c=bot.channel, p=bot.id, n=NAME, count=chat.CHANNEL_PER_HOUR - 1)
    assert bot.write(bot.channel, key="0").status_code == 201
    r = bot.write(bot.channel, key="mehr")
    assert (r.status_code, code(r)) == (429, "chat_limit") and 3400 < int(r.headers["retry-after"]) <= 3601
    assert bot.write(bot.channel, key="0").status_code == 200  # Wiederholung zählt nicht


def test_personen_schreiben_nur_als_sie_selbst(api_engine, owner, bot):
    """Die Datenbank lässt keine Person unter dem Namen eines Plugins oder einer anderen Person schreiben."""
    for author, name in ((None, NAME), (OLE, None)):
        with api_engine.connect() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
            with pytest.raises(DBAPIError, match="row-level security"):
                c.execute(text("""INSERT INTO message (id, conversation_id, author_id, source_name, body)
                                  VALUES (:i, :c, :a, :n, 'x')"""),
                          {"i": uuid7(), "c": bot.channel, "a": author, "n": name})


def test_name_bleibt_nach_dem_entfernen(owner, bot):
    mid = bot.write(bot.channel, "Bis bald").json()["id"]
    execute(owner, "DELETE FROM plugin WHERE id = :p", p=bot.id)
    assert one(owner, "SELECT source_plugin_id, source_name, body FROM message WHERE id = :m", m=mid) == (
        None, NAME, "Bis bald")
