"""Schrift der Instanz (SPEC-darstellung F-DAR-01 AK5, club_font.py): Dateien aus deploy/branding, Manifest,
Auslieferung und Rückfall auf das Standardpaar. Ohne Datenbank; die Schriftdateien sind nur Attrappen mit dem
richtigen Dateianfang, eine echte Vereinsschrift gehört nie ins Repo."""

import dataclasses

import pytest
from fastapi.testclient import TestClient

from clubforge import club_font, manifest, privacy
from clubforge.config import Club
from clubforge.main import app

from .test_manifest import OIDC, cfg  # noqa: F401 – Fixture

WOFF2 = b"wOF2" + b"\x00" * 60
TTF = b"\x00\x01\x00\x00" + b"\x00" * 60


@pytest.fixture
def fonts(monkeypatch, tmp_path):
    """Drei Schnitte in tmp_path/fonts, je als woff2 und ttf; CLUB_CUSTOM_FONT_* zeigt darauf."""
    (tmp_path / "fonts").mkdir()
    for i, role in enumerate(("titel", "text", "fett")):
        (tmp_path / "fonts" / f"{role}.woff2").write_bytes(WOFF2 + bytes([i]))
        (tmp_path / "fonts" / f"{role}.ttf").write_bytes(TTF + bytes([i]))
    monkeypatch.setattr(club_font, "BRAND_DIR", str(tmp_path))
    monkeypatch.setattr(club_font, "_cache", None)
    for k, v in {"CLUB_CUSTOM_FONT": "Beispiel Sans", "CLUB_CUSTOM_FONT_DISPLAY": "fonts/titel",
                 "CLUB_CUSTOM_FONT_REGULAR": "fonts/text.woff2", "CLUB_CUSTOM_FONT_BOLD": "fonts/fett",
                 "CLUB_CUSTOM_FONT_DISPLAY_SCALE": "0.9"}.items():
        monkeypatch.setenv(k, v)
    return tmp_path


def test_without_configuration_nothing_changes(monkeypatch, cfg):  # noqa: F811
    monkeypatch.delenv("CLUB_CUSTOM_FONT", raising=False)
    monkeypatch.setattr(club_font, "_cache", None)
    m = manifest.build_manifest(cfg, OIDC, {"brand": {"font": "custom"}})
    assert "custom_font" not in m["theme"]
    # gewählt, aber nicht eingerichtet: Startwert der Instanz bzw. Standard des Produkts
    assert m["theme"]["fonts"]["set"] == "fjalla-lato"


def test_manifest_names_the_files(fonts, cfg):  # noqa: F811
    m = manifest.build_manifest(cfg, OIDC, {"brand": {"font": "custom"}})
    assert m["theme"]["fonts"] == {"set": "custom", "heading": "Beispiel Sans", "body": "Beispiel Sans"}
    custom = m["theme"]["custom_font"]
    assert custom["name"] == "Beispiel Sans" and custom["display_scale"] == 0.9 and custom["body_scale"] == 1.0
    assert set(custom["files"]) == {"display", "regular", "bold"}
    for files in custom["files"].values():
        assert set(files) == {"woff2", "ttf"}
        assert all(u.startswith("https://bau.example.org/api/v1/branding/font/") for u in files.values())
    # angeboten wird sie auch, wenn der Verein ein anderes Paar gewählt hat (Auswahl in der Verwaltung)
    other = manifest.build_manifest(cfg, OIDC, {"brand": {"font": "bigshoulders-barlow"}})
    assert other["theme"]["fonts"]["set"] == "bigshoulders-barlow" and other["theme"]["custom_font"] == custom


def test_start_value_from_environment(monkeypatch, fonts, cfg):  # noqa: F811
    monkeypatch.setenv("CLUB_FONT", "custom")
    m = manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC, {})
    assert m["theme"]["fonts"]["set"] == "custom"
    # Dateien weg: zurück auf den Standard, nie ein Paar ohne Dateien
    (fonts / "fonts" / "fett.ttf").unlink()
    m = manifest.build_manifest(dataclasses.replace(cfg, club=Club()), OIDC, {})
    assert m["theme"]["fonts"]["set"] == "fjalla-lato" and "custom_font" not in m["theme"]


@pytest.mark.parametrize("bad", ["../fonts/titel", "/etc/passwd", ""])
def test_paths_stay_inside_the_branding_directory(monkeypatch, fonts, bad):
    monkeypatch.setenv("CLUB_CUSTOM_FONT_REGULAR", bad)
    assert club_font.load() is None


def test_only_real_font_files(fonts):
    (fonts / "fonts" / "text.woff2").write_bytes(b"<svg onload=alert(1)>")
    assert club_font.load() is None


def test_files_are_served_by_content_hash(fonts, cfg):  # noqa: F811
    http = TestClient(app)
    url = manifest.build_manifest(cfg, OIDC, {})["theme"]["custom_font"]["files"]["regular"]["woff2"]
    r = http.get(url.removeprefix("https://bau.example.org"))
    assert r.status_code == 200 and r.content == WOFF2 + b"\x01"
    assert r.headers["content-type"] == "font/woff2" and "immutable" in r.headers["cache-control"]
    assert r.headers["access-control-allow-origin"] == "*" and r.headers["x-content-type-options"] == "nosniff"
    sha = url.rsplit("/", 1)[1].split(".")[0]
    assert http.get(f"/api/v1/branding/font/{sha}.ttf").status_code == 404  # anderes Format, anderer Inhalt
    assert http.get(f"/api/v1/branding/font/{'0' * 64}.woff2").status_code == 404
    assert http.get("/api/v1/branding/font/..%2F..%2Fetc%2Fpasswd").status_code == 404


def test_legal_pages_use_the_font_only_when_chosen(monkeypatch, fonts):
    monkeypatch.setattr(privacy.club_config, "cached", lambda ttl=5.0: {})
    assert "@font-face" not in privacy._page("datenschutz.html", "de", {}).body.decode()
    html = privacy._page("datenschutz.html", "de", {"brand": {"font": "custom"}}).body.decode()
    assert "@font-face{font-family:'cf-regular';src:url('/api/v1/branding/font/" in html
