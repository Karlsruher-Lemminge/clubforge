"""Anhänge, Bilder und Strecken (SPEC.md F-EVT-10/11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04, § 8.7).

Drei Gruppen:
- Verarbeitung (Typ, Größe, EXIF, GPX) als reine Funktionen, ohne Stack.
- Rechte, Grenzen, Bucket-Spalten, Löschen und Benachrichtigungen über Commands: die Datei-Zeile legen die Tests
  direkt an (wie nach einem Upload). Ohne S3 ist das Modul „Anhänge“ aus und die Commands antworten
  `module_disabled`; diese Tests laufen deshalb nur mit S3 (CI, Testsystem).
- Upload, Download, Kürzen und das Löschen aus S3 nur, wenn der Stack S3 eingerichtet hat (Manifest
  `attachments`), sonst übersprungen. Das Verhalten ohne S3 prüft ein Test mit der App im Prozess.

Die Server-Tests laufen so mit und ohne S3 (`CF_S3_*` leer, Dienst `s3` aus).
"""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

import dataclasses
import io
import json
import logging
import math
import threading
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageChops, ImageCms, ImageStat, PngImagePlugin
from sqlalchemy import text

from clubforge import club_config, files, gpx, manifest, pdfrender, worker
from clubforge.authz import HELD_COLUMNS, HELD_VIDEO_COLUMNS
from clubforge.config import S3, settings
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.moderation import report_id
from clubforge.notify import notifications
from clubforge.notify_recipients import _message_snippet, attachment_preview
from clubforge.storage import Client
from clubforge.worker import expire_messages

from .conftest import PERSONAS, token_for
from .test_chats import (  # noqa: F401
    EVENTS,
    RUDEL,
    _cleanup,
    auth,
    channel_of,
    cmd,
    code,
    new_dm,
    new_topic,
    ok,
    one,
    rudel,
    send,
    wait_dispatched,
)
from .test_manifest import OIDC
from .test_news import SCHWIMMEN, visible_to
from .test_news import create as create_news
from .test_notifications import DAY, bells, commit, deliveries, make_event

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
FILES: list[UUID] = []
NEWS: list[UUID] = []
URLS: list[str] = []
ICC = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
REPORTED: list[UUID] = []  # gemeldete Anhänge und Neuigkeiten


@pytest.fixture(scope="module", autouse=True)
def _cleanup_files(owner):
    yield
    with owner.begin() as c:
        if REPORTED:
            c.execute(text("DELETE FROM audit_log WHERE target_id = ANY(:t)"), {"t": REPORTED})
            reports = list(c.execute(text("DELETE FROM report WHERE target_id = ANY(:t) RETURNING id"),
                                     {"t": REPORTED}).scalars())
            c.execute(text("DELETE FROM notification WHERE type LIKE 'report_%' AND target_url = ANY(:u)"),
                      {"u": [f"/meldungen/{r}" for r in reports]})
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:a)"), {"a": [*REPORTED, *reports]})
        if NEWS:
            c.execute(text("DELETE FROM news_post WHERE id = ANY(:n)"), {"n": NEWS})
        c.execute(text("DELETE FROM attachment WHERE file_id = ANY(:f)"), {"f": FILES})
        rows = c.execute(text("SELECT id, variants FROM file WHERE id = ANY(:f)"), {"f": FILES}).all()
        c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": FILES})
        c.execute(text("DELETE FROM notification WHERE target_url = ANY(:u)"), {"u": URLS})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url = ANY(:u)"), {"u": URLS})
        if EVENTS:  # RouteAdded/RouteChanged der Test-Termine (sonst spielt test_commands sie erneut ab)
            occ = [r[0] for r in c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS})]
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:a) AND type LIKE 'Route%'"),
                      {"a": [*EVENTS, *occ]})
    if settings.s3.enabled:
        try:
            s3 = Client(timeout=10)
            for r in rows:
                for v in r.variants:
                    s3.delete(files.object_key(r.id, v))
        except Exception:  # noqa: BLE001 – Aufräumen nach bestem Bemühen
            pass


# ---------------------------------------------------------------- Testdaten


def jpeg_with_exif(w: int = 400, h: int = 200, orientation: int = 6) -> bytes:
    im = Image.new("RGB", (w, h), "#095291")
    im.paste((232, 89, 12), (0, 0, w // 2, h // 2))  # Markierung oben links: zeigt die Drehung
    exif = Image.Exif()
    exif[0x0112] = orientation
    exif[0x010F] = "Testkamera"
    exif[0x0131] = "Testsoftware"
    gps = exif.get_ifd(0x8825)
    gps[1], gps[2], gps[3], gps[4] = "N", (49.0, 0.0, 0.0), "E", (8.0, 24.0, 0.0)
    out = io.BytesIO()
    im.save(out, "JPEG", exif=exif.tobytes())
    return out.getvalue()


def png(w: int = 64, h: int = 64) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), "#76cae5").save(out, "PNG")
    return out.getvalue()


PDF = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"


def real_pdf(w: int = 600, h: int = 800) -> bytes:
    """Gültiges einseitiges PDF (Pillow), das pdftoppm rendern kann."""
    out = io.BytesIO()
    im = Image.new("RGB", (w, h), "#ffffff")
    im.paste((9, 82, 145), (0, 0, w, h // 4))
    im.save(out, "PDF")
    return out.getvalue()


def track(n: int, *, lat0: float = 49.0, lon0: float = 8.4, step_deg: float = 0.0001, rise: float = 0.0,
          times: bool = False, extras: bool = False) -> bytes:
    """Gerade nach Norden: n Punkte im Abstand `step_deg` (≈ 11 m), Höhe steigt je Punkt um `rise`."""
    pts = []
    for i in range(n):
        t = f"<time>2026-05-01T08:{i // 60 % 60:02d}:{i % 60:02d}Z</time>" if times else ""
        x = "<extensions><hr>140</hr><cad>88</cad></extensions>" if extras else ""
        pts.append(f'<trkpt lat="{lat0 + i * step_deg:.7f}" lon="{lon0:.7f}"><ele>{100 + i * rise:.1f}</ele>{t}{x}'
                   "</trkpt>")
    meta = "<metadata><author><name>Testperson</name></author></metadata>" if extras else ""
    return (f'<?xml version="1.0"?><gpx version="1.1" creator="Testgerät" xmlns="http://www.topografix.com/GPX/1/1">'
            f'{meta}<wpt lat="49" lon="8"><name>Zuhause</name></wpt><trk><name>Testrunde</name><trkseg>'
            f'{"".join(pts)}</trkseg></trk></gpx>').encode()


def expect(fn, status: int, *args):
    with pytest.raises(Problem) as e:
        fn(*args)
    assert e.value.status == status, (e.value.status, e.value.detail)
    return e.value


def fake_file(owner, who: UUID, kind: str = "file", purpose: str = "attachment", route: dict | None = None) -> UUID:
    """Datei-Zeile wie nach einem Upload (ohne S3): reicht für attachment.add."""
    fid = uuid7()
    FILES.append(fid)
    mime = {"image": "image/webp", "gpx": "application/gpx+xml"}.get(kind, "application/pdf")
    variants = (["128", "512"] if purpose == "avatar" else ["full", "preview"]) if kind == "image" else ["full"]
    with owner.begin() as c:
        c.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, width, height, key_base,
                                            variants, route)
                          VALUES (:id, :by, :k, :p, :m, 1234, :n, :w, :h, :kb, CAST(:v AS jsonb),
                                  CAST(:r AS jsonb))"""),
                  {"id": fid, "by": who, "k": kind, "p": purpose, "m": mime, "n": f"pytest-{fid.hex[-6:]}.{kind}",
                   "w": 100 if kind == "image" else None, "h": 80 if kind == "image" else None,
                   "kb": files.object_key(fid, "").rstrip("/"), "v": json.dumps(variants),
                   "r": json.dumps(route) if route else None})
    return fid


def evaluated(n: int = 300, **kw) -> dict:
    """Ausgewertete Strecke wie in `file.route` nach dem Upload."""
    return files.process(track(n, **kw), "runde.gpx", "attachment")["route"]


def add(client, who: UUID, fid: UUID, owner_type: str, owner_id: UUID, aid: UUID | None = None):
    return cmd(client, who, "attachment.add", {"id": str(aid or uuid7()), "file_id": str(fid),
                                                "owner_type": owner_type, "owner_id": str(owner_id)})


def attachment(owner, aid: UUID):
    return one(owner, "SELECT * FROM attachment WHERE id = :a", a=aid)


def purge_after(owner, fid: UUID):
    return one(owner, "SELECT purge_after FROM file WHERE id = :f", f=fid).purge_after


def message(client, who: UUID, conv: UUID, body: str = "mit Anhang") -> UUID:
    mid, r = send(client, who, conv, body)
    ok(r)
    return mid


# ---------------------------------------------------------------- Verarbeitung (ohne Stack)


def test_object_key_uses_uuid7_time():
    fid = uuid7()
    now = datetime.now(UTC)
    assert files.object_key(fid, "full") == f"files/{now:%Y}/{now:%m}/{fid}/full"
    seed = stable("seed-file", "x")
    assert files.object_key(seed, "preview") == f"files/seed/{seed}/preview"


def test_clean_name():
    assert files.clean_name("../../etc/passwd") == "passwd"
    assert files.clean_name("C:\\Users\\x\\Bild.jpg") == "Bild.jpg"
    assert files.clean_name("a\x00b\x1f.pdf") == "ab.pdf"
    # Format-Steuerzeichen (Bidi): „Rechnung\u202efdp.exe“ sähe aus wie „Rechnungexe.pdf“
    assert files.clean_name("Rechnung\u202efdp.exe") == "Rechnungfdp.exe"
    assert files.clean_name("\u2066a\u2069\u200eb\u200f\u202ac\u202c.pdf") == "abc.pdf"
    assert files.clean_name("...") == "Datei"
    assert len(files.clean_name("x" * 500)) == 200


def test_image_is_reencoded_without_exif_and_rotated():
    data = jpeg_with_exif()
    src = Image.open(io.BytesIO(data)).getexif()
    assert src.get(0x010F) == "Testkamera" and src.get_ifd(0x8825), "Testbild hat EXIF und GPS"
    info = files.process(data, "urlaub.jpg", "attachment")
    assert (info["kind"], info["mime"], info["name"]) == ("image", "image/webp", "urlaub.webp")
    full = Image.open(io.BytesIO(info["variants"]["full"][0]))
    preview = Image.open(io.BytesIO(info["variants"]["preview"][0]))
    assert full.format == "WEBP" and "exif" not in full.info and not full.getexif()
    assert "exif" not in preview.info
    # Orientation 6 (90° im Uhrzeigersinn): aus 400 × 200 wird 200 × 400, ohne dass ein Gerät EXIF lesen muss
    assert full.size == (200, 400) == (info["width"], info["height"])
    # Große Bilder: full ≤ 2048, preview ≤ 512
    big = files.process(jpeg_with_exif(3000, 1500, 1), "gross.jpg", "attachment")
    assert max(Image.open(io.BytesIO(big["variants"]["full"][0])).size) == 2048
    assert max(Image.open(io.BytesIO(big["variants"]["preview"][0])).size) == 512


def photo(fmt: str = "JPEG", size: tuple[int, int] = (3000, 1504), mode: str = "RGB", **save) -> bytes:
    """Verlauf mit allem, was Kameras und Programme mitschreiben: EXIF mit GPS, XMP, Kommentar, Farbprofil."""
    im = Image.merge("RGB", [Image.linear_gradient("L").resize(size), Image.radial_gradient("L").resize(size),
                             Image.new("L", size, 90)]).convert(mode)
    if mode == "RGBA":
        im.putalpha(Image.linear_gradient("L").resize(size))
    exif = Image.Exif()
    exif[0x0112], exif[0x010F] = 6, "Testkamera"
    exif.get_ifd(0x8825)[1] = "N"
    extra: dict = {"GIF": {}}.get(fmt, {"xmp": b"<x>GPSLatitude</x>"})
    if fmt == "PNG":
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "Testkommentar")
        info.add_itxt("XML:com.adobe.xmp", "<x>GPSLatitude</x>")
        extra = {"pnginfo": info}
    if fmt in ("JPEG", "MPO"):
        extra["comment"] = b"Testkommentar"
    out = io.BytesIO()
    im.save(out, fmt, **{"exif": exif.tobytes(), "icc_profile": ICC, **extra, **save})
    return out.getvalue()


def opened(info: dict, variant: str) -> Image.Image:
    return Image.open(io.BytesIO(info["variants"][variant][0]))


@pytest.mark.parametrize(("fmt", "save", "mime", "name"), [
    ("JPEG", {"quality": 88}, "image/jpeg", "urlaub.jpg"),
    ("MPO", {"quality": 88}, "image/jpeg", "urlaub.jpg"),
    ("PNG", {}, "image/png", "urlaub.png"),
    ("WEBP", {"lossless": True}, "image/png", "urlaub.png"),  # spart dem Server Speicher, bleibt verlustfrei
    ("WEBP", {"quality": 88}, "image/webp", "urlaub.webp"),
])
def test_original_keeps_format_and_resolution_without_metadata(fmt, save, mime, name):
    """F-CHAT-03 AK7: volle Auflösung im Format der Quelle, ohne Aufnahmeort; angezeigt wird weiter `full`."""
    if fmt == "MPO":  # JPEG mit zweitem Bild in derselben Datei, wie manche Handykameras es schreiben
        save = {**save, "save_all": True, "append_images": [Image.new("RGB", (1500, 752))]}
    data = photo(fmt, **save)
    src = Image.open(io.BytesIO(data))
    assert src.format == fmt and src.getexif()[0x010F] == "Testkamera", "Testbild hat Metadaten"
    info = files.process(data, "urlaub.jpeg", "attachment", original=True)
    body, stored = info["variants"]["original"]
    assert (stored, info["original_mime"], info["original_size"], info["name"]) == (mime, mime, len(body), name)
    im = Image.open(io.BytesIO(body))
    assert (im.format, im.size) == (mime.removeprefix("image/").upper(), (3000, 1504))
    assert getattr(im, "n_frames", 1) == 1
    # von den Metadaten bleiben nur Farbprofil und Drehung
    assert dict(im.getexif()) == {0x0112: 6} and im.info["icc_profile"] == ICC
    for trace in (b"Testkamera", b"GPSLatitude", b"Testkommentar"):
        assert trace in data or (fmt == "WEBP" and trace == b"Testkommentar"), "Testbild hat Metadaten"
        assert trace not in body
    off = ImageStat.Stat(ImageChops.difference(src.convert("RGB"), im.convert("RGB")))
    lossless = mime == "image/png"
    assert max(off.sum) == 0 if lossless else max(off.mean) < 1, off.mean
    # Anzeige wie immer: WebP, verkleinert und gedreht
    full = opened(info, "full")
    assert (full.format, full.size, info["mime"]) == ("WEBP", (1027, 2048), "image/webp")
    # ohne den Wunsch bleibt nichts zurück
    plain = files.process(data, "urlaub.jpeg", "attachment")
    assert sorted(plain["variants"]) == ["full", "preview"] and plain["name"] == "urlaub.webp"
    assert "original_size" not in plain


def test_original_only_where_it_makes_sense():
    for data, purpose in ((photo("GIF", (300, 200)), "attachment"), (photo(), "avatar")):
        info = files.process(data, "bild", purpose, original=True)
        assert "original" not in info["variants"] and "original_size" not in info and info["name"] == "bild.webp"
    for fmt in ("PNG", "WEBP"):  # Animation: aufgehoben würde nur das erste Bild
        moving = photo(fmt, (300, 200), save_all=True, append_images=[Image.new("RGB", (300, 200))])
        assert Image.open(io.BytesIO(moving)).is_animated
        assert "original" not in files.process(moving, "bild", "attachment", original=True)["variants"], fmt
    assert sorted(files.process(PDF, "a.pdf", "attachment", original=True)["variants"]) == ["full"]
    # dieselben Grenzen wie ohne
    assert expect(files.process, 422, fake_png(6000, 5000), "a.png", "attachment", True).code == "image_too_large"
    assert expect(files.process, 413, b"\xff\xd8\xff" + bytes(files.MAX_IMAGE), "a.jpg", "attachment", True).code == \
        "too_large"
    # Graustufen, Palette, Transparenz und CMYK behalten ihre Farbart
    for fmt, mode in (("PNG", "L"), ("PNG", "P"), ("PNG", "RGBA"), ("JPEG", "L"), ("JPEG", "CMYK"), ("WEBP", "RGBA")):
        data = photo(fmt, (300, 200), mode)
        im = opened(files.process(data, "bild", "attachment", original=True), "original")
        assert im.mode == mode, (fmt, mode)
        off = ImageChops.difference(Image.open(io.BytesIO(data)).convert("RGB"), im.convert("RGB"))
        assert max(ImageStat.Stat(off).mean) < 2, (fmt, mode)


def test_avatar_is_square():
    info = files.process(jpeg_with_exif(800, 600, 1), "ich.jpg", "avatar")
    assert sorted(info["variants"]) == ["128", "512"]
    assert Image.open(io.BytesIO(info["variants"]["512"][0])).size == (512, 512)
    assert Image.open(io.BytesIO(info["variants"]["128"][0])).size == (128, 128)
    assert expect(files.process, 415, PDF, "ich.pdf", "avatar").code == "unsupported_type"


def test_heic_is_rejected_with_a_clear_message():
    """HEIC wandelt die App in JPEG um; kommt es trotzdem an, sagt die Meldung, was zu tun ist, statt „Erlaubt sind
    Bilder …“ (es ist ja ein Bild). AVIF und MP4 haben ebenfalls einen ftyp-Kasten, sind aber kein HEIC."""
    for brand in (b"heic", b"heix", b"mif1"):
        data = b"\x00\x00\x00\x18ftyp" + brand + b"\x00\x00\x00\x00mif1heic" + b"\0" * 64
        for purpose in ("attachment", "avatar"):
            p = expect(files.process, 415, data, "IMG_0001.HEIC", purpose)
            assert p.code == "unsupported_type" and "HEIC" in p.detail and "JPEG" in p.detail, (brand, purpose)
    for brand in (b"avif", b"isom"):
        data = b"\x00\x00\x00\x18ftyp" + brand + b"\x00\x00\x00\x00mif1" + b"\0" * 64
        assert "HEIC" not in expect(files.process, 415, data, "x.heic", "attachment").detail, brand


def test_type_is_checked_by_content_not_name():
    assert files.process(PDF, "rechnung.pdf", "attachment")["mime"] == "application/pdf"
    assert files.process(png(), "tarnung.pdf", "attachment")["kind"] == "image"  # Inhalt zählt, nicht die Endung
    zip_ = b"PK\x03\x04" + b"\0" * 64
    assert files.process(zip_, "Plan.docx", "attachment")["mime"].endswith("wordprocessingml.document")
    assert files.process(zip_, "Fotos.zip", "attachment")["mime"] == "application/zip"
    ole = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 64
    assert files.process(ole, "alt.doc", "attachment")["mime"] == "application/msword"
    expect(files.process, 415, ole, "setup.msi", "attachment")
    expect(files.process, 415, b"MZ\x90\x00" + b"\0" * 64, "rechnung.pdf", "attachment")
    expect(files.process, 415, b"<html><script>alert(1)</script></html>", "bild.png", "attachment")
    expect(files.process, 422, b"", "leer.pdf", "attachment")
    # die Endung folgt dem erkannten Typ
    assert files.process(PDF, "seite.html", "attachment")["name"] == "seite.pdf"
    assert files.process(PDF, "ohne-endung", "attachment")["name"] == "ohne-endung.pdf"
    assert files.process(zip_, "setup.exe", "attachment")["name"] == "setup.zip"
    assert files.process(zip_, "Plan.docx", "attachment")["name"] == "Plan.docx"
    expect(files.process, 422, b"\x89PNG\r\n\x1a\n" + b"kaputt" * 20, "kaputt.png", "attachment")


def test_size_limits():
    assert expect(files.process, 413, b"\xff\xd8\xff" + bytes(files.MAX_IMAGE), "riesig.jpg", "attachment").code == \
        "too_large"
    expect(files.process, 413, PDF + bytes(files.MAX_FILE), "riesig.pdf", "attachment")


def test_gpx_is_cleaned_and_evaluated():
    data = track(2_000, rise=0.5, times=True, extras=True)
    info = files.process(data, "Morgenrunde.gpx", "attachment")
    r = info["route"]
    assert (info["kind"], info["mime"], info["had_timestamps"]) == ("gpx", "application/gpx+xml", True)
    assert r["status"] == "ok" and r["name"] == "Testrunde"
    expected = gpx._dist(gpx.Point(49.0, 8.4, None), gpx.Point(49.0 + 1_999 * 0.0001, 8.4, None))
    assert abs(r["distance_m"] - expected) < 5 and 22_000 < r["distance_m"] < 22_500
    assert r["ascent_m"] == pytest.approx(999.5, abs=6) and r["descent_m"] == 0
    assert (r["ele_min"], r["ele_max"], r["is_loop"], r["point_count"]) == (100, 1100, False, 2_000)
    assert len(r["line"]) <= gpx.LINE_POINTS and len(r["profile"]) <= gpx.PROFILE_POINTS
    assert r["bbox"] == [8.4, 49.0, 8.4, round(49.0 + 1_999 * 0.0001, 6)]
    assert r["profile"][-1][0] == r["distance_m"]
    # gespeichert wird die bereinigte Datei: ohne Zeit, Puls, Gerät, Autor und Wegpunkte
    clean = info["variants"]["full"][0].decode()
    for gone in ("<time>", "<hr>", "<extensions>", "Testgerät", "Testperson", "<wpt", "Zuhause"):
        assert gone not in clean, gone
    assert gpx.parse(clean.encode()).segments[0][0] == gpx.Point(49.0, 8.4, 100.0)


def test_gpx_line_is_simplified_and_point_limit():
    r = evaluated(100_000, step_deg=0.00001)
    assert r["status"] == "ok" and r["point_count"] == 100_000
    assert 2 <= len(r["line"]) <= gpx.LINE_POINTS and len(r["profile"]) <= gpx.PROFILE_POINTS
    # eine Kurve verliert nicht ihre Form: Zickzack bleibt mit allen Ecken erhalten
    zig = "".join(f'<trkpt lat="{49 + i * 0.001}" lon="{8 + (i % 2) * 0.001}"/>' for i in range(50))
    z = files.process(f"<gpx><trk><trkseg>{zig}</trkseg></trk></gpx>".encode(), "z.gpx", "attachment")["route"]
    assert len(z["line"]) == 50 and z["ascent_m"] is None and z["profile"] == []
    # zu große Strecken: abgelehnt, nicht roh gespeichert
    over = expect(files.process, 422, track(gpx.MAX_POINTS + 1, step_deg=0.00001), "zu-viel.gpx", "attachment")
    assert over.code == "route_too_large"


def test_gpx_work_is_bounded(monkeypatch):
    """Punkte, von denen immer nur der nächste abgespalten wird: höchstens `limit` Teilungen, nicht n je Durchlauf."""
    n, calls = 2000, 0
    hypot = gpx.math.hypot

    def counted(*a):
        nonlocal calls
        calls += 1
        return hypot(*a)

    monkeypatch.setattr(gpx.math, "hypot", counted)
    pts = [gpx.Point(90 * (1 - i / n) * (-1) ** i, 179 * i / n, None) for i in range(n)]
    assert len(gpx._simplify(pts, 100)) == 100 and calls <= 200
    monkeypatch.setattr(gpx, "MAX_TAGS", 1000)
    monkeypatch.setattr(gpx, "DefusedXMLParser", None)  # wird gar nicht erst gelesen
    with pytest.raises(gpx.GpxTooLarge):
        gpx.parse(b"<gpx>" + b"<a/>" * 1000 + b"</gpx>")


def test_jpeg_with_endless_scans_is_rejected():
    """Tausende winzige Durchgänge über ein großes Bild rechnen minutenlang."""
    b = io.BytesIO()
    Image.new("RGB", (400, 300), "red").save(b, "JPEG", progressive=True)
    raw = b.getvalue()
    assert files.process(raw, "a.jpg", "attachment")
    last = raw[raw.rindex(b"\xff\xda"):-2]
    assert expect(files.process, 422, raw[:-2] + last * 200 + b"\xff\xd9", "a.jpg", "attachment").code == "invalid_file"


def test_scans_behind_a_bogus_marker_are_counted():
    """`FF 02` hat keine Länge; wer eine liest, überspringt die Durchgänge dahinter, die libjpeg trotzdem rechnet."""
    b = io.BytesIO()
    Image.new("RGB", (400, 300), "red").save(b, "JPEG", progressive=True)
    raw = b.getvalue()
    last = raw[raw.rindex(b"\xff\xda"):-2]
    assert files.endless_scans(raw[:-2] + b"\xff\x02\xfe\xfe" + last * 200 + b"\xff\xd9")


def test_route_name_needs_the_right_of_today(client, owner, rudel):
    """Auch wer die Strecke selbst angehängt hat, benennt sie nur um, solange er den Termin bearbeiten darf."""
    eid, occ = make_event(owner, rudel, DAY + timedelta(days=9), "Pytest-Streckenname", created_by=ADA)
    fid = fake_file(owner, MIA, "gpx", route={"status": "ok", "name": "Runde"})
    rid = uuid7()
    with owner.begin() as c:
        aid = uuid7()
        c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, name, size, created_by)
                          SELECT :a, id, 'occurrence', :o, kind, mime, name, size, :m FROM file WHERE id = :f"""),
                  {"a": aid, "o": occ, "m": MIA, "f": fid})
        c.execute(text("""INSERT INTO route (id, attachment_id, owner_type, owner_id, status, name)
                          VALUES (:r, :a, 'occurrence', :o, 'ok', 'Runde')"""), {"r": rid, "a": aid, "o": occ})
    assert cmd(client, MIA, "route.update", {"route_id": str(rid), "name": "Werbung"}).status_code == 403
    assert route_events(owner, occ, "RouteChanged") == 0


def test_bytes_after_the_picture_are_no_scans():
    """Handys hängen kurze Videos an; die Bytes eines Durchgangs kommen darin zufällig vor."""
    b = io.BytesIO()
    Image.new("RGB", (40, 30), "red").save(b, "JPEG")
    assert not files.endless_scans(b.getvalue() + b"\xff\xda\x00\x02" * 500)
    assert files.endless_scans(b"\xff\xd8" + b"\xff\xfe\x00\x02" * 6000)


def test_gpx_is_read_without_a_tree():
    """Namen, Höhe und Zeit zählen nur als direkte Kinder, Punkte in jeder Tiefe unter Abschnitt oder Route."""
    g = gpx.parse(b"""<gpx xmlns="urn:x"><wpt lat="1" lon="1"><name>Punkt</name></wpt>
        <metadata><name> </name></metadata>
        <trk><name>Runde &amp; <b>x</b>y</name><trkpt lat="9" lon="9"/><trkseg>
        <trkpt lat="49" lon="8"><ele>100</ele><extensions><ele>7</ele></extensions></trkpt>
        <trkpt lat="999" lon="8"/><g><trkpt lat="49.1" lon="8"><ele>nan</ele><time>t</time></trkpt></g></trkseg></trk>
        <rte><name>zweiter</name><rtept lat="1" lon="2"/><extensions><rtept lat="3" lon="4"/></extensions>
        </rte></gpx>""")
    assert g.name == "Runde &" and g.had_timestamps
    assert [[(p.lat, p.lon, p.ele) for p in s] for s in g.segments] == [
        [(49, 8, 100), (49.1, 8, None)], [(1, 2, None), (3, 4, None)]]


def test_gpx_with_dtd_or_entities_is_rejected():
    laughs = (b'<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;">]>'
              b"<gpx><trk><name>&b;</name></trk></gpx>")
    xxe = (b'<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]>'
           b"<gpx><trk><name>&x;</name></trk></gpx>")
    for data in (laughs, xxe):
        assert expect(files.process, 422, data, "boese.gpx", "attachment").code == "invalid_file"


XHTML = (b'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><gpx/>'
         b"<script>alert(document.domain)</script></body></html>")
GPX_SCRIPT = (b'<gpx xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>Leer</name></metadata>'
              b'<x:script xmlns:x="http://www.w3.org/1999/xhtml">alert(document.domain)</x:script></gpx>')


def test_gpx_without_route_is_rewritten_other_content_rejected():
    """Review: „unlesbare“ GPX wurden roh gespeichert und inline ausgeliefert (XSS über XHTML). Wohlgeformtes GPX ohne
    Strecke wird neu geschrieben (AK6: bleibt Anhang mit `failed`), alles andere unter `.gpx` ist kein GPX (415)."""
    for data in (GPX_SCRIPT, b"<gpx><trk><trkseg><trkpt lat='x' lon='8'/></trkseg></trk></gpx>",
                 b"<gpx version='1.1'><trk><name>leer</name></trk></gpx>"):
        info = files.process(data, "kaputt.gpx", "attachment")
        assert info["kind"] == "gpx" and info["route"]["status"] == "failed", data
        stored = info["variants"]["full"][0]
        assert b"script" not in stored and stored.startswith(b"<?xml") and b"<trkpt" not in stored, stored
    assert b"<name>Leer</name>" in files.process(GPX_SCRIPT, "a.gpx", "attachment")["variants"]["full"][0]
    for data, name in ((XHTML, "x.gpx"), (XHTML, "x.xml"), (b"kein xml, aber .gpx", "kaputt.gpx"), (PDF, "tarnung.gpx"),
                       (b"<kml><Document/></kml>", "karte.gpx")):
        assert expect(files.process, 415, data, name, "attachment").code == "unsupported_type", name


def test_gpx_segments_and_trim():
    seg_a = [gpx.Point(49.0 + i * 0.0001, 8.4, 100.0) for i in range(30)]  # ≈ 322 m
    seg_b = [gpx.Point(50.0 + i * 0.0001, 8.4, 100.0) for i in range(30)]  # 110 km weiter, Lücke zählt nicht
    r = gpx.evaluate([seg_a, seg_b])
    assert 600 < r["distance_m"] < 700
    line = gpx.parse(track(300)).segments  # ≈ 3,3 km
    total = gpx.evaluate(line)["distance_m"]
    cut = gpx.evaluate(gpx.trim(line))["distance_m"]
    assert total - 640 < cut < total - 590
    with pytest.raises(gpx.GpxInvalid):
        gpx.trim(gpx.parse(track(40)).segments)  # 430 m: kürzer als zweimal 300 m


@pytest.fixture
def renderer(tmp_path, monkeypatch):
    """pdfrender als Faden auf eigenem Austauschverzeichnis (Ablauf des Compose-Dienstes, ohne Abschottung)."""
    stop = threading.Event()
    t = threading.Thread(target=pdfrender.serve, args=(tmp_path, stop.is_set, 0.05), daemon=True)
    t.start()
    monkeypatch.setattr(files, "PDF_DIR", tmp_path)
    deadline = time.time() + 5
    while not files.pdfrender_ready() and time.time() < deadline:
        time.sleep(0.05)
    yield tmp_path
    stop.set()
    t.join(5)


def exchange_empty(root) -> bool:
    return not [p for sub in ("in", "out") for p in (root / sub).iterdir()]


def test_pdf_preview_via_pdfrender(renderer):
    info = files.process(real_pdf(), "Plan.pdf", "attachment")
    assert (info["kind"], info["mime"], info["preview_status"]) == ("file", "application/pdf", "pending")
    assert files.process(b"PK\x03\x04" + bytes(64), "a.zip", "attachment").get("preview_status") is None
    im = Image.open(io.BytesIO(files.pdf_preview(uuid7(), real_pdf())))
    assert im.format == "WEBP" and im.size == (384, 512)  # Hochformat, längere Seite 512
    assert im.getpixel((10, 10))[2] > 120 and im.getpixel((10, 500))[0] > 240  # oben blau, unten weiß: erste Seite
    # kaputt: Fehler von pdfrender, kein Warten auf die Frist
    start = time.time()
    with pytest.raises(pdfrender.RenderError):
        files.pdf_preview(uuid7(), b"%PDF-1.4\n" + b"kein pdf " * 200)
    assert time.time() - start < 10
    # riesige Seite (600 × 800 Pixel bei 1 dpi = 15 × 20 m): -scale-to begrenzt das Rendern, also schnell und klein
    out = io.BytesIO()
    Image.new("RGB", (600, 800), "#ffffff").save(out, "PDF", resolution=1)
    assert max(Image.open(io.BytesIO(files.pdf_preview(uuid7(), out.getvalue()))).size) == 512
    assert time.time() - start < 15
    assert exchange_empty(renderer)  # beide Seiten räumen auf


def test_pdfrender_limits(tmp_path):
    """Zeit- und Speicherlimit über prlimit bzw. Zeitlimit: scheitert sauber mit RenderError (dann `failed`)."""
    src = tmp_path / "in.pdf"
    src.write_bytes(real_pdf())
    with pytest.raises(pdfrender.RenderError, match="Zeitlimit"):
        pdfrender.render(src, tmp_path / "a", timeout=0.001)
    with pytest.raises(pdfrender.RenderError):  # pdftoppm startet mit 4 MB Adressraum nicht
        pdfrender.render(src, tmp_path / "b", memory=4 * 1024 * 1024)
    pdfrender.render(src, tmp_path / "c")
    assert (tmp_path / "c.png").is_file()
    # Zeitlimit über das Austauschverzeichnis: Ergebnis .err, Eingabe weg; Namen, die keine UUID sind, werden verworfen
    pdfrender.setup(tmp_path)
    fid = str(uuid7())
    (tmp_path / "in" / f"{fid}.pdf").write_bytes(real_pdf())
    (tmp_path / "in" / "boese.pdf").write_bytes(real_pdf())
    assert pdfrender.once(tmp_path, timeout=0.001) == 1
    assert (tmp_path / "out" / f"{fid}.err").read_text() == "Zeitlimit"
    assert not list((tmp_path / "in").iterdir()) and (tmp_path / "ready").exists()
    # Reste eines abgebrochenen Laufs verschwinden beim Start
    (tmp_path / "in" / f"{fid}.part").write_bytes(b"x")
    (tmp_path / "out" / f".{fid}.png").write_bytes(b"x")
    pdfrender.setup(tmp_path)
    assert not list((tmp_path / "in").iterdir()) and [p.name for p in (tmp_path / "out").iterdir()] == [f"{fid}.err"]


def test_pdf_preview_without_pdfrender(tmp_path, monkeypatch, caplog):
    """Dienst fehlt: keine Vorschau, nichts wird beansprucht, ein Hinweis im Log statt einer Fehlerflut; antwortet
    pdfrender nicht in der Frist, ist das vorübergehend (`PreviewRetry`)."""
    monkeypatch.setattr(files, "PDF_DIR", tmp_path)
    monkeypatch.setattr(files, "enabled", lambda: True)
    monkeypatch.setattr(files, "Client", lambda *a, **k: pytest.fail("ohne pdfrender kein Zugriff auf S3"))
    monkeypatch.setitem(files._pdf_hint, "off", False)
    with caplog.at_level(logging.INFO, logger="clubforge.files"):
        assert files.make_previews() == 0 and files.make_previews() == 0
    assert len([r for r in caplog.records if "pdfrender läuft nicht" in r.getMessage()]) == 1
    pdfrender.setup(tmp_path)
    (tmp_path / "ready").touch()  # Lebenszeichen da, aber niemand rendert
    with pytest.raises(files.PreviewRetry):
        files.pdf_preview(uuid7(), real_pdf(), wait=0.3)
    assert exchange_empty(tmp_path)


def test_stuck_previews_are_released(owner, tmp_path, monkeypatch):
    """`rendering` länger als 10 Minuten (Worker beendet): wieder `pending`, nach drei Versuchen `failed`. Die Dateien
    hängen an nichts, damit der Worker des Stacks sie nicht selbst rendert."""
    monkeypatch.setattr(files, "PDF_DIR", tmp_path)  # ohne pdfrender: nur das Freigeben
    monkeypatch.setattr(files, "enabled", lambda: True)
    rows = {}
    for key, attempts, age in (("retry", 1, "11 minutes"), ("give_up", 3, "11 minutes"), ("busy", 1, "1 minute")):
        rows[key] = fake_file(owner, MIA)
        with owner.begin() as c:
            c.execute(text("""UPDATE file SET preview_status = 'rendering', preview_attempts = :a,
                                preview_started_at = now() - CAST(:age AS interval) WHERE id = :f"""),
                      {"a": attempts, "age": age, "f": rows[key]})
    files.make_previews()
    got = {k: one(owner, "SELECT preview_status FROM file WHERE id = :f", f=f).preview_status for k, f in rows.items()}
    assert got == {"retry": "pending", "give_up": "failed", "busy": "rendering"}


def test_slow_preview_does_not_block_main_loop(monkeypatch):
    """Die Vorschau läuft in einem eigenen Faden: hängt sie, läuft die Hauptschleife (Verteiler, Push, Mail) weiter."""
    gate, started = threading.Event(), threading.Event()

    def slow():
        started.set()
        gate.wait(10)
        return 0

    for name in ("publish_due", "dispatch_once", "deliver_once"):
        monkeypatch.setattr(worker, name, lambda: 0)
    monkeypatch.setattr(worker, "make_previews", slow)
    monkeypatch.setattr(worker, "cleanup_previews", lambda: None)
    stop = threading.Event()
    try:
        worker.start_threads(stop.is_set)
        assert started.wait(5), "Vorschau-Faden läuft nicht"
        t0 = time.time()
        worker.tick({"window": time.time(), "reminders": time.time()})
        assert time.time() - t0 < 1
    finally:
        stop.set()
        gate.set()


# ---------------------------------------------------------------- Ohne S3 (App im Prozess)


def test_without_s3_no_attachments(monkeypatch):
    off = dataclasses.replace(settings, s3=S3(endpoint="", bucket="", access_key="", secret_key=""))
    assert manifest.build_manifest(off, OIDC)["attachments"] is False
    assert manifest.build_manifest(dataclasses.replace(settings, s3=S3(
        endpoint="http://s3:9000", bucket="b", access_key="a", secret_key="s")), OIDC)["attachments"] is True
    monkeypatch.setattr(files, "settings", off)
    from clubforge.main import app

    api = TestClient(app)  # ohne Kontextmanager: kein Lifespan (Bucket, Schlüssel)
    h = {"Authorization": f"Bearer {token_for(MIA)}"}
    r = api.post("/api/v1/files?name=a.pdf", content=PDF, headers=h)
    assert r.status_code == 503 and r.json()["code"] == "attachments_off"
    assert r.json()["detail"] == "Anhänge sind auf diesem Server nicht eingerichtet"
    assert api.get(f"/api/v1/files/{uuid7()}/url", headers=h).status_code == 503
    assert files.purge_files() == 0
    assert files.make_previews() == 0


# ---------------------------------------------------------------- Rechte und Grenzen (ohne S3)


@pytest.fixture(autouse=True)
def _module_available(request):
    """Ohne S3 ist das Modul „Anhänge“ aus (club_config.unavailable): Commands antworten dann `module_disabled`
    (test_admin_config). Die Tests mit Commands brauchen deshalb einen Stack mit S3 wie in der CI."""
    if "client" in request.fixturenames and "attachments" in club_config.unavailable():
        pytest.skip("Anhänge ohne S3 nicht verfügbar")


def test_attach_rights_and_idempotence(client, owner, rudel):
    conv = channel_of(owner, rudel)
    mine, toms = message(client, MIA, conv), message(client, TOM, conv)
    f = fake_file(owner, MIA)
    assert code(add(client, TOM, f, "message", toms)) == "not_found"  # fremder Upload: per RLS unsichtbar
    assert add(client, MIA, f, "message", toms).status_code == 403  # fremde Nachricht
    assert add(client, MIA, f, "message", uuid7()).status_code == 404
    aid = uuid7()
    assert ok(add(client, MIA, f, "message", mine, aid)) == {"id": str(aid)}
    assert ok(add(client, MIA, f, "message", mine, aid))["duplicate"] is True  # Offline-Warteschlange wiederholt
    assert add(client, MIA, f, "message", mine).status_code == 409  # dieselbe Datei ein zweites Mal
    a = attachment(owner, aid)
    assert (a.kind, a.mime, a.size, a.created_by, a.conversation_id) == ("file", "application/pdf", 1234, MIA, conv)
    # Profilbilder nur am Mitglied, andere Dateien nicht am Mitglied
    assert code(add(client, MIA, fake_file(owner, MIA, "image", "avatar"), "message", mine)) == "invalid_command"
    assert code(add(client, MIA, fake_file(owner, MIA), "member", MIA)) == "invalid_command"


def test_attach_limits(client, owner, rudel):
    conv = channel_of(owner, rudel)
    mid = message(client, MIA, conv)
    for _ in range(files.LIMITS["message"]):
        ok(add(client, MIA, fake_file(owner, MIA), "message", mid))
    assert code(add(client, MIA, fake_file(owner, MIA), "message", mid)) == "too_many_attachments"
    # Neuigkeit: höchstens 10 Bilder, aber 20 Anhänge
    nid, r = create_news(TOM, client, publish="now")
    ok(r)
    NEWS.append(nid)
    for _ in range(files.MAX_NEWS_IMAGES):
        ok(add(client, TOM, fake_file(owner, TOM, "image"), "news_post", nid))
    assert code(add(client, TOM, fake_file(owner, TOM, "image"), "news_post", nid)) == "too_many_images"
    ok(add(client, TOM, fake_file(owner, TOM), "news_post", nid))
    assert add(client, MIA, fake_file(owner, MIA), "news_post", nid).status_code == 403
    # Termin: höchstens 5 Strecken
    _, occ = make_event(owner, rudel, DAY + timedelta(days=3), "Pytest-Strecken")
    for _ in range(files.MAX_ROUTES):
        ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(50)), "occurrence", occ))
    assert code(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(50)), "occurrence", occ)) == \
        "too_many_routes"


def test_visibility_follows_owner(client, owner, api_engine, rudel):
    conv = channel_of(owner, rudel)
    in_channel = uuid7()
    ok(add(client, MIA, fake_file(owner, MIA), "message", message(client, MIA, conv), in_channel))
    dm, r = new_dm(client, MIA, [OLE, TOM], subject="Pytest-Anhang")
    ok(r)
    in_dm, dm_msg = uuid7(), message(client, MIA, dm)
    ok(add(client, MIA, fake_file(owner, MIA), "message", dm_msg, in_dm))
    _, occ = make_event(owner, rudel, DAY + timedelta(days=2), "Pytest-Sichtbar")
    at_occ = uuid7()
    ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(50)), "occurrence", occ, at_occ))
    route_id = stable("route", at_occ)
    ids = [in_channel, in_dm, at_occ]
    assert visible_to(api_engine, OLE, "attachment", ids) == {in_channel, in_dm, at_occ}
    assert visible_to(api_engine, ADA, "attachment", ids) == {in_channel, at_occ}  # Ada ist nicht in der Gruppe
    assert visible_to(api_engine, EVA, "attachment", ids) == set()
    assert visible_to(api_engine, OLE, "route", [route_id]) == {route_id}
    assert visible_to(api_engine, EVA, "route", [route_id]) == set()
    # Bucket-Spalten wie beim Besitzer (Streams lesen nur die eigenen Spalten)
    aud = "aud_club, aud_rudel, aud_members, aud_always, in_window"
    for aid, table, oid, cols in ((in_dm, "message", dm_msg, f"conversation_id, rudel_id, participant_ids, {aud}"),
                                  (at_occ, "occurrence", occ, aud)):
        a = one(owner, f"SELECT {cols} FROM attachment WHERE id = :a", a=aid)
        assert tuple(a) == tuple(one(owner, f"SELECT {cols} FROM {table} WHERE id = :o", o=oid)), table
        assert tuple(a) == tuple(one(owner, f"SELECT {cols} FROM route WHERE attachment_id = :a", a=aid) or a)
    # Dateien sieht nur, wer sie hochgeladen hat
    assert visible_to(api_engine, MIA, "file", FILES[-3:]) == set(FILES[-3:-1])


def test_bucket_columns_follow_changes(client, owner, rudel):
    _, occ = make_event(owner, rudel, DAY + timedelta(days=4), "Pytest-Fenster")
    aid = uuid7()
    ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(50)), "occurrence", occ, aid))
    assert add(client, MIA, fake_file(owner, MIA), "occurrence", occ).status_code == 403  # nicht verantwortlich
    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET in_window = false WHERE id = :o"), {"o": occ})
        # getrennt: eine Änderung an in_window berechnet die Zielgruppe des Termins neu (occurrence_audience)
        c.execute(text("UPDATE occurrence SET aud_members = aud_members || CAST(:m AS jsonb) WHERE id = :o"),
                  {"m": json.dumps([str(EVA)]), "o": occ})
    a = attachment(owner, aid)
    r = one(owner, "SELECT aud_members, in_window, in_window_committed FROM route WHERE attachment_id = :a", a=aid)
    assert str(EVA) in a.aud_members and str(EVA) in r.aud_members
    # Termine bleiben im Stream der Zusagen auch außerhalb des Fensters, Nachrichten nicht
    assert (a.in_window, a.in_window_committed, r.in_window, r.in_window_committed) == (False, True, False, True)
    conv = channel_of(owner, rudel)
    mid, maid = message(client, MIA, conv), uuid7()
    ok(add(client, MIA, fake_file(owner, MIA), "message", mid, maid))
    with owner.begin() as c:
        c.execute(text("UPDATE message SET in_window = false WHERE id = :m"), {"m": mid})
    m = attachment(owner, maid)
    assert (m.in_window, m.in_window_committed) == (False, False)


def test_message_with_attachments_only(client, owner, rudel):
    conv = channel_of(owner, rudel)
    # leer ohne Anhang: abgelehnt; leer mit Anhängen: eine Nachricht, Anhänge in derselben Transaktion
    assert code(send(client, MIA, conv, "  ")[1]) == "invalid_command"
    mid, a1, a2 = uuid7(), uuid7(), uuid7()
    f1, f2 = fake_file(owner, MIA, "image"), fake_file(owner, MIA, "image")
    payload = {"id": str(mid), "conversation_id": str(conv), "body": "",
               "attachments": [{"id": str(a1), "file_id": str(f1)}, {"id": str(a2), "file_id": str(f2)}]}
    ok(cmd(client, MIA, "message.send", payload))
    assert ok(cmd(client, MIA, "message.send", payload))["duplicate"] is True
    rows = [attachment(owner, a) for a in (a1, a2)]
    assert [(r.owner_type, r.owner_id, r.sort, r.rudel_id) for r in rows] == \
        [("message", mid, 0, rudel), ("message", mid, 1, rudel)]
    # fehlende Datei (abgelaufen, gelöscht oder fremd): übersprungen mit Hinweis, der Text bleibt erhalten
    gone, missing = uuid7(), uuid7()
    res = ok(cmd(client, TOM, "message.send", {
        "id": str(gone), "conversation_id": str(conv), "body": "Text bleibt",
        "attachments": [{"id": str(missing), "file_id": str(fake_file(owner, MIA))}]}))
    assert res["skipped_attachments"] == [str(missing)]
    assert one(owner, "SELECT body FROM message WHERE id = :m", m=gone).body == "Text bleibt"
    assert attachment(owner, missing) is None
    # ohne Text und ohne einen einzigen Anhang: leer, abgelehnt
    bad = uuid7()
    r = cmd(client, TOM, "message.send", {"id": str(bad), "conversation_id": str(conv), "body": "",
                                          "attachments": [{"id": str(uuid7()), "file_id": str(uuid7())}]})
    assert code(r) == "invalid_command" and one(owner, "SELECT 1 AS x FROM message WHERE id = :m", m=bad) is None
    # Vorschau in Push, Glocke und Chat-Liste
    with owner.connect() as c:
        assert _message_snippet(c, mid, "") == "📷 2 Fotos"
        assert _message_snippet(c, mid, "Hallo") == "Hallo"
    assert attachment_preview(["image"]) == "📷 Foto" and attachment_preview(["gpx"]) == "📎 Datei"
    assert attachment_preview(["image", "file", "gpx"]) == "📎 3 Anhänge" and attachment_preview([]) is None
    # Bearbeiten: leer nur mit Anhängen
    ok(cmd(client, MIA, "message.edit", {"id": str(mid), "body": "jetzt mit Text"}))
    ok(cmd(client, MIA, "message.edit", {"id": str(mid), "body": ""}))
    plain = message(client, MIA, conv, "ohne Anhang")
    assert code(cmd(client, MIA, "message.edit", {"id": str(plain), "body": " "})) == "invalid_command"


# ---------------------------------------------------------------- Löschen (ohne S3)


def test_remove_and_owner_deletion(client, owner, rudel):
    conv = channel_of(owner, rudel)
    # Entfernen: wer hochgeladen hat oder moderiert (Tom ist Admin des Rudels), sonst niemand
    f1, a1 = fake_file(owner, MIA), uuid7()
    ok(add(client, MIA, f1, "message", message(client, MIA, conv), a1))
    assert cmd(client, OLE, "attachment.remove", {"attachment_id": str(a1)}).status_code == 403
    ok(cmd(client, TOM, "attachment.remove", {"attachment_id": str(a1)}))
    assert attachment(owner, a1) is None and purge_after(owner, f1) <= datetime.now(UTC)
    assert ok(cmd(client, TOM, "attachment.remove", {"attachment_id": str(a1)}))["duplicate"] is True
    # Nachricht weich gelöscht: Anhang sofort weg, Datei erst nach 30 Tagen (F-CHAT-03 AK6)
    f2, a2, mid = fake_file(owner, MIA), uuid7(), message(client, MIA, conv)
    ok(add(client, MIA, f2, "message", mid, a2))
    ok(cmd(client, MIA, "message.delete", {"id": str(mid)}))
    assert attachment(owner, a2) is None
    assert purge_after(owner, f2) > datetime.now(UTC) + timedelta(days=29)
    assert add(client, MIA, fake_file(owner, MIA), "message", mid).status_code == 404
    # Termin gelöscht: Anhang und Strecke weg, Datei sofort zum Löschen vorgemerkt
    eid, occ = make_event(owner, rudel, DAY + timedelta(days=5), "Pytest-Loeschen")
    f3, a3, f4, a4 = fake_file(owner, TOM, "gpx", route=evaluated(50)), uuid7(), fake_file(owner, TOM), uuid7()
    ok(add(client, TOM, f3, "occurrence", occ, a3))
    ok(add(client, TOM, f4, "event", eid, a4))
    with owner.begin() as c:
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": eid})
    assert attachment(owner, a3) is None and attachment(owner, a4) is None
    assert one(owner, "SELECT 1 AS x FROM route WHERE attachment_id = :a", a=a3) is None
    assert purge_after(owner, f3) <= datetime.now(UTC) and purge_after(owner, f4) <= datetime.now(UTC)
    # Abgelaufene Nachricht (F-CHAT-09): der Löschjob nimmt die Anhänge mit
    f5, a5, mid5 = fake_file(owner, MIA), uuid7(), message(client, MIA, conv)
    ok(add(client, MIA, f5, "message", mid5, a5))
    with owner.begin() as c:
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": mid5})
    expire_messages()
    assert attachment(owner, a5) is None and purge_after(owner, f5) <= datetime.now(UTC)


def test_avatar_replaces_previous(client, owner):
    f1, f2 = fake_file(owner, PIA, "image", "avatar"), fake_file(owner, PIA, "image", "avatar")
    a1, a2 = uuid7(), uuid7()
    assert add(client, MIA, fake_file(owner, MIA, "image", "avatar"), "member", PIA).status_code == 403
    ok(add(client, PIA, f1, "member", PIA, a1))
    ok(add(client, PIA, f2, "member", PIA, a2))
    assert attachment(owner, a1) is None and purge_after(owner, f1) is not None
    a = attachment(owner, a2)
    assert (a.kind, a.has_preview, a.aud_club) == ("image", True, True)
    ok(cmd(client, PIA, "attachment.remove", {"attachment_id": str(a2)}))



# ---------------------------------------------------------------- Gruppenbild (F-RUD-05 AK4, ohne S3)


@pytest.fixture
def group(client):
    """Eigene Gruppe je Test: Ada legt sie an, Tom wird Admin, Mia Mitglied; Eva ist nicht dabei."""
    def make(visibility: str = "open") -> UUID:
        rid = uuid7()
        RUDEL.append(rid)
        ok(cmd(client, ADA, "rudel.create", {"id": str(rid), "name": f"Pytest Bild {str(rid)[-6:]}",
                                             "visibility": visibility}))
        for m in (TOM, MIA):
            ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(m)}))
        ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
        return rid
    return make


def group_image(client, owner, rid: UUID, who: UUID = TOM) -> tuple[UUID, UUID]:
    fid, aid = fake_file(owner, who, "image", "avatar"), uuid7()
    ok(add(client, who, fid, "rudel", rid, aid))
    return fid, aid


def remove(client, who: UUID, aid: UUID):
    return cmd(client, who, "attachment.remove", {"attachment_id": str(aid)})


def file_url(client, who: UUID, fid: UUID, variant: str = "128"):
    return client.get(f"/api/v1/files/{fid}/url", params={"variant": variant},
                      headers={"Authorization": f"Bearer {token_for(who)}"})


def test_group_image_rights_replace_and_remove(client, owner, api_engine, group):
    """Ändern dürfen es Gruppen-Admins und Vereins-Admins, sonst niemand; ein neues Bild ersetzt das alte."""
    rid = group()
    assert add(client, MIA, fake_file(owner, MIA, "image", "avatar"), "rudel", rid).status_code == 403
    assert add(client, EVA, fake_file(owner, EVA, "image", "avatar"), "rudel", rid).status_code == 403
    assert add(client, TOM, fake_file(owner, TOM, "image", "avatar"), "rudel", uuid7()).status_code == 404
    # nur quadratisch verarbeitete Bilder, keine Dateien
    assert code(add(client, TOM, fake_file(owner, TOM, "image"), "rudel", rid)) == "invalid_command"
    assert code(add(client, TOM, fake_file(owner, TOM), "rudel", rid)) == "invalid_command"
    f1, a1 = group_image(client, owner, rid)
    a = attachment(owner, a1)
    assert (a.kind, a.has_preview, a.aud_club, a.aud_rudel, a.review_state) == ("image", True, True, [], "ok")
    assert visible_to(api_engine, EVA, "attachment", [a1]) == {a1}
    f2, a2 = group_image(client, owner, rid, ADA)
    assert attachment(owner, a1) is None and purge_after(owner, f1) <= datetime.now(UTC)
    assert one(owner, "SELECT count(*) AS n FROM attachment WHERE owner_type = 'rudel' AND owner_id = :r",
               r=rid).n == 1
    assert remove(client, MIA, a2).status_code == 403
    ok(remove(client, TOM, a2))  # fremd hochgeladen, aber Admin der Gruppe
    assert attachment(owner, a2) is None and purge_after(owner, f2) <= datetime.now(UTC)


def test_group_image_needs_the_right_of_today(client, owner, group):
    """Wer die Gruppe nicht mehr verwaltet, entfernt und ersetzt auch das selbst hochgeladene Bild nicht."""
    rid = group()
    _, aid = group_image(client, owner, rid)
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "member"}))
    assert remove(client, TOM, aid).status_code == 403
    assert add(client, TOM, fake_file(owner, TOM, "image", "avatar"), "rudel", rid).status_code == 403
    assert attachment(owner, aid) is not None


def test_private_group_image_only_for_members(client, owner, api_engine, group):
    """Privat: nur an Mitglieder, auch die Datei; wird die Gruppe offen oder wieder privat, zieht das Bild nach."""
    rid = group("private")
    fid, aid = group_image(client, owner, rid)

    def scope():
        a = attachment(owner, aid)
        return a.aud_club, a.aud_rudel

    assert scope() == (False, [str(rid)])
    assert visible_to(api_engine, MIA, "attachment", [aid]) == {aid}
    assert visible_to(api_engine, EVA, "attachment", [aid]) == set()
    # private Gruppe: für Fremde nicht einmal bekannt, auch für Vereins-Admins (Pia ist nicht dabei)
    assert add(client, EVA, fake_file(owner, EVA, "image", "avatar"), "rudel", rid).status_code == 404
    assert ok(remove(client, EVA, aid))["duplicate"] is True and attachment(owner, aid) is not None
    assert file_url(client, EVA, fid).status_code == (404 if settings.s3.enabled else 503)
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "request"}))
    assert scope() == (True, []) and visible_to(api_engine, EVA, "attachment", [aid]) == {aid}
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "private"}))
    assert scope() == (False, [str(rid)]) and visible_to(api_engine, EVA, "attachment", [aid]) == set()


def test_group_image_goes_with_archive_and_deletion(client, owner, group):
    rid = group()
    fid, aid = group_image(client, owner, rid)
    ok(cmd(client, ADA, "rudel.archive", {"rudel_id": str(rid)}))
    assert attachment(owner, aid) is None and purge_after(owner, fid) <= datetime.now(UTC)
    assert code(add(client, ADA, fake_file(owner, ADA, "image", "avatar"), "rudel", rid)) == "rudel_archived"
    # Löschen (nur Datenbank, z. B. beim Aufräumen); eine Gruppe ohne abhängige Zeilen genügt
    bare, fid, aid = uuid7(), fake_file(owner, TOM, "image", "avatar"), uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, slug, name) VALUES (:r, :s, 'Pytest Leer')"),
                  {"r": bare, "s": f"pytest-{bare.hex[-8:]}"})
        c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name, created_by)
                          VALUES (:a, :f, 'rudel', :r, 'image', 'image/webp', 1, 'x.webp', :m)"""),
                  {"a": aid, "f": fid, "r": bare, "m": TOM})
        c.execute(text("DELETE FROM rudel WHERE id = :r"), {"r": bare})
    assert attachment(owner, aid) is None and purge_after(owner, fid) <= datetime.now(UTC)


def test_discard_unused_group_image(client, owner):
    """Zugeschnitten, dann abgebrochen: Der Upload lässt sich sofort verwerfen."""
    fid = fake_file(owner, TOM, "image", "avatar")
    r = client.delete(f"/api/v1/files/uploads/{fid}", headers={"Authorization": f"Bearer {token_for(TOM)}"})
    assert r.json() == {"discarded": True} and purge_after(owner, fid) is not None


# ---------------------------------------------------------------- Melden (ohne S3)


@pytest.fixture(scope="module")
def reporter(owner, rudel):
    """Eigene meldende Person für dieses Modul, Mitglied im Rudel der Tests: Das Tageslimit (10 Meldungen) gilt je
    Person, und Mia meldet schon in den E2E-Läufen (24, 25). Am Ende geht sie samt ihren Meldungen wieder. Auch in
    „Schwimmen“, damit sie die Neuigkeiten der Tests sieht."""
    mid, suffix = uuid7(), str(uuid7())[-8:]
    email = f"pytest-anhang-melden-{suffix}@example.org"
    with owner.begin() as c:
        version = c.execute(text("SELECT version FROM club_rules")).scalar_one()
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email)
                          VALUES (:id, :dn, 'Melde', 'Anhangtest', :e)"""),
                  {"id": mid, "dn": f"Melde Anhangtest {suffix}", "e": email})
        c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                          VALUES (:id, :m, :e, 'manual', 1)"""), {"id": uuid7(), "m": mid, "e": email})
        c.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :m, :v)"),
                  {"id": stable("rules_acceptance", mid, version), "m": mid, "v": version})
        for r in {rudel, SCHWIMMEN}:
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                      {"id": uuid7(), "r": r, "m": mid})
    yield mid
    with owner.begin() as c:
        for sql in ("DELETE FROM notification WHERE member_id = :m",
                    "DELETE FROM notification_delivery WHERE member_id = :m",
                    "DELETE FROM audit_log WHERE target_id IN (SELECT id FROM report WHERE reporter_id = :m)",
                    "DELETE FROM report WHERE reporter_id = :m",
                    "DELETE FROM rudel_membership WHERE member_id = :m",
                    "DELETE FROM rules_acceptance WHERE member_id = :m",
                    "DELETE FROM sync_member_rudel_field WHERE member_id = :m",
                    "DELETE FROM sync_member_public WHERE id = :m",
                    "DELETE FROM session WHERE member_id = :m",
                    "DELETE FROM member_email WHERE member_id = :m",
                    "DELETE FROM command_log WHERE member_id = :m",
                    "DELETE FROM domain_event WHERE actor_id = :m",
                    "DELETE FROM member WHERE id = :m"):
            c.execute(text(sql), {"m": mid})


def report(client, who: UUID, target: UUID, target_type: str = "attachment"):
    REPORTED.append(target)
    return cmd(client, who, "report.create", {"target_type": target_type, "target_id": str(target),
                                              "reason": "personal_data"})


def test_attachment_report_and_removal(client, owner, rudel, reporter):
    """F-CHAT-08: Ein Anhang im Kanal geht an die Rudel-Admins; „Entfernen“ löscht nur den Anhang (Datei sofort
    vorgemerkt), die Nachricht bleibt. Profilbilder prüfen die Vereins-Admins."""
    mid = message(client, OLE, channel_of(owner, rudel), "Foto vom Training")
    fid, aid = fake_file(owner, OLE, "image"), uuid7()
    ok(add(client, OLE, fid, "message", mid, aid))
    assert code(report(client, OLE, aid)) == "invalid_command"  # eigener Anhang
    ok(report(client, reporter, aid))
    rid = report_id("attachment", aid, reporter)
    rep = one(owner, "SELECT scope, rudel_id, target_author_id, conversation_id, snapshot FROM report WHERE id = :r",
              r=rid)
    name = attachment(owner, aid).name
    assert (rep.scope, rep.rudel_id, rep.target_author_id, rep.snapshot["name"]) == ("rudel", rudel, OLE, name)
    assert rep.conversation_id == channel_of(owner, rudel)
    h = {"Authorization": f"Bearer {token_for(TOM)}"}
    view = client.get(f"/api/v1/reports/{rid}", headers=h).json()
    assert (view["current"]["name"], view["current"]["kind"]) == (name, "image")
    assert (view["current"]["url"] is not None) == settings.s3.enabled
    assert client.get(f"/api/v1/reports/{rid}", headers={"Authorization": f"Bearer {token_for(reporter)}"}
                      ).status_code == 404
    res = ok(cmd(client, TOM, "report.decide", {"report_id": str(rid), "remove": {"reason": "Foto ohne Einwilligung"}}))
    assert res["removed"] is True
    assert attachment(owner, aid) is None and purge_after(owner, fid) <= datetime.now(UTC)
    assert one(owner, "SELECT deleted_at FROM message WHERE id = :m", m=mid).deleted_at is None
    assert client.get(f"/api/v1/reports/{rid}", headers=h).json()["current"] is None
    wait_dispatched(owner, aid)
    with owner.connect() as c:
        bodies = c.execute(text("""SELECT body FROM notification WHERE member_id = :m AND type = 'moderation_action'
                                     AND created_at > now() - interval '5 minutes'"""), {"m": OLE}).scalars().all()
    assert any(b.startswith("Dein Anhang wurde entfernt") for b in bodies)
    # Profilbild: vereinsweit
    av = uuid7()
    ok(add(client, OLE, fake_file(owner, OLE, "image", purpose="avatar"), "member", OLE, av))
    ok(report(client, reporter, av))
    assert one(owner, "SELECT scope FROM report WHERE id = :r", r=report_id("attachment", av, reporter)).scope == \
        "club"
    # nur die eigenen: ein E2E-Lauf kurz davor hinterlässt ähnliche, ohne sie gäbe es beim Abspielen eine Dublette
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification WHERE member_id = :m AND type = 'moderation_action' "
                       "AND body LIKE 'Dein Anhang wurde entfernt%' AND created_at > now() - interval '5 minutes'"),
                  {"m": OLE})


def test_group_image_report_and_removal(client, owner, api_engine, group, reporter):
    """Gemeldet ist das Bild für alle ausgeblendet. Lud es ein Admin der Gruppe hoch, prüft der Verein; bis dahin
    ersetzt oder entfernt es niemand sonst."""
    rid = group("private")
    ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(reporter)}))
    fid, aid = group_image(client, owner, rid)
    assert report(client, EVA, aid).status_code == 404  # privat: für Fremde gibt es das Bild nicht
    ok(report(client, reporter, aid))
    rep = report_id("attachment", aid, reporter)
    r = one(owner, "SELECT scope, target_author_id, snapshot FROM report WHERE id = :r", r=rep)
    assert (r.scope, r.target_author_id, r.snapshot["owner_type"]) == ("club", TOM, "rudel")
    assert attachment(owner, aid).review_state == "reported"
    assert visible_to(api_engine, MIA, "attachment", [aid]) == set()
    assert code(remove(client, ADA, aid)) == "image_in_review"
    assert code(add(client, ADA, fake_file(owner, ADA, "image", "avatar"), "rudel", rid)) == "image_in_review"
    view = client.get(f"/api/v1/reports/{rep}", headers={"Authorization": f"Bearer {token_for(ADA)}"}).json()
    assert view["current"]["kind"] == "image" and (view["current"]["url"] is not None) == settings.s3.enabled
    ok(cmd(client, ADA, "report.decide", {"report_id": str(rep), "remove": {"reason": "Foto ohne Einwilligung"}}))
    assert attachment(owner, aid) is None and purge_after(owner, fid) <= datetime.now(UTC)
    wait_dispatched(owner, aid)
    with owner.begin() as c:  # nur die eigene Mitteilung, wie oben
        c.execute(text("DELETE FROM notification WHERE member_id = :m AND type = 'moderation_action' "
                       "AND body LIKE 'Dein Anhang wurde entfernt%' AND created_at > now() - interval '5 minutes'"),
                  {"m": TOM})
    group_image(client, owner, rid, ADA)  # danach ist der Platz wieder frei


def test_group_image_of_a_former_admin_goes_to_the_group(client, owner, group, reporter):
    rid = group()
    _, aid = group_image(client, owner, rid)
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(TOM), "role": "member"}))
    ok(report(client, reporter, aid))
    r = one(owner, "SELECT scope, rudel_id FROM report WHERE id = :r", r=report_id("attachment", aid, reporter))
    assert (r.scope, r.rudel_id) == ("rudel", rid)


def test_news_removal_takes_its_attachments(client, owner, reporter):
    """Entfernt die Moderation eine Neuigkeit, gehen ihre Bilder und Dateien mit (Dateien nach 30 Tagen)."""
    nid, r = create_news(TOM, client, publish="now")
    ok(r)
    NEWS.append(nid)
    fid, aid = fake_file(owner, TOM, "image"), uuid7()
    ok(add(client, TOM, fid, "news_post", nid, aid))
    ok(report(client, reporter, nid, "news_post"))
    rid = report_id("news_post", nid, reporter)
    assert one(owner, "SELECT scope FROM report WHERE id = :r", r=rid).scope == "club"  # Tom ist Rudel-Admin
    assert ok(cmd(client, ADA, "report.decide", {"report_id": str(rid), "remove": {"reason": "Werbung"}}))["removed"]
    assert attachment(owner, aid) is None
    assert timedelta(days=29) < purge_after(owner, fid) - datetime.now(UTC) <= timedelta(days=30)
    wait_dispatched(owner, nid)
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification WHERE type = 'moderation_action' AND target_url = :u"),
                  {"u": f"/neuigkeiten/{nid}"})


# ---------------------------------------------------------------- Strecken und Benachrichtigung (ohne S3)


def route_event(owner, type_: str, aggregate_type: str, aggregate_id: UUID, route_id: UUID, now: datetime = DAY):
    ev = SimpleNamespace(id=uuid7(), type=type_, aggregate_type=aggregate_type, aggregate_id=aggregate_id,
                         actor_id=TOM, payload={"route_id": str(route_id)})
    with owner.begin() as c:
        notifications(c, ev, now)


def route_events(owner, aggregate_id: UUID, type_: str) -> int:
    return one(owner, "SELECT count(*) AS n FROM domain_event WHERE aggregate_id = :a AND type = :t",
               a=aggregate_id, t=type_).n


def test_route_added_and_changed_notify_going(client, owner, rudel):
    eid, near = make_event(owner, rudel, DAY + timedelta(hours=10), "Pytest-Strecke nah")
    _, far = make_event(owner, rudel, DAY + timedelta(days=3), "Pytest-Strecke fern")
    URLS.extend([f"/termin/{near}", f"/termin/{far}"])
    a_near, a_far = uuid7(), uuid7()
    res = ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(300)), "occurrence", near, a_near))
    ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(300)), "occurrence", far, a_far))
    r_near, r_far = stable("route", a_near), stable("route", a_far)
    assert res["route_id"] == str(r_near)
    r = one(owner, "SELECT * FROM route WHERE id = :r", r=r_near)
    assert (r.status, r.owner_type, r.owner_id, r.name) == ("ok", "occurrence", near, "Testrunde")
    assert route_events(owner, near, "RouteAdded") == 1
    # unlesbare Strecke: Anhang ja, Ereignis nein
    ok(add(client, TOM, fake_file(owner, TOM, "gpx", route={"status": "failed", "name": "kaputt"}), "occurrence", near))
    assert route_events(owner, near, "RouteAdded") == 1
    for o in (near, far):
        wait_dispatched(owner, o)  # der Worker hat RouteAdded verteilt, solange noch niemand zugesagt hatte
        commit(owner, o, MIA, "going")
        commit(owner, o, OLE, "declined")
    for o, rid in ((near, r_near), (far, r_far)):
        route_event(owner, "RouteAdded", "occurrence", o, rid)
    n, f = deliveries(owner, f"/termin/{near}"), deliveries(owner, f"/termin/{far}")
    assert set(bells(owner, f"/termin/{near}")) == {MIA} and set(bells(owner, f"/termin/{far}")) == {MIA}
    assert n[(MIA, "push")].title == "Strecke hinzugefügt" and "Testrunde" in n[(MIA, "push")].body
    assert (MIA, "push") not in f  # Push nur, wenn der Termin in weniger als 24 Stunden beginnt
    # Umbenennen: RouteChanged, nur von Berechtigten
    assert cmd(client, MIA, "route.update", {"route_id": str(r_near), "name": "Neu"}).status_code == 403
    assert ok(cmd(client, TOM, "route.update", {"route_id": str(r_near), "name": "Seerunde"}))["changed"] is True
    assert ok(cmd(client, TOM, "route.update", {"route_id": str(r_near), "name": "Seerunde"}))["changed"] is False
    assert one(owner, "SELECT name FROM route WHERE id = :r", r=r_near).name == "Seerunde"
    assert route_events(owner, near, "RouteChanged") == 1
    # Strecke am Event: je Person der nächste Termin ohne eigene Strecke (die des Termins geht vor)
    ae = uuid7()
    ok(add(client, TOM, fake_file(owner, TOM, "gpx", route=evaluated(300)), "event", eid, ae))
    wait_dispatched(owner, eid)
    with owner.begin() as c:
        for t in ("notification", "notification_delivery"):
            c.execute(text(f"DELETE FROM {t} WHERE target_url = :u"), {"u": f"/termin/{near}"})
    route_event(owner, "RouteChanged", "event", eid, stable("route", ae))
    assert bells(owner, f"/termin/{near}") == {}  # der Termin hat eine eigene Strecke
    ok(cmd(client, TOM, "attachment.remove", {"attachment_id": str(a_near)}))
    route_event(owner, "RouteChanged", "event", eid, stable("route", ae))
    assert set(bells(owner, f"/termin/{near}")) == {MIA}
    assert deliveries(owner, f"/termin/{near}")[(MIA, "push")].title == "Strecke geändert"


# ---------------------------------------------------------------- Mit S3: Upload, Download, Kürzen, Löschen


@pytest.fixture(scope="module")
def s3(client):
    if not client.get("/.well-known/clubforge.json").json().get("attachments"):
        pytest.skip("S3 ist im Stack nicht eingerichtet")
    assert settings.s3.enabled, "Tests brauchen dieselben CF_S3_* wie die API"
    return Client(timeout=10)


def wait_gone(s3, keys: list[str], timeout: float = 15) -> None:
    """Räumt der Worker des Stacks dieselbe Datei gerade weg, überspringt `purge_files` sie (SKIP LOCKED) und kehrt
    zurück, bevor die Objekte weg sind."""
    end = time.time() + timeout
    while left := [k for k in keys if s3.exists(k)]:
        assert time.time() < end, f"nach {timeout:.0f} s noch in S3: {left}"
        time.sleep(0.2)


def upload(client, who: UUID | None, data: bytes, name: str, purpose: str = "attachment", **params):
    h = {"Authorization": f"Bearer {token_for(who)}"} if who else {}
    r = client.post("/api/v1/files", params={"name": name, "purpose": purpose, **params}, content=data, headers=h)
    if r.status_code == 201:
        FILES.append(UUID(r.json()["file_id"]))
    return r


def file_url(client, who: UUID, aid: UUID, **params):
    return client.get(f"/api/v1/files/{aid}/url", params=params, headers={"Authorization": f"Bearer {token_for(who)}"})


def fetch(client, url: str) -> httpx.Response:
    """Durchgereicht über die API (CF_S3_PRESIGN=false) oder vorsigniert direkt bei S3."""
    if url.startswith(settings.public_url):
        u = urlsplit(url)
        return client.get(f"{u.path}?{u.query}")
    return httpx.get(url, timeout=10)


def test_upload_and_download_with_rights(client, owner, rudel, s3):
    r = upload(client, MIA, jpeg_with_exif(), "Ausflug.jpg")
    assert r.status_code == 201, r.text
    up = r.json()
    assert (up["kind"], up["mime"], up["name"], up["has_preview"], up["width"], up["height"]) == \
        ("image", "image/webp", "Ausflug.webp", True, 200, 400)
    fid = UUID(up["file_id"])
    assert s3.exists(files.object_key(fid, "full")) and s3.exists(files.object_key(fid, "preview"))
    aid = uuid7()
    ok(add(client, MIA, fid, "message", message(client, MIA, channel_of(owner, rudel)), aid))
    # Ole ist im Rudel: kurzlebige URL, Bild ohne EXIF
    r = file_url(client, OLE, aid, variant="preview")
    assert r.status_code == 200, r.text
    body = fetch(client, r.json()["url"])
    assert body.status_code == 200
    im = Image.open(io.BytesIO(body.content))
    assert im.format == "WEBP" and not im.getexif() and b"Testkamera" not in body.content
    assert datetime.fromisoformat(r.json()["expires_at"]) <= datetime.now(UTC) + timedelta(seconds=301)
    # Eva nicht (RLS), unbekannte Variante nicht
    assert file_url(client, EVA, aid).status_code == 404
    assert file_url(client, OLE, aid, variant="512").status_code == 422
    # Download mit Dateinamen
    dl = fetch(client, file_url(client, OLE, aid, download="true").json()["url"])
    assert "Ausflug.webp" in dl.headers.get("content-disposition", "")
    # Weiterleitung für Links
    red = client.get(f"/api/v1/files/{aid}", headers={"Authorization": f"Bearer {token_for(OLE)}"},
                     follow_redirects=False)
    assert red.status_code == 302 and red.headers["location"]
    if not settings.s3.presign:  # durchgereichte URL: Signatur und Ablauf werden geprüft
        u = urlsplit(r.json()["url"])
        assert client.get(f"{u.path}?{u.query.replace('v=preview', 'v=full')}").status_code == 403
        assert client.get(f"{u.path}?{u.query[:-4]}0000").status_code == 403


def test_upload_rejections(client, s3):
    assert upload(client, None, PDF, "a.pdf").status_code == 401
    assert upload(client, MIA, b"MZ" + bytes(100), "a.pdf").status_code == 415
    boese = b'<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]><gpx>&x;</gpx>'
    assert upload(client, MIA, boese, "a.gpx").status_code == 422
    r = upload(client, MIA, PDF + bytes(files.MAX_FILE), "gross.pdf")
    assert r.status_code == 413 and r.json()["code"] == "too_large"
    assert upload(client, MIA, PDF, "a.pdf", purpose="avatar").status_code == 415


def test_purge_removes_objects(client, owner, rudel, s3):
    fid = UUID(upload(client, MIA, png(), "weg.png").json()["file_id"])
    orphan = UUID(upload(client, MIA, PDF, "nie-angehaengt.pdf").json()["file_id"])
    aid = uuid7()
    ok(add(client, MIA, fid, "message", message(client, MIA, channel_of(owner, rudel)), aid))
    ok(cmd(client, MIA, "attachment.remove", {"attachment_id": str(aid)}))
    with owner.begin() as c:
        c.execute(text("UPDATE file SET created_at = now() - interval '8 days' WHERE id = :f"), {"f": orphan})
    files.purge_files()  # der Worker des Stacks kann schneller sein: geprüft wird nur das Ergebnis
    wait_gone(s3, [files.object_key(fid, "full"), files.object_key(fid, "preview"), files.object_key(orphan, "full")])
    wait_for(owner, "SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM file WHERE id = ANY(:f))", f=[fid, orphan])


def test_original_is_download_only(client, owner, rudel, s3):
    """Anzeigen liefert `full`, „Herunterladen“ das Original; beides nur für die, die den Anhang sehen."""
    r = upload(client, MIA, photo(), "Ausflug.jpg", original=1)
    assert r.status_code == 201, r.text
    up = r.json()
    fid, aid = UUID(up["file_id"]), uuid7()
    row = one(owner, "SELECT size, original_size, original_mime, variants FROM file WHERE id = :f", f=fid)
    assert (up["original_size"], up["name"], up["mime"]) == (row.original_size, "Ausflug.jpg", "image/webp")
    assert row.original_mime == "image/jpeg" and row.variants == ["full", "original", "preview"]
    ok(add(client, MIA, fid, "message", message(client, MIA, channel_of(owner, rudel)), aid))
    shown = fetch(client, file_url(client, OLE, aid).json()["url"])
    assert Image.open(io.BytesIO(shown.content)).format == "WEBP" and len(shown.content) == row.size
    dl = fetch(client, file_url(client, OLE, aid, download="true").json()["url"])
    im = Image.open(io.BytesIO(dl.content))
    assert (im.format, im.size, len(dl.content)) == ("JPEG", (3000, 1504), row.original_size)
    assert dl.headers["content-type"] == "image/jpeg"
    assert dl.headers["content-disposition"].startswith("attachment") and "Ausflug.jpg" in dl.headers[
        "content-disposition"]
    assert file_url(client, EVA, aid, download="true").status_code == 404
    assert file_url(client, OLE, aid, variant="original").status_code == 422  # kein Weg, es inline zu bekommen
    assert upload(client, MIA, photo(), "klein.jpg").json()["original_size"] is None


@pytest.mark.parametrize("way", ["attachment.remove", "message.delete", "Meldung Bild", "Meldung Nachricht",
                                 "abgelaufen"])
def test_original_goes_with_the_image(client, owner, rudel, s3, reporter, way):
    """Was für das Bild gilt, gilt für das Original: Prüfende sehen nur die Vorschau, nach dem Entfernen gibt es
    keinen Link mehr, und aus dem Speicher verschwinden alle Varianten zusammen (Konto gelöscht: test_privacy)."""
    fid = UUID(upload(client, OLE, photo(size=(800, 600)), "Foto.jpg", original=1).json()["file_id"])
    mid, aid = message(client, OLE, channel_of(owner, rudel)), uuid7()
    ok(add(client, OLE, fid, "message", mid, aid))
    keys = [files.object_key(fid, v) for v in ("full", "preview", "original")]
    assert all(s3.exists(k) for k in keys)
    if way.startswith("Meldung"):
        kind, target = ("attachment", aid) if way == "Meldung Bild" else ("message", mid)
        ok(report(client, reporter, target, kind))
        rid = report_id(kind, target, reporter)
        view = client.get(f"/api/v1/reports/{rid}", headers={"Authorization": f"Bearer {token_for(TOM)}"}).json()
        att = view["current"] if kind == "attachment" else view["current"]["attachments"][0]
        assert Image.open(io.BytesIO(fetch(client, att["url"]).content)).format == "WEBP"
        ok(cmd(client, TOM, "report.decide", {"report_id": str(rid), "remove": {"reason": "Foto ohne Einwilligung"}}))
        wait_dispatched(owner, target)
        with owner.begin() as c:
            c.execute(text("DELETE FROM notification WHERE member_id = :m AND type = 'moderation_action' "
                           "AND created_at > now() - interval '5 minutes'"), {"m": OLE})
    elif way == "abgelaufen":
        with owner.begin() as c:
            c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": mid})
        expire_messages()
    elif way == "message.delete":
        ok(cmd(client, OLE, way, {"id": str(mid)}))
    else:
        ok(cmd(client, OLE, way, {"attachment_id": str(aid)}))
    for params in ({}, {"download": "true"}):
        assert file_url(client, OLE, aid, **params).status_code == 404
    if way in ("message.delete", "Meldung Nachricht"):  # erst nach 30 Tagen (F-CHAT-03 AK6), dann aber ganz
        files.purge_files(datetime.now(UTC) + timedelta(days=29), only=[fid])
        assert all(s3.exists(k) for k in keys)
        files.purge_files(datetime.now(UTC) + timedelta(days=31), only=[fid])
    else:
        files.purge_files(only=[fid])  # oder der Worker des Stacks war schneller
    wait_gone(s3, keys)


@pytest.mark.parametrize("kind", ["news_post", "occurrence"])
def test_original_at_news_and_events(client, owner, rudel, s3, kind):
    """Neuigkeiten und Termine: derselbe Weg wie im Chat, Original nur beim Herunterladen, weg mit dem Besitzer."""
    if kind == "news_post":
        target, r = create_news(TOM, client, publish="now")
        ok(r)
        NEWS.append(target)
    else:
        eid, target = make_event(owner, rudel, DAY + timedelta(days=4), "Pytest-Original")
    fid, aid = UUID(upload(client, TOM, photo(size=(2400, 1200)), "Foto.jpg", original=1).json()["file_id"]), uuid7()
    ok(add(client, TOM, fid, kind, target, aid))
    shown = Image.open(io.BytesIO(fetch(client, file_url(client, OLE, aid).json()["url"]).content))
    saved = Image.open(io.BytesIO(fetch(client, file_url(client, OLE, aid, download="true").json()["url"]).content))
    assert (shown.format, max(shown.size), saved.format, saved.size) == ("WEBP", 2048, "JPEG", (2400, 1200))
    if kind == "news_post":
        ok(cmd(client, TOM, "news.delete", {"news_post_id": str(target)}))
    else:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": eid})
    assert file_url(client, TOM, aid, download="true").status_code == 404
    files.purge_files(datetime.now(UTC) + timedelta(days=31), only=[fid])
    wait_gone(s3, [files.object_key(fid, v) for v in ("full", "preview", "original")])


@pytest.fixture
def person_gb(client, owner):
    """Vereinseinstellung „Speicher pro Person“ setzen, danach wie vorher."""
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'files'")
    yield lambda gb: cmd(client, ADA, "config.set", {"key": "files", "value": {"person_gb": gb}})
    if before is None:
        ok(cmd(client, ADA, "config.unset", {"key": "files"}))
    else:
        ok(cmd(client, ADA, "config.set", {"key": "files", "value": before.value}))


def test_storage_per_person_is_configurable_and_counts_everything(client, owner, s3, person_gb):
    """Eine Grenze je Person über alles zusammen, gleich welche Art und Qualität; Vereins-Admins stellen sie ein."""
    ok(person_gb(1))
    fids = [fake_file(owner, EVA, "image"), fake_file(owner, EVA, "gpx"), fake_file(owner, EVA),
            fake_file(owner, EVA, "image", "avatar")]
    try:
        # je ein Viertel der Grenze, beim Bild als Original; älter als das Fenster der offenen Uploads
        with owner.begin() as c:
            c.execute(text("UPDATE file SET size = :s, created_at = now() - interval '2 days' WHERE id = ANY(:f)"),
                      {"s": files.GB // 4, "f": fids})
            c.execute(text("UPDATE file SET size = 1, original_size = :s, original_mime = 'image/jpeg' WHERE id = :f"),
                      {"s": files.GB // 4 - 1, "f": fids[0]})
        r = upload(client, EVA, PDF, "voll.pdf")
        assert r.status_code == 429 and "Speichergrenze von 1 GB" in r.json()["detail"], r.text
        assert upload(client, OLE, PDF, "andere.pdf").status_code == 201  # gilt je Person
        ok(person_gb(2))
        assert upload(client, EVA, PDF, "passt.pdf").status_code == 201
        ok(person_gb(1))  # verkleinert: Vorhandenes bleibt, Neues geht nicht mehr
        assert upload(client, EVA, PDF, "voll.pdf").status_code == 429
        assert one(owner, "SELECT count(*) AS n FROM file WHERE id = ANY(:f)", f=fids).n == 4
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": fids})
    for bad in (0, -1, 1001, 1.5, "viel"):
        assert code(person_gb(bad)) == "invalid_config"
    assert cmd(client, TOM, "config.set", {"key": "files", "value": {"person_gb": 5}}).status_code == 403


def wait_for(owner, sql: str, timeout: float = 30, **p):
    deadline = time.time() + timeout
    while time.time() < deadline:
        row = one(owner, sql, **p)  # rendert der Worker des Stacks über pdfrender
        if row is not None:
            return row
        time.sleep(0.5)
    raise AssertionError(f"nicht erreicht: {sql}")


def test_pdf_preview_in_worker(client, owner, rudel, s3):
    up = upload(client, MIA, real_pdf(), "Plan.pdf").json()
    bad = upload(client, MIA, b"%PDF-1.4\n" + b"kaputt " * 300, "Kaputt.pdf").json()
    assert up["has_preview"] is False and up["mime"] == "application/pdf"
    conv = channel_of(owner, rudel)
    aid, bid = uuid7(), uuid7()
    ok(add(client, MIA, UUID(up["file_id"]), "message", message(client, MIA, conv), aid))
    ok(add(client, MIA, UUID(bad["file_id"]), "message", message(client, MIA, conv), bid))
    wait_for(owner, "SELECT 1 AS x FROM attachment WHERE id = :a AND has_preview", a=aid)
    wait_for(owner, "SELECT 1 AS x FROM file WHERE id = :f AND preview_status = 'failed'", f=UUID(bad["file_id"]))
    # nicht angehängt: keine Vorschau (erst, wenn die Datei an etwas hängt)
    loose = upload(client, MIA, real_pdf(), "Lose.pdf").json()
    time.sleep(6)
    assert one(owner, "SELECT preview_status FROM file WHERE id = :f", f=UUID(loose["file_id"])).preview_status == \
        "pending"
    assert one(owner, "SELECT has_preview FROM attachment WHERE id = :a", a=bid).has_preview is False
    r = file_url(client, OLE, aid, variant="preview")
    assert r.status_code == 200, r.text
    im = Image.open(io.BytesIO(fetch(client, r.json()["url"]).content))
    assert im.format == "WEBP" and max(im.size) == 512
    assert file_url(client, OLE, bid, variant="preview").status_code == 422  # ohne Vorschau keine Variante
    # später angehängt: übernimmt die schon fertige Vorschau
    with owner.begin() as c:
        c.execute(text("DELETE FROM attachment WHERE id = :a"), {"a": aid})
    again = uuid7()
    ok(add(client, MIA, UUID(up["file_id"]), "message", message(client, MIA, conv), again))
    assert attachment(owner, again).has_preview is True


def test_route_upload_and_trim(client, owner, rudel, s3):
    r = upload(client, TOM, track(500, times=True), "Abendrunde.gpx")
    assert r.status_code == 201, r.text
    up = r.json()
    assert up["kind"] == "gpx" and up["had_timestamps"] is True and up["route"]["status"] == "ok"
    _, occ = make_event(owner, rudel, DAY + timedelta(days=6), "Pytest-Kuerzen")
    aid, fid = uuid7(), UUID(up["file_id"])
    rid = UUID(ok(add(client, TOM, fid, "occurrence", occ, aid))["route_id"])
    before = one(owner, "SELECT distance_m, start_lat FROM route WHERE id = :r", r=rid)
    assert ok(cmd(client, TOM, "route.update", {"route_id": str(rid), "trim_ends": True}))["changed"] is True
    after = one(owner, "SELECT distance_m, start_lat, trimmed_m FROM route WHERE id = :r", r=rid)
    assert after.trimmed_m == 300 and before.distance_m - 640 < after.distance_m < before.distance_m - 590
    assert after.start_lat > before.start_lat
    # auch aus der gespeicherten Datei entfernt (AK5): der erste Punkt liegt rund 300 m weiter nördlich
    first = gpx.parse(s3.get(files.object_key(fid, "full"))).segments[0][0]
    assert math.isclose(first.lat, after.start_lat) and first.lat > 49.0025
    assert ok(cmd(client, TOM, "route.update", {"route_id": str(rid), "trim_ends": True}))["changed"] is False


# ---------------------------------------------------------------- Nacharbeiten aus dem Review (76daf64)


def fake_png(w: int, h: int) -> bytes:
    """PNG, das nur im Kopf (IHDR) groß ist: Pillow liest die Größe, ohne zu dekodieren."""
    import struct
    import zlib

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IEND", b"")


def jpeg_with_xmp() -> bytes:
    """JPEG mit XMP-Block (APP1) samt GPS-Koordinaten, wie ihn Handys und Bildbearbeitungen schreiben."""
    xmp = (b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
           b'<rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="49,0.5N" '
           b'exif:GPSLongitude="8,24.0E"/></rdf:RDF></x:xmpmeta>')
    body = b"http://ns.adobe.com/xap/1.0/\x00" + xmp
    data = jpeg_with_exif(orientation=1)
    return data[:2] + b"\xff\xe1" + (len(body) + 2).to_bytes(2, "big") + body + data[2:]


def test_image_pixel_limit_draft_and_metadata(monkeypatch):
    # eigenes Limit 25 MP über die Größe im Kopf, bevor dekodiert wird; darüber hinaus Pillows Bombenschutz
    for w, h in ((6000, 5000), (10_000, 10_000)):
        assert expect(files.process, 422, fake_png(w, h), "riesig.png", "attachment").code == "image_too_large"
    # JPEG wird verkleinert dekodiert (draft) statt in voller Größe
    from PIL import JpegImagePlugin

    calls = []
    orig = JpegImagePlugin.JpegImageFile.draft
    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "draft",
                        lambda self, mode, size: calls.append(size) or orig(self, mode, size))
    files.process(jpeg_with_exif(3000, 1500, 1), "gross.jpg", "attachment")
    assert calls, "draft() nicht aufgerufen"
    # XMP mit GPS fällt weg (WebP ausdrücklich ohne EXIF und XMP)
    data = jpeg_with_xmp()
    assert b"GPSLatitude" in data and Image.open(io.BytesIO(data)).info.get("xmp")
    for variant, _ in files.process(data, "xmp.jpg", "attachment")["variants"].values():
        out = Image.open(io.BytesIO(variant))
        assert b"GPSLatitude" not in variant and not out.info.get("xmp") and not out.info.get("exif")


def test_image_processing_is_limited(monkeypatch):
    """Höchstens zwei Bilder gleichzeitig in Arbeit (Speicher)."""
    import threading
    import time as _time

    active, peak, lock = 0, 0, threading.Lock()
    real = files._webp

    def slow(im, box):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        _time.sleep(0.15)
        with lock:
            active -= 1
        return real(im, box)

    monkeypatch.setattr(files, "_webp", slow)
    threads = [threading.Thread(target=files.process, args=(png(), f"{i}.png", "attachment")) for i in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert peak <= files.IMAGE_SLOTS == 2, peak


class FakeS3:
    """Statt S3: Objekte im Speicher, Löschen schlägt für ausgewählte Schlüssel fehl."""

    def __init__(self, objects: dict | None = None, broken: tuple = ()):
        self.objects, self.broken, self.deleted = objects or {}, broken, []

    def delete(self, key: str) -> None:
        if any(b in key for b in self.broken):
            raise OSError("S3 nicht erreichbar")
        self.deleted.append(key)

    def stream(self, key: str, byte_range: str | None = None):
        data, mime = self.objects[key]
        return iter([data]), {"content-type": mime, "content-length": str(len(data))}


def test_purge_waits_seven_days_and_survives_errors(owner, monkeypatch):
    young, old, broken = fake_file(owner, MIA), fake_file(owner, MIA), fake_file(owner, MIA)
    with owner.begin() as c:
        c.execute(text("UPDATE file SET created_at = now() - interval '25 hours' WHERE id = :f"), {"f": young})
        c.execute(text("UPDATE file SET created_at = now() - interval '8 days' WHERE id = ANY(:f)"),
                  {"f": [old, broken]})
    fake = FakeS3(broken=(str(broken),))
    monkeypatch.setattr(files, "enabled", lambda: True)
    monkeypatch.setattr(files, "Client", lambda *a, **k: fake)
    assert files.purge_files(only=[young, old, broken]) == 1  # kein Abbruch des Stapels
    left = {r.id for r in owner.connect().execute(text("SELECT id FROM file WHERE id = ANY(:f)"),
                                                  {"f": [young, old, broken]})}
    assert left == {young, broken}  # die fehlgeschlagene Datei bleibt für den nächsten Lauf
    assert fake.deleted == [files.object_key(old, "full")]


def raw_settings(presign: bool):
    s3 = S3(endpoint="http://s3:9000", bucket="b", access_key="a", secret_key="s", presign=presign)
    return dataclasses.replace(settings, s3=s3)


def test_presigned_urls_force_download_except_images(monkeypatch):
    """CF_S3_PRESIGN=true: Content-Disposition und Content-Type sind für alles außer Bildern mitsigniert."""
    from clubforge import storage

    on = raw_settings(True)
    monkeypatch.setattr(files, "settings", on)
    monkeypatch.setattr(storage, "settings", on)
    fid = uuid7()
    gpx_a = SimpleNamespace(id=uuid7(), file_id=fid, kind="gpx", owner_type="message", mime="application/gpx+xml",
                            name="runde.gpx")
    q = dict(p.split("=", 1) for p in urlsplit(files.file_url(gpx_a, "full", False)[0]).query.split("&"))
    assert q["response-content-disposition"].startswith("attachment")
    assert q["response-content-type"] == "application%2Fgpx%2Bxml"
    img = SimpleNamespace(id=uuid7(), file_id=fid, kind="image", owner_type="message", mime="image/webp",
                          name="bild.webp")
    q = dict(p.split("=", 1) for p in urlsplit(files.file_url(img, "preview", False)[0]).query.split("&"))
    assert "response-content-disposition" not in q and "response-content-type" not in q
    pdf = SimpleNamespace(id=uuid7(), file_id=fid, kind="file", owner_type="message", mime="application/pdf",
                          name="plan.pdf", has_preview=True)
    q = dict(p.split("=", 1) for p in urlsplit(files.file_url(pdf, "preview", False)[0]).query.split("&"))
    assert "response-content-disposition" not in q and "response-content-type" not in q  # Vorschau: WebP
    q = dict(p.split("=", 1) for p in urlsplit(files.file_url(pdf, "full", False)[0]).query.split("&"))
    assert q["response-content-type"] == "application%2Fpdf"
    # Original eines Bildes: nur mit download, unter seinem Typ und nie inline
    img.original_mime, img.name = "image/jpeg", "bild.jpg"
    shown, saved = (urlsplit(files.file_url(img, "full", d)[0]) for d in (False, True))
    assert shown.path.endswith("/full") and "response-content" not in shown.query
    q = dict(p.split("=", 1) for p in saved.query.split("&"))
    assert saved.path.endswith("/original") and q["response-content-type"] == "image%2Fjpeg"
    assert q["response-content-disposition"].startswith("attachment") and "bild.jpg" in q[
        "response-content-disposition"]


def test_raw_headers_block_scripts(monkeypatch):
    """CF_S3_PRESIGN=false: die API reicht durch, mit nosniff, CSP und Download für alles außer WebP – auch bei d=0;
    eine Signatur mit Nicht-ASCII-Zeichen ist 403, nicht 500."""
    off = raw_settings(False)
    monkeypatch.setattr(files, "settings", off)
    fid = uuid7()
    fake = FakeS3({files.object_key(fid, "full"): (XHTML, "application/gpx+xml"),
                   files.object_key(fid, "preview"): (b"RIFF0000WEBP", "image/webp"),
                   files.object_key(fid, "original"): (b"RIFF1111WEBP", "image/webp")})
    monkeypatch.setattr(files, "Client", lambda *a, **k: fake)
    from clubforge.main import app

    api = TestClient(app)
    # held: Diese Dateien haben keine Zeile in `attachment`; ohne `held` prüfte /raw sie dort (0061)
    csp = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
    a = SimpleNamespace(id=uuid7(), file_id=fid, kind="gpx", owner_type="message", mime="application/gpx+xml",
                        name="runde.gpx")
    u = urlsplit(files.file_url(a, "full", False, held=True)[0])
    r = api.get(f"{u.path}?{u.query}")
    assert r.status_code == 200
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["content-security-policy"] == csp
    assert r.headers["content-disposition"].startswith("attachment") and "runde.gpx" in r.headers["content-disposition"]
    img = SimpleNamespace(**{**vars(a), "kind": "image", "mime": "image/webp", "name": "bild.webp"})
    u = urlsplit(files.file_url(img, "preview", False, held=True)[0])
    r = api.get(f"{u.path}?{u.query}")
    assert r.status_code == 200 and "content-disposition" not in r.headers
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["content-security-policy"] == csp
    assert api.get(f"{u.path}?{u.query.rsplit('sig=', 1)[0]}sig=%C3%A4").status_code == 403
    # Original: auch als WebP nur zum Herunterladen
    img.original_mime = "image/webp"
    u = urlsplit(files.file_url(img, "full", True, held=True)[0])
    r = api.get(f"{u.path}?{u.query}")
    assert r.content == b"RIFF1111WEBP" and r.headers["content-disposition"].startswith("attachment")
    assert api.get(f"{u.path}?{u.query.replace('d=1', 'd=0')}").status_code == 403


def test_xhtml_upload_both_modes(client, owner, rudel, s3):
    """Ende zu Ende mit dem Stack (der Modus, in dem er läuft): XHTML unter .gpx ist 415, ein GPX mit Skript kommt
    bereinigt und als Download zurück."""
    assert upload(client, MIA, XHTML, "karte.gpx").status_code == 415
    r = upload(client, MIA, GPX_SCRIPT, "leer.gpx")
    assert r.status_code == 201 and r.json()["route"]["status"] == "failed"
    aid = uuid7()
    ok(add(client, MIA, UUID(r.json()["file_id"]), "message", message(client, MIA, channel_of(owner, rudel)), aid))
    url = file_url(client, OLE, aid).json()["url"]
    body = fetch(client, url)
    assert body.status_code == 200 and b"script" not in body.content
    assert body.headers["content-disposition"].startswith("attachment")
    if not settings.s3.presign:
        assert body.headers["x-content-type-options"] == "nosniff"
        assert "sandbox" in body.headers["content-security-policy"]


def test_upload_quota(client, owner, s3):
    """Je Person höchstens 50 nicht angehängte Uploads bzw. 200 MB in 24 Stunden (429)."""
    many = [fake_file(owner, EVA) for _ in range(files.QUOTA_FILES)]
    try:
        r = upload(client, EVA, PDF, "noch-eine.pdf")
        assert r.status_code == 429 and r.json()["code"] == "upload_quota", r.text
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": many[1:]})
            c.execute(text("UPDATE file SET size = :s WHERE id = :f"), {"s": files.QUOTA_BYTES, "f": many[0]})
        assert upload(client, EVA, PDF, "noch-eine.pdf").status_code == 429
        with owner.begin() as c:
            c.execute(text("UPDATE file SET created_at = now() - interval '25 hours' WHERE id = :f"), {"f": many[0]})
        assert upload(client, EVA, PDF, "jetzt-wieder.pdf").status_code == 201
        # das Original zählt mit, auch angehängt (2 GB je Person)
        with owner.begin() as c:
            c.execute(text("UPDATE file SET size = 1, original_mime = 'image/jpeg', original_size = :s WHERE id = :f"),
                      {"s": 2 * files.GB, "f": many[0]})
        r = upload(client, EVA, PDF, "voll.pdf")
        assert r.status_code == 429 and "ältere Anhänge" in r.json()["detail"], r.text
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": many})


def test_discard_own_unattached_upload(client, owner, rudel):
    """Die nicht gesendete Fassung (Originalgröße an oder aus) gibt das Kontingent sofort frei; angehängte und fremde
    Dateien bleiben."""
    def discard(who: UUID, fid: UUID) -> bool:
        r = client.delete(f"/api/v1/files/uploads/{fid}", headers={"Authorization": f"Bearer {token_for(who)}"})
        assert r.status_code == 200, r.text
        return r.json()["discarded"]

    free, used = fake_file(owner, MIA, "image"), fake_file(owner, MIA, "image")
    mid = message(client, MIA, channel_of(owner, rudel))
    ok(add(client, MIA, used, "message", mid))
    assert not discard(OLE, free) and not discard(MIA, used) and not discard(MIA, uuid7())
    assert purge_after(owner, free) is None and purge_after(owner, used) is None
    assert discard(MIA, free) and not discard(MIA, free)
    assert add(client, MIA, free, "message", mid).status_code == 404
    assert client.delete(f"/api/v1/files/uploads/{free}").status_code == 401


def test_attach_to_message_under_review_or_removed(client, owner, rudel):
    mid = message(client, MIA, channel_of(owner, rudel))
    for state in ("under_review", "removed"):
        with owner.begin() as c:
            c.execute(text("UPDATE message SET moderation_state = :s WHERE id = :m"), {"s": state, "m": mid})
        r = add(client, MIA, fake_file(owner, MIA), "message", mid)
        assert r.status_code == 409 and code(r) == "message_moderated", (state, r.text)


def test_inactive_members_avatar_is_not_synced(client, owner):
    aid = uuid7()
    ok(add(client, EVA, fake_file(owner, EVA, "image", "avatar"), "member", EVA, aid))
    try:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": EVA})
        assert attachment(owner, aid).aud_club is False
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": EVA})
    assert attachment(owner, aid).aud_club is True
    ok(cmd(client, EVA, "attachment.remove", {"attachment_id": str(aid)}))


def test_club_admin_removes_avatar(client, owner):
    aid = uuid7()
    ok(add(client, PIA, fake_file(owner, PIA, "image", "avatar"), "member", PIA, aid))
    assert cmd(client, MIA, "attachment.remove", {"attachment_id": str(aid)}).status_code == 403
    ok(cmd(client, ADA, "attachment.remove", {"attachment_id": str(aid)}))  # Vereins-Admin
    assert attachment(owner, aid) is None


def test_profile_removal_takes_the_avatar(client, owner):
    """Profil entfernen (AK1: Foto und freie Profiltexte) nimmt das Profilbild mit."""
    start = datetime.now(UTC)
    aid, fid = uuid7(), fake_file(owner, PIA, "image", "avatar")
    ok(add(client, PIA, fid, "member", PIA, aid))
    # Tom meldet (Mia meldet in diesem Modul schon oft; höchstens 10 Meldungen am Tag, E2E-Läufe zählen mit)
    ok(cmd(client, TOM, "report.create", {"target_type": "member_profile", "target_id": str(PIA), "reason": "other"}))
    rid = report_id("member_profile", PIA, TOM)
    try:
        assert ok(cmd(client, ADA, "report.decide", {"report_id": str(rid), "remove": {"reason": "Foto"}}))["removed"]
        assert attachment(owner, aid) is None and purge_after(owner, fid) <= datetime.now(UTC)
        wait_dispatched(owner, PIA)
    finally:  # nur, was dieser Test angelegt hat (Pia hat Meldungen aus dem Testverein)
        with owner.begin() as c:
            c.execute(text("DELETE FROM audit_log WHERE target_id = ANY(:t) AND at >= :s"),
                      {"t": [PIA, rid], "s": start})
            c.execute(text("DELETE FROM report WHERE id = :r"), {"r": rid})
            c.execute(text("DELETE FROM notification WHERE (target_url = :u OR (member_id = :m AND type = "
                           "'moderation_action' AND body LIKE 'Dein Profiltext%')) AND created_at >= :s"),
                      {"u": f"/meldungen/{rid}", "m": PIA, "s": start})
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:a) AND occurred_at >= :s"),
                      {"a": [PIA, rid], "s": start})


def test_reported_message_shows_its_attachments(client, owner):
    """Snapshot mit den Anhängen; die Prüfansicht zeigt sie auch Vereins-Admins, die die Direktnachricht nicht lesen."""
    conv, r = new_dm(client, MIA, [OLE, TOM], subject="Pytest-Anhang-Meldung")  # nicht die Seed-DM Mia–Ole
    ok(r)
    mid, aid, fid = uuid7(), uuid7(), fake_file(owner, MIA)
    ok(cmd(client, MIA, "message.send", {"id": str(mid), "conversation_id": str(conv), "body": "siehe Anhang",
                                         "attachments": [{"id": str(aid), "file_id": str(fid)}]}))
    ok(report(client, OLE, mid, "message"))
    rid = report_id("message", mid, OLE)
    snap = one(owner, "SELECT snapshot FROM report WHERE id = :r", r=rid).snapshot
    name = attachment(owner, aid).name
    assert snap["attachments"] == [{"id": str(aid), "kind": "file", "name": name}]
    h = {"Authorization": f"Bearer {token_for(ADA)}"}
    assert file_url(client, ADA, aid).status_code in (404, 503)  # kein Leserecht (bzw. ohne S3)
    view = client.get(f"/api/v1/reports/{rid}", headers=h).json()
    [att] = view["current"]["attachments"]
    assert (att["id"], att["name"], att["kind"]) == (str(aid), name, "file")
    assert (att["url"] is not None) == settings.s3.enabled
    ok(cmd(client, ADA, "report.decide", {"report_id": str(rid), "dismiss": True}))


def test_definer_functions_are_not_public(owner):
    with owner.connect() as c:
        rows = c.execute(text("""SELECT p.oid::regprocedure::text AS f, has_function_privilege('public', p.oid,
                                        'EXECUTE') AS pub, has_function_privilege('cf_api', p.oid, 'EXECUTE') AS api,
                                        has_function_privilege('cf_worker', p.oid, 'EXECUTE') AS worker
                                 FROM pg_proc p WHERE p.prosecdef AND p.proname IN (
                                   'cf_attachment_scope', 'cf_refresh_attachments', 'cf_drop_attachments',
                                   'cf_remove_attachment', 'cf_reported_attachments', 'cf_moderate_attachment')
                              """)).all()
    assert len(rows) == 6, rows
    assert not [r.f for r in rows if r.pub], rows
    # der Worker nur cf_drop_attachments: Anonymisierung, Profilbild und Art. 17 (0030)
    assert [r.f.split("(")[0] for r in rows if r.worker] == ["cf_drop_attachments"], rows
    assert {r.f.split("(")[0] for r in rows if r.api} == {
        "cf_drop_attachments", "cf_remove_attachment", "cf_reported_attachments", "cf_moderate_attachment"}


# ---------------------------------------------------------------- Verlauf vom Server


def test_history_brings_attachments_in_the_shape_of_the_app(client, owner, rudel):
    """Älteres als 90 Tage liegt nicht auf dem Gerät: Der Verlauf liefert die Anhänge mit, in den Spalten und Werten der
    lokalen Datenbank. `images` überspringt Nachrichten ohne Bild (Blättern in der Großansicht)."""
    chan = new_topic(client, MIA, rudel)  # eigenes Thema: im Kanal liegen Bilder anderer Tests
    mids = [message(client, MIA, chan, f"Verlauf {i}") for i in range(5)]
    photos = [uuid7(), uuid7()]
    for a in photos:
        ok(add(client, MIA, fake_file(owner, MIA, "image"), "message", mids[0], a))
    ok(add(client, MIA, fake_file(owner, MIA), "message", mids[1]))
    ok(add(client, MIA, fake_file(owner, MIA, "gpx", route=evaluated(50)), "message", mids[2]))
    last = uuid7()
    ok(add(client, MIA, fake_file(owner, MIA, "image"), "message", mids[4], last))

    def page(who: UUID = MIA, **params) -> dict:
        r = client.get(f"/api/v1/conversations/{chan}/messages", params=params, headers=auth(who))
        assert r.status_code == 200, r.text
        return r.json()

    rows = {m["id"]: m["attachments"] for m in page(limit=5)["messages"]}
    assert [len(rows[str(m)]) for m in mids] == [2, 1, 1, 0, 1]
    assert [a["id"] for a in rows[str(mids[0])]] == [str(a) for a in photos]
    a = rows[str(mids[0])][0]
    assert (a["kind"], a["has_preview"], a["owner_id"], a["pending"], a["route_id"]) == \
        ("image", 1, str(mids[0]), 0, None)
    assert a["created_at"].endswith("Z")
    track = rows[str(mids[2])][0]
    assert track["route_status"] == "ok" and track["is_loop"] in (0, 1) and json.loads(track["line"])
    # genau die Spalten, die auch die lokale Abfrage liefert (core/queries.ts, `ATTACHMENT_COLUMNS`)
    assert set(track) == {
        "id", "file_id", "owner_type", "owner_id", "kind", "mime", "size", "name", "width", "height",
        "has_preview", "sort", "created_by", "created_at", "review_state", "video_status", "duration_ms",
        "route_id", "route_name", "route_status", "distance_m", "ascent_m", "descent_m", "ele_min", "ele_max",
        "is_loop", "start_lat", "start_lon", "end_lat", "end_lon", "line", "profile", "point_count",
        "trimmed_m", "route_had_timestamps", "pending"}

    first = page(images=True, limit=1)
    assert [m["id"] for m in first["messages"]] == [str(mids[4])] and first["has_more"]
    top = first["messages"][0]
    older = page(images=True, limit=1, before=top["created_at"], before_id=top["id"])
    assert [m["id"] for m in older["messages"]] == [str(mids[0])] and not older["has_more"]
    ok(cmd(client, MIA, "message.delete", {"id": str(mids[4])}))
    assert [m["id"] for m in page(images=True)["messages"]] == [str(mids[0])]
    assert page(limit=1)["messages"][0]["attachments"] == []


def test_history_keeps_held_attachments_like_the_sync(client, owner, rudel, reporter):
    """Ausgeblendete Bilder und Videos (0061, 0063): Andere bekommen aus dem Verlauf nichts, die hochladende Person nur,
    was ihr auch der Sync liefert, also weder Datei noch Name."""
    chan = new_topic(client, MIA, rudel)
    mid, photo, video = message(client, MIA, chan, "Verlauf"), uuid7(), uuid7()
    ok(add(client, MIA, fake_file(owner, MIA, "image"), "message", mid, photo))
    fid = fake_file(owner, MIA)
    with owner.begin() as c:
        c.execute(text("""UPDATE file SET kind = 'video', mime = 'video/mp4', video_status = 'ok', width = 320,
                            height = 180 WHERE id = :f"""), {"f": fid})
    ok(add(client, MIA, fid, "message", mid, video))

    def rows(who: UUID) -> dict:
        r = client.get(f"/api/v1/conversations/{chan}/messages", headers=auth(who))
        assert r.status_code == 200, r.text
        return {a["id"]: a for a in next(m for m in r.json()["messages"] if m["id"] == str(mid))["attachments"]}

    before = rows(MIA)
    assert set(rows(TOM)) == {str(photo), str(video)}
    ok(report(client, reporter, mid, "message"))
    assert rows(TOM) == {}
    own = rows(MIA)
    assert {a["review_state"] for a in own.values()} == {"reported"}
    for aid, allowed in ((photo, HELD_COLUMNS), (video, HELD_COLUMNS | HELD_VIDEO_COLUMNS)):
        a = own[str(aid)]
        assert set(a) == set(before[str(aid)])  # gleiche Form
        assert {k for k, v in a.items() if v is not None} <= allowed | {"pending"}
    assert (own[str(video)]["video_status"], own[str(video)]["width"]) == ("ok", 320)
