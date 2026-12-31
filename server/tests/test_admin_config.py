"""Vereinskonfiguration als Daten (SPEC-plattform § 4.2/4.3, brief Admin-Bereich): nur Vereins-Admins schreiben (Command
und RLS), Schlüssel und Werte sind geprüft, alle Mitglieder bekommen sie per Sync, das Manifest liest sie vor den
Startwerten. Module: ausgeschaltet lehnen Commands und REST-Endpunkte mit `module_disabled` ab, Daten bleiben.
Dazu Sportarten, Profilfelder, Standardkanäle der Benachrichtigungen, Synonyme der Suche und Logos."""

import dataclasses
import hashlib
import importlib.util
import json
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import get_args
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import chats, club_config, reindex, videoconv
from clubforge.config import S3, settings
from clubforge.ids import stable, uuid7
from clubforge.manifest import build_manifest
from clubforge.notify import deliver
from clubforge.notify_model import Notice
from clubforge.notify_rules import BY_KEY
from clubforge.search import expand

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import sync_until
from .test_chats import cmd, code, ok, one

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc````\x00\x00\x00\x05\x00\x01\xa5\xf6E@\x00\x00\x00\x00IEND\xaeB`\x82")
MIGRATIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
TOUCHED = ("brand", "terms", "modules", "notify_defaults", "event_defaults", "legal", "calendar")


def test_every_catalog_key_can_be_written():
    """`config.set` nimmt nur, was in `Key` steht; ein vergessener Schlüssel fällt sonst erst beim Speichern auf."""
    assert set(get_args(club_config.Key)) == set(club_config.CATALOG)


@pytest.fixture(scope="module", autouse=True)
def _cleanup(client, owner):
    """Geänderte Schlüssel über den Command auf den Stand vor den Tests zurücksetzen (leert auch den Zwischenspeicher
    der API); was vorher gesetzt war (z. B. `modules` mit `integrations` aus dem E2E-Seed), bleibt erhalten. Der Worker
    hält die Begriffe bis zu 5 s (club_config.cached): so lange warten, damit folgende Tests wieder den Standard
    „Gruppe“ lesen."""
    with owner.connect() as c:
        before = dict(c.execute(text("SELECT key, value FROM club_setting WHERE key = ANY(:k)"),
                                {"k": list(TOUCHED)}).all())
    yield
    for key in TOUCHED:
        if key in before:
            ok(cmd(client, ADA, "config.set", {"key": key, "value": before[key]}))
        else:
            ok(cmd(client, ADA, "config.unset", {"key": key}))
    profile = {"disciplines": [{"id": i, "label": label} for i, label in SEED]}
    ok(cmd(client, ADA, "config.set", {"key": "profile", "value": profile}))
    time.sleep(5.5)


SEED = [("schwimmen", "Schwimmen"), ("rad", "Radsport"), ("laufen", "Laufen"), ("triathlon", "Triathlon"),
        ("langlauf", "Skilanglauf"), ("mountainbike", "Mountainbike"), ("freiwasser", "Freiwasser"),
        ("kraft", "Kraft"), ("wandern", "Wandern")]


def setc(client, who, key, value):
    return cmd(client, who, "config.set", {"key": key, "value": value})


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


def test_only_club_admins_write(client, owner):
    r = setc(client, MIA, "terms", {"event": {"one": "Training", "other": "Trainings", "gender": "n"}})
    assert r.status_code == 403 and code(r) == "forbidden"
    assert code(cmd(client, MIA, "config.unset", {"key": "terms"})) == "forbidden"
    assert one(owner, "SELECT 1 FROM club_setting WHERE key = 'terms'") is None
    ok(setc(client, ADA, "terms", {"event": {"one": "Training", "other": "Trainings", "gender": "n"}}))
    row = one(owner, "SELECT id, value, updated_by FROM club_setting WHERE key = 'terms'")
    assert row.id == stable("club_setting", "terms") and row.updated_by == ADA
    assert row.value == {"event": {"one": "Training", "other": "Trainings", "gender": "n"}}


def test_rls_blocks_direct_writes(api_engine):
    def write(who: UUID, sql: str) -> None:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            c.execute(text(sql), {"id": uuid7()})

    with pytest.raises(DBAPIError, match="row-level security"):
        write(MIA, "INSERT INTO club_setting (id, key, value) VALUES (:id, 'search', '{}')")
    # Update und Delete sehen für Mitglieder ohne Admin-Recht keine Zeile bzw. scheitern an der Prüfung
    with pytest.raises(DBAPIError, match="row-level security"):
        write(MIA, "UPDATE club_setting SET value = '{}' WHERE key = 'profile'")
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert c.execute(text("DELETE FROM club_setting WHERE key = 'profile'")).rowcount == 0


@pytest.mark.parametrize(("key", "value", "hint"), [
    ("brand", {"primary": "blau"}, "primary"),
    ("brand", {"primary": "#12345"}, "primary"),
    ("brand", {"logo": "f" * 64}, "nicht hochgeladen"),
    ("brand", {"farbe": "#123456"}, "farbe"),
    ("brand", {"font": "comic-sans"}, "font"),
    ("brand", {"scheme": "sepia"}, "scheme"),
    ("brand", {"scheme_default": "choice"}, "scheme_default"),
    ("terms", {"group": {"one": "Gruppe", "other": "Gruppen", "gender": "x"}}, "gender"),
    ("terms", {"group": {"one": "<b>", "other": "Gruppen", "gender": "f"}}, "one"),
    ("menu_links", {"links": [{"title": "Satzung", "url": "http://example.org"}]}, "url"),
    ("menu_links", {"links": [{"title": "Satzung", "url": "https://example.org", "hint": "x" * 101}]}, "hint"),
    ("menu_links", {"links": [{"title": "Satzung", "url": "https://example.org", "icon": "bild"}]}, "icon"),
    ("legal", {"privacy_url": "http://verein.example.org/privacy"}, "privacy_url"),
    ("legal", {"imprint_url": "javascript:alert(1)"}, "imprint_url"),
    ("legal", {"contact": "datenschutz@example.org\nzweite Zeile"}, "contact"),
    ("legal", {"privacy_text": {"fr": "Texte"}}, "fr"),
    ("legal", {"impressum": "https://verein.example.org/impressum"}, "impressum"),
    ("info_pages", {"pages": [{"id": "a", "title": "A", "body": ""}, {"id": "a", "title": "B", "body": ""}]},
     "ID"),
    ("profile", {"disciplines": [{"id": "Schwimmen!", "label": "Schwimmen"}]}, "id"),
    ("notify_defaults", {"rules": {"gibt_es_nicht": {"push": True}}}, "Unbekannte Regel"),
    ("event_defaults", {"reminder_min": 7}, "Erinnerung"),
    ("search", {"synonyms": [["nur-eins"]]}, "synonyms"),
    ("calendar", {"holidays": "DE-XX"}, "holidays"),
    ("calendar", {"holidays": "DE-NI", "local_holidays": ["assumption"]}, "in diesem Bundesland nicht"),
    ("calendar", {"local_holidays": ["corpus_christi"]}, "in diesem Bundesland nicht"),
])
def test_values_are_validated(client, key, value, hint):
    r = setc(client, ADA, key, value)
    assert r.status_code == 422 and code(r) == "invalid_config", r.text
    assert hint in r.json()["detail"]


def test_holidays_are_off_until_the_club_picks_a_state(client, owner):
    ok(cmd(client, ADA, "config.unset", {"key": "calendar"}))
    assert one(owner, "SELECT 1 FROM club_setting WHERE key = 'calendar'") is None
    ok(setc(client, ADA, "calendar", {"holidays": "DE-BY", "local_holidays": ["assumption"]}))
    assert one(owner, "SELECT value FROM club_setting WHERE key = 'calendar'").value == {
        "holidays": "DE-BY", "local_holidays": ["assumption"]}
    assert code(setc(client, MIA, "calendar", {"holidays": None})) == "forbidden"


def test_member_office_address(client, owner, monkeypatch):
    ok(setc(client, ADA, "member_office", {"email": " mitglieder@example.org "}))
    try:
        assert one(owner, "SELECT value FROM club_setting WHERE key = 'member_office'").value == {
            "email": "mitglieder@example.org"}
        # Ohne Anmeldung ist die Adresse nirgends zu lesen; der Zwischenspeicher zählt dabei nicht
        for path in ("/.well-known/clubforge.json", "/api/v1/auth/config", "/privacy", "/delete-account"):
            monkeypatch.setattr(club_config, "_cache", (-1e9, {}))
            r = client.get(path)
            assert r.status_code == 200 and "mitglieder@example.org" not in r.text, path
        assert code(setc(client, MIA, "member_office", {"email": "mia@example.org"})) == "forbidden"
        for bad in ("mitglieder", "a@example.org?bcc=b@example.org", "a b@example.org", ""):
            assert code(setc(client, ADA, "member_office", {"email": bad})) == "invalid_config"
        assert code(setc(client, ADA, "member_office", {"url": "http://portal.example.org"})) == "invalid_config"
        portal = {"email": "mitglieder@example.org", "url": "https://portal.example.org/ich"}
        assert ok(setc(client, ADA, "member_office", portal))["value"] == portal
    finally:
        ok(cmd(client, ADA, "config.unset", {"key": "member_office"}))


def test_unknown_key_is_rejected(client):
    r = setc(client, ADA, "geheim", {"x": 1})
    assert r.status_code == 422 and code(r) == "invalid_command"


def test_unset_falls_back_and_set_is_idempotent(client, owner):
    v = {"rsvp_deadline_min": 60, "waitlist": True}
    first = ok(setc(client, ADA, "event_defaults", v))
    assert first["value"] == v
    # updated_at wie im Sync (UTC, Millisekunden): daran erkennt die App, wann der Sync den Stand erreicht hat
    db = one(owner, "SELECT updated_at FROM club_setting WHERE key = 'event_defaults'").updated_at
    assert first["updated_at"] == db.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    again = ok(setc(client, ADA, "event_defaults", v))
    assert again == first
    ok(cmd(client, ADA, "config.unset", {"key": "event_defaults"}))
    assert one(owner, "SELECT 1 FROM club_setting WHERE key = 'event_defaults'") is None
    ok(cmd(client, ADA, "config.unset", {"key": "event_defaults"}))  # schon weg


def test_all_members_get_the_configuration_by_sync(client):
    ok(setc(client, ADA, "terms", {"group": {"one": "Team", "other": "Teams", "gender": "n"}}))
    sid = str(stable("club_setting", "terms"))

    def terms_arrived(rows: dict, data: dict) -> bool:
        row = data.get("club_setting", {}).get(sid)
        return sid in rows["club_setting"] and json.loads(row["value"])["group"]["one"] == "Team"

    rows, data = sync_until(POWERSYNC, token_for(MIA), terms_arrived)
    assert sid in rows["club_setting"]
    assert json.loads(data["club_setting"][sid]["value"])["group"]["one"] == "Team"
    assert {r["key"] for r in data["club_setting"].values()} >= {"terms", "profile", "info_pages", "menu_links"}


def test_manifest_reads_database_before_environment(client):
    ok(setc(client, ADA, "brand", {"name": "Pytest-Verein", "primary": "#117733"}))
    ok(setc(client, ADA, "terms", {"group": {"one": "Team", "other": "Teams", "gender": "n"}}))
    m = client.get("/.well-known/clubforge.json").json()
    assert m["club"]["name"] == "Pytest-Verein" and m["theme"]["light"]["primary"] == "#117733"
    assert m["terms"]["de"]["group.one"] == "Team" and m["terms"]["de"]["member.one"] == "Mitglied"
    ok(cmd(client, ADA, "config.unset", {"key": "brand"}))
    assert client.get("/.well-known/clubforge.json").json()["club"]["name"] != "Pytest-Verein"


def test_brand_font_and_scheme_reach_the_manifest(client):
    """Schrift und Farbschema der Marke (SPEC-darstellung § 0): gültige Werte landen im Manifest, ohne Wert gilt
    wieder der Startwert der Installation."""
    def theme() -> dict:
        return client.get("/.well-known/clubforge.json").json()["theme"]

    ok(cmd(client, ADA, "config.unset", {"key": "brand"}))
    start = theme()
    ok(setc(client, ADA, "brand", {"font": "bigshoulders-barlow", "scheme": "dark"}))
    got = theme()
    assert got["fonts"] == {"set": "bigshoulders-barlow", "heading": "Big Shoulders", "body": "Barlow Semi Condensed"}
    assert got["scheme"] == "dark"
    ok(setc(client, ADA, "brand", {"scheme": "light"}))
    got = theme()
    assert got["scheme"] == "light" and got["fonts"] == start["fonts"]
    # Wahl für jede Person, Start dunkel (F-DAR-02 AK4)
    ok(setc(client, ADA, "brand", {"scheme": "choice", "scheme_default": "dark"}))
    got = theme()
    assert got["scheme"] == "choice" and got["scheme_default"] == "dark"
    ok(cmd(client, ADA, "config.unset", {"key": "brand"}))
    assert theme()["scheme"] == start["scheme"] and theme()["scheme_default"] == start["scheme_default"]


def test_custom_font_only_where_the_instance_has_one(client):
    """Die Schrift der Instanz (club_font.py) ist nur wählbar, wenn der Betrieb sie eingerichtet hat; der Stack der
    Tests hat keine (F-DAR-01 AK5)."""
    assert "custom_font" not in client.get("/.well-known/clubforge.json").json()["theme"]
    r = setc(client, ADA, "brand", {"font": "custom"})
    assert r.status_code == 422 and "keine eigene Schrift" in r.json()["detail"]


def test_server_texts_use_the_configured_term(client):
    """Texte, die der Server selbst schreibt (Fehlermeldungen, Benachrichtigungen), folgen dem Begriff."""
    ok(setc(client, ADA, "terms", {"group": {"one": "Team", "other": "Teams", "gender": "n"}}))
    r = cmd(client, MIA, "rudel.join", {"rudel_id": str(uuid7())})
    assert r.status_code == 404 and r.json()["detail"] == "Team nicht gefunden"


def _occurrence(owner) -> UUID:
    with owner.connect() as c:
        return c.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                 WHERE e.visibility = 'club' AND e.deleted_at IS NULL AND o.cancelled_at IS NULL
                                   AND o.start_at > now() ORDER BY o.start_at, o.id LIMIT 1""")).scalar_one()


def test_switched_off_module_rejects_commands_and_rest(client, owner):
    occ = _occurrence(owner)
    ok(setc(client, ADA, "modules", {"rides": False, "ical": False, "news": False, "guests": False,
                                     "direct_messages": False}))
    r = cmd(client, MIA, "ride.offer", {"id": str(uuid7()), "occurrence_id": str(occ), "seats": 2,
                                        "meeting_point": "Parkplatz",
                                        "depart_at": (datetime.now(UTC) + timedelta(days=1)).isoformat()})
    assert r.status_code == 403 and code(r) == "module_disabled", r.text
    assert "Mitfahrten" in r.json()["detail"]
    r = cmd(client, MIA, "commitment.set", {"occurrence_id": str(occ), "status": "going",
                                            "guests": [{"name": "Robin"}]})
    assert code(r) == "module_disabled"
    assert code(cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": [str(TOM)]})) \
        == "module_disabled"
    assert client.get("/api/v1/me/ical-token", headers=auth(MIA)).json()["code"] == "module_disabled"
    assert client.get(f"/api/v1/news/{uuid7()}", headers=auth(MIA)).status_code == 403
    assert "rides" not in client.get("/.well-known/clubforge.json").json()["modules"]
    # andere Commands laufen weiter
    ok(cmd(client, MIA, "notification.mark_all_read", {"up_to": "2000-01-01T00:00:00Z"}))
    ok(setc(client, ADA, "modules", {}))
    assert client.get("/api/v1/me/ical-token", headers=auth(MIA)).status_code == 200


def test_unavailable_module_stays_off(monkeypatch):
    """Anhänge ohne S3 (settings.s3.enabled): aus, auch wenn eingeschaltet; das Manifest nennt sie in `unavailable`,
    damit die Verwaltung den Grund zeigt und „ausgeschaltet“ von „nicht möglich“ unterscheidet. Videos brauchen dazu den
    Dienst, der sie umwandelt."""
    monkeypatch.setattr(videoconv, "ready", lambda: True)
    off = dataclasses.replace(settings, s3=S3(endpoint="", bucket="", access_key="", secret_key=""))
    on = dataclasses.replace(settings, s3=S3(endpoint="http://s3:9000", bucket="b", access_key="a", secret_key="s"))
    assert "attachments" in club_config.unavailable(off) and club_config.unavailable(on) == {}
    oidc = {"issuer": "https://login.example.org", "native": {"client_id": "native-123"}}
    assert build_manifest(off, oidc)["unavailable"] == ["attachments", "videos"]
    assert build_manifest(on, oidc)["unavailable"] == []
    monkeypatch.setattr(videoconv, "ready", lambda: False)
    assert build_manifest(on, oidc)["unavailable"] == ["videos"]
    if not settings.s3.enabled:
        assert club_config.modules({"modules": {"attachments": True}})["attachments"] is False


def test_attachments_follow_the_module_switch(client, owner):
    """Modul „Anhänge“ aus: Upload (REST), attachment.*, route.update und Anhänge in message.send werden abgelehnt."""
    fid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, key_base, variants)
                          VALUES (:id, :by, 'file', 'attachment', 'application/pdf', 10, 'pytest.pdf', :kb,
                                  '["full"]')"""), {"id": fid, "by": MIA, "kb": f"files/pytest/{fid}"})
    try:
        ok(setc(client, ADA, "modules", {"attachments": False}))
        occ = one(owner, """SELECT o.id FROM occurrence o JOIN commitment c ON c.occurrence_id = o.id
                            WHERE c.member_id = :m AND o.start_at > now() ORDER BY o.id LIMIT 1""", m=MIA).id
        for name, payload in [
            ("attachment.add", {"id": str(uuid7()), "file_id": str(fid), "owner_type": "occurrence",
                                "owner_id": str(occ)}),
            ("attachment.remove", {"attachment_id": str(uuid7())}),
            ("route.update", {"route_id": str(uuid7()), "trim_ends": True}),
        ]:
            r = cmd(client, MIA, name, payload)
            assert (r.status_code, code(r)) == (403, "module_disabled"), (name, r.text)
        # Kanal eines Rudels, in dem Mia Mitglied ist: dort darf sie sicher schreiben. Eine beliebige Zeile aus
        # conversation_participant kann eine Unterhaltung sein, auf die sie keinen Zugriff mehr hat (forbidden)
        conv = one(owner, """SELECT c.id FROM conversation c JOIN rudel r ON r.id = c.rudel_id
                             JOIN rudel_membership m ON m.rudel_id = r.id AND m.member_id = :m
                             WHERE c.kind = 'channel' AND r.kind <> 'all_members' AND r.archived_at IS NULL
                             ORDER BY r.id LIMIT 1""", m=MIA).id
        r = cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(conv), "body": "",
                                              "attachments": [{"id": str(uuid7()), "file_id": str(fid)}]})
        assert code(r) == "module_disabled", r.text
        r = client.post("/api/v1/files", params={"name": "a.pdf"}, content=b"%PDF-1.4", headers=auth(MIA))
        assert (r.status_code, r.json()["code"]) == (403, "module_disabled")
    finally:
        ok(setc(client, ADA, "modules", {}))
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = :f"), {"f": fid})


def test_disciplines_come_from_the_configuration(client):
    ok(setc(client, ADA, "profile", {"disciplines": [{"id": "rudern", "label": "Rudern"}]}))
    payload = {"field": "disciplines", "value": ["rudern"], "visibility": "members"}
    ok(cmd(client, MIA, "profile.set_field", payload))
    r = cmd(client, MIA, "profile.set_field", {**payload, "value": ["schwimmen"]})
    assert r.status_code == 422
    ok(setc(client, ADA, "profile", {"disciplines": [{"id": "rudern", "label": "Rudern"}], "fields": ["about"]}))
    r = cmd(client, MIA, "profile.set_field", {"field": "city", "value": "Beispielstadt", "visibility": "members"})
    assert r.status_code == 422 and code(r) == "field_disabled"
    ok(cmd(client, MIA, "profile.clear_field", {"field": "disciplines"}))


def test_club_notification_defaults(client, owner):
    """Standardkanäle des Vereins überschreiben die der Regel; die Einstellung der Person geht weiter vor."""
    assert BY_KEY["event_created"].bell
    ok(setc(client, ADA, "notify_defaults", {"rules": {"event_created": {"bell": False, "push": True}}}))
    source = uuid7()
    with owner.begin() as c:
        deliver(c, source, BY_KEY["event_created"], [Notice(MIA, "Pytest", None, "/")], datetime.now(UTC))
        assert c.execute(text("SELECT count(*) FROM notification WHERE member_id = :m AND title = 'Pytest'"),
                         {"m": MIA}).scalar() == 0
        assert c.execute(text("""SELECT count(*) FROM notification_delivery
                                 WHERE member_id = :m AND title = 'Pytest' AND channel = 'push'"""),
                         {"m": MIA}).scalar() == 1
        c.rollback()


def test_reminder_default_and_rule_channels():
    cfg = {"event_defaults": {"reminder_min": 60}, "notify_defaults": {"rules": {"reaction": {"bell": False}}}}
    assert club_config.reminder_min(cfg) == 60 and club_config.reminder_min({}) == 120
    assert club_config.rule_channels(cfg, "reaction") == {"bell": False}
    assert club_config.rule_channels(cfg, "mention") == {}


def test_synonyms_expand_the_query():
    groups = [["rad", "fahrrad", "radsport"], ["schwimmen", "bahnen"]]
    assert expand("rad treff", groups) == "rad treff fahrrad radsport"
    assert expand("laufen", groups) == "laufen"


def test_synonyms_find_more(client):
    """„bahnen“ findet über die Synonyme des Testvereins (schwimmen, schwimmtraining, bahnen) das Schwimmtraining."""
    r = client.get("/api/v1/search", params={"q": "bahnen"}, headers=auth(MIA))
    assert any(h["type"] == "event" and "Schwimmtraining" in h["title"] for h in r.json()["hits"]), r.text


def test_reindex_runs_in_the_worker(client, owner):
    """Das Command legt nur den Auftrag an (Audit-Log); der Worker indiziert mit REINDEX CONCURRENTLY neu und meldet
    die Erledigung mit Dauer. Läuft der Worker des Stacks schneller, hat er den Auftrag erledigt."""
    assert code(cmd(client, MIA, "search.reindex", {})) == "forbidden"
    assert ok(cmd(client, ADA, "search.reindex", {})) == {"queued": True}
    with owner.connect() as c:
        req = c.execute(text("SELECT max(at) FROM audit_log WHERE action = 'search.reindex'")).scalar()
    reindex.reindex_once()
    deadline, done = time.time() + 30, None
    while done is None and time.time() < deadline:
        with owner.connect() as c:
            done = c.execute(text("""SELECT actor_id, after FROM audit_log WHERE action = 'search.reindexed'
                                       AND (after ->> 'requested_at')::timestamptz >= :r"""), {"r": req}).first()
        time.sleep(0 if done else 0.5)
    assert done is not None and done.actor_id == ADA
    assert "event_search" in done.after["indexes"] and done.after["ms"] >= 0
    assert reindex.reindex_once() is False  # nichts mehr offen
    assert client.get("/api/v1/search", params={"q": "schwimmen"}, headers=auth(MIA)).json()["hits"]


def test_worker_may_reindex_every_search_index(owner):
    """Der Test oben läuft als Eigentümer; der Worker braucht MAINTAIN auf jeder Tabelle mit Suchindex (0023, 0041),
    sonst bleibt die Neuindizierung bei „läuft gerade“ stehen."""
    with owner.connect() as c:
        missing = c.execute(text("""SELECT i.tablename FROM pg_indexes i
                                    WHERE i.schemaname = 'public' AND i.indexdef ILIKE '% USING paradedb %'
                                      AND NOT has_table_privilege('cf_worker', format('%I.%I', i.schemaname,
                                                                  i.tablename), 'MAINTAIN')""")).scalars().all()
    assert missing == []


def test_module_off_blocks_writing_in_dms_and_news_comments(client, owner):
    """direct_messages aus: auch in bestehende Direktnachrichten nicht schreiben; news aus: keine Kommentare."""
    dm = uuid7()  # Gruppe statt 1:1, damit die feste ID der Einzelunterhaltung anderer Tests unberührt bleibt
    ok(cmd(client, MIA, "conversation.create_dm", {"id": str(dm), "member_ids": [str(TOM), str(ADA)]}))
    nid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
                          VALUES (:id, 'Pytest-Modul', 'Pytest', 'club', true, now(), :a)"""), {"id": nid, "a": ADA})
    try:
        ok(setc(client, ADA, "modules", {"direct_messages": False, "news": False}))
        r = cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(dm), "body": "Pytest"})
        assert code(r) == "module_disabled", r.text
        r = cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(chats.news_chat_id(nid)),
                                              "body": "Pytest", "news_post_id": str(nid)})
        assert code(r) == "module_disabled", r.text
        ok(setc(client, ADA, "modules", {}))
        ok(cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(dm), "body": "Pytest"}))
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM news_post WHERE id = :n"), {"n": nid})
            for table in ("notification", "notification_delivery"):
                c.execute(text(f"DELETE FROM {table} WHERE target_url = :u"), {"u": f"/chats/{dm}"})
            c.execute(text("DELETE FROM message WHERE conversation_id = :c"), {"c": dm})
            c.execute(text("DELETE FROM conversation WHERE id = :c"), {"c": dm})


def test_legacy_disciplines_for_existing_instances(owner):
    """0023 gibt bestehenden Instanzen die bisher eingebauten Sportarten als Startwert, ohne einen Wert zu
    überschreiben; eine frische Instanz (ohne Mitglieder) bleibt neutral."""
    spec = importlib.util.spec_from_file_location("m0023", MIGRATIONS / "0023_admin_config.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    assert m.PROFILE_ID == club_config.setting_id("profile")
    with owner.connect() as c:
        c.execute(text("DELETE FROM club_setting WHERE key = 'profile'"))
        c.execute(text(m.LEGACY_PROFILE))
        got = c.execute(text("SELECT id, value FROM club_setting WHERE key = 'profile'")).one()
        assert got.id == m.PROFILE_ID and [d["id"] for d in got.value["disciplines"]][:3] == ["schwimmen", "rad",
                                                                                              "laufen"]
        c.execute(text("UPDATE club_setting SET value = '{\"disciplines\": []}' WHERE key = 'profile'"))
        c.execute(text(m.LEGACY_PROFILE))
        assert c.execute(text("SELECT value FROM club_setting WHERE key = 'profile'")).scalar() == {"disciplines": []}
        c.rollback()


def test_logo_upload_and_delivery(client, owner):
    r = client.post("/api/v1/admin/assets", content=PNG, headers=auth(MIA))
    assert r.status_code == 403
    r = client.post("/api/v1/admin/assets", content=PNG, headers=auth(ADA))
    assert r.status_code == 201, r.text
    sha = r.json()["sha256"]
    assert r.json()["content_type"] == "image/png"
    got = client.get(f"/api/v1/branding/{sha}")
    # neu kodiert (keine angehängten Fremdinhalte), der Name ist der Inhalt
    assert got.status_code == 200 and got.content.startswith(b"\x89PNG") and got.headers["content-type"] == "image/png"
    assert sha == hashlib.sha256(got.content).hexdigest()
    assert "immutable" in got.headers["cache-control"] and got.headers["x-content-type-options"] == "nosniff"
    ok(setc(client, ADA, "brand", {"logo": sha, "favicon": sha}))
    assert client.get("/.well-known/clubforge.json").json()["club"]["logo"].endswith(f"/api/v1/branding/{sha}")
    assert client.get(f"/api/v1/branding/{'0' * 64}").status_code == 404


@pytest.mark.parametrize(("body", "status"), [
    (b"\x00" * (512 * 1024 + 1), 413),
    (b"GIF89a....", 415),
    (b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 415),
    (b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 415),
])
def test_logo_upload_rejects(client, body, status):
    assert client.post("/api/v1/admin/assets", content=body, headers=auth(ADA)).status_code == status


SVG_NS = b'xmlns="http://www.w3.org/2000/svg"'


@pytest.mark.parametrize("body", [
    # an der alten Sperrliste vorbei: Präfix vor script, Ereignis ohne Leerzeichen davor, Entität, fremde Elemente
    b'<svg ' + SVG_NS + b' xmlns:h="http://www.w3.org/1999/xhtml"><h:script>alert(1)</h:script></svg>',
    b'<svg ' + SVG_NS + b'><rect/><circle\nonclick="alert(1)"/></svg>',
    b'<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "&#60;script&#62;">]><svg ' + SVG_NS + b'>&x;</svg>',
    b'<svg ' + SVG_NS + b' xmlns:x="http://www.w3.org/1999/xlink"><a x:href="javascript:alert(1)"><rect/></a></svg>',
    b'<svg ' + SVG_NS + b'><image href="https://example.org/x.png"/></svg>',
    b'<svg ' + SVG_NS + b'><use href="https://example.org/s.svg#a"/></svg>',
    b'<svg ' + SVG_NS + b'><style>@import url(https://example.org/x.css);</style></svg>',
    b'<svg ' + SVG_NS + b'><rect style="fill:url(https://example.org/p)"/></svg>',
    b'<?xml-stylesheet href="https://example.org/x.css"?><svg ' + SVG_NS + b'/>',
    b'<svg ' + SVG_NS + b' xmlns:i="http://www.inkscape.org/namespaces/inkscape"><g i:label="x"/></svg>',
    b'<svg><circle r="1"/></svg>',  # ohne SVG-Namensraum
])
def test_svg_only_by_whitelist(client, body):
    """SVG über eine Positivliste (svg.py), nicht über eine Sperrliste: alles andere ist 415."""
    r = client.post("/api/v1/admin/assets", content=body, headers=auth(ADA))
    assert r.status_code == 415, r.text


def test_upload_checks_rights_before_body(client):
    """Erst das Recht, dann der Body: Mitglieder bekommen 403, auch bei zu großen Dateien."""
    r = client.post("/api/v1/admin/assets", content=b"\x00" * (600 * 1024), headers=auth(MIA))
    assert r.status_code == 403


def test_clean_svg_is_accepted(client):
    svg = (b'<?xml version="1.0" encoding="UTF-8"?><svg ' + SVG_NS + b' xmlns:xlink="http://www.w3.org/1999/xlink"'
           b' viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient>'
           b'</defs><circle cx="5" cy="5" r="4" fill="url(#g)"/><use xlink:href="#g"/>'
           b'<text x="1" y="9" style="font-weight:bold">A</text></svg>')
    r = client.post("/api/v1/admin/assets", content=svg, headers=auth(ADA))
    assert r.status_code == 201 and r.json()["content_type"] == "image/svg+xml"
    got = client.get(r.json()["url"])
    assert "sandbox" in got.headers["content-security-policy"]
