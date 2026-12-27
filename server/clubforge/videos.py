"""Videos im Chat (F-CHAT-03 AK7, Modul `videos`, standardmäßig aus).

Ablauf: Die App lädt die Quelle hoch (`POST /api/v1/files/videos`), die API reicht sie als Strom nach S3 durch (Variante
`source`; weder Speicher noch Platte der API fassen sie). Sobald das Video an einer Nachricht hängt, holt der Worker die
Quelle, der Dienst `video` (videoconv.py: ohne Netz, ohne Geheimnisse) macht daraus `full` (MP4, höchstens 720p) und
ein Standbild, danach wird die Quelle gelöscht. Abrufen lässt sie sich nie: Sie enthält noch Ort und Gerät.

- Höchstdauer und wie viele Videos gleichzeitig umgewandelt werden, stellt der Verein ein (`club_config.Videos`); wie
  viele Kerne der Dienst bekommt, bestimmt der Betreiber (`CF_VIDEO_CPUS`).
- Die Dauer steht erst nach dem Umwandeln sicher fest: Zu lange Videos bekommen den Status `too_long`. Die App prüft sie
  vorher selbst, damit niemand umsonst hochlädt.
- Ohne laufenden Dienst nimmt die API keine Videos an (`club_config.unavailable`); wartende bleiben liegen.
"""

import json
import logging
import os
import threading
import time
from collections import Counter
from collections.abc import AsyncIterator, Callable, Iterator
from datetime import timedelta
from uuid import UUID

import httpx
from fastapi import APIRouter, Request
from PIL import Image
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from . import club_config, files, videoconv
from .auth import CurrentPrincipal
from .db import engine, tx
from .errors import Problem, say
from .ids import uuid7
from .pdfrender import RenderError
from .storage import Client, StorageError

log = logging.getLogger("clubforge.videos")
router = APIRouter(prefix="/api/v1")

MB = 1024 * 1024
MAX_UPLOAD = 1024 * MB  # auch in Caddy (`@videos`)
MB_PER_SECOND = 20  # 4K mit 60 Bildern von Actionkameras liegt bei 12 bis 16
UPLOADS_PER_PERSON = 2  # gleichzeitig (je API-Prozess); das Kontingent greift erst danach
SNIFF = 32  # so viele Bytes braucht `container`
STALE = timedelta(minutes=2)  # ohne Lebenszeichen des Workers (HEARTBEAT_S): wieder freigeben
HEARTBEAT_S = 15
ATTEMPTS = 3
RETRY_AFTER = timedelta(minutes=2)  # mal Zahl der Versuche: Ein kurzer Ausfall von S3 kostet kein Video
MIN_FREE = 512 * MB  # so viel Platz bleibt auf der Platte neben den Quellen
_uploading: Counter[UUID] = Counter()


class Retry(Exception):
    """Vorübergehend (Dienst oder Speicher nicht da, kein Platz): später noch einmal, höchstens `ATTEMPTS`-mal."""


class Withdrawn(Exception):
    """Die Datei wurde inzwischen gelöscht."""


def max_bytes(seconds: int) -> int:
    """Größte Quelle zur erlaubten Dauer; auch kurze Videos dürfen 200 MB haben."""
    return min(MAX_UPLOAD, max(200, seconds * MB_PER_SECOND) * MB)


def container(head: bytes) -> str | None:
    """Kürzel für `videoconv.CONTAINERS` am Inhalt erkannt, sonst None."""
    if head.startswith(b"\x1a\x45\xdf\xa3"):  # EBML: Matroska und WebM
        return "mkv"
    box, brand = head[4:8], head[8:12]
    if box == b"ftyp":
        # Fotos (HEIF, AVIF) und reine Tondateien haben denselben Aufbau
        return None if brand in files.HEIF_BRANDS | {b"avif", b"avis", b"M4A ", b"M4B "} else "mov"
    # QuickTime ohne ftyp (ältere Kameras)
    return "mov" if box in (b"moov", b"mdat", b"wide", b"free", b"skip", b"pnot") else None


# ---------------------------------------------------------------- Hochladen


def _limit(member: UUID, size: int) -> None:
    with tx(member) as conn:
        club_config.require_module(conn, "videos")
        top = max_bytes(club_config.video_seconds(club_config.load(conn)))
        if size > top:
            raise Problem(413, "video_too_large", say("detail.video_mb", "Videos dürfen höchstens {max} MB groß sein",
                                                      max=top // MB))
        files._quota(conn, member, size, video=True)


@router.post("/files/videos", status_code=201)
async def upload(request: Request, p: CurrentPrincipal, name: str = "Video") -> dict:
    """Quelle hochladen (nur online, roher Body mit `Content-Length`). Antwort wie `POST /files`; anhängen lässt sie
    sich sofort, abspielen erst nach dem Umwandeln."""
    files._need_s3()
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        size = 0
    if size <= 0:
        raise Problem(411, "length_required", "Die Größe der Datei fehlt")
    if files._failed_recent(p.member_id) >= files.FAILED_MAX:
        raise Problem(429, "upload_quota", "Zu viele abgelehnte Uploads, bitte später noch einmal versuchen")
    await run_in_threadpool(_limit, p.member_id, size)
    if _uploading[p.member_id] >= UPLOADS_PER_PERSON:
        raise Problem(503, "upload_busy", "Gerade werden zu viele Dateien verarbeitet, bitte gleich noch einmal "
                                          "versuchen")
    _uploading[p.member_id] += 1
    try:
        return await _receive(request, p.member_id, name, size)
    finally:
        _uploading[p.member_id] -= 1
        if not _uploading[p.member_id]:
            del _uploading[p.member_id]


async def _receive(request: Request, member: UUID, name: str, size: int) -> dict:
    stream, head = request.stream(), b""
    async for chunk in stream:
        head += chunk
        if len(head) >= SNIFF:
            break
    if container(head) is None:
        files._note_failed(member)
        raise Problem(415, "unsupported_type", "Dieses Videoformat geht nicht, erlaubt sind MP4, MOV, MKV und WebM")
    file_id, got = uuid7(), len(head)

    async def body() -> AsyncIterator[bytes]:
        nonlocal got
        yield head
        async for chunk in stream:
            got += len(chunk)
            if got > size:
                raise StorageError("mehr Daten als angekündigt")
            yield chunk

    try:
        await Client().aput_stream(files.object_key(file_id, "source"), body(), size, "application/octet-stream")
    except ClientDisconnect:
        raise Problem(400, "upload_aborted", "Der Upload wurde abgebrochen") from None
    except (StorageError, httpx.HTTPError) as e:
        log.error("Upload eines Videos nach S3 fehlgeschlagen: %s", e)
        raise Problem(502, "storage_error", "Die Datei konnte nicht gespeichert werden") from None
    info = {"kind": "video", "mime": "video/mp4", "name": files._with_ext(files.clean_name(name), ".mp4"),
            "width": None, "height": None, "variants": ["source"], "route": None, "video_status": "pending"}
    try:
        await run_in_threadpool(files._insert_file, member, file_id, "attachment", size, info)
    except Problem:
        await run_in_threadpool(files._discard, file_id, info["variants"])
        raise
    return {"file_id": str(file_id), "kind": "video", "mime": info["mime"], "size": size, "name": info["name"],
            "width": None, "height": None, "has_preview": False, "original_size": None, "had_timestamps": False,
            "route": None}


# ---------------------------------------------------------------- Worker: umwandeln


def _settle(conn: Connection, file_id: UUID, status: str, **res) -> bool:
    """Ergebnis eintragen, falls die Datei noch da und noch in Arbeit ist. Die Quelle räumt danach `drop_sources`."""
    p = {"f": file_id, "s": status, "size": res.get("size"), "w": res.get("width"), "h": res.get("height"),
         "d": res.get("duration_ms"), "ok": status == "ok"}
    done = conn.execute(text("""
        UPDATE file SET video_status = :s, size = coalesce(:size, size), width = :w,
          height = :h, duration_ms = :d,
          -- bleibt danach stehen: `_claim` zählt daran, wessen Videos zuletzt dran waren
          video_started_at = CASE WHEN :s = 'pending' THEN now() ELSE video_started_at END,
          variants = CASE WHEN :ok THEN CAST('["full", "preview", "source"]' AS jsonb) ELSE variants END
        WHERE id = :f AND video_status = 'converting'"""), p).rowcount
    if done and status not in ("pending", "converting"):
        conn.execute(text("""UPDATE attachment SET video_status = :s, size = coalesce(:size, size), width = :w,
                               height = :h, duration_ms = :d, has_preview = :ok, updated_at = now()
                             WHERE file_id = :f"""), p)
    return bool(done)


def release_stale() -> None:
    """Hängengeblieben (Worker beendet): wieder freigeben, nach drei Versuchen aufgeben. So legt ein Video, an dem der
    Dienst jedes Mal stirbt, ihn nicht dauerhaft lahm."""
    with engine.begin() as conn:
        for f in conn.execute(text("""SELECT id, video_attempts FROM file
                                      WHERE video_status = 'converting' AND video_started_at < now() - :s
                                      FOR UPDATE SKIP LOCKED"""), {"s": STALE}).all():
            _settle(conn, f.id, "failed" if f.video_attempts >= ATTEMPTS else "pending")


def drop_sources(batch: int = 20) -> int:
    """Quellen fertiger und gescheiterter Videos aus S3 löschen. Scheitert das, bleibt `source` in `variants` stehen und
    der nächste Lauf holt es nach."""
    n = 0
    with engine.begin() as conn:
        for f in conn.execute(text("""SELECT id FROM file WHERE kind = 'video' AND variants ? 'source'
                                        AND video_status IN ('ok', 'failed', 'too_long')
                                      LIMIT :n FOR UPDATE SKIP LOCKED"""), {"n": batch}).all():
            try:
                Client().delete(files.object_key(f.id, "source"))
            except (StorageError, httpx.HTTPError) as e:
                log.warning("Quelle von %s nicht gelöscht: %s", f.id, e)
                continue
            conn.execute(text("""UPDATE file SET variants = variants - 'source',
                                   size = CASE WHEN video_status = 'ok' THEN size ELSE 0 END WHERE id = :f"""),
                         {"f": f.id})
            n += 1
    return n


def _claim():
    """Nächstes angehängtes Video, solange weniger laufen, als der Verein erlaubt. Zuerst, wer in der letzten Stunde
    am wenigsten hatte: Viele Videos einer Person halten die anderen nicht auf."""
    with engine.begin() as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('video_claim'))"))
        cfg = club_config.load(conn)
        f = conn.execute(text("""
            UPDATE file SET video_status = 'converting', video_started_at = now(), video_attempts = video_attempts + 1
            WHERE id = (SELECT f.id FROM file f WHERE f.video_status = 'pending'
                          AND EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id)
                          AND (f.video_started_at IS NULL OR f.video_started_at < now() - f.video_attempts * :r)
                          AND (SELECT count(*) FROM file c WHERE c.video_status = 'converting') < :n
                        ORDER BY (SELECT count(*) FROM file c WHERE c.uploaded_by = f.uploaded_by AND c.id <> f.id
                                    AND c.video_started_at > now() - interval '1 hour'), f.created_at
                        LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id, size, video_attempts"""), {"n": club_config.video_parallel(cfg),
                                                       "r": RETRY_AFTER}).one_or_none()
        return f, club_config.video_seconds(cfg)


def _alive(file_id: UUID) -> None:
    with engine.begin() as conn:
        if not conn.execute(text("""UPDATE file SET video_started_at = now()
                                    WHERE id = :f AND video_status = 'converting'"""), {"f": file_id}).rowcount:
            raise Withdrawn


def _heartbeat(file_id: UUID) -> Callable[[], None]:
    """Gibt eine Funktion, die höchstens alle `HEARTBEAT_S` nachsieht, ob es die Datei noch gibt."""
    last = time.monotonic()

    def beat() -> None:
        nonlocal last
        if time.monotonic() - last >= HEARTBEAT_S:
            _alive(file_id)
            last = time.monotonic()

    return beat


def _source(c: Client, file_id: UUID, beat: Callable[[], None]) -> tuple[str, Iterator[bytes]]:
    """Container und Inhalt der Quelle als Strom."""
    chunks, _ = c.stream(files.object_key(file_id, "source"))
    head = b""
    for chunk in chunks:
        head += chunk
        if len(head) >= SNIFF:
            break
    box = container(head)
    if box is None:
        raise RenderError("Quelle unlesbar")

    def rest() -> Iterator[bytes]:
        yield head
        for chunk in chunks:
            beat()
            yield chunk

    return box, rest()


def _chunks(fd: int, beat: Callable[[], None]) -> Iterator[bytes]:
    while data := os.read(fd, 256 * 1024):
        beat()
        yield data


def _answer(raw: bytes, seconds: int) -> dict:
    """Antwort des Dienstes prüfen: Er gilt als übernehmbar, seine Angaben landen in der Datenbank."""
    try:
        res = json.loads(raw)
        if res.get("error") == "too_long":
            return {"status": "too_long"}
        w, h, d = (int(res[k]) for k in ("width", "height", "duration_ms"))
    except (ValueError, KeyError, TypeError, AttributeError):
        return {"status": "failed"}
    if not (0 < w <= videoconv.MAX_SIDE and 0 < h <= videoconv.MAX_SIDE and 0 < d <= (seconds + 2) * 1000):
        return {"status": "failed"}
    return {"status": "ok", "width": w, "height": h, "duration_ms": d}


def convert(c: Client, file_id: UUID, size: int, seconds: int, beat: Callable[[], None],
            wait: float | None = None) -> dict:
    """Quelle an den Dienst geben, auf das Ergebnis warten und `full` und `preview` nach S3 legen. Liefert `status`,
    Maße, Dauer und Größe."""
    fid = str(file_id)
    try:
        din, dout = files._xdirs(videoconv.DIR)
    except files.PreviewRetry as e:
        raise Retry(str(e)) from None
    part, src, results = f"{fid}.part", None, [f"{fid}.{e}" for e in ("json", "mp4", "png")]
    try:
        fs = os.fstatvfs(din)
        if fs.f_bavail * fs.f_frsize < size + MIN_FREE:
            raise Retry("zu wenig Platz auf der Platte")
        for name in results:
            files._xunlink(name, dout)
        box, data = _source(c, file_id, beat)
        files._xwrite(part, din, data)
        src = f"{fid}.{box}.{seconds}"
        os.replace(part, src, src_dir_fd=din, dst_dir_fd=din)  # ersetzt einen Eintrag am Ziel, folgt ihm nicht
        deadline = time.monotonic() + (wait or videoconv.timeout_s(seconds) + 120)
        while (raw := files._xread(results[0], dout, 1000)) is None:
            if time.monotonic() > deadline or not videoconv.ready():
                raise Retry("der Dienst video antwortet nicht")
            beat()
            time.sleep(0.5)
        res = _answer(raw, seconds)
        if res["status"] != "ok":
            return res
        still = files._xread(results[2], dout, 32 * MB)
        fd = files._xopen(results[1], dout, videoconv.max_output(seconds))
        if still is None or fd is None:
            return {"status": "failed"}
        try:
            res["size"] = os.fstat(fd).st_size
            if container(os.pread(fd, SNIFF, 0)) != "mov":
                return {"status": "failed"}
            im = files._open_image(still)
            if im is None:
                return {"status": "failed"}
            c.put(files.object_key(file_id, "preview"), files._webp(im.convert("RGB"), files.PREVIEW_PX), "image/webp")
            c.put_stream(files.object_key(file_id, "full"), _chunks(fd, beat), res["size"], "video/mp4")
        finally:
            os.close(fd)
        return res
    except (RenderError, Problem, Image.DecompressionBombError) as e:  # Ausgabe des Dienstes unbrauchbar
        log.info("Video %s: %s", fid, e)
        return {"status": "failed"}
    finally:
        # auch die Eingabe: verschwindet sie, bricht der Dienst eine laufende Umwandlung ab
        for name, dfd in ((part, din), *([(src, din)] if src else []), *((r, dout) for r in results)):
            files._xunlink(name, dfd)
        os.close(din)
        os.close(dout)


def convert_next() -> bool:
    """Ein wartendes Video umwandeln; False, wenn keines wartet oder gerade genug laufen."""
    f, seconds = _claim()
    if f is None:
        return False
    c, start = Client(timeout=60), time.monotonic()
    try:
        res = convert(c, f.id, f.size, seconds, _heartbeat(f.id))
    except Withdrawn:
        files._discard(f.id, ("full", "preview"))
        return True
    except FileNotFoundError:
        res = {"status": "failed"}
    except Exception as e:  # noqa: BLE001 – S3 oder Dienst gerade nicht da: später erneut (`RETRY_AFTER`)
        log.warning("Video %s verschoben: %s", f.id, e)
        res = {"status": "failed" if f.video_attempts >= ATTEMPTS else "pending"}
    status = res.pop("status")
    with engine.begin() as conn:
        done = _settle(conn, f.id, status, **res)
    if not done:  # inzwischen gelöscht: `purge_files` kannte die neuen Varianten noch nicht
        files._discard(f.id, ("full", "preview"))
    log.info("Video %s: %s nach %.0f s (%d MB → %s)", f.id, status, time.monotonic() - start, f.size // MB,
             f"{res['size'] / MB:.1f} MB" if status == "ok" else "–")
    return status != "pending"


def loop(stop: Callable[[], bool], first: bool = True, pause: float = 2) -> None:
    """Ein Faden im Worker; `MAX_PARALLEL` davon laufen, wie viele arbeiten, begrenzt `_claim`. Der erste räumt auf."""
    if first:
        files.cleanup_previews(videoconv.DIR)
    tidy = 0.0
    while not stop():
        try:
            if files.enabled():
                if first and time.monotonic() - tidy > 30:
                    tidy = time.monotonic()
                    release_stale()
                    drop_sources()
                if videoconv.ready() and convert_next():
                    drop_sources()
                    continue
        except Exception:
            log.exception("Fehler beim Umwandeln von Videos")
        time.sleep(pause)


def start_threads(stop: Callable[[], bool]) -> None:
    for i in range(videoconv.MAX_PARALLEL):
        threading.Thread(target=loop, args=(stop, i == 0), name=f"video-{i}", daemon=True).start()
