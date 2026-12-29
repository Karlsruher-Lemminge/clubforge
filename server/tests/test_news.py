"""Neuigkeiten (SPEC.md § 3.9 F-NEWS-01/02, § 4.3, § 5): Rechte, Entwurf, geplante Veröffentlichung, „Wichtig“,
Kommentare, Reaktionen, Löschen, Suche.

Benachrichtigungen laufen wie in test_notifications mit synthetischen Ereignissen und vorgegebener Uhr (morgen), damit
der Worker des Stacks die Zustellaufträge nicht anfasst. Die zeitgesteuerte Veröffentlichung geht den ganzen Weg über
`publish_due` und den Worker. Alle Neuigkeiten der Tests heißen „Pytest-…“ und werden am Ende gelöscht.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import notify_recipients
from clubforge.chats import news_chat_id
from clubforge.delivery import _precheck
from clubforge.ids import stable, uuid7
from clubforge.mail import build_mail, unsubscribe_token
from clubforge.markdown import to_plain
from clubforge.news import publish_due
from clubforge.notify import notifications

from .conftest import PERSONAS, token_for
from .test_chats import cmd, code, ok, wait_dispatched

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
SCHWIMMEN, RAD, KASSE = stable("rudel", "schwimmen"), stable("rudel", "rad"), stable("rudel", "kasse")
TOMORROW = datetime.now(UTC).replace(microsecond=0) + timedelta(days=1)


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        ids = list(c.execute(text("SELECT id FROM news_post WHERE title LIKE 'Pytest-%'")).scalars())
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = ANY(:u)"),
                  {"u": [f"/news/{i}" for i in ids]})
        c.execute(text("DELETE FROM notification WHERE target_url = ANY(:u)"),
                  {"u": [f"/news/{i}" for i in ids]})
        c.execute(text("DELETE FROM news_post WHERE id = ANY(:i)"), {"i": ids})
        c.execute(text("DELETE FROM notification_pref WHERE event_type LIKE 'news_%' AND member_id = ANY(:m)"),
                  {"m": list(PERSONAS.values())})


def create(who: UUID, client, audience="rudel", rudel_ids=(SCHWIMMEN,), **kw):
    nid = uuid7()
    payload = {"id": str(nid), "title": f"Pytest-{nid.hex[-6:]}", "body": "Text mit **fett**", "audience": audience,
               "rudel_ids": [str(r) for r in rudel_ids], **kw}
    return nid, cmd(client, who, "news.create", payload)


def visible_to(api_engine, who: UUID, table: str, ids: list[UUID]) -> set[UUID]:
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
        return set(c.execute(text(f"SELECT id FROM {table} WHERE id = ANY(:i)"), {"i": ids}).scalars())


def row(owner, nid: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT * FROM news_post WHERE id = :n"), {"n": nid}).one_or_none()


def events(owner, nid: UUID, type_: str) -> int:
    with owner.connect() as c:
        return c.execute(text("SELECT count(*) FROM domain_event WHERE aggregate_id = :n AND type = :t"),
                         {"n": nid, "t": type_}).scalar_one()


def run(owner, nid: UUID, actor: UUID):
    """NewsPublished als synthetisches Ereignis durch den Consumer (Uhr: morgen)."""
    ev = SimpleNamespace(id=uuid7(), type="NewsPublished", aggregate_type="news_post", aggregate_id=nid,
                         actor_id=actor, payload={})
    with owner.begin() as c:
        notifications(c, ev, TOMORROW)


def insert_published(owner, author: UUID, audience: str, rudel_ids: list[UUID], important=False) -> UUID:
    """Direkt angelegt (ohne Command, also ohne Ereignis in der Outbox): der Worker verteilt dazu nichts."""
    nid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO news_post (id, title, body, audience, important, published, published_at,
                                                 author_id)
                          VALUES (:id, :t, '**Bitte lesen:** [Link](https://example.org)', :a, :imp, true, now(),
                                  :by)"""),
                  {"id": nid, "t": f"Pytest-{nid.hex[-6:]}", "a": audience, "imp": important, "by": author})
        for r in rudel_ids:
            c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:i, :n, :r)"),
                      {"i": uuid7(), "n": nid, "r": r})
    return nid


# ---------------------------------------------------------------- Rechte


def test_news_post_per_rudel_and_club(client, owner):
    # Rudel-Admin im eigenen Rudel: ja; Mitglied ohne Capability: nein; Rudel, in dem Tom nicht ist: nein
    _, r = create(TOM, client)
    ok(r)
    assert create(MIA, client)[1].status_code == 403
    assert create(TOM, client, rudel_ids=(SCHWIMMEN, RAD))[1].status_code == 403  # jedes Ziel-Rudel braucht NEWS_POST
    # Verein: Vorstand (Grant der Rolle in „Alle Mitglieder“) ja, Tom nein – bis er den Grant als Person bekommt
    ok(create(ADA, client, audience="club", rudel_ids=())[1])
    assert create(TOM, client, audience="club", rudel_ids=())[1].status_code == 403
    alle = stable("rudel", "alle")
    gid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
                          VALUES (:i, :r, 'NEWS_POST', 'member', :m)"""), {"i": gid, "r": alle, "m": TOM})
    try:
        ok(create(TOM, client, audience="club", rudel_ids=())[1])
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_capability_grant WHERE id = :i"), {"i": gid})
    # Rudel ohne Ziel: Validierung
    assert create(TOM, client, rudel_ids=())[1].status_code == 422


def test_important_needs_role_and_confirmed_count(client, owner):
    # Tom hat keine Vereinsrolle mit Freigabe
    assert create(TOM, client, important=True, publish="now", confirm_recipients=1)[1].status_code == 403
    r = client.post("/api/v1/news/recipients", json={"audience": "rudel", "rudel_ids": [str(SCHWIMMEN)]},
                    headers={"Authorization": f"Bearer {token_for(TOM)}"})
    assert r.status_code == 200 and r.json()["may_send_important"] is False
    # Ada (Vorstand): an „Kasse“ (privat); falsche Zahl abgelehnt, mit aktueller Zahl in der Antwort
    r = client.post("/api/v1/news/recipients", json={"audience": "rudel", "rudel_ids": [str(KASSE)]},
                    headers={"Authorization": f"Bearer {token_for(ADA)}"})
    n = r.json()["recipients"]
    with owner.connect() as c:
        members = c.execute(text("""SELECT count(*) FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
                                    WHERE rm.rudel_id = :r AND m.status = 'active' AND m.id <> :a"""),
                            {"r": KASSE, "a": ADA}).scalar_one()
    assert n == members and r.json()["may_send_important"] is True
    nid, r = create(ADA, client, rudel_ids=(KASSE,), important=True, publish="now", confirm_recipients=n + 1)
    assert r.status_code == 409 and code(r) == "recipients_changed" and r.json()["recipients"] == n
    assert row(owner, nid) is None
    nid, r = create(ADA, client, rudel_ids=(KASSE,), important=True, publish="now", confirm_recipients=n)
    ok(r)
    assert row(owner, nid).published and row(owner, nid).important
    # Nach dem Veröffentlichen lässt sich „Wichtig“ nicht mehr ändern
    upd = {"news_post_id": str(nid), "title": "Pytest-x", "audience": "rudel", "rudel_ids": [str(KASSE)],
           "important": False}
    r = cmd(client, ADA, "news.update", upd)
    assert r.status_code == 409 and code(r) == "important_fixed"


def test_important_until_optional_and_kept(client, owner):
    until = datetime.now(UTC).replace(microsecond=0) + timedelta(days=3)
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    n = client.post("/api/v1/news/recipients", json={"audience": "rudel", "rudel_ids": [str(KASSE)]},
                    headers={"Authorization": f"Bearer {token_for(ADA)}"}).json()["recipients"]
    imp = {"rudel_ids": (KASSE,), "important": True, "confirm_recipients": n}
    # Ohne Feld (ältere App): leer, die App rechnet 14 Tage ab Veröffentlichung
    nid, r = create(ADA, client, publish="now", **imp)
    ok(r)
    assert row(owner, nid).important_until is None
    nid, r = create(ADA, client, publish="now", important_until=until.isoformat(), **imp)
    ok(r)
    assert row(owner, nid).important_until == until
    # Bearbeiten ohne Feld behält das Ende, null setzt es zurück; nach dem Veröffentlichen darf es zurückliegen
    upd = {"news_post_id": str(nid), "title": "Pytest-x", "audience": "rudel", "rudel_ids": [str(KASSE)],
           "important": True}
    ok(cmd(client, ADA, "news.update", upd))
    assert row(owner, nid).important_until == until
    ok(cmd(client, ADA, "news.update", {**upd, "important_until": past}))
    ok(cmd(client, ADA, "news.update", {**upd, "important_until": None}))
    assert row(owner, nid).important_until is None
    # Ende vor dem Erscheinen: sofort, geplant und beim Veröffentlichen eines Entwurfs abgelehnt
    assert create(ADA, client, publish="now", important_until=past, **imp)[1].status_code == 422
    assert create(ADA, client, publish="scheduled", publish_at=(until + timedelta(days=1)).isoformat(),
                  important_until=until.isoformat(), **imp)[1].status_code == 422
    nid, r = create(ADA, client, important_until=past, **imp)
    ok(r)
    assert cmd(client, ADA, "news.publish", {"news_post_id": str(nid), "confirm_recipients": n}).status_code == 422
    assert cmd(client, ADA, "news.update", {**upd, "news_post_id": str(nid), "publish": "now",
                                            "confirm_recipients": n}).status_code == 422
    # Ohne „Wichtig“ kein Ende, ohne Zeitzone kein gültiger Wert
    ok(cmd(client, ADA, "news.update", {**upd, "news_post_id": str(nid), "important": False}))
    assert row(owner, nid).important_until is None
    assert create(ADA, client, important_until="2030-01-01T00:00:00", **imp)[1].status_code == 422


# ---------------------------------------------------------------- Entwurf, Bearbeiten, Löschen


def test_draft_only_for_author(client, owner, api_engine):
    nid, r = create(TOM, client)
    ok(r)
    assert not row(owner, nid).published and row(owner, nid).aud_rudel == []
    assert row(owner, nid).rudel_ids == [str(SCHWIMMEN)]  # Anzeige-Kopie auch für Entwürfe
    assert visible_to(api_engine, TOM, "news_post", [nid]) == {nid}
    for other in (MIA, OLE, ADA):
        assert visible_to(api_engine, other, "news_post", [nid]) == set()
    assert events(owner, nid, "NewsPublished") == 0
    # Reaktion und Kommentar auf einen Entwurf: unsichtbar
    react = {"news_post_id": str(nid), "emoji": "👍", "on": True}
    assert cmd(client, MIA, "news.set_reaction", react).status_code == 404
    assert cmd(client, TOM, "news.set_reaction", react).status_code == 404
    # Andere dürfen ihn nicht veröffentlichen; Tom schon, genau einmal
    assert cmd(client, MIA, "news.publish", {"news_post_id": str(nid)}).status_code == 404
    ok(cmd(client, TOM, "news.publish", {"news_post_id": str(nid)}))
    assert ok(cmd(client, TOM, "news.publish", {"news_post_id": str(nid)})).get("duplicate")
    assert events(owner, nid, "NewsPublished") == 1
    assert row(owner, nid).aud_rudel == [str(SCHWIMMEN)]
    assert visible_to(api_engine, MIA, "news_post", [nid]) == {nid}
    assert visible_to(api_engine, PIA, "news_post", [nid]) == set()  # nicht im Rudel


def test_update_published_emits_updated_without_notification(client, owner):
    nid, r = create(TOM, client, publish="now")
    ok(r)
    upd = {"news_post_id": str(nid), "title": "Pytest-geändert", "body": "neu", "audience": "rudel",
           "rudel_ids": [str(SCHWIMMEN)], "comments_enabled": False}
    assert cmd(client, MIA, "news.update", upd).status_code == 403
    ok(cmd(client, TOM, "news.update", upd))
    p = row(owner, nid)
    assert p.title == "Pytest-geändert" and p.edited_at is not None and not p.comments_enabled
    assert events(owner, nid, "NewsUpdated") == 1 and events(owner, nid, "NewsPublished") == 1
    assert cmd(client, TOM, "news.update", {**upd, "publish": "draft"}).status_code == 409


def test_club_admin_deletes_foreign_post_and_it_is_audited(client, owner):
    nid = insert_published(owner, TOM, "club", [])  # an eine Gruppe ohne Ada sähe sie es nicht
    ok(cmd(client, ADA, "news.delete", {"news_post_id": str(nid)}))
    own, r = create(TOM, client, publish="now")
    ok(r)
    ok(cmd(client, TOM, "news.delete", {"news_post_id": str(own)}))  # eigene: kein Eintrag
    with owner.begin() as c:
        rows = c.execute(text("SELECT target_id, actor_id, action, before FROM audit_log WHERE target_id IN (:a, :b)"),
                         {"a": nid, "b": own}).all()
        c.execute(text("DELETE FROM audit_log WHERE target_id = :a"), {"a": nid})
    assert [(x.target_id, x.actor_id, x.action) for x in rows] == [(nid, ADA, "news.delete")]
    assert rows[0].before["author_id"] == str(TOM)


def test_delete_removes_comments_and_reactions(client, owner):
    nid, r = create(TOM, client, publish="now")
    ok(r)
    conv = news_chat_id(nid)
    ok(cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(conv), "body": "Erster!",
                                         "news_post_id": str(nid)}))
    ok(cmd(client, MIA, "news.set_reaction", {"news_post_id": str(nid), "emoji": "🎉", "on": True}))
    assert cmd(client, MIA, "news.delete", {"news_post_id": str(nid)}).status_code == 403
    wait_dispatched(owner, conv)
    ok(cmd(client, TOM, "news.delete", {"news_post_id": str(nid)}))
    assert ok(cmd(client, TOM, "news.delete", {"news_post_id": str(nid)})).get("duplicate")
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM conversation WHERE id = :c"), {"c": conv}).scalar_one() == 0
        assert c.execute(text("SELECT count(*) FROM message WHERE conversation_id = :c"), {"c": conv}).scalar_one() == 0
        assert c.execute(text("SELECT count(*) FROM news_reaction WHERE news_post_id = :n"),
                         {"n": nid}).scalar_one() == 0


# ---------------------------------------------------------------- Geplante Veröffentlichung


def test_scheduled_publish_once_with_notification(client, owner, api_engine):
    at = TOMORROW
    nid, r = create(TOM, client, publish="scheduled", publish_at=at.isoformat())
    ok(r)
    assert not row(owner, nid).published and row(owner, nid).publish_at == at
    assert visible_to(api_engine, MIA, "news_post", [nid]) == set()
    # In der Vergangenheit planen geht nicht
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    assert create(TOM, client, publish="scheduled", publish_at=past)[1].status_code == 422
    assert publish_due(at - timedelta(minutes=1), only=[nid]) == 0
    assert publish_due(at + timedelta(minutes=1), only=[nid]) == 1
    assert publish_due(at + timedelta(minutes=2), only=[nid]) == 0
    assert events(owner, nid, "NewsPublished") == 1
    assert row(owner, nid).published and visible_to(api_engine, MIA, "news_post", [nid]) == {nid}
    # Der Worker verteilt das Ereignis: Glocke für Mia (Zielgruppe), keine für Tom (verfasst) und Pia (nicht im Rudel)
    wait_dispatched(owner, nid)
    with owner.connect() as c:
        got = dict(c.execute(text("SELECT member_id, type FROM notification WHERE target_url = :u"),
                             {"u": f"/news/{nid}"}).all())
    assert got.get(MIA) == "news_new" and TOM not in got and PIA not in got


# ---------------------------------------------------------------- Benachrichtigungen


def test_news_new_goes_to_audience_without_author(owner):
    nid = insert_published(owner, TOM, "rudel", [SCHWIMMEN])
    run(owner, nid, TOM)
    with owner.connect() as c:
        bells = dict(c.execute(text("SELECT member_id, type FROM notification WHERE target_url = :u"),
                               {"u": f"/news/{nid}"}).all())
        audience = set(c.execute(text("""SELECT rm.member_id FROM rudel_membership rm JOIN member m
                                         ON m.id = rm.member_id WHERE rm.rudel_id = :r AND m.status = 'active'"""),
                                 {"r": SCHWIMMEN}).scalars())
        mails = c.execute(text("SELECT count(*) FROM notification_delivery WHERE target_url = :u AND channel = 'mail'"),
                          {"u": f"/news/{nid}"}).scalar_one()
    assert set(bells) == audience - {TOM} and set(bells.values()) == {"news_new"}
    assert mails == 0  # „Neue Neuigkeit“: Push und Glocke, keine Mail


def test_blocked_author_is_silent_except_important(owner):
    """Mia hat Tom blockiert: keine Benachrichtigung zu seiner Neuigkeit, „Wichtig“ kommt trotzdem an. Blockiert sie
    erst nach dem Verteilen, verwirft der Zustell-Job den Auftrag."""
    before, after = (insert_published(owner, TOM, "rudel", [SCHWIMMEN]) for _ in range(2))
    important = insert_published(owner, TOM, "rudel", [SCHWIMMEN], important=True)
    run(owner, before, TOM)
    block = uuid7()
    try:
        with owner.begin() as c:
            c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :t)"),
                      {"i": block, "m": MIA, "t": TOM})
        run(owner, after, TOM)
        run(owner, important, TOM)
        with owner.connect() as c:
            def told(nid):
                return c.execute(text("SELECT count(*) FROM notification WHERE member_id = :m AND target_url = :u"),
                                 {"m": MIA, "u": f"/news/{nid}"}).scalar_one()

            assert (told(before), told(after), told(important)) == (1, 0, 1)
            d = c.execute(text("""SELECT * FROM notification_delivery WHERE member_id = :m AND target_url = :u
                                    AND channel = 'push'"""), {"m": MIA, "u": f"/news/{before}"}).one()
            assert _precheck(c, d, d.created_at) == "blocked"
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_block WHERE id = :i"), {"i": block})


def test_important_mail_even_when_mail_switched_off(owner):
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification_pref (id, member_id, event_type, mail)
                          VALUES (:i, :m, 'news_important', false)
                          ON CONFLICT (member_id, event_type) DO UPDATE SET mail = false"""),
                  {"i": stable("notification_pref", MIA, "news_important"), "m": MIA})
    nid = insert_published(owner, ADA, "rudel", [SCHWIMMEN], important=True)
    run(owner, nid, ADA)
    with owner.connect() as c:
        rows = c.execute(text("""SELECT member_id, channel, status, body, rule_key FROM notification_delivery
                                 WHERE target_url = :u"""), {"u": f"/news/{nid}"}).all()
        bells = c.execute(text("SELECT member_id, type FROM notification WHERE target_url = :u"),
                          {"u": f"/news/{nid}"}).all()
    mail = {r.member_id: r for r in rows if r.channel == "mail"}
    assert MIA in mail and mail[MIA].status == "pending" and mail[MIA].rule_key == "news_important"
    assert mail[MIA].body.startswith("Bitte lesen: Link (https://example.org)")  # Klartext statt Markdown
    assert {b.type for b in bells} == {"news_important"}  # nicht zusätzlich „Neue Neuigkeit“
    assert TOM in mail and ADA not in mail


def test_unsubscribe_from_important_changes_nothing(client, owner):
    t = unsubscribe_token(OLE, "news_important")
    r = client.post("/api/v1/notifications/unsubscribe", params={"t": t})
    assert r.status_code == 200 and "nicht abbestellen" in r.text
    assert "nicht abbestellen" in client.get("/api/v1/notifications/unsubscribe", params={"t": t}).text
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM notification_pref WHERE member_id = :m AND event_type = :k"),
                         {"m": OLE, "k": "news_important"}).scalar_one() == 0


# ---------------------------------------------------------------- Kommentare und Reaktionen


def test_comments_only_when_allowed_and_for_audience(client, owner):
    nid, r = create(TOM, client, publish="now")
    ok(r)
    conv = news_chat_id(nid)

    def send(who, **kw):
        return cmd(client, who, "message.send", {"id": str(uuid7()), "conversation_id": str(conv), "body": "Kommentar",
                                                 "news_post_id": str(nid), **kw})

    assert send(PIA).status_code in (403, 404)  # nicht in der Zielgruppe
    assert cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(uuid7()), "body": "x",
                                             "news_post_id": str(nid)}).status_code == 422
    ok(send(MIA))
    ok(send(OLE))
    with owner.connect() as c:
        k = c.execute(text("SELECT kind, news_post_id, aud_rudel, aud_members FROM conversation WHERE id = :c"),
                      {"c": conv}).one()
    assert (k.kind, k.news_post_id, k.aud_rudel, k.aud_members) == ("news", nid, [str(SCHWIMMEN)], [str(TOM)])
    # Umfragen gibt es in Kommentaren nicht (0015)
    poll = {"id": str(uuid7()), "conversation_id": str(conv), "question": "Pytest-Frage?",
            "options": [{"id": str(uuid7()), "label": x} for x in ("Ja", "Nein")]}
    r = cmd(client, TOM, "poll.create", poll)
    assert r.status_code == 422 and code(r) == "invalid_command"
    # Kommentare abschalten: keine weiteren
    upd = {"news_post_id": str(nid), "title": "Pytest-zu", "audience": "rudel", "rudel_ids": [str(SCHWIMMEN)],
           "comments_enabled": False}
    ok(cmd(client, TOM, "news.update", upd))
    r = send(MIA)
    assert r.status_code == 403 and code(r) == "comments_disabled"
    wait_dispatched(owner, conv)


def test_comment_notifies_author(owner, client):
    nid = insert_published(owner, TOM, "rudel", [SCHWIMMEN])
    conv = news_chat_id(nid)
    with owner.begin() as c:
        c.execute(text("INSERT INTO conversation (id, kind, news_post_id, created_by) VALUES (:c, 'news', :n, :m)"),
                  {"c": conv, "n": nid, "m": MIA})
        mid = uuid7()
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:i, :c, :a, 'Danke!')"),
                  {"i": mid, "c": conv, "a": MIA})
    ev = SimpleNamespace(id=uuid7(), type="MessagePosted", aggregate_type="conversation", aggregate_id=conv,
                         actor_id=MIA, payload={"message_id": str(mid), "kind": "news"})
    with owner.begin() as c:
        notifications(c, ev, TOMORROW)
        got = c.execute(text("SELECT member_id, rule_key FROM notification_delivery WHERE message_id = :m"),
                        {"m": mid}).all()
        c.execute(text("DELETE FROM notification_delivery WHERE message_id = :m"), {"m": mid})
    # Autor:in immer abonniert (F-CHAT-01), die übrige Zielgruppe nur bei Erwähnung
    assert {(r.member_id, r.rule_key) for r in got} == {(TOM, "chat_message")}


def test_one_reaction_per_person(client, owner):
    """Wie bei Nachrichten (0031): eine andere Reaktion ersetzt die bisherige, dieselbe nimmt sie zurück; der zuletzt
    angewendete Command gewinnt, auch wiederholt."""
    nid, r = create(TOM, client, publish="now")
    ok(r)

    def react(emoji: str, on: bool = True, key=None):
        ok(cmd(client, MIA, "news.set_reaction", {"news_post_id": str(nid), "emoji": emoji, "on": on}, key=key))

    def mine():
        with owner.connect() as c:
            return c.execute(text("SELECT id, emoji FROM news_reaction WHERE news_post_id = :n AND member_id = :m"),
                             {"n": nid, "m": MIA}).all()

    keys = {"👍": uuid7(), "🎉": uuid7()}
    react("👍", key=keys["👍"])
    react("🎉", key=keys["🎉"])
    react("👍", key=keys["👍"])  # Wiederholung desselben Commands: schon angewendet
    assert [(r.id, r.emoji) for r in mine()] == [(stable("news_reaction", nid, MIA, "🎉"), "🎉")]
    react("👍")
    assert [r.emoji for r in mine()] == ["👍"]
    react("👍", on=False)
    assert mine() == []


def test_reactions_idempotent(client, owner):
    nid, r = create(TOM, client, publish="now")
    ok(r)
    payload = {"news_post_id": str(nid), "emoji": "👍", "on": True}
    key = uuid7()
    first = ok(cmd(client, MIA, "news.set_reaction", payload, key=key))
    assert ok(cmd(client, MIA, "news.set_reaction", payload, key=key)) == first  # gleicher Idempotency-Key
    ok(cmd(client, MIA, "news.set_reaction", payload))  # neuer Key, gleicher Zustand
    with owner.connect() as c:
        rows = c.execute(text("SELECT id, aud_rudel, aud_members FROM news_reaction WHERE news_post_id = :n"),
                         {"n": nid}).all()
    assert [r.id for r in rows] == [stable("news_reaction", nid, MIA, "👍")]
    assert rows[0].aud_rudel == [str(SCHWIMMEN)] and rows[0].aud_members == [str(TOM)]
    assert cmd(client, PIA, "news.set_reaction", payload).status_code == 404  # nicht in der Zielgruppe
    ok(cmd(client, MIA, "news.set_reaction", {**payload, "on": False}))
    with owner.connect() as c:
        n = c.execute(text("SELECT count(*) FROM news_reaction WHERE news_post_id = :n"), {"n": nid}).scalar_one()
    assert n == 0


# ---------------------------------------------------------------- Suche, Text, Seed


def test_search_finds_only_visible_news(client, owner):
    nid = insert_published(owner, ADA, "rudel", [KASSE])
    word = f"Pytestwort{nid.hex[-6:]}"
    with owner.begin() as c:
        c.execute(text("UPDATE news_post SET body = :b WHERE id = :n"), {"b": f"Belege und {word}", "n": nid})

    def hits(who):
        r = client.get("/api/v1/search", params={"q": word}, headers={"Authorization": f"Bearer {token_for(who)}"})
        assert r.status_code == 200, r.text
        return {h["id"] for h in r.json()["hits"] if h["type"] == "news"}

    # Nur diese Neuigkeit zählt: Mit Embedding-Dienst kommen ähnliche Neuigkeiten anderer Tests („Pytest-…“) dazu
    assert str(nid) in hits(PIA)  # im privaten Rudel „Kasse“
    assert str(nid) not in hits(MIA)


def test_seed_covers_the_rules(owner):
    """Der Seed (news_fixture) liefert Fälle für den Contract-Test: Entwurf, geplant, Verein, Rudel, privates Rudel."""
    with owner.connect() as c:
        rows = c.execute(text("SELECT id, published, publish_at, audience FROM news_post WHERE id = ANY(:i)"),
                         {"i": [stable("news", k) for k in ("versammlung", "kasse", "entwurf", "geplant")]}).all()
    by = {r.id: r for r in rows}
    assert len(by) == 4, "Seed fehlt: python -m clubforge.seed news"
    assert not by[stable("news", "entwurf")].published and by[stable("news", "geplant")].publish_at is not None
    assert by[stable("news", "versammlung")].audience == "club" and by[stable("news", "kasse")].published


# ---------------------------------------------------------------- Review


def test_update_of_scheduled_important_needs_confirmation(client, owner):
    """„Wichtig“ an einer geplanten Neuigkeit (oder neue Zielgruppe) über news.update ohne `publish`: publish_due
    verschickt sie später, also auch hier die bestätigte Zahl."""
    at = TOMORROW.isoformat()
    nid, r = create(ADA, client, rudel_ids=(KASSE,), publish="scheduled", publish_at=at)
    ok(r)
    upd = {"news_post_id": str(nid), "title": "Pytest-wichtig", "audience": "rudel", "rudel_ids": [str(KASSE)],
           "important": True}
    r = cmd(client, ADA, "news.update", upd)
    assert r.status_code == 409 and code(r) == "recipients_changed"
    assert not row(owner, nid).important
    n = r.json()["recipients"]
    ok(cmd(client, ADA, "news.update", {**upd, "confirm_recipients": n}))
    assert row(owner, nid).important and row(owner, nid).publish_at is not None
    # Zielgruppe auf den ganzen Verein: neue Zahl, neue Bestätigung
    club = {**upd, "audience": "club", "rudel_ids": [], "confirm_recipients": n}
    r = cmd(client, ADA, "news.update", club)
    assert r.status_code == 409 and r.json()["recipients"] > n and row(owner, nid).audience == "rudel"
    # Als Entwurf (publish „draft“) braucht es keine Zahl, die Planung ist dann weg
    ok(cmd(client, ADA, "news.update", {**club, "confirm_recipients": None, "publish": "draft"}))
    assert row(owner, nid).publish_at is None


def test_plain_text_once_per_news(owner, monkeypatch):
    calls = []
    monkeypatch.setattr(notify_recipients, "to_plain", lambda s: calls.append(s) or to_plain(s))
    nid = insert_published(owner, TOM, "rudel", [SCHWIMMEN])
    run(owner, nid, TOM)
    assert len(calls) == 1


def test_important_mail_has_the_full_text(owner):
    nid = insert_published(owner, ADA, "rudel", [KASSE], important=True)
    body = "Bitte lesen. " + "Viel Text. " * 400  # rund 4.400 Zeichen
    with owner.begin() as c:
        c.execute(text("UPDATE news_post SET body = :b WHERE id = :n"), {"b": body, "n": nid})
    run(owner, nid, ADA)
    with owner.connect() as c:
        rows = c.execute(text("SELECT channel, body FROM notification_delivery WHERE target_url = :u"),
                         {"u": f"/news/{nid}"}).all()
        bell = c.execute(text("SELECT body FROM notification WHERE target_url = :u LIMIT 1"),
                         {"u": f"/news/{nid}"}).scalar_one()
    mails = [r.body for r in rows if r.channel == "mail"]
    assert mails and all(m == body.strip() for m in mails)
    assert len(bell) <= 140 and all(len(r.body) <= 140 for r in rows if r.channel == "push")
    msg = build_mail(to="x@example.org", member_id=PIA, rule_key="news_important", title="Wichtig: x", body=mails[0],
                     target_url=f"/news/{nid}")
    txt = msg.get_body(("plain",)).get_content()
    assert "Viel Text. Viel Text." in txt and txt.count("Viel Text.") == 400 and "Neuigkeit ansehen" in txt
    # Andere Regeln kürzen, mit Hinweis
    txt = build_mail(to="x@example.org", member_id=PIA, rule_key="mention", title="t", body=body,
                     target_url="/").get_body(("plain",)).get_content()
    assert "… weiter in der App" in txt and txt.count("Viel Text.") < 100


def test_deleted_news_drops_deliveries_and_bells(client, owner):
    nid, r = create(TOM, client, publish="now")
    ok(r)
    wait_dispatched(owner, nid)
    url = f"/news/{nid}"
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM notification WHERE target_url = :u"), {"u": url}).scalar_one()
    d = SimpleNamespace(created_at=datetime.now(UTC), channel="push", member_id=MIA, rule_key="news_new",
                        target_url=url, message_id=None, only_if_unread=False, notification_id=None, command_id=None,
                        sent_at=None, plugin_id=None)
    with owner.connect() as c:
        assert _precheck(c, d, datetime.now(UTC)) is None
    ok(cmd(client, TOM, "news.delete", {"news_post_id": str(nid)}))
    with owner.connect() as c:
        assert _precheck(c, d, datetime.now(UTC)) == "news_deleted"
    wait_dispatched(owner, nid)
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM notification WHERE target_url = :u"), {"u": url}).scalar_one() == 0
        assert not c.execute(text("""SELECT count(*) FROM notification_delivery
                                     WHERE target_url = :u AND status = 'pending'"""), {"u": url}).scalar_one()


def test_publish_due_rechecks_rights(client, owner):
    """Beim geplanten Zeitpunkt fehlt das Recht: Entwurf statt Veröffentlichung, Glocke an die verfassende Person."""
    gid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
                          VALUES (:i, :r, 'NEWS_POST', 'member', :m)"""), {"i": gid, "r": SCHWIMMEN, "m": MIA})
    try:
        nid, r = create(MIA, client, publish="scheduled", publish_at=TOMORROW.isoformat())
        ok(r)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_capability_grant WHERE id = :i"), {"i": gid})
    assert publish_due(TOMORROW + timedelta(minutes=1), only=[nid]) == 0
    p = row(owner, nid)
    assert not p.published and p.publish_at is None
    assert events(owner, nid, "NewsPublished") == 0 and events(owner, nid, "NewsPublishFailed") == 1
    wait_dispatched(owner, nid)
    with owner.connect() as c:
        got = c.execute(text("SELECT member_id, type, title FROM notification WHERE target_url = :u"),
                        {"u": f"/news/{nid}"}).all()
    assert [(g.member_id, g.type) for g in got] == [(MIA, "news_not_published")]
    assert got[0].title == "Neuigkeit nicht veröffentlicht: Berechtigung fehlt"


@pytest.mark.parametrize("change", ["blocked", "muted"])
def test_publish_due_rechecks_the_person(client, owner, change):
    """Zugang gesperrt oder Schreibsperre seit dem Planen: bleibt Entwurf."""
    nid, r = create(ADA, client, audience="club", rudel_ids=(), publish="scheduled", publish_at=TOMORROW.isoformat())
    ok(r)
    sid = uuid7()
    with owner.begin() as c:
        if change == "blocked":
            c.execute(text("UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Test' WHERE id = :m"),
                      {"m": ADA})
        else:
            c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, until, created_by)
                              VALUES (:i, :m, 'mute', 'Test', now() + interval '2 days', :m)"""), {"i": sid, "m": ADA})
    try:
        assert publish_due(TOMORROW + timedelta(minutes=1), only=[nid]) == 0
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :m"),
                      {"m": ADA})
            c.execute(text("DELETE FROM member_sanction WHERE id = :i"), {"i": sid})
    assert not row(owner, nid).published


def test_private_targets_stay_private(client, owner):
    """0045: Dass eine Neuigkeit auch an eine private Gruppe geht, erfährt nur, wer dazugehört oder sie bearbeitet."""
    nid = insert_published(owner, ADA, "rudel", [SCHWIMMEN, KASSE])
    title = row(owner, nid).title

    def seen(who: UUID) -> tuple[set, set]:
        h = {"Authorization": f"Bearer {token_for(who)}"}
        got = client.get(f"/api/v1/news/{nid}", headers=h).json()
        found = [any(x["id"] == str(nid) for x in client.get("/api/v1/search", headers=h, params={
            "q": title, "types": "news", "rudel": str(g)}).json()["hits"]) for g in (SCHWIMMEN, KASSE)]
        return set(got["rudel_ids"]), found

    assert seen(MIA) == ({str(SCHWIMMEN)}, [True, False])
    assert seen(ADA)[0] == {str(SCHWIMMEN), str(KASSE)}


def test_audience_locked_after_publishing(client, owner):
    nid, r = create(ADA, client, rudel_ids=(KASSE,), publish="now")
    ok(r)
    upd = {"news_post_id": str(nid), "title": "Pytest-fest", "audience": "club", "rudel_ids": []}
    r = cmd(client, ADA, "news.update", upd)
    assert r.status_code == 409 and code(r) == "audience_locked" and row(owner, nid).audience == "rudel"
    ok(cmd(client, ADA, "news.update", {**upd, "audience": "rudel", "rudel_ids": [str(KASSE)]}))
    assert row(owner, nid).title == "Pytest-fest"
    wait_dispatched(owner, nid)  # Glocken vor dem Aufräumen am Ende
