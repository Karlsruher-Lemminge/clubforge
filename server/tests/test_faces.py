"""Gesicht im Profilbild finden (F-MEM-04 AK3 bis AK5). Das Gesicht ist gezeichnet, kein Foto einer Person."""

import hashlib
import io
import logging

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter
from sqlalchemy import text

from clubforge import faces, files, main
from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_chats import auth, cmd, ok, one

MIA, OLE = PERSONAS["mia"], PERSONAS["ole"]
URL = "/api/v1/files/face-check"
needs_s3 = pytest.mark.skipif(not settings.s3.enabled, reason="ohne S3 gibt es keine Profilbilder")
SKIN, HAIR = (226, 182, 155), (60, 42, 32)


def drawing(size: tuple[int, int], cx: int, cy: int, h: int) -> Image.Image:
    """Gezeichneter Kopf, vom Kinn bis zum Haaransatz etwa `h` Pixel hoch."""
    im = Image.new("RGB", size, (150, 170, 185))
    d, u = ImageDraw.Draw(im), h / 100

    def blob(x, y, a, b, c):
        d.ellipse((cx + (x - a) * u, cy + (y - b) * u, cx + (x + a) * u, cy + (y + b) * u), fill=c)

    def line(points, c, w):
        d.line([(cx + x * u, cy + y * u) for x, y in points], fill=c, width=max(1, round(w * u)))

    blob(0, 95, 75, 40, (60, 80, 130))
    d.rectangle((cx - 16 * u, cy + 30 * u, cx + 16 * u, cy + 70 * u), fill=(205, 160, 135))
    blob(0, -14, 46, 54, HAIR)
    blob(0, 2, 39, 50, SKIN)
    blob(0, -46, 34, 14, HAIR)
    for s in (-1, 1):
        blob(s * 41, 2, 5, 11, (205, 160, 135))
        blob(s * 16, -7, 9, 6, (190, 145, 120))
        blob(s * 16, -6, 8, 4.2, (245, 245, 245))
        blob(s * 16, -6, 3.8, 4, (50, 35, 25))
        line([(s * 7, -17), (s * 17, -20), (s * 26, -16)], (70, 48, 36), 3)
        blob(s * 4, 14, 2, 1.5, (140, 90, 75))
    d.polygon([(cx + x * u, cy + y * u) for x, y in ((-3, -5), (3, -5), (7, 13), (-7, 13))], fill=(214, 166, 138))
    blob(0, 28, 14, 5, (175, 85, 80))
    line([(-13, 28), (13, 28)], (110, 45, 45), 1.4)
    return im.filter(ImageFilter.GaussianBlur(h / 90))


def encoded(im: Image.Image, fmt: str = "JPEG", **save) -> bytes:
    out = io.BytesIO()
    im.save(out, fmt, **save)
    return out.getvalue()


def check(client, data: bytes, who=MIA):
    return client.post(URL, content=data, headers={**auth(who), "content-type": "application/octet-stream"})


@pytest.fixture
def local(monkeypatch):
    """API im Testprozess: Zähler, Log und Modell lassen sich hier ansehen und austauschen."""
    monkeypatch.setattr(files, "_face_checks", {})
    monkeypatch.setattr(files, "_failed", {})
    monkeypatch.setattr(files, "_upload_slots", None)
    return TestClient(main.app)


# ---------------------------------------------------------------- Modell


def test_model_is_the_published_one():
    assert hashlib.sha256(faces.MODEL.read_bytes()).hexdigest() == \
        "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
    assert (faces.MODEL.parent / "LICENSE-yunet.txt").read_text().count("MIT License") == 1


@pytest.mark.parametrize(("size", "cx", "cy", "h"), [
    ((400, 400), 200, 200, 200), ((1200, 800), 900, 250, 60), ((600, 1500), 300, 1200, 160),
    ((800, 800), 400, 400, 700)])
def test_finds_a_drawn_face(size, cx, cy, h):
    face = faces.find(drawing(size, cx, cy, h))
    assert face is not None
    assert (face["x"] + face["width"] / 2) * size[0] == pytest.approx(cx, abs=0.15 * h)
    assert (face["y"] + face["height"] / 2) * size[1] == pytest.approx(cy, abs=0.15 * h)
    assert face["height"] * size[1] == pytest.approx(h, rel=0.25)


def test_no_face_in_shapes():
    im = Image.linear_gradient("L").resize((900, 600)).convert("RGB")
    ImageDraw.Draw(im).ellipse((100, 100, 400, 400), fill=(200, 40, 40))
    assert faces.find(im) is None
    assert faces.find(Image.new("RGBA", (1, 1))) is None


def test_decode_and_best():
    """Gestellte Ausgaben: Mitte ab der Zelle, Größe logarithmisch, Sicherheit als Mittel beider Werte."""
    out = {}
    for st in faces.STRIDES:
        n = (faces.SIDE // st) ** 2
        out |= {f"cls_{st}": np.zeros((1, n, 1)), f"obj_{st}": np.zeros((1, n, 1)), f"bbox_{st}": np.zeros((1, n, 4))}
    row = 3 * 40 + 5  # Raster 16: Zeile 3, Spalte 5
    out["cls_16"][0, row], out["obj_16"][0, row] = 0.81, 1.0
    out["bbox_16"][0, row] = (0.5, 0.25, np.log(2), np.log(4))
    assert faces.decode(out) == [pytest.approx((0.9, 5.5 * 16 - 16, 3.25 * 16 - 32, 32, 64))]
    out["cls_8"][0, 0], out["obj_8"][0, 0] = 0.5, 0.5  # zu unsicher
    assert len(faces.decode(out)) == 1
    assert faces.best([(0.95, 0, 0, 10, 10), (0.7, 5, 6, 40, 50)]) == (5, 6, 40, 50)
    assert faces.best([]) is None


def test_missing_or_broken_model(monkeypatch, tmp_path):
    monkeypatch.setattr(faces, "_session", None)
    monkeypatch.setattr(faces, "MODEL", tmp_path / "fehlt.onnx")
    assert not faces.available()
    with pytest.raises(faces.Unavailable):
        faces.find(Image.new("RGB", (10, 10)))
    (tmp_path / "fehlt.onnx").write_bytes(b"kein Modell")
    monkeypatch.setattr(faces, "_broken", False)
    assert faces.available()
    with pytest.raises(faces.Unavailable):
        faces.find(Image.new("RGB", (10, 10)))
    assert not faces.available()  # nicht bei jedem Bild erneut versuchen


# ---------------------------------------------------------------- Endpunkt


@needs_s3
def test_face_check_stores_and_logs_nothing(local, owner, caplog):
    def stored():
        return one(owner, """SELECT (SELECT count(*) FROM file) AS f, (SELECT count(*) FROM command_log) AS c,
                                    (SELECT count(*) FROM audit_log) AS a""")

    before = stored()
    with caplog.at_level(logging.DEBUG, "clubforge"):
        r = check(local, encoded(drawing((640, 480), 320, 200, 120)))
    assert r.status_code == 200, r.text
    assert r.json()["available"] is True and set(r.json()["face"]) == {"x", "y", "width", "height"}
    assert check(local, encoded(Image.new("RGB", (300, 200), "navy"))).json() == {"available": True, "face": None}
    assert stored() == before and not [m for m in caplog.messages if "x" in m and "width" in m]


@needs_s3
def test_face_check_turns_like_the_upload(client):
    """Koordinaten zählen im gedrehten Bild, so wie die App es zeigt."""
    im = drawing((480, 640), 240, 160, 160)
    exif = Image.Exif()
    exif[0x0112] = 6  # Kamera quer gehalten: Die Pixel liegen gegen den Uhrzeigersinn gedreht
    face = check(client, encoded(im.transpose(Image.Transpose.ROTATE_90), exif=exif.tobytes())).json()["face"]
    assert (face["y"] + face["height"] / 2) * 640 == pytest.approx(160, abs=30)


@needs_s3
def test_face_check_has_the_limits_of_the_upload(local, monkeypatch):
    assert local.post(URL, content=b"x").status_code == 401
    assert check(local, b"%PDF-1.7").status_code == 415
    assert check(local, b"\xff\xd8\xff" + bytes(files.MAX_IMAGE)).status_code == 413
    assert check(local, b"\xff\xd8\xffkaputt").status_code == 422
    assert len(files._failed[MIA]) == 3
    monkeypatch.setattr(files, "FACE_MAX", 4)  # die drei abgelehnten zählen mit
    small = encoded(Image.new("RGB", (20, 20)))
    assert [check(local, small).status_code for _ in range(2)] == [200, 429]
    assert check(local, small, OLE).status_code == 200


@needs_s3
def test_unavailable_never_fails(local, monkeypatch):
    def broken(_):
        raise RuntimeError("Modell")

    small = encoded(Image.new("RGB", (20, 20)))
    monkeypatch.setattr(faces, "_run", broken)
    assert check(local, small).json() == {"available": False, "face": None}
    monkeypatch.setattr(faces, "_broken", True)
    assert check(local, small).json() == {"available": False, "face": None}
    assert local.get("/.well-known/clubforge.json").json()["face_check"] is False


def test_manifest_reports_it(client):
    m = client.get("/.well-known/clubforge.json").json()
    assert m["face_check"] is settings.s3.enabled


@needs_s3
def test_own_avatar(client, owner):
    """Nur das eigene Bild und nur für die Person selbst."""
    before = one(owner, "SELECT count(*) AS n FROM attachment WHERE owner_type = 'member' AND owner_id = :m", m=OLE).n
    if before:
        pytest.skip("Ole hat im Seed ein Bild")
    assert client.get("/api/v1/files/avatar", headers=auth(OLE)).status_code == 404
    png = encoded(Image.new("RGB", (700, 700), "teal"), "PNG")
    r = client.post("/api/v1/files?name=ich.png&purpose=avatar", content=png,
                    headers={**auth(OLE), "content-type": "image/png"})
    fid, aid = r.json()["file_id"], str(uuid7())
    try:
        ok(cmd(client, OLE, "attachment.add", {"id": aid, "file_id": fid, "owner_type": "member",
                                                 "owner_id": str(OLE)}))
        r = client.get("/api/v1/files/avatar", headers=auth(OLE))
        assert (r.status_code, r.headers["content-type"], r.headers["cache-control"]) == (200, "image/webp", "no-store")
        assert Image.open(io.BytesIO(r.content)).size == (512, 512)
        assert client.get("/api/v1/files/avatar").status_code == 401
    finally:
        ok(cmd(client, OLE, "attachment.remove", {"attachment_id": aid}))


# ---------------------------------------------------------------- Hinweis unter „Ich“


def test_photo_hint_is_kept_for_the_last_image_only(client, owner):
    def hints():
        return one(owner, "SELECT dismissed_hints FROM member_setting WHERE member_id = :m", m=MIA).dismissed_hints

    def reset():
        with owner.begin() as c:
            c.execute(text("UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = :m"), {"m": MIA})

    a, b = (f"hint:photo:{uuid7()}" for _ in range(2))
    reset()
    try:
        ok(cmd(client, MIA, "hint.dismiss", {"key": "hint:home-nav"}))
        for key in (a, a, b):
            ok(cmd(client, MIA, "hint.dismiss", {"key": key}))
        assert hints() == ["hint:home-nav", b]
        for bad in ("hint:photo:", "hint:photo:abc", f"{b}x", f"{b}\n"):
            assert cmd(client, MIA, "hint.dismiss", {"key": bad}).status_code == 422
    finally:
        reset()
