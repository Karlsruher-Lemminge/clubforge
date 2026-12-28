"""Videos im Chat (F-CHAT-03 AK7, Modul `videos`): Umwandeln, Austausch mit dem Dienst, Upload, Rechte und Grenzen.

- Umwandeln mit echtem ffmpeg (steht im Testimage) an kleinen, selbst erzeugten Videos; der Dienst läuft dafür als Faden
  auf einem eigenen Austauschverzeichnis, ohne die Abschottung des Compose-Dienstes.
- Der ganze Weg über den Stack (Upload, Worker, Dienst `video`, Abspielen) läuft nur, wenn der Dienst da ist
  (`deploy/videos.sh`), sonst übersprungen.
"""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

import json
import os
import subprocess
import threading
import time
from contextlib import nullcontext
from http.client import HTTPConnection
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from clubforge import club_config, files, mail, videoconv, videos
from clubforge.authz import HELD_COLUMNS, HELD_VIDEO_COLUMNS
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.moderation import report_id
from clubforge.notify_recipients import attachment_preview
from clubforge.storage import Client, RangeError

from .conftest import API, PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync
from .test_attachments import (  # noqa: F401
    FILES,
    PDF,
    REPORTED,
    _cleanup_files,
    add,
    attachment,
    fake_file,
    fetch,
    file_url,
    message,
    purge_after,
    raw_settings,
    report,
    reporter,
    s3,
    upload,
    wait_for,
)
from .test_chats import (  # noqa: F401
    _cleanup,
    channel_of,
    cmd,
    code,
    new_dm,
    ok,
    one,
    rudel,
    send,
    wait_dispatched,
)
from .test_content import approval, dismiss, sees, state, waiting  # noqa: F401
from .test_news import create as create_news

ADA, TOM, MIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole", "eva"))
GPS = "+49.0000+008.4000/"


# ---------------------------------------------------------------- Testvideos


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    """Erzeugt ein kleines Video (einmal je Name) und liefert den Pfad."""
    root = tmp_path_factory.mktemp("clips")

    def make(name: str, *args: str) -> object:
        path = root / name
        if not path.exists():
            subprocess.run(["ffmpeg", "-v", "error", "-y", *args, str(path)], check=True, stdin=subprocess.DEVNULL)
        return path

    return make


def lavfi(size: str = "320x240", seconds: float = 2, rate: int = 15) -> list[str]:
    return ["-f", "lavfi", "-i", f"testsrc2=s={size}:r={rate}:d={seconds}"]


H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
TONE = ["-f", "lavfi", "-i", "sine=d=2"]


@pytest.fixture
def small(clip):
    return clip("small.mov", *lavfi(), *TONE, *H264, "-c:a", "aac", "-shortest", "-metadata", f"location={GPS}",
                "-metadata", "comment=Testkamera", "-movflags", "use_metadata_tags")


def probe(path) -> dict:
    raw = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
                         check=True, capture_output=True).stdout
    return json.loads(raw)


def convert(src, tmp_path, box: str = "mov", seconds: int = 10, **kw) -> tuple[dict, dict]:
    mp4, png = tmp_path / "o.mp4", tmp_path / "o.png"
    res = videoconv.convert(src, box, seconds, mp4, png, **kw)
    assert png.read_bytes().startswith(b"\x89PNG")
    return res, probe(mp4)


# ---------------------------------------------------------------- Umwandeln


def test_convert_normalizes_and_drops_metadata(small, tmp_path):
    assert GPS.encode() in small.read_bytes()
    res, out = convert(small, tmp_path)
    assert (res["width"], res["height"]) == (320, 240)  # nie vergrößert
    assert 1900 <= res["duration_ms"] <= 2200
    assert [(s["codec_name"], s.get("pix_fmt")) for s in out["streams"]] == [("h264", "yuv420p"), ("aac", None)]
    data = (tmp_path / "o.mp4").read_bytes()
    assert GPS.encode() not in data and b"Testkamera" not in data
    assert 0 < data.index(b"moov") < data.index(b"mdat")  # vorne: spielt ab, bevor alles geladen ist


def test_convert_scales_rotates_and_limits_fps(clip, tmp_path):
    flat = clip("hd60.mp4", *lavfi("1920x1080", 1, 60), *H264)
    turned = clip("turned.mov", "-display_rotation", "90", "-i", str(flat), "-c", "copy")
    res, out = convert(turned, tmp_path)
    v = out["streams"][0]
    assert (res["width"], res["height"], v["width"], v["height"]) == (720, 1280, 720, 1280)  # gedreht gespeichert
    assert not any("rotation" in d for d in v.get("side_data_list", []))
    assert v["avg_frame_rate"] == "30/1" and len(out["streams"]) == 1  # ohne Tonspur geht es auch


def test_convert_webm_and_hdr(clip, tmp_path):
    webm = clip("klein.webm", *lavfi("321x181"), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8")
    res, _ = convert(webm, tmp_path, "matroska")
    assert res["width"] % 2 == 0 and res["height"] % 2 == 0
    hlg = clip("hlg.mov", *lavfi("640x360", 1), "-pix_fmt", "yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast",
               "-x265-params", "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=0")
    _, out = convert(hlg, tmp_path)
    assert (out["streams"][0]["pix_fmt"], out["streams"][0]["color_transfer"]) == ("yuv420p", "bt709")


def test_convert_rejects(clip, small, tmp_path):
    def why(src, box: str = "mov", seconds: int = 10, **kw) -> str:
        with pytest.raises(videoconv.ConvertError) as e:
            convert(src, tmp_path, box, seconds, **kw)
        return e.value.code

    long = clip("lang.mp4", *lavfi("160x120", 13, 5), *H264)
    assert why(long) == "too_long"
    # die Dauer steht nicht oder falsch in der Datei: gemessen wird am Ergebnis
    unknown = clip("ohne-dauer.mkv", *lavfi("160x120", 13, 5), *H264, "-live", "1")
    assert videoconv.probe(unknown, "matroska")["duration"] == 0
    assert why(unknown, "matroska") == "too_long"
    assert convert(clip("knapp.mp4", *lavfi("160x120", 10.4, 5), *H264), tmp_path)[0]["duration_ms"] > 10_000
    assert why(clip("ton.m4a", *TONE, "-c:a", "aac")) == "unsupported"
    broken = tmp_path / "kaputt.mov"
    broken.write_bytes(small.read_bytes()[:3000])
    assert why(broken) == "failed"
    broken.write_bytes(b"\0\0\0\x18ftypqt  " + os.urandom(20_000))
    assert why(broken) == "failed"
    assert why(small, "matroska") == "failed"  # der Container wird nicht geraten
    assert why(small, timeout=0.01) in ("timeout", "failed")


def test_convert_never_opens_other_files(small, tmp_path):
    """Listen und Verweise (HLS, concat) gelesen zu bekommen, wäre ein Weg an fremde Dateien."""
    for body in (f"#EXTM3U\n#EXTINF:2,\nfile://{small}\n", f"ffconcat version 1.0\nfile '{small}'\n"):
        src = tmp_path / "liste.mov"
        src.write_text(body)
        for box in ("mov", "matroska"):
            with pytest.raises(videoconv.ConvertError):
                convert(src, tmp_path, box)


def test_convert_stops_when_withdrawn(clip, tmp_path):
    src = clip("hd60.mp4", *lavfi("1920x1080", 1, 60), *H264)
    with pytest.raises(videoconv.Gone):
        videoconv._run(["/usr/bin/sleep", "20"], 30, 1000, lambda: False)
    assert src.exists()


# ---------------------------------------------------------------- Austausch zwischen Worker und Dienst


@pytest.fixture
def service(tmp_path, monkeypatch):
    root, stop = tmp_path / "video", threading.Event()
    root.mkdir()
    monkeypatch.setattr(videoconv, "DIR", root)
    t = threading.Thread(target=videoconv.serve, args=(root, stop.is_set, 0.05), daemon=True)
    t.start()
    deadline = time.time() + 5
    while not videoconv.ready() and time.time() < deadline:
        time.sleep(0.02)
    yield root
    stop.set()
    t.join(5)


class Bucket:
    """S3 im Speicher."""

    def __init__(self, source: bytes = b""):
        self.source, self.objects, self.deleted = source, {}, []

    def stream(self, key):
        assert key.endswith("/source")
        return iter([self.source[:5], self.source[5:40], self.source[40:]]), {}

    def put(self, key, data, mime):
        self.objects[key.rsplit("/", 1)[1]] = (data, mime)

    def put_stream(self, key, chunks, size, mime):
        data = b"".join(chunks)
        assert len(data) == size
        self.objects[key.rsplit("/", 1)[1]] = (data, mime)


def through(bucket: Bucket, seconds: int = 10, **kw) -> dict:
    return videos.convert(bucket, uuid7(), len(bucket.source), seconds, lambda: None, **kw)


def leftovers(root) -> list[str]:
    return [str(p) for sub in ("in", "out") for p in (root / sub).iterdir()]


def test_exchange_with_the_service(service, small, clip):
    b = Bucket(small.read_bytes())
    res = through(b)
    assert res["status"] == "ok" and (res["width"], res["height"]) == (320, 240)
    assert set(b.objects) == {"full", "preview"}
    assert b.objects["full"][1] == "video/mp4" and res["size"] == len(b.objects["full"][0])
    assert b.objects["preview"][0][8:12] == b"WEBP"
    long = clip("lang.mp4", *lavfi("160x120", 13, 5), *H264)
    assert through(Bucket(long.read_bytes())) == {"status": "too_long"}
    assert through(Bucket(small.read_bytes()[:3000])) == {"status": "failed"}
    assert through(Bucket(b"kein Video" * 20)) == {"status": "failed"}
    assert leftovers(service) == []


def test_exchange_gives_up_and_cleans_up(service, small, monkeypatch):
    with pytest.raises(videos.Retry):
        through(Bucket(small.read_bytes()), wait=-1)  # Frist schon vorbei

    def gone() -> None:
        raise videos.Withdrawn

    with pytest.raises(videos.Withdrawn):  # Nachricht gelöscht, während die Quelle noch lädt
        videos.convert(Bucket(small.read_bytes()), uuid7(), 1, 10, gone)
    monkeypatch.setattr(videos, "MIN_FREE", 1 << 60)
    with pytest.raises(videos.Retry, match="Platz"):
        through(Bucket(small.read_bytes()))
    monkeypatch.setattr(videoconv, "KEEP_S", 0)  # was im letzten Moment noch fertig wurde
    deadline = time.time() + 10
    while leftovers(service) and time.time() < deadline:  # der Dienst bricht ab, sobald die Eingabe weg ist
        time.sleep(0.1)
    assert leftovers(service) == []


@pytest.fixture
def hostile(tmp_path, monkeypatch):
    """Ein übernommener Dienst: legt statt des Ergebnisses ab, was der Test vorgibt."""
    videoconv.setup(tmp_path)
    monkeypatch.setattr(videoconv, "DIR", tmp_path)
    monkeypatch.setattr(videoconv, "ready", lambda: True)

    def play(act) -> None:
        def run() -> None:
            deadline = time.time() + 10
            while time.time() < deadline:
                for p in (tmp_path / "in").iterdir():
                    if m := videoconv.NAME.match(p.name):
                        act(tmp_path / "out", m[1])
                        return
                time.sleep(0.01)
        threading.Thread(target=run, daemon=True).start()

    return play


FINE = json.dumps({"width": 320, "height": 240, "duration_ms": 2000})


@pytest.mark.parametrize("answer", ["", "[]", "{}", "null", '{"width": 0, "height": 1, "duration_ms": 5}',
                                    '{"width": 99999, "height": 1, "duration_ms": 5}',
                                    '{"width": 10, "height": 10, "duration_ms": 999999}', '{"error": "<script>"}'])
def test_service_answers_are_not_trusted(hostile, small, answer):
    hostile(lambda out, fid: (out / f"{fid}.json").write_text(answer))
    b = Bucket(small.read_bytes())
    assert through(b, wait=5) == {"status": "failed"} and b.objects == {}


def test_service_cannot_redirect_the_worker(hostile, small, tmp_path):
    secret = tmp_path / "geheim"
    secret.write_bytes(small.read_bytes())

    def links(out, fid) -> None:
        (out / f"{fid}.mp4").symlink_to(secret)
        (out / f"{fid}.png").symlink_to(secret)
        (out / f"{fid}.json").write_text(FINE)

    def no_video(out, fid) -> None:
        (out / f"{fid}.mp4").write_bytes(b"<html>" * 20)
        (out / f"{fid}.png").write_bytes(b"\x89PNG")
        (out / f"{fid}.json").write_text(FINE)

    for act in (links, no_video):
        hostile(act)
        b = Bucket(small.read_bytes())
        assert through(b, wait=5) == {"status": "failed"} and b.objects == {}
    assert secret.exists()


# ---------------------------------------------------------------- Erkennen, Konfiguration, Verfügbarkeit


def test_container_by_content():
    def box(kind: bytes, brand: bytes = b"") -> bytes:
        return b"\0\0\0\x20" + kind + brand + b"\0" * 20

    assert [videos.container(box(b"ftyp", x)) for x in (b"qt  ", b"isom", b"mp42", b"3gp4")] == ["mov"] * 4
    assert videos.container(box(b"moov")) == "mov" and videos.container(b"\x1a\x45\xdf\xa3" + b"\0" * 30) == "mkv"
    for other in (box(b"ftyp", b"heic"), box(b"ftyp", b"avif"), box(b"ftyp", b"M4A "), PDF, b"RIFF0000AVI ", b""):
        assert videos.container(other) is None


def test_limits_follow_the_allowed_duration():
    assert videos.max_bytes(10) == 200 * videos.MB  # auch kurze 4K-Videos passen
    assert videos.max_bytes(30) == 600 * videos.MB
    assert videos.max_bytes(300) == videos.MAX_UPLOAD


def test_module_is_off_by_default_and_needs_the_service(monkeypatch):
    monkeypatch.setattr(videoconv, "ready", lambda: True)
    club = SimpleNamespace(modules=[])
    assert "videos" in club_config.DEFAULT_OFF
    on = {"modules": {"videos": True}}
    if "attachments" not in club_config.unavailable():
        assert club_config.modules({}, club)["videos"] is False
        assert club_config.modules(on, club)["videos"] is True
        assert club_config.modules({"modules": {"videos": True, "attachments": False}}, club)["videos"] is False
        monkeypatch.setattr(videoconv, "ready", lambda: False)
        assert club_config.unavailable() == {"videos": club_config.NO_VIDEO}
    assert club_config.modules(on, club)["videos"] is (videoconv.ready() and files.enabled())
    assert (club_config.video_seconds({}), club_config.video_parallel({})) == (30, 1)
    assert club_config.video_seconds({"videos": {"max_seconds": 60}}) == 60


def test_ready_needs_a_fresh_sign_of_life(tmp_path, monkeypatch):
    monkeypatch.setattr(videoconv, "DIR", tmp_path)
    assert not videoconv.ready()
    (tmp_path / "ready").touch()
    assert videoconv.ready()
    old = time.time() - videoconv.READY_S - 1
    os.utime(tmp_path / "ready", (old, old))
    assert not videoconv.ready()


def test_preview_text():
    assert attachment_preview(["video"]) == "🎬 Video"
    assert attachment_preview(["video", "video"], "en") == "🎬 2 videos"
    assert attachment_preview(["video", "image"]) == "📎 2 Anhänge"


def test_urls_only_after_conversion(monkeypatch):
    from clubforge import storage

    a = SimpleNamespace(id=uuid7(), file_id=uuid7(), kind="video", owner_type="message", mime="video/mp4",
                        name="abfahrt.mp4", has_preview=False, original_mime=None, video_status="pending")
    for presign in (True, False):
        cfg = raw_settings(presign)
        monkeypatch.setattr(files, "settings", cfg)
        monkeypatch.setattr(storage, "settings", cfg)
        for status in ("pending", "converting", "failed", "too_long"):
            a.video_status = status
            with pytest.raises(Problem) as e:
                files.file_url(a, "full", False)
            assert (e.value.status, e.value.code) == (409, "video_not_ready")
        a.video_status = "ok"
        with pytest.raises(Problem) as e:  # die Quelle nie, auch danach nicht
            files.file_url(a, "source", True)
        assert e.value.code == "invalid_variant"
        play, exp = files.file_url(a, "full", False)
        assert 600 < exp.timestamp() - time.time() <= 900  # Springen und Pausen, aber nach dem Entfernen bald vorbei
        saved, _ = files.file_url(a, "full", True)
        still, short = files.file_url(a, "preview", False)
        assert short.timestamp() - time.time() < 400
        if presign:
            assert "disposition" not in play and "response-content-type=video%2Fmp4" in play
            assert "abfahrt.mp4" in saved and "response-content" not in still


# ---------------------------------------------------------------- Stack: Upload, Rechte, Kontingent


@pytest.fixture
def module(client, owner, s3):
    """Schaltet das Modul für den Test ein und stellt danach den alten Stand her."""
    keys = ("modules", "videos")
    with owner.connect() as c:
        before = {r.key: r.value for r in c.execute(text("SELECT key, value FROM club_setting WHERE key = ANY(:k)"),
                                                    {"k": list(keys)})}

    def put(key: str, value: dict):
        return cmd(client, ADA, "config.set", {"key": key, "value": value})

    ok(put("modules", {**(before.get("modules") or {}), "videos": True}))
    yield put
    for k in keys:
        ok(put(k, before[k]) if k in before else cmd(client, ADA, "config.unset", {"key": k}))


@pytest.fixture
def stack(module):
    """Der Dienst `video` des Stacks läuft (Volume auch hier eingehängt)."""
    if not videoconv.ready():
        pytest.skip("Dienst video läuft nicht (deploy/videos.sh)")
    return module


def upload_video(client, who: UUID, data: bytes, name: str = "Abfahrt.MOV", **headers) -> httpx.Response:
    r = client.post("/api/v1/files/videos", params={"name": name}, content=data,
                    headers={"Authorization": f"Bearer {token_for(who)}", **headers})
    if r.status_code == 201:
        FILES.append(UUID(r.json()["file_id"]))
    return r


def test_upload_needs_the_module(client, owner, s3, small, module):
    ok(module("modules", {"videos": False}))
    r = upload_video(client, MIA, small.read_bytes())
    assert r.status_code == 403 and r.json()["code"] == "module_disabled"


def test_upload_rejections(client, stack, small):
    data = small.read_bytes()
    assert client.post("/api/v1/files/videos", content=data).status_code == 401
    r = upload_video(client, MIA, PDF)
    assert r.status_code == 415 and "MP4" in r.json()["detail"]
    head = {"Authorization": f"Bearer {token_for(MIA)}"}
    # ohne Länge (gestückelt) und mit zu großer Länge: abgelehnt, bevor etwas gelesen wird
    r = client.post("/api/v1/files/videos", content=iter([data]), headers=head)
    assert r.status_code == 411, r.text
    api = urlsplit(API)
    raw = HTTPConnection(api.hostname, api.port, timeout=20)
    raw.putrequest("POST", "/api/v1/files/videos")
    for k, v in {**head, "Content-Length": str(700 * videos.MB)}.items():
        raw.putheader(k, v)
    raw.endheaders()
    r = raw.getresponse()
    assert r.status == 413 and "600 MB" in json.loads(r.read())["detail"]
    raw.close()
    # über den Weg für Dateien geht weiterhin kein Video
    assert upload(client, MIA, data, "film.mp4").status_code == 415
    for bad in ({"max_seconds": 5}, {"max_seconds": 301}, {"parallel": 0}, {"parallel": 5}, {"fps": 1}):
        assert code(stack("videos", bad)) == "invalid_config"


def test_quota_for_open_videos(client, owner, stack, small):
    many = [fake_file(owner, EVA) for _ in range(files.QUOTA_VIDEOS)]
    try:
        with owner.begin() as c:
            c.execute(text("""UPDATE file SET kind = 'video', video_status = 'pending', size = 30000000
                              WHERE id = ANY(:f)"""), {"f": many})
        r = upload_video(client, EVA, small.read_bytes())
        assert r.status_code == 429 and r.json()["code"] == "upload_quota"
        assert upload(client, EVA, PDF, "geht.pdf").status_code == 201  # 300 MB Videos sperren die Dateien nicht
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": many[1:]})
            c.execute(text("UPDATE file SET size = :s WHERE id = :f"), {"s": 2 * files.GB, "f": many[0]})
        r = upload_video(client, EVA, small.read_bytes())
        assert r.status_code == 429 and "ältere Anhänge" in r.json()["detail"]  # Speicher je Person zählt Videos mit
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": many})


def test_only_in_chats(client, owner, stack, small):
    fid = UUID(upload_video(client, TOM, small.read_bytes()).json()["file_id"])
    nid, r = create_news(TOM, client, publish="now")
    ok(r)
    from .test_attachments import NEWS

    NEWS.append(nid)
    r = add(client, TOM, fid, "news_post", nid)
    assert r.status_code == 422 and r.json()["detail"] == "Videos gibt es nur im Chat"


def status_is(owner, aid: UUID, status: str) -> bool:
    return wait_for(owner, "SELECT 1 FROM attachment WHERE id = :a AND video_status = :s", 60, a=aid, s=status)


def test_from_upload_to_playback(client, owner, rudel, stack, small):
    data = small.read_bytes()
    r = upload_video(client, MIA, data, "../Abfahrt.MOV")
    assert r.status_code == 201, r.text
    up = r.json()
    assert (up["kind"], up["mime"], up["name"], up["size"]) == ("video", "video/mp4", "Abfahrt.mp4", len(data))
    fid, aid = UUID(up["file_id"]), uuid7()
    f = one(owner, "SELECT video_status, variants, size FROM file WHERE id = :f", f=fid)
    assert tuple(f) == ("pending", ["source"], len(data))  # nicht angehängt: der Worker lässt es liegen
    _, r = send(client, MIA, channel_of(owner, rudel), "", attachments=[{"id": str(aid), "file_id": str(fid)}])
    ok(r)
    first = file_url(client, TOM, aid)
    assert first.status_code in (200, 409)
    assert status_is(owner, aid, "ok")
    a = one(owner, "SELECT kind, width, height, duration_ms, size, has_preview, mime FROM attachment WHERE id = :a",
            a=aid)
    assert (a.kind, a.width, a.height, a.has_preview, a.mime) == ("video", 320, 240, True, "video/mp4")
    assert 1900 <= a.duration_ms <= 2200
    assert file_url(client, EVA, aid).status_code == 404  # sieht den Chat nicht

    url = file_url(client, TOM, aid).json()["url"]
    r = fetch(client, url)
    assert r.status_code == 200 and r.headers["content-type"] == "video/mp4" and len(r.content) == a.size
    if not files.settings.s3.presign:
        assert r.headers["accept-ranges"] == "bytes" and "content-disposition" not in r.headers
        assert "sandbox" in r.headers["content-security-policy"] and r.headers["x-content-type-options"] == "nosniff"
        path = urlsplit(url).path + "?" + urlsplit(url).query
        for ask, part in (("bytes=0-1", r.content[:2]), (f"bytes={a.size - 5}-", r.content[-5:]),
                          ("bytes=-3", r.content[-3:])):  # Safari fragt zuerst nach zwei Bytes
            p = client.get(path, headers={"Range": ask})
            assert (p.status_code, p.content) == (206, part), ask
            assert p.headers["content-range"].endswith(f"/{a.size}")
        assert client.get(path, headers={"Range": "bytes=0-1,5-6"}).status_code == 200
        assert client.get(path, headers={"Range": f"bytes={a.size + 10}-"}).status_code == 416
    still = fetch(client, file_url(client, TOM, aid, variant="preview").json()["url"])
    assert still.content[8:12] == b"WEBP"
    saved = fetch(client, file_url(client, TOM, aid, download=1).json()["url"])
    assert "Abfahrt.mp4" in saved.headers["content-disposition"] and GPS.encode() not in saved.content

    # die Quelle ist weg, das Kontingent zählt das Ergebnis
    assert wait_for(owner, "SELECT 1 FROM file WHERE id = :f AND NOT variants ? 'source'", 20, f=fid)
    assert one(owner, "SELECT size FROM file WHERE id = :f", f=fid).size == a.size
    s3c = Client()
    assert not s3c.exists(files.object_key(fid, "source")) and s3c.exists(files.object_key(fid, "full"))

    # gelöscht wie jeder andere Anhang
    ok(cmd(client, MIA, "attachment.remove", {"attachment_id": str(aid)}))
    assert purge_after(owner, fid) is not None
    assert files.purge_files(only=[fid]) == 1
    assert not s3c.exists(files.object_key(fid, "full")) and not s3c.exists(files.object_key(fid, "preview"))


def test_too_long_and_broken_videos_end_visibly(client, owner, rudel, stack, small, clip):
    ok(stack("videos", {"max_seconds": 10, "parallel": 2}))
    conv, got = channel_of(owner, rudel), {}
    long = clip("lang.mp4", *lavfi("160x120", 13, 5), *H264)
    for want, data in (("too_long", long.read_bytes()), ("failed", small.read_bytes()[:3000])):
        fid, aid = UUID(upload_video(client, MIA, data).json()["file_id"]), uuid7()
        ok(add(client, MIA, fid, "message", message(client, MIA, conv), aid))
        got[want] = (fid, aid)
    for want, (fid, aid) in got.items():
        assert status_is(owner, aid, want), want
        assert file_url(client, MIA, aid).status_code == 409
        assert wait_for(owner, "SELECT 1 FROM file WHERE id = :f AND variants = '[]' AND size = 0", 20, f=fid)
        assert not Client().exists(files.object_key(fid, "source"))


def test_reported_video(client, owner, rudel, stack, small, reporter):
    fid, aid = UUID(upload_video(client, MIA, small.read_bytes()).json()["file_id"]), uuid7()
    ok(add(client, MIA, fid, "message", message(client, MIA, channel_of(owner, rudel)), aid))
    assert status_is(owner, aid, "ok")
    ok(report(client, reporter, aid))
    rid = report_id("attachment", aid, reporter)
    r = client.get(f"/api/v1/reports/{rid}", headers={"Authorization": f"Bearer {token_for(TOM)}"})
    assert r.status_code == 200, r.text
    cur = r.json()["current"]
    assert (cur["kind"], cur["status"]) == ("video", "ok")
    assert fetch(client, cur["url"]).headers["content-type"] == "video/mp4"


# ---------------------------------------------------------------- Ausgeblendet: gemeldet oder noch nicht freigegeben


def fake_clip(owner, who: UUID, status: str = "ok") -> UUID:
    """Datei wie nach dem Umwandeln, ohne den Dienst; die Objekte in S3 sind nur Platzhalter."""
    fid = fake_file(owner, who)
    for variant, data, mime in (("full", b"0123456789", "video/mp4"), ("preview", b"RIFF0000WEBP", "image/webp")):
        Client().put(files.object_key(fid, variant), data, mime)
    with owner.begin() as c:
        c.execute(text("""UPDATE file SET kind = 'video', mime = 'video/mp4', name = 'geheim.mp4', video_status = :s,
                            variants = '["full", "preview"]', width = 320, height = 180, duration_ms = 3000
                          WHERE id = :f"""), {"f": fid, "s": status})
    return fid


def fake_video(client, owner, who: UUID, mid: UUID, status: str = "ok") -> UUID:
    aid = uuid7()
    ok(add(client, who, fake_clip(owner, who, status), "message", mid, aid))
    REPORTED.append(aid)  # räumt auch Ereignisse und Protokoll ab
    with owner.begin() as c:  # sonst trägt sie der Worker nach dem Umwandeln ein
        c.execute(text("UPDATE attachment SET duration_ms = 3000 WHERE id = :a"), {"a": aid})
    return aid


def synced_row(who: UUID, aid: UUID, state: str) -> dict:
    """Zeile des Anhangs auf dem Gerät, sobald der Sync diesen Prüfzustand liefert; ohne leere Spalten."""
    deadline = time.time() + 30
    while time.time() < deadline:
        data: dict = {}
        initial_sync(POWERSYNC, token_for(who), data=data)
        row = data.get("attachment", {}).get(str(aid))
        if row and (row.get("review_state") or "ok") == state:
            return {k: v for k, v in row.items() if v is not None}
        time.sleep(0.5)
    raise AssertionError(f"kein Anhang im Zustand {state}: {row}")


def test_reported_video_is_hidden(client, owner, api_engine, rudel, s3, reporter):
    """Wie ein Bild (0061): ab der ersten Meldung sieht und lädt es nur noch, wer es hochgeladen hat, dazu die
    Prüfenden. Ein schon ausgestellter Link endet, der eigene nicht, und auch der Sync verrät der Person nichts."""
    aid = fake_video(client, owner, OLE, message(client, OLE, channel_of(owner, rudel), "Abfahrt"))
    before = synced_row(OLE, aid, "ok")
    links = {who: file_url(client, who, aid).json()["url"] for who in (OLE, MIA)}
    assert fetch(client, links[MIA]).content == b"0123456789"
    ok(report(client, reporter, aid))
    assert state(owner, aid) == "reported"
    assert [sees(api_engine, m, aid) for m in (OLE, MIA, TOM, reporter)] == [True, False, False, False]
    for variant in ("full", "preview"):
        assert file_url(client, MIA, aid, variant=variant).status_code == 404
        assert fetch(client, file_url(client, OLE, aid, variant=variant).json()["url"]).status_code == 200
    if not files.settings.s3.presign:
        assert fetch(client, links[MIA]).status_code == 404
        u = urlsplit(links[OLE])
        assert client.get(f"{u.path}?{u.query}", headers={"Range": "bytes=2-3"}).content == b"23"

    rid = report_id("attachment", aid, reporter)
    cur = client.get(f"/api/v1/reports/{rid}", headers={"Authorization": f"Bearer {token_for(TOM)}"}).json()["current"]
    assert (cur["kind"], cur["status"]) == ("video", "ok") and fetch(client, cur["url"]).content == b"0123456789"
    r = cmd(client, TOM, "attachment.remove", {"attachment_id": str(aid)})
    assert code(r) == "image_in_review" and "Das Video ist ausgeblendet" in r.json()["detail"]

    for who in (OLE, MIA):
        row = synced_row(who, aid, "reported")
        assert set(row) <= HELD_COLUMNS | HELD_VIDEO_COLUMNS, who
        # die eigene Kachel sieht aus wie vorher
        assert {k: row[k] for k in HELD_VIDEO_COLUMNS} == {k: before[k] for k in HELD_VIDEO_COLUMNS}
    ok(dismiss(client, TOM, rid))
    assert state(owner, aid) == "ok" and sees(api_engine, MIA, aid)
    assert synced_row(MIA, aid, "ok")["name"] == "geheim.mp4"


def found(client, who: UUID, aid: UUID) -> dict | None:
    """Treffer der Suche nach dem Dateinamen."""
    r = client.get("/api/v1/search", params={"q": "geheim", "types": "file", "limit": 50},
                   headers={"Authorization": f"Bearer {token_for(who)}"})
    assert r.status_code == 200, r.text
    return next((h for h in r.json()["hits"] if h["id"] == str(aid)), None)


def history(client, who: UUID, conv: UUID, aid: UUID) -> dict | None:
    """Zeile des Anhangs im Verlauf vom Server, ohne leere Spalten."""
    r = client.get(f"/api/v1/conversations/{conv}/messages", headers={"Authorization": f"Bearer {token_for(who)}"})
    assert r.status_code == 200, r.text
    rows = [a for m in r.json()["messages"] for a in m["attachments"] if a["id"] == str(aid)]
    return {k: v for k, v in rows[0].items() if v is not None} if rows else None


def test_uploader_sees_no_difference_after_a_report(client, owner, rudel, s3, reporter):
    """Kachel, Abspielen, Herunterladen und Suche: gemeldet genau wie vorher."""
    chan = channel_of(owner, rudel)
    aid = fake_video(client, owner, OLE, message(client, OLE, chan, "Abfahrt"))

    def view(state_: str) -> dict:
        out: dict = {"suche": found(client, OLE, aid)}
        for name, params in (("spielen", {}), ("standbild", {"variant": "preview"}), ("laden", {"download": True})):
            r = file_url(client, OLE, aid, **params)
            assert r.status_code == 200, r.text
            got = fetch(client, r.json()["url"])
            query = {k: v for k, v in parse_qs(urlsplit(r.json()["url"]).query).items()
                     if k in ("f", "v", "d", "n", "h")}
            headers = {k: v for k, v in got.headers.items() if k.startswith("content") or k == "accept-ranges"}
            out[name] = (got.status_code, got.content, query, headers)
        tile = (HELD_COLUMNS | HELD_VIDEO_COLUMNS) - {"review_state"}
        for name, row in (("kachel", synced_row(OLE, aid, state_)), ("verlauf", history(client, OLE, chan, aid))):
            out[name] = {k: row.get(k) for k in tile}
        return out

    before = view("ok")
    assert before["spielen"][:2] == (200, b"0123456789") and before["kachel"]["duration_ms"] == 3000
    assert before["suche"]["title"] == "Video" and "geheim" not in json.dumps(before["suche"])
    ok(report(client, reporter, aid))
    assert state(owner, aid) == "reported"
    assert view("reported") == before


def test_others_get_only_the_placeholder_columns(client, owner, rudel, s3, reporter):
    """Bei Videos zusätzlich Stand, Dauer und Maße, bei Bildern nichts davon; die Suche findet beide nicht."""
    chan = channel_of(owner, rudel)
    mid, photo = message(client, OLE, chan, "beides"), uuid7()
    video = fake_video(client, owner, OLE, mid)
    ok(add(client, OLE, fake_file(owner, OLE, "image"), "message", mid, photo))
    assert found(client, MIA, video)["title"] == "Video" and history(client, MIA, chan, video)["name"] == "geheim.mp4"
    ok(report(client, reporter, mid, "message"))
    for who in (MIA, TOM):
        assert set(synced_row(who, video, "reported")) == HELD_COLUMNS | HELD_VIDEO_COLUMNS
        assert set(synced_row(who, photo, "reported")) == HELD_COLUMNS
        # der Verlauf vom Server lässt die Zeile ganz weg
        assert found(client, who, video) is None and history(client, who, chan, video) is None
        assert history(client, who, chan, photo) is None
        for variant in ("full", "preview"):
            assert file_url(client, who, video, variant=variant).status_code == 404


def test_notifications_never_name_the_file(client, owner, s3):
    """Glocke, Push und Mail nennen ein Video ohne Text nur „Video“; hier als Antwort, sonst gäbe es keine Glocke."""
    conv, r = new_dm(client, OLE, [MIA, TOM])
    ok(r)
    first, mid = message(client, MIA, conv, "Zeig mal"), uuid7()
    clip = {"id": str(uuid7()), "file_id": str(fake_clip(owner, OLE))}
    ok(cmd(client, OLE, "message.send", {"id": str(mid), "conversation_id": str(conv), "body": "",
                                         "reply_to_id": str(first), "attachments": [clip]}))
    wait_dispatched(owner, conv)
    with owner.connect() as c:
        rows = c.execute(text("""SELECT 'glocke' AS way, title, body, to_jsonb(n)::text AS t FROM notification n
                                 WHERE message_id = :m
                                 UNION ALL SELECT channel, title, body, to_jsonb(d)::text FROM notification_delivery d
                                 WHERE message_id = :m"""), {"m": mid}).all()
    assert {"glocke", "push"} <= {r.way for r in rows}
    assert all(r.body == "🎬 Video" and "geheim" not in r.t for r in rows)
    m = mail.build_mail(to="mia@example.org", member_id=MIA, rule_key="mention", title=rows[0].title, body=rows[0].body,
                        target_url=f"/chats/{conv}")
    text_ = m.get_body(("plain",)).get_content()
    assert "🎬 Video" in text_ and "geheim" not in str(m["Subject"]) + text_


def test_report_of_the_message_hides_its_video(client, owner, rudel, s3, reporter):
    mid = message(client, OLE, channel_of(owner, rudel), "mit Video")
    aid = fake_video(client, owner, OLE, mid)
    ok(report(client, reporter, mid, "message"))
    assert state(owner, aid) == "reported"
    ok(dismiss(client, TOM, report_id("message", mid, reporter)))
    assert state(owner, aid) == "ok"


def test_videos_wait_for_approval(client, owner, api_engine, rudel, s3, approval):
    """„Erst nach Freigabe“ gilt auch für Videos. Freigeben geht erst nach dem Umwandeln, vorher könnte niemand
    beurteilen, was erscheint."""
    with owner.begin() as lock:  # der Worker des Stacks nimmt sich solange kein Video
        lock.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))
        aid = fake_video(client, owner, OLE, message(client, OLE, channel_of(owner, rudel), "wartet"), "pending")
        assert state(owner, aid) == "pending"
        assert sees(api_engine, OLE, aid) and not sees(api_engine, MIA, aid)

        def entry() -> dict:
            r = client.get("/api/v1/image-approvals", headers={"Authorization": f"Bearer {token_for(TOM)}"})
            assert r.status_code == 200, r.text
            return next(i for i in r.json()["images"] if i["id"] == str(aid))

        assert (entry()["kind"], entry()["status"], entry()["url"]) == ("video", "pending", None)
        r = cmd(client, TOM, "image.approve", {"attachment_id": str(aid)})
        assert code(r) == "video_not_ready" and state(owner, aid) == "pending"
        with api_engine.begin() as c:  # auch die Datenbank lässt es nicht zu
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
            assert c.execute(text("SELECT cf_decide_image(:a, true)"), {"a": aid}).scalar_one() is False
        with owner.begin() as c:
            for t, col in (("file", "file_id"), ("attachment", "id")):
                c.execute(text(f"""UPDATE {t} SET video_status = 'ok'
                                   WHERE id = (SELECT {col} FROM attachment WHERE id = :a)"""), {"a": aid})
    assert fetch(client, entry()["url"]).content == b"0123456789"
    assert file_url(client, MIA, aid).status_code == 404
    wait_dispatched(owner, aid)
    # nur Einträge seit diesem Video: Die Glocke früherer Tests kann nach deren Aufräumen eintreffen
    with owner.connect() as c:
        titles = c.execute(text("""SELECT n.title FROM notification n JOIN attachment a ON a.id = :a
                                   WHERE n.member_id = :m AND n.type = 'image_pending'
                                     AND n.created_at >= a.created_at"""),
                           {"a": aid, "m": TOM}).scalars().all()
    assert "Video wartet auf Freigabe" in titles
    ok(cmd(client, TOM, "image.approve", {"attachment_id": str(aid)}))
    assert state(owner, aid) == "ok" and file_url(client, MIA, aid).status_code == 200
    # ablehnen geht auch vor dem Umwandeln
    with owner.begin() as lock:
        lock.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))
        other = fake_video(client, owner, OLE, message(client, OLE, channel_of(owner, rudel), "abgelehnt"), "pending")
        ok(cmd(client, TOM, "image.reject", {"attachment_id": str(other), "reason": "Pytest"}))
        assert attachment(owner, other) is None and str(other) not in waiting(client, TOM)


@pytest.mark.parametrize("status", ["failed", "too_long"])
def test_failed_conversion_leaves_the_approval_list(client, owner, rudel, s3, approval, reporter, status):
    """Ohne Video gibt es nichts freizugeben: Der Eintrag verschwindet, alle sehen den Grund, niemand bekommt eine
    Datei. Ist die Nachricht gemeldet, bleibt das Video ausgeblendet."""
    with owner.begin() as lock:  # der Worker des Stacks nimmt sich solange kein Video
        lock.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))
        mids = [message(client, OLE, channel_of(owner, rudel), t) for t in ("scheitert", "scheitert gemeldet")]
        plain, reported = (fake_video(client, owner, OLE, m, "pending") for m in mids)
        ok(report(client, reporter, mids[1], "message"))
        assert {str(plain), str(reported)} <= waiting(client, TOM)
        with owner.begin() as c:
            for aid in (plain, reported):
                fid = attachment(owner, aid).file_id
                c.execute(text("UPDATE file SET video_status = 'converting' WHERE id = :f"), {"f": fid})
                assert videos._settle(c, fid, status)
    assert not {str(plain), str(reported)} & waiting(client, TOM)
    assert (state(owner, plain), state(owner, reported)) == ("ok", "reported")
    assert synced_row(MIA, plain, "ok")["video_status"] == status
    assert file_url(client, MIA, plain).status_code == 409 and file_url(client, MIA, reported).status_code == 404
    assert cmd(client, TOM, "image.approve", {"attachment_id": str(plain)}).status_code == 404


def test_only_images_and_videos_can_be_held(client, owner, rudel, s3):
    """Die Datenbank lässt den Prüfzustand bei Videos zu, bei anderen Dateien weiterhin nicht."""
    mid, pdf = message(client, OLE, channel_of(owner, rudel), "Datei"), uuid7()
    ok(add(client, OLE, fake_file(owner, OLE), "message", mid, pdf))
    video = fake_video(client, owner, OLE, mid)
    for aid, allowed in ((video, True), (pdf, False)):
        with owner.connect() as c, nullcontext() if allowed else pytest.raises(IntegrityError):
            c.execute(text("UPDATE attachment SET review_state = 'reported' WHERE id = :a"), {"a": aid})


def test_claims_respect_the_parallel_limit_and_stale_ones_return(client, owner, rudel, s3, monkeypatch):
    """Über `video_parallel` hinaus nimmt sich der Worker nichts; was hängen blieb, kommt höchstens dreimal dran. Die
    Zeilen bleiben für den Worker des Stacks unsichtbar (Transaktion ohne Commit)."""
    fids = [fake_file(owner, MIA) for _ in range(3)]
    mid = message(client, MIA, channel_of(owner, rudel))
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))  # Worker des Stacks wartet solange
            c.execute(text("UPDATE file SET kind = 'video', video_status = 'pending' WHERE id = ANY(:f)"), {"f": fids})
            for i, f in enumerate(fids):
                c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name,
                                                          sort, created_by, video_status)
                                  VALUES (:a, :f, 'message', :m, 'video', 'video/mp4', 1, 'v.mp4', :s, :by,
                                          'pending')"""),
                          {"a": uuid7(), "f": f, "m": mid, "s": i, "by": MIA})
            monkeypatch.setattr(videos, "engine", SimpleNamespace(begin=lambda: nullcontext(c)))
            monkeypatch.setattr(club_config, "load", lambda _: {"videos": {"parallel": 2}})
            busy = c.execute(text("""SELECT count(*) FROM file WHERE video_status = 'converting'""")).scalar_one()
            assert busy == 0
            got = [videos._claim()[0] for _ in range(3)]
            assert [g.id if g else None for g in got] == [fids[0], fids[1], None]
            assert videos._settle(c, fids[0], "ok", size=5, width=1, height=1, duration_ms=9)
            assert videos._claim()[0].id == fids[2]
            assert not videos._settle(c, fids[0], "failed")  # schon fertig
            c.execute(text("""UPDATE file SET video_started_at = now() - interval '3 minutes',
                                video_attempts = CASE WHEN id = :last THEN :max ELSE 1 END
                              WHERE id = ANY(:f)"""), {"last": fids[2], "max": videos.ATTEMPTS, "f": fids[1:]})
            videos.release_stale()
            states = [c.execute(text("SELECT video_status FROM file WHERE id = :f"), {"f": f}).scalar() for f in fids]
            assert states == ["ok", "pending", "failed"]
            shown = c.execute(text("SELECT video_status FROM attachment WHERE owner_id = :m ORDER BY sort"),
                              {"m": mid}).scalars().all()
            assert shown == ["ok", "pending", "failed"]
            assert videos._claim()[0] is None  # erst nach einer Pause wieder, sonst reichten Sekunden ohne S3 zum Aus
            c.execute(text("UPDATE file SET video_started_at = now() - interval '3 minutes' WHERE id = :f"),
                      {"f": fids[1]})
            assert videos._claim()[0].id == fids[1]
        finally:
            t.rollback()


def test_a_finished_video_lets_others_go_first(client, owner, rudel, s3, monkeypatch):
    """Wer viele Videos schickt, hält die anderen nicht auf: Auch fertige der letzten Stunde zählen."""
    fids = [fake_file(owner, m) for m in (MIA, MIA, OLE)]
    mid = message(client, MIA, channel_of(owner, rudel))
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))
            # Videos aus anderen Tests derselben Stunde zählten sonst mit
            c.execute(text("""UPDATE file SET video_started_at = NULL, video_status = 'failed'
                              WHERE video_status IS NOT NULL"""))
            for i, f in enumerate(fids):
                c.execute(text("""UPDATE file SET kind = 'video', video_status = 'pending',
                                    created_at = now() + :i * interval '1 second' WHERE id = :f"""), {"f": f, "i": i})
                c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name,
                                                          sort, created_by, video_status)
                                  VALUES (:a, :f, 'message', :m, 'video', 'video/mp4', 1, 'v.mp4', :s, :by,
                                          'pending')"""),
                          {"a": uuid7(), "f": f, "m": mid, "s": i, "by": MIA})
            monkeypatch.setattr(videos, "engine", SimpleNamespace(begin=lambda: nullcontext(c)))
            monkeypatch.setattr(club_config, "load", lambda _: {"videos": {"parallel": 1}})
            order = []
            for _ in fids:
                order.append(videos._claim()[0].id)
                assert videos._settle(c, order[-1], "ok", size=5, width=1, height=1, duration_ms=9)
            assert order == [fids[0], fids[2], fids[1]]
        finally:
            t.rollback()


def test_storage_ranges_and_streams(s3):
    c, key = Client(), f"check/{uuid7()}"
    try:
        c.put_stream(key, iter([b"abc", b"defgh"]), 8, "video/mp4")
        assert c.get(key) == b"abcdefgh"
        chunks, h = c.stream(key, "bytes=2-4")
        assert b"".join(chunks) == b"cde" and h["content-range"] == "bytes 2-4/8"
        with pytest.raises(RangeError):
            c.stream(key, "bytes=50-")
    finally:
        c.delete(key)


def test_attachment_row_for_images_stays_without_status(client, owner, rudel):
    aid = uuid7()
    ok(add(client, MIA, fake_file(owner, MIA, "image"), "message", message(client, MIA, channel_of(owner, rudel)), aid))
    a = attachment(owner, aid)
    assert a.video_status is None and a.duration_ms is None
