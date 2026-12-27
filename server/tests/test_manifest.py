"""Instanz-Manifest (SPEC-plattform § 5.1) und Login-Konfiguration der App.

Ohne Datenbank und ohne laufende API: Die Anwendung läuft im Prozess, die OIDC-Einrichtung ist ersetzt."""

import dataclasses
import json
import re

import pytest
from fastapi.testclient import TestClient

from clubforge import auth, club_config, login_broker, manifest
from clubforge.config import Club, Maps, settings
from clubforge.main import app

OIDC = [{"id": "google", "type": "oidc", "label": "Mit Google anmelden", "icon": "google"},
        {"id": "email", "type": "email", "label": "Link per Mail", "icon": "mail"}]


@pytest.fixture
def cfg(monkeypatch):
    for k in ("CLUB_NAME", "CLUB_SHORT_NAME", "CLUB_LOGO", "CLUB_LOGO_LIGHT", "CLUB_PRIMARY", "CLUB_DARK",
              "CLUB_ACCENT", "CLUB_SIGNAL", "CLUB_PRIMARY_DARK", "CLUB_HEADER_DARK", "CLUB_SIGNAL_DARK",
              "CLUB_GROUP_ONE", "CLUB_GROUP_OTHER", "CLUB_GROUP_GENDER", "CLUB_GROUP_COMPOUND", "CF_MIN_APP_VERSION",
              "CF_MODULES", "CF_NATIVE_REDIRECT_URI"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(login_broker, "methods", lambda: OIDC)
    s = dataclasses.replace(settings, public_url="https://bau.example.org", sync_url="https://sync.bau.example.org",
                            club=Club(), native_redirect_override="", push_gateway="")
    monkeypatch.setattr(manifest, "settings", s)
    monkeypatch.setattr(auth, "settings", s)
    monkeypatch.setattr(login_broker, "settings", s)
    return s


@pytest.fixture
def http(cfg):
    return TestClient(app)


def test_defaults_are_todays_branding(cfg):
    m = manifest.build_manifest(cfg, OIDC)
    assert m["schema"] == 1
    assert m["club"]["name"] == "Clubforge" and m["club"]["logo"] is None
    assert m["club"]["favicon"] is None
    # ohne Vereinsmarke die clubforge-Marke (Tinte, Ember), Standardschrift und freie Wahl hell/dunkel
    assert m["theme"]["light"] == {"primary": "#d9540c", "navy": "#1b1714", "accent": "#f26a1b", "signal": "#d9540c"}
    assert m["theme"]["dark"]["primary"] == "#f26a1b" and m["theme"]["dark"]["navy"] == "#1b1714"
    assert m["theme"]["dark"]["background"] == "#1b1714"
    assert m["theme"]["fonts"] == {"set": "fjalla-lato", "heading": "Fjalla One", "body": "Lato"}
    assert m["theme"]["scheme"] == "choice" and m["theme"]["scheme_default"] == "system"
    terms = m["terms"]["de"]
    assert {k: v for k, v in terms.items() if k.startswith("group.")} == {
        "group.one": "Gruppe", "group.other": "Gruppen", "group.gender": "f"}
    # weitere Begriffe mit neutralem Standard (SPEC-plattform § 2)
    assert (terms["event.one"], terms["event.other"], terms["event.gender"]) == ("Termin", "Termine", "m")
    assert {k.split(".")[0] for k in terms} == {"group", "department", "member", "event", "channel", "topic"}
    # alle Module an außer denen, die standardmäßig aus sind (Integrationen, Google-Kalender); Anhänge nur mit S3
    assert m["modules"] == [x for x in club_config.MODULES
                            if x not in club_config.unavailable() and x not in club_config.DEFAULT_OFF]
    assert not {"integrations", "gcal", "attendance", "videos"} & set(m["modules"])
    assert m["unavailable"] == sorted(club_config.unavailable())
    assert m["min_app_version"] == "0.7.0"  # Mindestens die App mit der Login-Vermittlung
    assert re.fullmatch(r"\d+\.\d+\.\d+", m["server_version"])


def test_dark_bar_and_signal_follow_the_club(monkeypatch, cfg):
    """Setzt ein Verein nur seine vier Farben, bleiben Leisten und Zähler im Dunkeln nicht in der clubforge-Marke."""
    dark = manifest.build_manifest(cfg, OIDC, {"brand": {"dark": "#0c2340", "signal": "#1f5fbf"}})["theme"]["dark"]
    assert (dark["navy"], dark["signal"]) == ("#08172a", "#1f5fbf")  # gleicher Wert wie in core (theme.test.ts)
    own = {"brand": {"dark": "#0c2340", "header_dark": "#010203", "signal": "#1f5fbf", "signal_dark": "#ff8a4c"}}
    dark = manifest.build_manifest(cfg, OIDC, own)["theme"]["dark"]
    assert (dark["navy"], dark["signal"]) == ("#010203", "#ff8a4c")
    monkeypatch.setenv("CLUB_DARK", "#0c2340")
    monkeypatch.setenv("CLUB_SIGNAL", "#1f5fbf")
    env = dataclasses.replace(cfg, club=Club())
    dark = manifest.build_manifest(env, OIDC)["theme"]["dark"]
    assert (dark["navy"], dark["signal"]) == ("#08172a", "#1f5fbf")


def test_values_from_environment(monkeypatch, cfg):
    monkeypatch.setenv("CLUB_NAME", "Radtreff Beispiel")
    monkeypatch.setenv("CLUB_SHORT_NAME", "Radtreff")
    monkeypatch.setenv("CLUB_LOGO", "/branding/logo.svg")
    monkeypatch.setenv("CLUB_FAVICON", "/branding/favicon.svg")
    monkeypatch.setenv("CLUB_PRIMARY", "#117733")
    monkeypatch.setenv("CLUB_GROUP_ONE", "Riege")
    monkeypatch.setenv("CLUB_GROUP_OTHER", "Riegen")
    monkeypatch.setenv("CLUB_GROUP_GENDER", "f")
    monkeypatch.setenv("CF_MODULES", "rides, news")
    monkeypatch.setenv("CF_MIN_APP_VERSION", "1.2.0")
    m = manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC)
    assert m["club"]["name"] == "Radtreff Beispiel" and m["club"]["short_name"] == "Radtreff"
    assert m["club"]["logo"] == "https://bau.example.org/branding/logo.svg"
    assert m["club"]["wordmark"]["dark"] == m["club"]["logo"] and m["club"]["wordmark"]["light"] is None
    assert m["club"]["favicon"] == "https://bau.example.org/branding/favicon.svg"
    assert m["theme"]["light"]["primary"] == "#117733"
    assert m["terms"]["de"]["group.one"] == "Riege" and m["terms"]["de"]["group.other"] == "Riegen"
    assert m["terms"]["de"]["group.gender"] == "f"
    assert m["modules"] == ["rides", "news"] and m["min_app_version"] == "1.2.0"
    monkeypatch.setenv("CF_MODULES", "rides, integrations")
    assert manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC)["modules"] == ["rides", "integrations"]
    monkeypatch.setenv("CF_MODULES", "rides, gcal")
    assert manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC)["modules"] == ["rides", "gcal"]


def test_old_module_list_switches_nothing_off(monkeypatch, cfg):
    """Die alte Liste aus CF_MODULES (vor dem Admin-Bereich) kennt die Module noch nicht: alle bleiben an."""
    monkeypatch.setenv("CF_MODULES", "events,rudel,chat,directory,notifications")
    m = manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC)
    assert "rides" in m["modules"] and "polls" in m["modules"] and "integrations" not in m["modules"]
    assert "gcal" not in m["modules"]


def test_database_before_environment(monkeypatch, cfg):
    """Die Vereinskonfiguration aus dem Admin-Bereich geht vor den Startwerten (SPEC-plattform § 4.2)."""
    monkeypatch.setenv("CLUB_NAME", "Startwert")
    monkeypatch.setenv("CLUB_LOGO", "/branding/logo.svg")
    sha = "a" * 64
    db = {"brand": {"name": "Radtreff Beispiel", "primary": "#117733", "logo": sha},
          "terms": {"group": {"one": "Team", "other": "Teams", "gender": "n"},
                    "event": {"one": "Training", "other": "Trainings", "gender": "n"}},
          "modules": {"rides": False}}
    m = manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC, db)
    assert m["club"]["name"] == m["club"]["short_name"] == "Radtreff Beispiel"
    assert m["club"]["logo"] == f"https://bau.example.org/api/v1/branding/{sha}"
    assert m["theme"]["light"]["primary"] == "#117733" and m["theme"]["light"]["navy"] == "#1b1714"
    assert m["terms"]["de"]["group.one"] == "Team" and m["terms"]["de"]["event.other"] == "Trainings"
    assert "rides" not in m["modules"] and "polls" in m["modules"]


def test_push_gateway_only_when_set(cfg):
    """SPEC-desktop § 2.3: Die Desktop-App holt Push beim Gateway ab, das die Instanz meldet."""
    assert "push_gateway" not in manifest.build_manifest(cfg, OIDC)["endpoints"]
    m = manifest.build_manifest(dataclasses.replace(cfg, push_gateway="https://push.example.org"), OIDC)
    assert m["endpoints"]["push_gateway"] == "https://push.example.org"


def test_push_gateway_transports(cfg, http, monkeypatch):
    """Nahtstelle Gateway und App: Liste auf oberster Ebene, ohne Gateway fehlt sie."""
    assert "push_gateway_transports" not in manifest.build_manifest(cfg, OIDC, {}, ["apns"])
    on = dataclasses.replace(cfg, push_gateway="https://push.example.org")
    assert manifest.build_manifest(on, OIDC)["push_gateway_transports"] == []  # noch nicht abgefragt
    monkeypatch.setattr(manifest, "settings", on)
    monkeypatch.setattr(manifest.push_gateway.poller, "transports", lambda: ["fcm"])
    assert http.get("/.well-known/clubforge.json").json()["push_gateway_transports"] == ["fcm"]


def test_cors_only_for_desktop_origins(http):
    """Desktop-App (tauri://localhost, http://tauri.localhost): CORS ohne Cookies; fremde Seiten bekommen keins."""
    pre = {"Access-Control-Request-Method": "POST",
           "Access-Control-Request-Headers": "authorization,content-type,idempotency-key"}
    for origin in ("tauri://localhost", "http://tauri.localhost"):
        r = http.options("/api/v1/commands/commitment.set", headers={"Origin": origin, **pre})
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == origin
        assert "access-control-allow-credentials" not in r.headers
        assert "idempotency-key" in r.headers["access-control-allow-headers"].lower()
        r = http.get("/api/v1/version", headers={"Origin": origin})
        assert r.headers["access-control-allow-origin"] in (origin, "*")
    r = http.options("/api/v1/commands/commitment.set", headers={"Origin": "https://evil.example", **pre})
    assert r.status_code == 400 and "access-control-allow-origin" not in r.headers
    # Das CSRF-Merkmal der Cookie-Sitzung darf eine fremde Herkunft nicht setzen
    r = http.options("/api/v1/auth/logout", headers={"Origin": "tauri://localhost", "Access-Control-Request-Method":
                                                      "POST", "Access-Control-Request-Headers": "x-cf-csrf"})
    assert r.status_code == 400


def test_endpoints_and_auth(cfg):
    m = manifest.build_manifest(cfg, OIDC)
    assert m["endpoints"] == {"api": "https://bau.example.org/api/v1", "sync": "https://sync.bau.example.org"}
    assert m["auth"] == {"methods": OIDC, "redirect_uri_native": "org.clubforge.app:/oauth/bau.example.org"}
    # ältere Apps (ohne Login-Vermittlung) bitten um ein Update
    assert m["min_app_version"] == "0.7.0"
    newer = dataclasses.replace(cfg, club=dataclasses.replace(cfg.club, min_app_version="1.2.0"))
    assert manifest.build_manifest(newer, OIDC)["min_app_version"] == "1.2.0"


def test_public_endpoint_headers_without_login(http):
    r = http.get("/.well-known/clubforge.json")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/json")
    assert r.headers["access-control-allow-origin"] == "*"
    assert "max-age" in r.headers["cache-control"] and r.headers["etag"]
    assert r.json()["club"]["name"] == "Clubforge"


def test_etag_revalidation(http):
    r1 = http.get("/.well-known/clubforge.json")
    r2 = http.get("/.well-known/clubforge.json", headers={"If-None-Match": r1.headers["etag"]})
    assert r2.status_code == 304 and r2.headers["access-control-allow-origin"] == "*" and not r2.content
    assert http.get("/.well-known/clubforge.json", headers={"If-None-Match": '"anders"'}).status_code == 200


def test_manifest_has_no_member_data_or_secrets(http):
    text = http.get("/.well-known/clubforge.json").text
    for forbidden in ("geheim", "client_secret", "ada.admin", "user_id", "org_id"):
        assert forbidden not in text
    assert set(json.loads(text)) == {"schema", "server_version", "min_app_version", "club", "theme", "terms", "auth",
                                     "endpoints", "modules", "unavailable", "attachments", "group_images", "face_check",
                                     "read_receipts", "maps", "semantic_search", "legal"}


def test_auth_config_uses_configured_native_redirect(http, cfg, monkeypatch):
    assert http.get("/api/v1/auth/config").json()["native_redirect_uri"] == "org.clubforge.app:/oauth/bau.example.org"
    s = dataclasses.replace(cfg, native_redirect_override="org.clubforge.app:/oauth/verein")
    monkeypatch.setattr(login_broker, "settings", s)
    assert http.get("/api/v1/auth/config").json()["native_redirect_uri"] == "org.clubforge.app:/oauth/verein"
    assert http.get("/api/v1/auth/config").json()["methods"] == OIDC


def test_maps_off_and_on(cfg):
    """Karten nur mit Kacheln vom eigenen Server (SPEC.md § 8.8); alle URLs absolut, Namensnennung dabei."""
    assert manifest.build_manifest(dataclasses.replace(cfg, maps=Maps(pmtiles="")), OIDC)["maps"] is False
    m = manifest.build_manifest(dataclasses.replace(cfg, maps=Maps(pmtiles="/maps/basemap.pmtiles", assets="/maps",
                                                                   build="20261013")), OIDC)["maps"]
    assert m == {"pmtiles": "https://bau.example.org/maps/basemap.pmtiles",
                 "glyphs": "https://bau.example.org/maps/fonts/{fontstack}/{range}.pbf",
                 "sprite": "https://bau.example.org/maps/sprites/v4", "attribution": "© OpenStreetMap-Mitwirkende",
                 "attribution_url": "https://www.openstreetmap.org/copyright", "build": "20261013"}
    # nur vom eigenen Server: volle oder protokollrelative URLs (CDN, fremder Server) schalten die Karte ab
    for other in (Maps(pmtiles="https://karten.example.org/de.pmtiles", assets="/maps", build=""),
                  Maps(pmtiles="/maps/basemap.pmtiles", assets="https://karten.example.org/assets", build=""),
                  Maps(pmtiles="//karten.example.org/de.pmtiles", assets="/maps", build="")):
        assert other.problem and not other.enabled, other
        assert manifest.build_manifest(dataclasses.replace(cfg, maps=other), OIDC)["maps"] is False


def test_redirect_host_ignores_port(cfg):
    s = dataclasses.replace(cfg, public_url="https://bau.example.org:8443")
    assert s.native_redirect_uri == "org.clubforge.app:/oauth/bau.example.org"


def test_legal_links_default_to_own_pages_or_club_urls():
    """SPEC-plattform § 5.1 `legal`: ohne Angaben die Seiten des Servers, sonst die des Vereins."""
    cfg = dataclasses.replace(settings, public_url="https://app.example.org", legal_privacy_url="",
                              legal_imprint_url="", legal_account_deletion_url="")
    legal = manifest.build_manifest(cfg, OIDC)["legal"]
    assert legal == {"privacy": {"de": "https://app.example.org/datenschutz"}, "imprint": None,
                     "account_deletion": "https://app.example.org/konto-loeschen"}
    own = dataclasses.replace(cfg, legal_privacy_url="https://verein.example.org/datenschutz",
                              legal_imprint_url="https://verein.example.org/impressum")
    legal = manifest.build_manifest(own, OIDC)["legal"]
    assert legal["privacy"]["de"] == "https://verein.example.org/datenschutz"
    assert legal["imprint"] == "https://verein.example.org/impressum"
    # Verwaltung (`legal`) vor den Startwerten, je Feld: was dort fehlt, bleibt beim Startwert
    db = {"legal": {"privacy_url": "https://db.example.org/datenschutz",
                    "account_deletion_url": "https://db.example.org/loeschen"}}
    legal = manifest.build_manifest(own, OIDC, db)["legal"]
    assert legal == {"privacy": {"de": "https://db.example.org/datenschutz"},
                     "imprint": "https://verein.example.org/impressum",
                     "account_deletion": "https://db.example.org/loeschen"}
