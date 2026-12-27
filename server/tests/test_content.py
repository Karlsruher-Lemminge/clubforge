"""Nutzerinhalte (Entwurf 2026-12-22 § 4.3, Migration 0061): Prüfzustand für Bilder samt Datei-Zugriff, Freigabe,
Wortfilter, Standard-Verhaltensregeln und Blockaden bei Neuigkeiten. Die Gleichheit von authz.py, RLS und Sync für den
Seed prüft test_contract.py. Wörter in den Tests sind erfunden."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

import os
import subprocess
from datetime import UTC, datetime, timedelta
from uuid import UUID

import psycopg
import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from clubforge import wordfilter
from clubforge.config import settings
from clubforge.default_rules import BODY
from clubforge.ids import stable, uuid7
from clubforge.moderation import escalate_reports, refresh_decidable, report_id

from .conftest import PERSONAS, token_for
from .test_attachments import (  # noqa: F401
    NEWS,
    REPORTED,
    _cleanup_files,
    add,
    attachment,
    fake_file,
    message,
    png,
    report,
    reporter,
    upload,
)
from .test_chats import _cleanup, channel_of, cmd, code, new_dm, ok, one, rudel, send, wait_dispatched  # noqa: F401
from .test_news import SCHWIMMEN
from .test_news import create as create_news
from .test_notifications import DAY, make_event

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
ADMIN_PW = os.environ.get("CF_ADMIN_DB_PASSWORD", "")
needs_s3 = pytest.mark.skipif(not settings.s3.enabled, reason="ohne S3 keine Anhänge")


def state(owner, aid: UUID) -> str:
    return attachment(owner, aid).review_state


def sees(api_engine, who: UUID, aid: UUID) -> bool:
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
        return c.execute(text("SELECT 1 FROM attachment WHERE id = :a"), {"a": aid}).first() is not None


def get(client, who: UUID, path: str, **params):
    return client.get(f"/api/v1{path}", params=params, headers={"Authorization": f"Bearer {token_for(who)}"})


def dismiss(client, who: UUID, rid: UUID):
    return cmd(client, who, "report.decide", {"report_id": str(rid), "dismiss": True})


@pytest.fixture(scope="module")
def crowd(owner, rudel):
    """Sechs weitere Mitglieder der Test-Gruppe: Das Tageslimit für Meldungen gilt je Person."""
    ids = [uuid7() for _ in range(6)]
    with owner.begin() as c:
        version = c.execute(text("SELECT version FROM club_rules")).scalar_one()
        for i, m in enumerate(ids):
            email = f"pytest-inhalte-{str(m)[-12:]}@example.org"
            c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email)
                              VALUES (:m, :n, 'Melde', 'Inhalte', :e)"""),
                      {"m": m, "n": f"Melde Inhalte {i} {str(m)[-6:]}", "e": email})
            c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                              VALUES (:id, :m, :e, 'manual', 1)"""), {"id": uuid7(), "m": m, "e": email})
            c.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :m, :v)"),
                      {"id": stable("rules_acceptance", m, version), "m": m, "v": version})
            for g in {rudel, SCHWIMMEN}:
                c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                          {"id": uuid7(), "r": g, "m": m})
    yield ids
    with owner.begin() as c:
        for sql in ("DELETE FROM notification WHERE member_id = ANY(:m)",
                    "DELETE FROM notification_delivery WHERE member_id = ANY(:m)",
                    "DELETE FROM member_block WHERE member_id = ANY(:m)",
                    "DELETE FROM report WHERE reporter_id = ANY(:m)",
                    "DELETE FROM rudel_membership WHERE member_id = ANY(:m)",
                    "DELETE FROM rules_acceptance WHERE member_id = ANY(:m)",
                    "DELETE FROM sync_member_rudel_field WHERE member_id = ANY(:m)",
                    "DELETE FROM sync_member_public WHERE id = ANY(:m)",
                    "DELETE FROM session WHERE member_id = ANY(:m)",
                    "DELETE FROM member_email WHERE member_id = ANY(:m)",
                    "DELETE FROM command_log WHERE member_id = ANY(:m)",
                    "DELETE FROM domain_event WHERE actor_id = ANY(:m)",
                    "DELETE FROM member WHERE id = ANY(:m)"):
            c.execute(text(sql), {"m": ids})


def image(client, owner, who: UUID, owner_type: str, owner_id: UUID, purpose: str = "attachment") -> UUID:
    aid = uuid7()
    ok(add(client, who, fake_file(owner, who, "image", purpose), owner_type, owner_id, aid))
    return aid


# ---------------------------------------------------------------- Prüfzustand


@needs_s3
def test_first_report_hides_image(client, owner, api_engine, rudel, reporter):
    """Ab der ersten Meldung sieht das Bild nur noch, wer es hochgeladen hat; der Text bleibt. Nach „kein Verstoß“ ist
    es wieder da. Andere Dateien blendet eine Meldung nicht aus."""
    mid = message(client, OLE, channel_of(owner, rudel), "Foto vom Training")
    aid, pdf = image(client, owner, OLE, "message", mid), uuid7()
    ok(add(client, OLE, fake_file(owner, OLE), "message", mid, pdf))
    assert sees(api_engine, MIA, aid)
    ok(report(client, reporter, aid))
    ok(report(client, reporter, pdf))
    assert state(owner, aid) == "reported" and state(owner, pdf) == "ok"
    assert [sees(api_engine, m, aid) for m in (OLE, MIA, TOM, reporter)] == [True, False, False, False]
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=mid).moderation_state == "none"
    ok(dismiss(client, TOM, report_id("attachment", aid, reporter)))
    assert state(owner, aid) == "ok" and sees(api_engine, MIA, aid)


@needs_s3
def test_report_of_owner_hides_its_images(client, owner, rudel, reporter):
    """Wer eine Nachricht, Neuigkeit oder ein Profil meldet, meldet die Bilder daran mit."""
    mid = message(client, OLE, channel_of(owner, rudel), "mit Bild")
    in_chat = image(client, owner, OLE, "message", mid)
    ok(report(client, reporter, mid, "message"))
    nid, r = create_news(TOM, client, publish="now")
    ok(r)
    NEWS.append(nid)
    in_news = image(client, owner, TOM, "news_post", nid)
    ok(report(client, reporter, nid, "news_post"))
    avatar = image(client, owner, OLE, "member", OLE, "avatar")
    ok(report(client, reporter, OLE, "member_profile"))
    assert [state(owner, a) for a in (in_chat, in_news, avatar)] == ["reported"] * 3
    # ein neues Foto an einem gemeldeten Profil kommt nicht an der Prüfung vorbei; Prüfende sehen es
    avatar = image(client, owner, OLE, "member", OLE, "avatar")
    assert state(owner, avatar) == "reported"
    rid = report_id("member_profile", OLE, reporter)
    assert [a["id"] for a in get(client, ADA, f"/reports/{rid}").json()["current"]["attachments"]] == [str(avatar)]
    ok(dismiss(client, ADA, rid))
    assert state(owner, avatar) == "ok"
    ok(cmd(client, OLE, "attachment.remove", {"attachment_id": str(avatar)}))


@needs_s3
def test_state_returns_when_last_report_closed(client, owner, rudel, reporter):
    """Zwei offene Meldungen (Bild und Nachricht): Eine Entscheidung allein gibt das Bild nicht frei."""
    mid = message(client, OLE, channel_of(owner, rudel), "zweimal gemeldet")
    aid = image(client, owner, OLE, "message", mid)
    ok(report(client, reporter, aid))
    ok(report(client, MIA, mid, "message"))
    ok(dismiss(client, TOM, report_id("attachment", aid, reporter)))
    assert state(owner, aid) == "reported"
    with owner.begin() as c:  # auch jeder andere Weg, eine Meldung zu schließen, zählt (Aufbewahrung, Anonymisierung)
        c.execute(text("DELETE FROM report WHERE id = :r"), {"r": report_id("message", mid, MIA)})
    assert state(owner, aid) == "ok"


@needs_s3
def test_api_cannot_write_review_state(client, owner, api_engine, rudel, reporter):
    aid = image(client, owner, OLE, "message", message(client, OLE, channel_of(owner, rudel), "x"))
    ok(report(client, reporter, aid))
    with api_engine.begin() as c, pytest.raises(ProgrammingError, match="permission denied"):
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(OLE)})
        c.execute(text("UPDATE attachment SET review_state = 'ok' WHERE id = :a"), {"a": aid})


@needs_s3
def test_second_report_of_hidden_image_is_kept(client, owner, api_engine, rudel, reporter, crowd):
    """Offline gemeldet, während jemand anderes schon gemeldet hat: Die Person sieht das Bild nicht mehr, ihr Grund und
    ihr Kommentar kommen trotzdem bei den Prüfenden an, und die Blockade gilt. Ein Bild, das es nicht gibt oder dessen
    Nachricht die Person nicht sieht, bleibt „nicht gefunden“."""
    aid = image(client, owner, OLE, "message", message(client, OLE, channel_of(owner, rudel), "x"))
    ok(report(client, reporter, aid))
    res = ok(cmd(client, crowd[0], "report.create", {"target_type": "attachment", "target_id": str(aid),
                                                     "reason": "threat", "comment": "Pytest-Drohung", "block": True}))
    second = report_id("attachment", aid, crowd[0])
    assert res == {"id": str(second)}
    view = get(client, TOM, f"/reports/{second}").json()
    assert {(x["reason"], x["comment"]) for x in view["reports"]} == {("personal_data", None),
                                                                      ("threat", "Pytest-Drohung")}
    assert one(owner, "SELECT 1 AS x FROM member_block WHERE member_id = :a AND blocked_member_id = :b",
               a=crowd[0], b=OLE)
    ok(dismiss(client, TOM, second))  # entscheidet beide
    assert state(owner, aid) == "ok"
    assert code(report(client, MIA, uuid7())) == "not_found"
    dm, r = new_dm(client, OLE, [EVA])
    ok(r)
    private = image(client, owner, OLE, "message", message(client, OLE, dm, "privat"))
    ok(report(client, EVA, private))
    # Zu zweit verriete der Zustand, wer gemeldet hat (Migration 0106)
    assert state(owner, private) == "ok" and code(report(client, crowd[0], private)) == "not_found"


# ---------------------------------------------------------------- Meldungen, die niemand prüfen kann (V1)


@needs_s3
def test_report_nobody_can_decide_hides_nothing(client, owner, rudel, crowd):
    """Ada ist die einzige Vereins-Admin und prüft Meldungen gegen sich nicht: Ihr Bild bleibt sichtbar, die meldende
    Person erfährt das, und die Meldung bleibt liegen, bis es jemand anderes entscheiden kann. Wo eine andere Person
    zuständig ist (Tom in der Gruppe), blendet die Meldung aus."""
    me = crowd[0]
    with owner.connect() as c:
        assert c.execute(text("SELECT array_agg(id) FROM member WHERE is_club_admin AND status = 'active'")
                         ).scalar_one() == [ADA]
    in_chat = image(client, owner, ADA, "message", message(client, ADA, channel_of(owner, rudel), "von Ada"))
    assert "no_reviewer" not in ok(report(client, me, in_chat))
    assert state(owner, in_chat) == "reported"
    nid, r = create_news(ADA, client, audience="club", rudel_ids=[], publish="now")
    ok(r)
    NEWS.append(nid)
    in_news = image(client, owner, ADA, "news_post", nid)
    assert ok(report(client, me, nid, "news_post"))["no_reviewer"] is True
    assert ok(report(client, me, in_news))["no_reviewer"] is True
    assert state(owner, in_news) == "ok"
    rid = report_id("attachment", in_news, me)
    now = datetime.now(UTC)
    try:
        with owner.begin() as c:
            refresh_decidable(c)
            # keine Eskalation ins Leere: Die Meldung bleibt offen
            assert escalate_reports(c, now + timedelta(hours=25), only=[rid]) == 0
            c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :m"), {"m": crowd[5]})
            refresh_decidable(c)
        assert state(owner, in_news) == "reported"
        assert one(owner, "SELECT status, decidable FROM report WHERE id = :r", r=rid) == ("open", True)
        assert get(client, crowd[5], f"/reports/{rid}").status_code == 200
        # App-Sperre und gelöschtes App-Konto nehmen das Prüfen genauso wie der Austritt
        for column in ("app_blocked_at", "app_deletion_at"):
            with owner.begin() as c:
                c.execute(text(f"UPDATE member SET {column} = now() WHERE id = :m"), {"m": crowd[5]})
                refresh_decidable(c)
            assert state(owner, in_news) == "ok", column
            with owner.begin() as c:
                c.execute(text(f"UPDATE member SET {column} = NULL WHERE id = :m"), {"m": crowd[5]})
                refresh_decidable(c)
            assert state(owner, in_news) == "reported", column
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET is_club_admin = false, app_blocked_at = NULL, "
                           "app_deletion_at = NULL WHERE id = :m"), {"m": crowd[5]})
            refresh_decidable(c)
        wait_dispatched(owner, nid)  # Neuigkeit an alle: keine Einträge für andere Tests zurücklassen
        with owner.begin() as c:
            for table in ("notification", "notification_delivery"):
                c.execute(text(f"DELETE FROM {table} WHERE target_url = :u"), {"u": f"/news/{nid}"})
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = :n"), {"n": nid})


def test_message_text_stays_without_reviewer(client, owner, crowd):
    """Dieselbe Regel für „Wird geprüft“ ab drei Meldungen: nicht, wenn niemand entscheiden kann."""
    dm, r = new_dm(client, ADA, crowd[:3])
    ok(r)
    mid = message(client, ADA, dm, "Pytest ohne Prüfende")
    for m in crowd[:3]:
        assert ok(report(client, m, mid, "message"))["no_reviewer"] is True
    assert one(owner, "SELECT moderation_state FROM message WHERE id = :m", m=mid).moderation_state == "none"


# ---------------------------------------------------------------- Nach „kein Verstoß“ (V3)


@needs_s3
def test_dismissed_image_needs_three_new_people(client, owner, rudel, crowd):
    """Nach „kein Verstoß“ blenden erst drei verschiedene Personen das Bild erneut aus, egal ob sie das Bild oder die
    Nachricht melden. Wer schon abgewiesen wurde, zählt nicht noch einmal."""
    a, b, c_, d, *_ = crowd
    mid = message(client, OLE, channel_of(owner, rudel), "bleibt")
    aid = image(client, owner, OLE, "message", mid)
    ok(report(client, a, aid))
    assert state(owner, aid) == "reported"
    ok(dismiss(client, TOM, report_id("attachment", aid, a)))
    ok(report(client, a, mid, "message"))  # dieselbe Person über die Nachricht
    ok(report(client, b, aid))
    ok(report(client, b, mid, "message"))  # zwei Meldungen, eine Person
    ok(report(client, c_, mid, "message"))
    assert state(owner, aid) == "ok"
    ok(report(client, d, aid))
    assert state(owner, aid) == "reported"


@needs_s3
def test_image_added_after_dismissal_is_not_protected(client, owner, rudel, crowd):
    """„Kein Verstoß“ gilt für das, was da war: Ein später angehängtes Bild blendet wieder eine Meldung aus."""
    mid = message(client, OLE, channel_of(owner, rudel), "erst ein Bild, dann zwei")
    before = image(client, owner, OLE, "message", mid)
    ok(report(client, crowd[3], mid, "message"))
    ok(dismiss(client, TOM, report_id("message", mid, crowd[3])))
    later = image(client, owner, OLE, "message", mid)
    ok(report(client, crowd[4], mid, "message"))
    assert [state(owner, a) for a in (before, later)] == ["ok", "reported"]


@needs_s3
def test_dismissed_news_keeps_its_images(client, owner, rudel, crowd):
    """Der Weg über den Besitzer in der anderen Richtung: Neuigkeit abgewiesen, danach nur das Bild gemeldet."""
    nid, r = create_news(TOM, client, publish="now")
    ok(r)
    NEWS.append(nid)
    aid = image(client, owner, TOM, "news_post", nid)
    ok(report(client, crowd[1], nid, "news_post"))
    assert state(owner, aid) == "reported"
    ok(dismiss(client, ADA, report_id("news_post", nid, crowd[1])))
    ok(report(client, crowd[2], aid))
    assert state(owner, aid) == "ok"


# ---------------------------------------------------------------- Entfernen eines ausgeblendeten Bildes (V4)


@needs_s3
def test_remove_hidden_image_points_to_review(client, owner, rudel, crowd):
    """Wer das Bild sonst entfernen dürfte, bekommt den Hinweis auf die Prüfansicht statt eines falschen Erfolgs; wer es
    nie dürfte, wie immer 403. Die hochladende Person entfernt es weiter selbst."""
    aid = image(client, owner, OLE, "message", message(client, OLE, channel_of(owner, rudel), "x"))
    ok(report(client, crowd[3], aid))
    remove = {"attachment_id": str(aid)}
    for who in (TOM, ADA):
        r = cmd(client, who, "attachment.remove", remove)
        assert (r.status_code, code(r)) == (409, "image_in_review") and "Meldungen" in r.json()["detail"]
    r = client.post("/api/v1/commands/attachment.remove", json=remove,
                    headers={"Authorization": f"Bearer {token_for(TOM)}", "Idempotency-Key": str(uuid7()),
                             "Accept-Language": "en"})
    assert "Reports" in r.json()["detail"]
    assert cmd(client, crowd[4], "attachment.remove", remove).status_code == 403
    assert attachment(owner, aid) is not None
    ok(cmd(client, OLE, "attachment.remove", remove))
    assert attachment(owner, aid) is None
    assert ok(cmd(client, TOM, "attachment.remove", remove))["duplicate"] is True


# ---------------------------------------------------------------- Datei-Zugriff


@needs_s3
def test_hidden_file_is_locked(client, owner, rudel, reporter):
    """Auch die Datei: /url, die Weiterleitung und ein schon ausgestellter /raw-Link. Prüfende und die hochladende
    Person kommen weiter heran, ihr Recht steckt in der Signatur und lässt sich nicht anhängen."""
    fid = UUID(upload(client, OLE, png(), "bild.png").json()["file_id"])
    mid, aid = message(client, OLE, channel_of(owner, rudel), "echtes Bild"), uuid7()
    ok(add(client, OLE, fid, "message", mid, aid))
    before = get(client, MIA, f"/files/{aid}/url", variant="preview").json()["url"]
    raw = "/raw?" in before
    path = before.replace(settings.public_url, "")
    if raw:
        assert client.get(path).status_code == 200
    own_flag = "&h=1" in get(client, OLE, f"/files/{aid}/url").json()["url"]
    ok(report(client, reporter, aid))
    for variant in ("full", "preview"):
        assert get(client, MIA, f"/files/{aid}/url", variant=variant).status_code == 404
        assert get(client, TOM, f"/files/{aid}", variant=variant).status_code == 404
    if raw:
        assert client.get(path).status_code == 404
        assert client.get(path + "&h=1").status_code == 403
        own = get(client, OLE, f"/files/{aid}/url").json()["url"].replace(settings.public_url, "")
        assert ("&h=1" in own) == own_flag  # der eigene Link sieht vor und nach der Meldung gleich aus
        assert client.get(own).status_code == 200
        rid = report_id("attachment", aid, reporter)
        shown = get(client, TOM, f"/reports/{rid}").json()["current"]["url"].replace(settings.public_url, "")
        assert client.get(shown).status_code == 200
    ok(dismiss(client, TOM, report_id("attachment", aid, reporter)))
    assert get(client, MIA, f"/files/{aid}/url").status_code == 200


# ---------------------------------------------------------------- Bilder erst nach Freigabe


@pytest.fixture
def approval(client, owner):
    """Einstellung an, danach wieder der Stand vorher (keine Zeile)."""
    ok(cmd(client, ADA, "config.set", {"key": "moderation", "value": {"image_approval": True}}))
    yield
    ok(cmd(client, ADA, "config.unset", {"key": "moderation"}))
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification WHERE type = 'image_pending'"))


def waiting(client, who: UUID, **params) -> set[str]:
    return {i["id"] for i in get(client, who, "/image-approvals", **params).json()["images"]}


@needs_s3
def test_images_wait_for_approval(client, owner, api_engine, rudel, approval):
    """Gruppenkanal, Neuigkeit, Termin und Profilbild warten; Direktnachrichten nicht, andere Dateien nicht, und nicht
    die Bilder derer, die dort selbst freigeben (Tom ist Admin der Gruppe, Ada Vereins-Admin)."""
    mid = message(client, OLE, channel_of(owner, rudel), "Text sofort, Bild später")
    in_chat = image(client, owner, OLE, "message", mid)
    avatar = image(client, owner, OLE, "member", OLE, "avatar")
    pdf = uuid7()
    ok(add(client, OLE, fake_file(owner, OLE), "message", mid, pdf))
    dm, r = new_dm(client, OLE, [EVA])
    ok(r)
    dm = image(client, owner, OLE, "message", message(client, OLE, dm, "privat"))
    by_admin = image(client, owner, TOM, "message", message(client, TOM, channel_of(owner, rudel), "vom Admin"))
    assert [state(owner, a) for a in (in_chat, avatar, pdf, dm, by_admin)] == ["pending", "pending", "ok", "ok", "ok"]
    # Termin und Neuigkeit: Tom ist im eigenen Rudel Admin, für den ganzen Verein nicht
    ev, _ = make_event(owner, rudel, DAY, "Pytest-Freigabe")
    assert state(owner, image(client, owner, TOM, "event", ev)) == "ok"
    nid, r = create_news(TOM, client, publish="draft")
    ok(r)
    NEWS.append(nid)
    assert state(owner, image(client, owner, TOM, "news_post", nid)) == "ok"
    with owner.connect() as c:
        needs = c.execute(text("""SELECT cf_image_needs_approval(t, NULL, NULL, true, '[]', :tom)
                                  FROM unnest(ARRAY['event', 'occurrence', 'news_post', 'member']) t"""),
                          {"tom": TOM}).scalars().all()
    assert needs == [True] * 4
    # sehen: nur, wer hochgeladen hat
    assert sees(api_engine, OLE, in_chat) and not sees(api_engine, MIA, in_chat)
    # freigeben: im Kanal die Admins der Gruppe und des Vereins, beim Profilbild nur die des Vereins
    assert {str(in_chat)} <= waiting(client, TOM) and str(avatar) not in waiting(client, TOM)
    assert {str(in_chat), str(avatar)} <= waiting(client, ADA)
    assert waiting(client, MIA) == waiting(client, OLE) == set()
    assert waiting(client, TOM, rudel_id=str(rudel)) == {str(in_chat)}
    for who in (OLE, MIA):
        assert code(cmd(client, who, "image.approve", {"attachment_id": str(in_chat)})) == "not_found"
    wait_dispatched(owner, in_chat)
    with owner.connect() as c:
        told = set(c.execute(text("""SELECT member_id FROM notification WHERE type = 'image_pending'
                                       AND target_url = :u"""), {"u": f"/groups/{rudel}"}).scalars())
    assert TOM in told and OLE not in told and MIA not in told
    ok(cmd(client, TOM, "image.approve", {"attachment_id": str(in_chat)}))
    assert state(owner, in_chat) == "ok" and sees(api_engine, MIA, in_chat)
    assert code(cmd(client, TOM, "image.approve", {"attachment_id": str(in_chat)})) == "not_found"
    # ablehnen: Anhang weg, die Person erfährt den Grund
    assert cmd(client, ADA, "image.reject", {"attachment_id": str(avatar), "reason": "  "}).status_code == 422
    reason = f"Pytest: kein Gesicht {avatar.hex[-6:]}"
    ok(cmd(client, ADA, "image.reject", {"attachment_id": str(avatar), "reason": reason}))
    assert attachment(owner, avatar) is None
    wait_dispatched(owner, avatar)
    assert one(owner, """SELECT 1 AS x FROM notification WHERE member_id = :m AND type = 'moderation_action'
                           AND body LIKE '%' || :re || '%'""", m=OLE, re=reason)
    with owner.begin() as c:
        assert set(c.execute(text("SELECT action FROM audit_log WHERE target_id = ANY(:t)"),
                             {"t": [in_chat, avatar]}).scalars()) == {"image.approve", "image.reject"}
        c.execute(text("DELETE FROM audit_log WHERE target_id = ANY(:t)"), {"t": [in_chat, avatar]})
        c.execute(text("DELETE FROM notification WHERE member_id = :m AND body LIKE '%' || :re || '%'"),
                  {"m": OLE, "re": reason})
        # test_commands spielt Ereignisse erneut ab
        c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:t)"), {"t": [in_chat, avatar]})


@needs_s3
def test_pending_survives_switching_off(client, owner, rudel, reporter):
    """Einstellung aus: Was wartet, hat noch niemand angesehen und bleibt entscheidbar. Eine offene Meldung der
    Nachricht hält das Bild auch nach der Freigabe zurück."""
    ok(cmd(client, ADA, "config.set", {"key": "moderation", "value": {"image_approval": True}}))
    try:
        mid = message(client, OLE, channel_of(owner, rudel), "wartet")
        aid = image(client, owner, OLE, "message", mid)
    finally:
        ok(cmd(client, ADA, "config.unset", {"key": "moderation"}))
    assert state(owner, aid) == "pending" and str(aid) in waiting(client, TOM)
    ok(report(client, reporter, mid, "message"))
    assert state(owner, aid) == "pending"
    ok(cmd(client, TOM, "image.approve", {"attachment_id": str(aid)}))
    assert state(owner, aid) == "reported"
    ok(dismiss(client, TOM, report_id("message", mid, reporter)))
    assert state(owner, aid) == "ok"


# ---------------------------------------------------------------- Wortfilter


@pytest.mark.parametrize(("body", "words", "hit"), [
    ("Der Quaxel!", ["quaxel"], "Quaxel"),
    ("Wir fahren nach Quaxelhausen.", ["quaxel"], None),  # Teilwort
    ("Erzquaxel", ["quaxel"], None),
    ("ＱＵＡＸＥＬ", ["quaxel"], "QUAXEL"),  # Breitzeichen
    ("Qua\u200bxel", ["quaxel"], "Quaxel"),  # unsichtbares Zeichen im Wort
    ("Mo\u0308rx-Quaxel_x", ["mörx"], "Mörx"),  # zerlegter Umlaut, Bindestrich trennt
    ("Du blauer   Quaxel", ["blauer quaxel"], "blauer Quaxel"),
    ("Der Quaxel ist blauer", ["blauer quaxel"], None),
    ("STRAẞENQUAX", ["straßenquax"], "STRAẞENQUAX"),
    ("", ["quaxel"], None), ("Text", [], None), ("Text", ["!!"], None),
])
def test_find(body, words, hit):
    assert wordfilter.find(body, words) == hit


def test_base_list_is_clean():
    """Einträge der Grundliste sind schon in Normalform und einzelne Wörter; Alltagssätze schlagen nicht an."""
    base = wordfilter.base_words()
    assert len(base) == len(set(base)) and all(w == wordfilter._key(w) and " " not in w for w in base)
    for s in ("Das Fass ist im Keller, die Klassenkasse stimmt.", "Scunthorpe, Dickmann und Penistone",
              "Wer wischt nach dem Training die Matten?"):
        assert wordfilter.find(s, base) is None


@pytest.fixture
def words(client, owner):
    """Filter mit einem erfundenen Wort; danach wieder der Auslieferungsstand."""
    def put(**kw):
        return cmd(client, ADA, "word_filter.set", {"extra": ["Quaxel"], **kw})

    ok(put())
    yield put
    with owner.begin() as c:
        c.execute(text("DELETE FROM word_filter"))
        c.execute(text("DELETE FROM audit_log WHERE action = 'word_filter.update'"))


def test_filter_rejects_all_text_kinds(client, owner, rudel, words):
    conv = channel_of(owner, rudel)
    mid, r = send(client, TOM, conv, "So ein Quaxel")
    assert (r.status_code, code(r)) == (422, "blocked_word") and "„Quaxel“" in r.json()["detail"]
    assert one(owner, "SELECT 1 AS x FROM message WHERE id = :m", m=mid) is None
    mid = message(client, TOM, conv, "harmlos")
    assert code(cmd(client, TOM, "message.edit", {"id": str(mid), "body": "quaxel"})) == "blocked_word"

    def poll(question: str, label: str):
        pid = uuid7()
        return pid, cmd(client, TOM, "poll.create", {
            "id": str(pid), "conversation_id": str(conv), "question": question,
            "options": [{"id": str(uuid7()), "label": label}, {"id": str(uuid7()), "label": "sonst"}]})

    assert code(poll("Quaxel?", "ja")[1]) == code(poll("Wer?", "der Quaxel")[1]) == "blocked_word"
    pid, r = poll("Wer?", "ja")
    ok(r)
    assert code(cmd(client, TOM, "poll.add_option", {"poll_id": str(pid), "option": {
        "id": str(uuid7()), "label": "Quaxel"}})) == "blocked_word"
    # Neuigkeit: auch formatiert oder durch einen Link geteilt, den man beim Lesen nicht sieht
    for kw in ({"title": "Quaxel"}, {"body": "Ein **Quaxel** mehr"},
               {"body": "Ein Qua[xel](https://example.org) mehr"}):
        assert code(create_news(TOM, client, **kw)[1]) == "blocked_word"
    nid, r = create_news(TOM, client, publish="draft")
    ok(r)
    NEWS.append(nid)
    r = cmd(client, TOM, "news.update", {"news_post_id": str(nid), "title": "Titel", "body": "quaxel",
                                          "audience": "rudel", "rudel_ids": [str(SCHWIMMEN)]})
    assert code(r) == "blocked_word"
    for field in ("about", "city"):
        assert code(cmd(client, OLE, "profile.set_field", {"field": field, "value": "Quaxel"})) == "blocked_word"
    assert code(cmd(client, OLE, "profile.set_display_name", {"display_name": "Ole Quaxel"})) == "blocked_word"


def test_filter_settings(client, owner, rudel, words):
    """Eigene Wörter, einzelne Wörter der Grundliste abschalten, Filter ganz aus; die Liste sehen nur Vereins-Admins."""
    conv, base = channel_of(owner, rudel), wordfilter.base_words()
    assert code(send(client, TOM, conv, base[0])[1]) == "blocked_word"
    ok(words(disabled=[base[0].upper(), "gibtsnicht"]))
    ok(send(client, TOM, conv, base[0])[1])
    assert code(send(client, TOM, conv, base[1])[1]) == "blocked_word"
    got = get(client, ADA, "/admin/word-filter").json()
    assert (got["extra"], got["disabled"], got["enabled"]) == (["quaxel"], [base[0]], True)
    assert got["base"] == list(base)
    ok(words(enabled=False))
    ok(send(client, TOM, conv, "Quaxel")[1])
    assert ok(words(enabled=False))["changed"] is False
    assert code(cmd(client, TOM, "word_filter.set", {})) == "forbidden"
    assert get(client, TOM, "/admin/word-filter").status_code == 403
    assert cmd(client, ADA, "word_filter.set", {"extra": ["--"]}).status_code == 422


def test_filter_in_english(client, owner, rudel, words):
    r = client.post("/api/v1/commands/message.send",
                    json={"id": str(uuid7()), "conversation_id": str(channel_of(owner, rudel)), "body": "quaxel"},
                    headers={"Authorization": f"Bearer {token_for(TOM)}", "Idempotency-Key": str(uuid7()),
                             "Accept-Language": "en"})
    assert r.json()["detail"].startswith("The word “quaxel” is not allowed here")


# ---------------------------------------------------------------- Standard-Verhaltensregeln


@pytest.fixture
def empty_db():
    """Wegwerf-Datenbank auf dem Stand vor 0061; `alembic(name, …)` bringt sie weiter."""
    if not ADMIN_PW:
        pytest.skip("CF_ADMIN_DB_PASSWORD fehlt")
    name = f"cf_rules_{uuid7().hex[-10:]}"
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    try:
        with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
            c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")
        alembic(name, "upgrade", "0060")
        yield name, f"{dsn} dbname={name}"
    finally:
        with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
            c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def alembic(name: str, *args: str) -> None:
    r = subprocess.run(["alembic", *args], env={**os.environ, "CF_DB_NAME": name}, capture_output=True,
                       text=True, cwd="/app")
    assert r.returncode == 0, r.stderr


def test_default_rules_only_without_members(empty_db):
    """Neue Instanz: Standardregeln, Version 1. Instanz mit Mitgliedern: keine Zeile, sonst könnte nach dem Update
    niemand mehr schreiben. Rückmigration und erneutes Hochziehen gehen."""
    name, dsn = empty_db
    alembic(name, "upgrade", "0061")
    with psycopg.connect(dsn) as c:
        assert c.execute("SELECT version, body, updated_by FROM club_rules").fetchall() == [(1, BODY, None)]
        c.execute("DELETE FROM club_rules")
        c.execute("INSERT INTO member (id, display_name, first_name, last_name) VALUES (%s, 'B', 'B', 'B')", (uuid7(),))
    alembic(name, "downgrade", "0060")
    alembic(name, "upgrade", "0061")
    with psycopg.connect(dsn) as c:
        assert c.execute("SELECT count(*) FROM club_rules").fetchone() == (0,)


def test_rules_cannot_be_emptied(client, owner):
    before = one(owner, "SELECT version, body FROM club_rules")
    for body in ("", "  \n "):
        assert cmd(client, ADA, "rules.update", {"body": body}).status_code == 422
    assert one(owner, "SELECT version, body FROM club_rules") == before
    assert get(client, ADA, "/admin/rules-proposal").json() == {"body": BODY}
    assert get(client, TOM, "/admin/rules-proposal").status_code == 403
    assert "English version" in BODY and len(BODY) < 20000
