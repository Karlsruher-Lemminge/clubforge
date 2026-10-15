"""Kartenkacheln im Stack (SPEC.md § 8.8): Caddy liefert die PMTiles-Datei mit Range-Requests, Schriften und Symbole
unter den URLs aus dem Manifest. Ohne geladene Karte (`deploy/maps.sh`, Manifest `maps: false`) übersprungen; das
Manifest selbst prüft test_manifest.py."""

import httpx
import pytest

from .conftest import API


@pytest.fixture(scope="module")
def maps():
    m = httpx.get(f"{API}/.well-known/clubforge.json", timeout=10).json().get("maps")
    if not m:
        pytest.skip("keine Karte geladen (deploy/maps.sh)")
    return m


def test_pmtiles_range_requests(maps):
    with httpx.Client(verify=False, timeout=10) as c:  # Testzertifikat
        head = c.get(maps["pmtiles"], headers={"Range": "bytes=0-126"})
        assert head.status_code == 206, head.status_code
        assert head.headers["content-range"].startswith("bytes 0-126/")
        assert head.content[:7] == b"PMTiles" and head.content[7] == 3  # Header der Version 3
        total = int(head.headers["content-range"].rsplit("/", 1)[1])
        tail = c.get(maps["pmtiles"], headers={"Range": f"bytes={total - 10}-"})
        assert tail.status_code == 206 and len(tail.content) == 10
        assert "max-age" in head.headers.get("cache-control", "")


def test_glyphs_and_sprites(maps):
    with httpx.Client(verify=False, timeout=10) as c:
        glyphs = maps["glyphs"].replace("{fontstack}", "Noto Sans Regular").replace("{range}", "0-255")
        assert c.get(glyphs).status_code == 200
        for flavor in ("light", "dark"):
            assert c.get(f"{maps['sprite']}/{flavor}.json").status_code == 200
            assert c.get(f"{maps['sprite']}/{flavor}@2x.png").status_code == 200
    assert maps["attribution"] == "© OpenStreetMap-Mitwirkende"
