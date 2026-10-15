"""Anmeldeseite nach der Vereinsmarke (login_branding.py): Abbildung auf die Label-Policy von Zitadel und Consumer.
Den Aufruf gegen Zitadel prüft der Testcontainer nicht (kein Admin-PAT); er läuft nur im Worker."""

from types import SimpleNamespace

from sqlalchemy import text

from clubforge import login_branding
from clubforge.config import settings


def test_policy_db_vor_env():
    c = settings.club
    colors, assets = login_branding.policy({})
    assert colors["primaryColor"] == c.primary and colors["fontColor"] == c.dark
    assert colors["backgroundColorDark"] == c.dark
    assert all(src[0] == "file" for sources in assets.values() for src in sources)

    colors, assets = login_branding.policy({"primary": "#117733", "dark": "#0a2a14", "accent": "#88ccaa",
                                            "logo": "a" * 64, "logo_light": "b" * 64})
    assert colors["primaryColor"] == "#117733" and colors["fontColor"] == "#0a2a14"
    assert colors["backgroundColorDark"] == "#0a2a14"
    assert colors["primaryColorDark"] == (c.primary_dark or "#88ccaa")
    a, b = ("db", "a" * 64), ("db", "b" * 64)
    assert [assets[k][0] for k in ("logo", "logo/dark", "icon", "icon/dark")] == [b, a, b, a]

    _, assets = login_branding.policy({"logo": "a" * 64, "favicon": "c" * 64})
    assert assets["icon"][0] == assets["icon/dark"][0] == ("db", "c" * 64)
    assert assets["icon/dark"][1] == ("db", "a" * 64) and not any(s[0] == "db" for s in assets["logo"])
    colors, _ = login_branding.policy({"primary_dark": "#123456", "accent": "#88ccaa"})
    assert colors["primaryColorDark"] == "#123456"


def test_quellen_db_vor_branding_dateien(owner, monkeypatch, tmp_path):
    """Fehlt ein Bild in der DB oder nimmt Zitadel es nicht (ICO), gilt die Datei aus /branding, sonst nichts."""
    monkeypatch.setattr(login_branding, "BRAND_DIR", str(tmp_path))
    (tmp_path / "logo.svg").write_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'/>")
    with owner.begin() as conn:
        assert login_branding._load(conn, ("db", "0" * 64)) is None
        assert login_branding._load(conn, ("file", f"{tmp_path}/logo.svg"))[1] == "image/svg+xml"
        assert login_branding._load(conn, ("file", f"{tmp_path}/fehlt.png")) is None
        assert login_branding._load(conn, ("file", f"{tmp_path}/../etc/passwd")) is None
        conn.rollback()


def test_consumer_nur_fuer_brand(owner, monkeypatch):
    calls = []
    monkeypatch.setattr(login_branding, "apply", lambda conn: calls.append(conn) or False)
    ev = lambda key: SimpleNamespace(type="ClubConfigChanged", payload={"key": key})  # noqa: E731
    with owner.begin() as conn:
        login_branding.consume(conn, ev("terms"))
        login_branding.consume(conn, SimpleNamespace(type="OccurrenceCancelled", payload={}))
        assert calls == []
        login_branding.consume(conn, ev("brand"))
        assert len(calls) == 1


def test_apply_ohne_pat_aendert_nichts(owner, monkeypatch):
    monkeypatch.setattr(login_branding, "PAT", "/nicht/vorhanden/admin.pat")
    with owner.begin() as conn:
        assert login_branding.apply(conn) is False


def test_consumer_wirft_nie(owner, monkeypatch):
    import httpx

    def boom(conn):
        raise httpx.ConnectError("zitadel weg")

    monkeypatch.setattr(login_branding, "apply", boom)
    with owner.begin() as conn:
        login_branding.consume(conn, SimpleNamespace(type="ClubConfigChanged", payload={"key": "brand"}))


def test_only_raster_images_from_the_db_go_to_zitadel(owner):
    """Ein hochgeladenes SVG ist ein Dokument: an Zitadel nur PNG, JPEG, WebP; sonst greift der Rückfall."""
    svg, png = "e" * 64, "f" * 64
    with owner.connect() as conn:
        conn.execute(text("""INSERT INTO club_asset (id, sha256, content_type, data)
                             VALUES (gen_random_uuid(), :s, 'image/svg+xml', '<svg/>'),
                                    (gen_random_uuid(), :p, 'image/png', 'x')"""), {"s": svg, "p": png})
        assert login_branding._load(conn, ("db", svg)) is None
        assert login_branding._load(conn, ("db", png))[1] == "image/png"
        conn.rollback()
