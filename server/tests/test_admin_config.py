"""Vereinskonfiguration als Daten (SPEC-plattform § 4.2/4.3, brief Admin-Bereich): nur Vereins-Admins schreiben (Command
und RLS), Schlüssel und Werte sind geprüft, alle Mitglieder bekommen sie per Sync, das Manifest liest sie vor den
Startwerten. Module: ausgeschaltet lehnen Commands und REST-Endpunkte mit `module_disabled` ab, Daten bleiben.
Dazu Sportarten, Profilfelder, Standardkanäle der Benachrichtigungen, Synonyme der Suche und Logos."""

import hashlib
import json
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import club_config
from clubforge.ids import stable, uuid7
from clubforge.notify import deliver
from clubforge.notify_model import Notice
from clubforge.notify_rules import BY_KEY
from clubforge.search import expand

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync
from .test_chats import cmd, code, ok, one

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\xff\xff?\x00\x05\xfe\x02\xfe\xa7\x35\x81\x84\x00\x00\x00\x00IEND\xaeB`\x82")
TOUCHED = ("brand", "terms", "modules", "notify_defaults", "event_defaults")


@pytest.fixture(scope="module", autouse=True)
def _cleanup(client):
    """Geänderte Schlüssel über den Command zurücksetzen (leert auch den Zwischenspeicher der API). Der Worker hält
    die Begriffe bis zu 5 s (club_config.cached): so lange warten, damit folgende Tests wieder „Rudel“ lesen."""
    yield
    for key in TOUCHED:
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
    ("terms", {"group": {"one": "Gruppe", "other": "Gruppen", "gender": "x"}}, "gender"),
    ("terms", {"group": {"one": "<b>", "other": "Gruppen", "gender": "f"}}, "one"),
    ("menu_links", {"links": [{"title": "Satzung", "url": "http://example.org"}]}, "url"),
    ("info_pages", {"pages": [{"id": "a", "title": "A", "body": ""}, {"id": "a", "title": "B", "body": ""}]},
     "ID"),
    ("profile", {"disciplines": [{"id": "Schwimmen!", "label": "Schwimmen"}]}, "id"),
    ("notify_defaults", {"rules": {"gibt_es_nicht": {"push": True}}}, "Unbekannte Regel"),
    ("event_defaults", {"reminder_min": 7}, "Erinnerung"),
    ("search", {"synonyms": [["nur-eins"]]}, "synonyms"),
])
def test_values_are_validated(client, key, value, hint):
    r = setc(client, ADA, key, value)
    assert r.status_code == 422 and code(r) == "invalid_config", r.text
    assert hint in r.json()["detail"]


def test_unknown_key_is_rejected(client):
    r = setc(client, ADA, "geheim", {"x": 1})
    assert r.status_code == 422 and code(r) == "invalid_command"


def test_unset_falls_back_and_set_is_idempotent(client, owner):
    v = {"rsvp_deadline_min": 60, "waitlist": True}
    assert ok(setc(client, ADA, "event_defaults", v))["value"] == v
    assert ok(setc(client, ADA, "event_defaults", v))["value"] == v
    ok(cmd(client, ADA, "config.unset", {"key": "event_defaults"}))
    assert one(owner, "SELECT 1 FROM club_setting WHERE key = 'event_defaults'") is None
    ok(cmd(client, ADA, "config.unset", {"key": "event_defaults"}))  # schon weg


def test_all_members_get_the_configuration_by_sync(client):
    ok(setc(client, ADA, "terms", {"group": {"one": "Gruppe", "other": "Gruppen", "gender": "f"}}))
    data: dict = {}
    rows, _ = initial_sync(POWERSYNC, token_for(MIA), data=data)
    sid = str(stable("club_setting", "terms"))
    assert sid in rows["club_setting"]
    assert json.loads(data["club_setting"][sid]["value"])["group"]["one"] == "Gruppe"
    assert {r["key"] for r in data["club_setting"].values()} >= {"terms", "profile", "info_pages", "menu_links"}


def test_manifest_reads_database_before_environment(client):
    ok(setc(client, ADA, "brand", {"name": "Pytest-Verein", "primary": "#117733"}))
    ok(setc(client, ADA, "terms", {"group": {"one": "Gruppe", "other": "Gruppen", "gender": "f"}}))
    m = client.get("/.well-known/clubforge.json").json()
    assert m["club"]["name"] == "Pytest-Verein" and m["theme"]["light"]["primary"] == "#117733"
    assert m["terms"]["de"]["group.one"] == "Gruppe" and m["terms"]["de"]["member.one"] == "Mitglied"
    ok(cmd(client, ADA, "config.unset", {"key": "brand"}))
    assert client.get("/.well-known/clubforge.json").json()["club"]["name"] != "Pytest-Verein"


def test_server_texts_use_the_configured_term(client):
    """Texte, die der Server selbst schreibt (Fehlermeldungen, Benachrichtigungen), folgen dem Begriff."""
    ok(setc(client, ADA, "terms", {"group": {"one": "Gruppe", "other": "Gruppen", "gender": "f"}}))
    r = cmd(client, MIA, "rudel.join", {"rudel_id": str(uuid7())})
    assert r.status_code == 404 and r.json()["detail"] == "Gruppe nicht gefunden"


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


def test_unavailable_module_stays_off():
    """Anhänge ohne S3: aus, auch wenn eingeschaltet (der Admin-Bereich zeigt den Grund)."""
    assert "attachments" in club_config.unavailable()
    assert club_config.modules({"modules": {"attachments": True}})["attachments"] is False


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


def test_reindex_only_for_admins(client):
    assert code(cmd(client, MIA, "search.reindex", {})) == "forbidden"
    ok(cmd(client, ADA, "search.reindex", {}))
    assert client.get("/api/v1/search", params={"q": "schwimmen"}, headers=auth(MIA)).json()["hits"]


def test_logo_upload_and_delivery(client, owner):
    r = client.post("/api/v1/admin/assets", content=PNG, headers=auth(MIA))
    assert r.status_code == 403
    r = client.post("/api/v1/admin/assets", content=PNG, headers=auth(ADA))
    assert r.status_code == 201, r.text
    sha = r.json()["sha256"]
    assert sha == hashlib.sha256(PNG).hexdigest() and r.json()["content_type"] == "image/png"
    got = client.get(f"/api/v1/branding/{sha}")
    assert got.status_code == 200 and got.content == PNG and got.headers["content-type"] == "image/png"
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


def test_clean_svg_is_accepted(client):
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'
    r = client.post("/api/v1/admin/assets", content=svg, headers=auth(ADA))
    assert r.status_code == 201 and r.json()["content_type"] == "image/svg+xml"
    got = client.get(r.json()["url"])
    assert "sandbox" in got.headers["content-security-policy"]
