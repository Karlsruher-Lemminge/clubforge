"""Web-App-Manifest und App-Symbole je Verein (webapp.py, F-AUTH-05).

Ohne Datenbank: Die Vereinskonfiguration und die hochgeladenen Logos sind ersetzt, die Anwendung läuft im Prozess."""

import dataclasses
import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from clubforge import club_config, webapp
from clubforge.config import Club, settings
from clubforge.main import app

INK = (0x1B, 0x17, 0x14)
SHA_FAV = "f" * 64
SHA_LOGO = "e" * 64


def png(size=(256, 256), fill=(255, 255, 255, 255), bg=(0, 0, 0, 0), mode="RGBA") -> bytes:
    """Kreis in `fill` auf `bg`, als PNG."""
    from PIL import ImageDraw

    im = Image.new(mode, size, bg)
    ImageDraw.Draw(im).ellipse((size[0] // 4, size[1] // 4, size[0] * 3 // 4, size[1] * 3 // 4), fill=fill)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def near(a, b, tol=6) -> bool:
    return all(abs(x - y) <= tol for x, y in zip(a[:3], b[:3], strict=True))


@pytest.fixture
def env(monkeypatch, tmp_path):
    """Startwerte ohne CLUB_*, leere Vereinskonfiguration, keine Logos; `state` steuert beides im Test."""
    for k in ("CLUB_NAME", "CLUB_SHORT_NAME", "CLUB_LOGO", "CLUB_LOGO_LIGHT", "CLUB_FAVICON", "CLUB_DARK"):
        monkeypatch.delenv(k, raising=False)
    state = {"cfg": {}, "assets": {}}
    monkeypatch.setattr(webapp, "settings", dataclasses.replace(settings, club=Club()))
    monkeypatch.setattr(club_config, "cached", lambda ttl=5.0: state["cfg"])
    monkeypatch.setattr(webapp, "_db_asset", lambda sha: state["assets"].get(sha))
    monkeypatch.setattr(webapp, "BRAND_DIR", str(tmp_path))
    webapp._rendered.clear()

    def club(**env_values):
        for k, v in env_values.items():
            monkeypatch.setenv(k, v)
        monkeypatch.setattr(webapp, "settings", dataclasses.replace(settings, club=Club()))

    state["club"] = club
    state["dir"] = tmp_path
    yield state
    webapp._rendered.clear()


@pytest.fixture
def http(env):
    return TestClient(app)


def get_icon(http, file: str) -> Image.Image:
    r = http.get(f"/api/v1/webapp/{file}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    return Image.open(io.BytesIO(r.content))


def test_manifest_defaults(env):
    m = webapp.build_webmanifest({})
    assert m["id"] == "/" and m["start_url"] == "/" and m["scope"] == "/"
    assert m["display"] == "standalone" and m["lang"] == "de"
    assert m["name"] == m["short_name"] == "Clubforge"
    # ohne Vereinsmarke die Tinte der clubforge-Marke, wie theme.light.navy im Instanz-Manifest
    assert m["theme_color"] == m["background_color"] == "#1b1714"
    got = {(i["sizes"], i["purpose"]) for i in m["icons"]}
    assert got == {("192x192", "any"), ("512x512", "any"), ("192x192", "maskable"), ("512x512", "maskable")}
    for i in m["icons"]:
        assert i["type"] == "image/png" and i["src"].startswith("/api/v1/webapp/icon-") and "?v=" in i["src"]


def test_share_target_follows_the_modules(env, monkeypatch):
    """Teilen (F-CHAT-12): an die Adresse, die der Service Worker abfängt; Dateien nur, wo sie sich anhängen lassen."""
    on = {"attachments": True, "videos": False}
    monkeypatch.setattr(club_config, "modules", lambda cfg, club=None: on)
    target = webapp.build_webmanifest({})["share_target"]
    assert (target["action"], target["method"], target["enctype"]) == ("/share", "POST", "multipart/form-data")
    assert all(target["params"][k] == k for k in ("title", "text", "url"))
    [files] = target["params"]["files"]
    assert files["name"] == "files" and {"image/jpeg", "application/pdf", ".gpx"} <= set(files["accept"])
    assert "video/mp4" not in files["accept"]
    on["videos"] = True
    assert "video/mp4" in webapp.share_target({})["params"]["files"][0]["accept"]
    on["attachments"] = False
    assert "files" not in webapp.share_target({})["params"]


def test_names_and_color_from_brand(env):
    """Admin-Bereich vor CLUB_*; ein dort gesetzter Name ersetzt auch den Kurznamen aus der Umgebung."""
    env["club"](CLUB_NAME="Startwert e. V.", CLUB_SHORT_NAME="Start", CLUB_DARK="#102030")
    m = webapp.build_webmanifest({})
    assert (m["name"], m["short_name"], m["theme_color"]) == ("Startwert e. V.", "Start", "#102030")
    m = webapp.build_webmanifest({"brand": {"name": "Radtreff Beispiel", "dark": "#0a3d62"}})
    assert (m["name"], m["short_name"], m["theme_color"]) == ("Radtreff Beispiel", "Radtreff Beispiel", "#0a3d62")
    m = webapp.build_webmanifest({"brand": {"name": "Radtreff Beispiel", "short_name": "Radtreff"}})
    assert m["short_name"] == "Radtreff"


def test_manifest_endpoint_public_with_etag(http, env):
    env["cfg"] = {"brand": {"name": "Radtreff Beispiel"}}
    r = http.get("/api/v1/webapp/manifest.webmanifest")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/manifest+json")
    assert r.json()["name"] == "Radtreff Beispiel" and "max-age" in r.headers["cache-control"]
    r2 = http.get("/api/v1/webapp/manifest.webmanifest", headers={"If-None-Match": r.headers["etag"]})
    assert r2.status_code == 304 and not r2.content


def test_fallback_icons_are_the_clubforge_symbol(http, env):
    """Ohne Rasterbild in der Marke: das clubforge-Symbol aus apps/mobile/assets/brand (im Image kopiert)."""
    assert webapp.FALLBACK.is_file(), "Dockerfile kopiert apps/mobile/assets/brand/icon.png nach clubforge/brand/"
    for file, (_, size) in webapp.ICONS.items():
        im = get_icon(http, file)
        assert im.size == (size, size) and im.mode == "RGB", file  # deckend: iOS füllt Transparenz schwarz
        assert near(im.getpixel((0, 0)), INK), file


def test_raster_favicon_from_admin(http, env):
    """Weißes Logo mit Transparenz (für dunklen Grund) kommt auf die dunkle Vereinsfarbe, mittig in der Schutzzone."""
    before = webapp.icon_version({})
    env["assets"][SHA_FAV] = ("image/png", png())
    env["cfg"] = {"brand": {"favicon": SHA_FAV, "dark": "#0a3d62"}}
    m = http.get("/api/v1/webapp/manifest.webmanifest").json()
    assert all(f"?v={before}" not in i["src"] for i in m["icons"])  # neue URLs, sobald das Logo wechselt
    im = get_icon(http, "icon-maskable-512.png")
    assert im.size == (512, 512) and im.mode == "RGB"
    assert near(im.getpixel((0, 0)), (0x0A, 0x3D, 0x62)) and near(im.getpixel((256, 256)), (255, 255, 255))
    # Schutzzone: Rand des Logos (66 % der Kante) liegt im Kreis mit 80 % Durchmesser
    assert near(im.getpixel((256, int(256 - 0.66 * 512 / 2) - 4)), (0x0A, 0x3D, 0x62))
    assert get_icon(http, "apple-touch-icon.png").size == (180, 180)


def test_dark_logo_on_white_plate(http, env):
    env["assets"][SHA_LOGO] = ("image/png", png(fill=(20, 20, 60, 255)))
    env["cfg"] = {"brand": {"logo_light": SHA_LOGO}}
    im = get_icon(http, "icon-192.png")
    assert near(im.getpixel((0, 0)), (255, 255, 255)) and near(im.getpixel((96, 96)), (20, 20, 60))


def test_opaque_logo_keeps_its_background(http, env):
    env["assets"][SHA_FAV] = ("image/jpeg", _jpeg((200, 30, 30)))
    env["cfg"] = {"brand": {"favicon": SHA_FAV}}
    im = get_icon(http, "icon-maskable-192.png")
    assert near(im.getpixel((0, 0)), (200, 30, 30), tol=12)


def _jpeg(color) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (300, 300), color).save(buf, "JPEG")
    return buf.getvalue()


def test_svg_corrupt_and_oversized_fall_back(http, env):
    """SVG wird nicht gerastert, Kaputtes und Dekompressionsbomben nie ein 500: dann gilt die nächste Quelle."""
    huge = io.BytesIO()
    Image.new("1", (5001, 5001)).save(huge, "PNG")  # 25 Mio. Pixel, aber nur wenige KB
    env["assets"] |= {"a" * 64: ("image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg"/>'),
                      "b" * 64: ("image/png", b"\x89PNG\r\n\x1a\nkaputt"),
                      "c" * 64: ("image/png", huge.getvalue())}
    assert webapp.render(huge.getvalue(), "any", 192, "#1b1714") is None
    for sha in ("a" * 64, "b" * 64, "c" * 64):
        env["cfg"] = {"brand": {"favicon": sha}}
        webapp._rendered.clear()
        im = get_icon(http, "icon-512.png")
        assert im.size == (512, 512) and near(im.getpixel((0, 0)), INK), sha
    # eine verwendbare Quelle weiter hinten gewinnt
    env["assets"][SHA_LOGO] = ("image/png", png())
    env["cfg"] = {"brand": {"favicon": "a" * 64, "logo": SHA_LOGO, "dark": "#0a3d62"}}
    assert near(get_icon(http, "icon-512.png").getpixel((0, 0)), (0x0A, 0x3D, 0x62))


def test_raster_file_from_branding_dir(http, env):
    """CLUB_FAVICON=/branding/… aus deploy/branding (im API-Container eingehängt); SVG-Dateien zählen nicht."""
    (env["dir"] / "favicon.svg").write_bytes(b'<svg xmlns="http://www.w3.org/2000/svg"/>')
    (env["dir"] / "logo.png").write_bytes(png(fill=(20, 20, 60, 255)))
    env["club"](CLUB_FAVICON="/branding/favicon.svg", CLUB_LOGO="/branding/logo.png")
    assert [s.ref for s in webapp.candidates({})] == ["logo.png"]
    im = get_icon(http, "icon-192.png")
    assert near(im.getpixel((96, 96)), (20, 20, 60))
    # Pfade außerhalb des Verzeichnisses und fremde Adressen lädt der Server nie
    env["club"](CLUB_FAVICON="/branding/../etc/passwd.png", CLUB_LOGO="https://example.org/logo.png")
    assert webapp.candidates({}) == []


def test_icon_cache_headers(http, env):
    v = webapp.icon_version({})
    fixed = http.get("/api/v1/webapp/apple-touch-icon.png")
    assert "immutable" not in fixed.headers["cache-control"] and fixed.headers["x-content-type-options"] == "nosniff"
    assert "immutable" in http.get(f"/api/v1/webapp/icon-192.png?v={v}").headers["cache-control"]
    assert "immutable" not in http.get("/api/v1/webapp/icon-192.png?v=alt").headers["cache-control"]
    assert http.get("/api/v1/webapp/icon-1024.png").status_code == 404
