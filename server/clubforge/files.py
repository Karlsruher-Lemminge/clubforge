"""Anhänge, Bilder und Strecken (SPEC.md F-EVT-10/11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04, § 8.7; SPEC-v2 § 4.5).

Ablauf: Die App lädt die Datei online hoch (`POST /api/v1/files`, Rohdaten im Body), der Server prüft den Inhalt
(Magic Bytes, nicht Content-Type), bereinigt ihn und legt die Varianten in S3 ab (Tabelle `file`, nur für die
hochladende Person). `attachment.add` hängt sie danach an einen Besitzer, auch aus der Offline-Warteschlange.

- Bilder: EXIF und GPS weg durch Neukodieren als WebP, gedreht nach EXIF, `full` ≤ 2048 px und `preview` ≤ 512 px.
  Auf Wunsch zusätzlich `original` in voller Auflösung und im Format der Quelle, ebenfalls neu kodiert (`_original`);
  das gibt es nur als Download.
  Profilbilder quadratisch aus der Mitte zugeschnitten, 512 und 128 px (F-MEM-04), ebenso das
  Bild einer Gruppe (F-RUD-05 AK5), das die App schon quadratisch zugeschnitten schickt.
- GPX: bereinigt und beim Upload ausgewertet (`gpx.py`); bösartige Dateien (DTD, Entitäten), Dateien, die kein GPX
  sind, und Strecken über 100.000 Punkte werden abgelehnt. GPX ohne Strecke bleibt als Anhang mit
  `route.status = failed` (F-EVT-11 AK6), neu geschrieben: Gespeichert wird nie, was hochgeladen wurde.
- PDF: die Vorschau der ersten Seite rendert der Worker (`make_previews`, pdftoppm mit Zeit-, Speicher- und
  Größenlimit, ohne Shell), danach `attachment.has_preview`; scheitert es, bleibt die Datei ohne Vorschau.
- Ausliefern: nur neu kodierte Bilder (WebP) und umgewandelte Videos (MP4) inline, alles andere als Download mit dem
  erkannten Typ; durchgereicht zusätzlich mit `nosniff` und einer CSP ohne Skripte (Review: XSS auf dem App-Ursprung).
- Videos (nur im Chat, Modul `videos`): eigener Weg in `videos.py`. Gespeichert ist zuerst die Quelle, die niemand
  abrufen kann; der Worker lässt sie im Dienst `video` umwandeln, danach gibt es `full` (MP4) und `preview`.
- Mengen: Bilder bis 25 Megapixel, höchstens zwei gleichzeitig in Arbeit; je Person höchstens 50 nicht angehängte
  Uploads bzw. 200 MB in 24 Stunden.
- Download: `GET /files/{id}/url` liefert eine 5 Minuten gültige URL ohne Header: vorsigniert zum S3-Endpunkt
  (`CF_S3_PRESIGN`, Hetzner) oder, wenn Clients S3 nicht erreichen (VaultS3 im internen Netz), eine signierte
  API-URL, über die die API die Datei durchreicht. So funktionieren Bild-Tags, native Bilder und Downloads gleich,
  ohne Token in der URL und ohne CORS am Bucket.
- Ohne S3 gibt es keine Anhänge (Manifest `attachments: false`); Upload und Download antworten mit 503.
"""

import asyncio
import hashlib
import hmac
import io
import json
import logging
import os
import re
import stat
import threading
import time
import warnings
from collections import Counter, deque
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal
from urllib.parse import quote, urlencode
from uuid import UUID

import anyio
from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse, Response, StreamingResponse
from PIL import Image, ImageOps, JpegImagePlugin, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text
from starlette.concurrency import run_in_threadpool

from . import authz, club_config, faces, gpx, pdfrender, wordfilter
from . import events as event_cmds
from . import rudel as rudel_cmds
from .auth import CurrentPrincipal
from .chats import _check_can_post, _conversation, _is_moderator
from .config import settings
from .db import engine, tx
from .errors import Problem, say
from .ids import stable, uuid7
from .outbox import emit
from .storage import Client, RangeError, StorageError

log = logging.getLogger("clubforge.files")
router = APIRouter(prefix="/api/v1")

MAX_FILE = 20 * 1024 * 1024  # F-CHAT-03 AK7, F-EVT-10 AK1
MAX_IMAGE = 10 * 1024 * 1024
GB = 1024 * 1024 * 1024
MAX_PIXELS = 25_000_000  # Schutz vor Dekompressionsbomben, geprüft an der Größe im Kopf vor dem Dekodieren
MAX_SCANS = 100  # Durchgänge eines JPEG; üblich sind bis 10, Hunderttausende rechnen minutenlang
FULL_PX, PREVIEW_PX, AVATAR_PX = 2048, 512, (512, 128)
URL_TTL = 300  # SPEC.md § 8.7: 5 Minuten
# Der Player holt Ausschnitte nach, auch nach einer Pause oder beim Springen. So lange spielt ein ausgestellter Link
# auch ein inzwischen entferntes Video ab, deshalb nicht länger
VIDEO_TTL = 900
ORPHAN_AFTER = timedelta(days=7)  # nie angehängt: Zeit für die Offline-Warteschlange
IMAGE_SLOTS = 2  # Bilder und GPX gleichzeitig in Arbeit (Speicher)
SLOT_WAIT_S = 30  # so lange wartet ein Upload auf einen freien Platz, danach 503
QUOTA_FILES, QUOTA_BYTES, QUOTA_WINDOW = 50, 200 * 1024 * 1024, timedelta(hours=24)  # nicht angehängte Uploads
QUOTA_VIDEOS = 10  # für Videos statt der 200 MB, die schon eine Quelle überschreitet
# Abgelehnte Uploads kosten Rechenzeit, legen aber keine Zeile an: eigenes Limit je Person (je API-Prozess)
FAILED_MAX, FAILED_WINDOW_S = 30, 15 * 60
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
warnings.simplefilter("error", Image.DecompressionBombWarning)  # über MAX_PIXELS ist ein Fehler, keine Warnung
_image_slots = threading.BoundedSemaphore(IMAGE_SLOTS)
_upload_slots: anyio.Semaphore | None = None  # im Event-Loop: Warten belegt keinen Faden des Threadpools
_failed: dict[UUID, deque[float]] = {}
# Gesichtsprüfungen je Person im selben Zeitraum: Sie hinterlassen nichts, woran das Kontingent sie zählen könnte
FACE_MAX = 60
_face_checks: dict[UUID, deque[float]] = {}
# Gleichzeitige Uploads: Jeder hält bis zu 20 MB im Speicher, schon bevor ein Kontingent zählt (je API-Prozess)
RECEIVE_PER_PERSON, RECEIVE_ALL, READ_S = 3, 16, 300
_receiving: Counter[UUID] = Counter()
# Alle Uploads je Person im selben Zeitraum: Verwerfen gibt das Kontingent frei, die Arbeit war trotzdem da
RECEIVED_MAX = 150
_received: dict[UUID, deque[float]] = {}
CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
INLINE = ("image/webp", "video/mp4")  # erzeugt der Server selbst; alles andere nur als Download
RANGE = re.compile(r"^bytes=(\d+-\d*|-\d+)$")

# Grenzen je Besitzer (SPEC.md F-CHAT-03 AK7, F-EVT-10 AK1, F-EVT-11 AK1, F-NEWS-01 AK1)
LIMITS = {"message": 10, "event": 10, "occurrence": 10, "news_post": 20, "member": 1, "rudel": 1}
MAX_ROUTES, MAX_NEWS_IMAGES = 5, 10

OFFICE = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".odt": "application/vnd.oasis.opendocument.text",
    ".ods": "application/vnd.oasis.opendocument.spreadsheet",
    ".odp": "application/vnd.oasis.opendocument.presentation",
}
OLE = {".doc": "application/msword", ".xls": "application/vnd.ms-excel", ".ppt": "application/vnd.ms-powerpoint"}
MAX_SEGMENTS = 5_000
JPEG = ("JPEG", "MPO")  # MPO: JPEG mit mehreren Bildern (manche Handykameras), es zählt das erste
IMAGE_FORMATS = {*JPEG, "PNG", "WEBP", "GIF"}
ORIENTATION = 0x0112  # EXIF

OwnerType = Literal["event", "occurrence", "message", "news_post", "member", "rudel"]
# Besitzer mit einem einzigen, quadratischen Bild (`purpose = avatar`): ein neues ersetzt das alte
AVATAR_OWNERS = ("member", "rudel")


def enabled() -> bool:
    return settings.s3.enabled


def _need_s3() -> None:
    if not enabled():
        raise Problem(503, "attachments_off", "Anhänge sind auf diesem Server nicht eingerichtet")


def object_key(file_id: UUID, variant: str) -> str:
    """`files/{yyyy}/{mm}/{file_id}/{variant}` (SPEC.md § 8.7); Jahr und Monat aus dem Zeitstempel der UUIDv7, damit
    der Download die Tabelle `file` nicht braucht. Deterministische IDs (Testverein) liegen unter `files/seed/`."""
    if file_id.version != 7:
        return f"files/seed/{file_id}/{variant}"
    at = datetime.fromtimestamp(int(file_id.hex[:12], 16) / 1000, UTC)
    return f"files/{at:%Y}/{at:%m}/{file_id}/{variant}"


def clean_name(name: str) -> str:
    """Ohne Pfad, Steuer- und Format-Steuerzeichen (Bidi-Overrides lassen „fdp.exe“ wie „exe.pdf“ aussehen)."""
    name = name.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    name = re.sub(r"[\x00-\x1f\x7f/\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]", "", name).strip().strip(".")
    return (name or "Datei")[:200]


def _ext(name: str) -> str:
    return ("." + name.rsplit(".", 1)[-1].lower()) if "." in name else ""


def _stem(name: str) -> str:
    return name.rsplit(".", 1)[0] if "." in name else name


def _with_ext(name: str, ext: str) -> str:
    """Endung passend zum erkannten Typ."""
    return name if _ext(name) == ext else _stem(name)[:195] + ext


# ---------------------------------------------------------------- Verarbeitung


def _webp(im: Image.Image, box: int) -> bytes:
    im = im.copy()
    im.thumbnail((box, box), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    im.save(out, "WEBP", quality=82, method=4, exif=b"", xmp=b"")  # ausdrücklich ohne EXIF und XMP (GPS)
    return out.getvalue()


# Unter C0 gibt es keine Abschnitte: libjpeg sucht dort nach der nächsten Marke weiter, dahinter zählen Durchgänge also
_MARKER = re.compile(rb"\xff[^\x00-\xbf\xd0-\xd7\xff]")


def endless_scans(data: bytes) -> bool:
    """Mehr Durchgänge (oder Abschnitte) als jedes echte JPEG hat? Gezählt wird bis zum Ende des ersten Bildes, denn
    Handys hängen Vorschauen und kurze Videos an, in denen dieselben Bytes zufällig vorkommen."""
    pos, scans = 2, 0
    for _ in range(MAX_SEGMENTS):
        m = _MARKER.search(data, pos)
        if m is None or m[0] == b"\xff\xd9":
            return False
        scans += m[0] == b"\xff\xda"
        if scans > MAX_SCANS:
            return True
        pos = m.end() + int.from_bytes(data[m.end():m.end() + 2], "big")
    return True


def _read_image(data: bytes, small: bool = True) -> Image.Image | None:
    """Prüft Format und Maß am Kopf und dekodiert, mit `small` nur so groß wie für `full` nötig."""
    too_large = Problem(422, "image_too_large",
                        say("detail.image_pixels", "Das Bild hat mehr als {max} Megapixel",
                            max=MAX_PIXELS // 1_000_000))
    try:
        im = Image.open(io.BytesIO(data))
        if im.format not in IMAGE_FORMATS:
            return None
        if im.width * im.height > MAX_PIXELS:  # vor dem Dekodieren
            raise too_large
        if im.format in JPEG and endless_scans(data):
            raise Problem(422, "invalid_file", "Das Bild ist beschädigt")
        if small and im.format in JPEG:
            im.draft("RGB", (FULL_PX, FULL_PX))  # verkleinert dekodieren, wo JPEG es kann
        im.load()
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise too_large from None
    except UnidentifiedImageError:
        return None
    except (OSError, SyntaxError, ValueError) as e:
        raise Problem(422, "invalid_file", "Das Bild ist beschädigt") from e
    return im


def _open_image(data: bytes) -> Image.Image | None:
    im = _read_image(data)
    if im is None:
        return None
    im = ImageOps.exif_transpose(im)
    return im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")


def _lossless_webp(data: bytes) -> bool:
    """Welcher Bild-Chunk kommt zuerst: `VP8L` (verlustfrei) oder `VP8 `? Davor können Farbprofil und Alpha stehen."""
    pos = 12
    while pos + 8 <= len(data):
        kind, size = data[pos:pos + 4], int.from_bytes(data[pos + 4:pos + 8], "little")
        if kind in (b"VP8L", b"VP8 "):
            return kind == b"VP8L"
        pos += 8 + size + size % 2
    return False


def _original(data: bytes) -> tuple[bytes, str, str] | None:
    """Volle Auflösung im Format der Quelle (Bytes, Typ, Endung), neu kodiert ohne Metadaten außer dem Farbprofil.
    `None`: Dieses Bild hat kein Original (GIF, Animation), es bleibt bei `full`.

    Die Pixel werden nicht gedreht, die Drehmarke bleibt: Gedreht passt JPEG nicht mehr in sein 8×8-Raster und verliert
    beim Kodieren deutlich mehr, außerdem braucht Drehen das Bild zweimal im Speicher."""
    if data.startswith(b"GIF8"):
        return None
    im = _read_image(data, small=False)
    if im is None or (im.format not in JPEG and getattr(im, "is_animated", False)):
        return None
    # leere Werte ausdrücklich: Pillow übernimmt sonst manches aus der Quelle (z. B. den Kommentar eines JPEG)
    opts: dict = {"exif": b"", "xmp": b"", "comment": b"", "icc_profile": im.info.get("icc_profile")}
    turned = im.getexif().get(ORIENTATION, 1)
    if turned in range(2, 9):
        exif = Image.Exif()
        exif[ORIENTATION] = turned
        opts["exif"] = exif.tobytes()
    if im.format in JPEG:  # Tabellen der Quelle: ähnliche Größe, kaum Verlust
        fmt, mime, ext = "JPEG", "image/jpeg", ".jpg"
        opts |= {"qtables": im.quantization, "subsampling": JpegImagePlugin.get_sampling(im)}
    elif im.format == "PNG" or _lossless_webp(data):
        # Verlustfrei als WebP bräuchte bei 24 Megapixeln über 800 MB, als PNG die Hälfte bei ähnlicher Größe
        fmt, mime, ext = "PNG", "image/png", ".png"
    else:
        fmt, mime, ext = "WEBP", "image/webp", ".webp"
        opts |= {"quality": 90, "method": 2}
    out = io.BytesIO()
    try:
        im.save(out, fmt, **opts)
    except (OSError, ValueError) as e:  # ungewöhnliche Quelle: lieber ohne Original als gar nicht
        log.warning("Original (%s, %s) nicht kodiert: %s", im.format, im.mode, e)
        return None
    return out.getvalue(), mime, ext


def process(data: bytes, name: str, purpose: str, original: bool = False) -> dict:
    """Prüft und bereinigt die Datei; liefert Metadaten und die Varianten {name: (bytes, mime)}. `original` behält bei
    Bildern zusätzlich die volle Auflösung (F-CHAT-03 AK7)."""
    name = clean_name(name)
    if len(data) == 0:
        raise Problem(422, "invalid_file", "Die Datei ist leer")
    if _looks_like_image(data):
        if len(data) > MAX_IMAGE:
            raise Problem(413, "too_large", "Bilder dürfen höchstens 10 MB groß sein")
        with _image_slots:
            variants = _image_variants(data, purpose)
            orig = _original(data) if original and purpose == "attachment" else None
        full = Image.open(io.BytesIO(variants["512" if purpose == "avatar" else "full"][0]))
        info = {"kind": "image", "mime": "image/webp", "name": _stem(name)[:195] + ".webp", "width": full.width,
                "height": full.height, "variants": variants, "route": None, "had_timestamps": False}
        if orig:
            body, mime, ext = orig
            variants["original"] = (body, mime)
            # der Name gehört zu dem, was man herunterlädt
            info |= {"name": _with_ext(name, ext), "original_mime": mime, "original_size": len(body)}
        return info
    if _looks_like_heif(data):
        # Die App wandelt HEIC vorher in JPEG um; diese Meldung sehen nur ältere Apps und fremde Clients
        raise Problem(415, "unsupported_type", "HEIC-Bilder werden nicht angenommen, bitte als JPEG hochladen")
    if purpose == "avatar":
        raise Problem(415, "unsupported_type", "Als Profilbild gehen nur Bilder (JPEG, PNG, WebP, GIF)")
    if len(data) > MAX_FILE:
        raise Problem(413, "too_large", "Dateien dürfen höchstens 20 MB groß sein")
    ext = _ext(name)
    if ext == ".gpx" or gpx.looks_like_gpx(data):
        return _process_gpx(data, name)
    if data.startswith(b"%PDF-"):
        return {"kind": "file", "mime": "application/pdf", "name": _with_ext(name, ".pdf"), "width": None,
                "height": None, "variants": {"full": (data, "application/pdf")}, "route": None,
                "had_timestamps": False, "preview_status": "pending"}
    if data.startswith(b"PK\x03\x04"):
        mime = OFFICE.get(ext, "application/zip")
        name = name if ext in OFFICE else _with_ext(name, ".zip")
    elif data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") and ext in OLE:
        mime = OLE[ext]
    else:
        raise Problem(415, "unsupported_type", "Erlaubt sind Bilder, PDF, Office-Dateien, ZIP und GPX")
    return {"kind": "file", "mime": mime, "name": name, "width": None, "height": None,
            "variants": {"full": (data, mime)}, "route": None, "had_timestamps": False}


def _image_variants(data: bytes, purpose: str) -> dict[str, tuple[bytes, str]]:
    im = _open_image(data)
    if im is None:
        raise Problem(422, "invalid_file", "Das Bild lässt sich nicht lesen")
    if purpose == "avatar":
        side = min(im.size)
        im = ImageOps.fit(im, (side, side), centering=(0.5, 0.5))
        return {str(px): (_webp(im, px), "image/webp") for px in AVATAR_PX}
    return {"full": (_webp(im, FULL_PX), "image/webp"), "preview": (_webp(im, PREVIEW_PX), "image/webp")}


def _looks_like_image(data: bytes) -> bool:
    return (data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n", b"GIF87a", b"GIF89a"))
            or (data[:4] == b"RIFF" and data[8:12] == b"WEBP"))


# Marken im ftyp-Kasten von HEIF (ISO/IEC 23008-12), wie `isHeifHeader` in packages/core; AVIF gehört nicht dazu
HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1"}


def _looks_like_heif(data: bytes) -> bool:
    return data[4:8] == b"ftyp" and data[8:12] in HEIF_BRANDS


def _process_gpx(data: bytes, name: str) -> dict:
    meta = {"kind": "gpx", "mime": "application/gpx+xml", "width": None, "height": None}
    try:
        g = gpx.parse(data)
    except gpx.GpxUnsafe:
        raise Problem(422, "invalid_file", "Die GPX-Datei enthält unzulässige Verweise (DTD/Entitäten)") from None
    except gpx.GpxTooLarge:
        raise Problem(422, "route_too_large",
                      say("detail.route_points", "Strecken dürfen höchstens {max} Punkte haben",
                          max=gpx.MAX_POINTS)) from None
    except gpx.GpxEmpty as e:
        # AK6: bleibt als Anhang, ohne Strecke; gespeichert wird ein neu geschriebenes, leeres GPX (nie das Original)
        return {**meta, "name": _with_ext(name, ".gpx"), "variants": {"full": (gpx.write(e.name, []), meta["mime"])},
                "route": {"status": "failed", "name": e.name or _stem(name)[:120] or "Strecke", "reason": str(e)},
                "had_timestamps": False}
    except gpx.GpxInvalid:
        raise Problem(415, "unsupported_type", "Die Datei ist keine GPX-Datei") from None
    route_name = (g.name or _stem(name) or "Strecke")[:120]
    clean = gpx.write(g.name, g.segments)
    return {**meta, "name": _stem(name)[:195] + ".gpx", "variants": {"full": (clean, "application/gpx+xml")},
            "route": {**gpx.evaluate(g.segments), "name": route_name}, "had_timestamps": g.had_timestamps}


# ---------------------------------------------------------------- REST


@contextmanager
def receiving(member: UUID) -> Iterator[None]:
    """Um `receive` und `store`: vom Lesen des Bodys bis S3 fertig ist, so lange liegt die Datei im Speicher"""
    if _receiving[member] >= RECEIVE_PER_PERSON or _receiving.total() >= RECEIVE_ALL:
        raise Problem(
            503, "upload_busy", "Gerade werden zu viele Dateien verarbeitet, bitte gleich noch einmal versuchen"
        )
    _receiving[member] += 1
    try:
        yield
    finally:
        _receiving[member] -= 1
        if not _receiving[member]:
            del _receiving[member]


async def _read_body(request: Request) -> bytes:
    """Größe vor dem Puffern prüfen: Content-Length und gezählter Strom (nicht auf Proxy oder Uvicorn verlassen)."""
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        declared = 0
    if declared > MAX_FILE:
        raise Problem(413, "too_large", "Dateien dürfen höchstens 20 MB groß sein")
    buf, size = bytearray(), 0
    try:
        async with asyncio.timeout(READ_S):
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_FILE:
                    raise Problem(413, "too_large", "Dateien dürfen höchstens 20 MB groß sein")
                buf += chunk
    except TimeoutError:  # angehaltene Uploads belegten sonst alle Plätze
        raise Problem(503, "upload_busy", "Das Hochladen hat zu lange gedauert, bitte noch einmal versuchen") from None
    return bytes(buf)


def _store(file_id: UUID, variants: dict[str, tuple[bytes, str]]) -> None:
    c = Client()
    for variant, (data, mime) in variants.items():
        try:
            c.put(object_key(file_id, variant), data, mime)
        except StorageError:  # VaultS3 war beim Start der API noch nicht bereit: Bucket anlegen, einmal wiederholen
            c.ensure_bucket()
            c.put(object_key(file_id, variant), data, mime)


def _quota(conn: Connection, member: UUID, size: int, video: bool = False) -> None:
    """Nicht angehängte Uploads der letzten 24 Stunden (Anhängen gibt das Kontingent wieder frei) und alles, was die
    Person insgesamt gespeichert hat, auch angehängt und bis zum endgültigen Löschen (sonst entgeht man der Grenze durch
    Anhängen oder durch Anhängen und Löschen der Nachricht).

    Die Grenze je Person (`club_config.person_gb`) gilt über alles zusammen, gleich welche Art, welcher Weg und welche
    Qualität: Neue Medienarten kommen als Zeile in `file` und zählen damit von selbst; was zusätzlich zu `size` liegt
    (wie `original_size`), gehört in die Summe. Nicht gezählt werden nur kleine Vorschaubilder. Ein Video zählt bis zum
    Umwandeln mit der Größe der Quelle."""
    n, recent, videos, stored = conn.execute(text("""
        SELECT count(*) FILTER (WHERE open AND NOT video), coalesce(sum(size) FILTER (WHERE open AND NOT video), 0),
               count(*) FILTER (WHERE open AND video), coalesce(sum(size), 0)
        FROM (SELECT f.kind = 'video' AS video, f.size + coalesce(f.original_size, 0) AS size,
                             f.created_at > now() - :w AND CASE WHEN f.purpose = 'plugin'
                               THEN EXISTS (SELECT 1 FROM plugin_record_file x
                                            WHERE x.id = f.id AND x.record_id IS NULL)
                               ELSE f.purge_after IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id) END AS open
              FROM file f WHERE f.uploaded_by = :m AND f.purpose <> 'link_preview') x"""),
        {"m": member, "w": QUOTA_WINDOW}).one()
    if (videos >= QUOTA_VIDEOS) if video else (n >= QUOTA_FILES or recent + size > QUOTA_BYTES):
        raise Problem(429, "upload_quota", "Zu viele Uploads ohne Anhang in den letzten 24 Stunden, bitte später "
                                           "noch einmal versuchen")
    gb = club_config.person_gb(club_config.load(conn))
    if stored + size > gb * GB:
        raise Problem(429, "upload_quota",
                      say("detail.person_quota", "Du hast die Speichergrenze von {max} GB erreicht, bitte entferne "
                                                 "ältere Anhänge", max=gb))


def _check_quota(member: UUID, size: int, video: bool = False) -> None:
    """Vorab, ohne Sperre: spart die Verarbeitung, wenn das Kontingent schon aufgebraucht ist."""
    with tx(member) as conn:
        _quota(conn, member, size, video)


def _failed_recent(member: UUID) -> int:
    return _recent(_failed, member)


def _recent(log_of: dict[UUID, deque[float]], member: UUID) -> int:
    now = time.monotonic()
    q = log_of.get(member)
    if q is None:
        return 0
    while q and q[0] < now - FAILED_WINDOW_S:
        q.popleft()
    if not q:
        del log_of[member]  # nichts aufbewahren, was nicht mehr zählt
        return 0
    return len(q)


def _note_failed(member: UUID) -> None:
    _failed.setdefault(member, deque()).append(time.monotonic())


def _needs_slot(data: bytes, name: str) -> bool:
    """Bilder und GPX belegen beim Verarbeiten viel Speicher (Dekodieren bzw. XML-Baum)."""
    return _looks_like_image(data) or _ext(clean_name(name)) == ".gpx" or gpx.looks_like_gpx(data)


async def _process_limited(data: bytes, name: str, purpose: str, original: bool = False) -> dict:
    if not _needs_slot(data, name):
        return await run_in_threadpool(process, data, name, purpose, original)
    return await _in_slot(process, data, name, purpose, original)


async def _in_slot[**P, T](run: Callable[P, T], *args: P.args, **kwargs: P.kwargs) -> T:
    global _upload_slots
    if _upload_slots is None:
        _upload_slots = anyio.Semaphore(IMAGE_SLOTS)
    try:
        with anyio.fail_after(SLOT_WAIT_S):
            await _upload_slots.acquire()
    except TimeoutError:
        raise Problem(503, "upload_busy", "Gerade werden zu viele Dateien verarbeitet, bitte gleich noch einmal "
                                          "versuchen") from None
    try:
        return await run_in_threadpool(run, *args, **kwargs)
    finally:
        _upload_slots.release()


def _discard(file_id: UUID, variants) -> None:
    c = Client()
    for variant in variants:
        try:
            c.delete(object_key(file_id, variant))
        except Exception as e:  # noqa: BLE001 – Rest räumt niemand, aber der Upload ist ohnehin abgelehnt
            log.warning("Datei %s nach abgelehntem Upload nicht gelöscht: %s", file_id, e)


async def receive(request: Request, member: UUID, name: str, purpose: str, original: bool = False,
                  accept: Callable[[dict], None] = lambda _: None) -> dict:
    """Hochgeladenes lesen, prüfen und bereinigen (`process`), mit den Bremsen je Person. `accept` lehnt mit einem
    `Problem` ab, was hier nicht passt; auch das zählt als abgelehnter Upload. Nur in `receiving`."""
    _need_s3()
    if _failed_recent(member) >= FAILED_MAX:
        raise Problem(429, "upload_quota", "Zu viele abgelehnte Uploads, bitte später noch einmal versuchen")
    if _recent(_received, member) >= RECEIVED_MAX:
        raise Problem(429, "rate_limited", "Zu viele Versuche. Bitte warte ein paar Minuten.")
    _received.setdefault(member, deque()).append(time.monotonic())
    data = await _read_body(request)
    await run_in_threadpool(_check_quota, member, len(data))
    try:
        info = await _process_limited(data, name, purpose, original)
        accept(info)
    except Problem as e:
        if e.status in (413, 415, 422):
            _note_failed(member)
        raise
    return info


async def store(info: dict, insert: Callable[[UUID], None]) -> UUID:
    """Nach S3 legen und eintragen; lehnt `insert` ab, geht die Datei wieder."""
    file_id = uuid7()
    try:
        await run_in_threadpool(_store, file_id, info["variants"])
    except StorageError as e:
        log.error("Upload nach S3 fehlgeschlagen: %s", e)
        raise Problem(502, "storage_error", "Die Datei konnte nicht gespeichert werden") from None
    try:
        await run_in_threadpool(insert, file_id)
    except Problem:
        await run_in_threadpool(_discard, file_id, info["variants"])
        raise
    return file_id


@router.post("/files", status_code=201)
async def upload(request: Request, p: CurrentPrincipal, name: str = "Datei",
                 purpose: Literal["attachment", "avatar"] = "attachment", original: bool = False) -> dict:
    """Datei hochladen (nur online). Antwort: Metadaten für `attachment.add` und den Hinweis auf Zeitstempel. Mit
    `original` bleibt bei Bildern die volle Auflösung zum Herunterladen; `original_size` sagt, ob es geklappt hat."""
    with receiving(p.member_id):
        info = await receive(request, p.member_id, name, purpose, original)
        size = len(info["variants"]["512" if purpose == "avatar" else "full"][0])
        file_id = await store(info, lambda i: _insert_file(p.member_id, i, purpose, size, info))
    route = info["route"]
    summary = None
    if route:
        summary = {k: route.get(k) for k in ("status", "name", "distance_m", "ascent_m", "descent_m", "is_loop",
                                             "point_count")}
    return {"file_id": str(file_id), "kind": info["kind"], "mime": info["mime"], "size": size, "name": info["name"],
            "width": info["width"], "height": info["height"],
            "has_preview": "preview" in info["variants"] or purpose == "avatar",
            "original_size": info.get("original_size"), "had_timestamps": info["had_timestamps"], "route": summary}


def _face(data: bytes) -> dict | None:
    if not _looks_like_image(data):
        raise Problem(415, "unsupported_type", "Als Profilbild gehen nur Bilder (JPEG, PNG, WebP, GIF)")
    if len(data) > MAX_IMAGE:
        raise Problem(413, "too_large", "Bilder dürfen höchstens 10 MB groß sein")
    with _image_slots:
        im = _open_image(data)
        if im is None:
            raise Problem(422, "invalid_file", "Das Bild lässt sich nicht lesen")
        return faces.find(im)


@router.post("/files/face-check")
async def face_check(request: Request, p: CurrentPrincipal) -> dict:
    """Wo ist auf diesem Bild ein Gesicht (F-MEM-04)? Rohdaten im Body wie beim Upload, dieselben Grenzen; nichts wird
    gespeichert. `available: false`: Die Prüfung geht gerade nicht, die App macht ohne Vorschlag weiter."""
    _need_s3()
    if _failed_recent(p.member_id) >= FAILED_MAX:
        raise Problem(429, "upload_quota", "Zu viele abgelehnte Uploads, bitte später noch einmal versuchen")
    if _recent(_face_checks, p.member_id) >= FACE_MAX:
        raise Problem(429, "rate_limited", "Zu viele Versuche. Bitte warte ein paar Minuten.")
    _face_checks.setdefault(p.member_id, deque()).append(time.monotonic())
    if not faces.available():
        return {"available": False, "face": None}
    try:
        with receiving(p.member_id):
            return {"available": True, "face": await _in_slot(_face, await _read_body(request))}
    except faces.Unavailable:
        return {"available": False, "face": None}
    except Problem as e:
        if e.status in (413, 415, 422):
            _note_failed(p.member_id)
        raise


@router.get("/files/avatar")
def own_avatar(p: CurrentPrincipal) -> Response:
    """Das eigene Profilbild (512 px) über die API: Zum neuen Zuschneiden braucht die App die Bildpunkte, und eine
    vorsignierte S3-URL gibt sie einem Browser ohne CORS nicht."""
    _need_s3()
    with tx(p.member_id) as conn:
        fid = conn.execute(text("""SELECT file_id FROM attachment
                                   WHERE owner_type = 'member' AND owner_id = :m AND created_by = :m
                                   ORDER BY created_at DESC LIMIT 1"""), {"m": p.member_id}).scalar_one_or_none()
    if fid is None:
        raise Problem(404, "not_found", "Datei nicht gefunden")
    try:
        chunks, _ = Client().stream(object_key(fid, "512"), None)
    except FileNotFoundError:
        raise Problem(404, "not_found", "Datei nicht gefunden") from None
    return StreamingResponse(chunks, media_type="image/webp", headers={
        "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": CSP})


@router.delete("/files/uploads/{file_id}")
def discard(file_id: UUID, p: CurrentPrincipal) -> dict:
    """Eigenen, nie angehängten Upload verwerfen: Beim Umschalten auf „Originalgröße“ bleibt eine Fassung übrig, die
    sonst 7 Tage läge und im Kontingent der offenen Uploads zählte. Aus S3 löscht der Worker; hängt die Datei doch an
    etwas, das die Person nicht mehr sieht, lässt `purge_files` sie stehen."""
    with tx(p.member_id) as conn:
        n = conn.execute(text("""UPDATE file SET purge_after = now()
                                 WHERE id = :f AND uploaded_by = :m AND purpose IN ('attachment', 'avatar')
                                   AND purge_after IS NULL
                                   AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = file.id)"""),
                         {"f": file_id, "m": p.member_id}).rowcount
    return {"discarded": n == 1}


def _insert_file(member: UUID, file_id: UUID, purpose: str, size: int, info: dict) -> None:
    with tx(member) as conn:
        insert_file(conn, member, file_id, purpose, size, info)


def insert_file(conn: Connection, member: UUID, file_id: UUID, purpose: str, size: int, info: dict,
                keep: timedelta | None = None) -> None:
    """Kontingent unter Sperre je Person prüfen und eintragen: gleichzeitige Uploads überholen es nicht. `keep`: danach
    löscht der Worker die Datei, wenn sie bis dahin nirgends hängt."""
    route = info["route"]
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('file_upload'), hashtext(:m))"), {"m": str(member)})
    _quota(conn, member, size + (info.get("original_size") or 0), info["kind"] == "video")
    conn.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, width, height,
                                           key_base, variants, route, preview_status, original_mime,
                                           original_size, video_status, purge_after)
                         VALUES (:id, :by, :k, :pu, :m, :s, :n, :w, :h, :kb, CAST(:v AS jsonb),
                                 CAST(:r AS jsonb), :ps, :om, :os, :vs,
                                 now() + CAST(:keep AS interval))"""),
                 {"id": file_id, "by": member, "keep": keep, "k": info["kind"], "pu": purpose, "m": info["mime"],
                  "ps": info.get("preview_status"), "om": info.get("original_mime"),
                  "os": info.get("original_size"), "vs": info.get("video_status"),
                  "s": size, "n": info["name"], "w": info["width"], "h": info["height"],
                  "kb": object_key(file_id, "").rstrip("/"), "v": _json(sorted(info["variants"])),
                  "r": _json({**route, "had_timestamps": info["had_timestamps"]}) if route else None})


def _json(v) -> str | None:
    return None if v is None else json.dumps(v)


def _variants(a) -> tuple[str, ...]:
    if a.owner_type == "link_preview":
        return ("preview",)
    if a.kind == "video":  # bis zum Umwandeln gibt es nichts abzurufen, auch die Quelle nicht
        return ("full", "preview") if a.video_status == "ok" else ()
    if a.kind == "image":
        return ("512", "128") if a.owner_type in AVATAR_OWNERS else ("full", "preview")
    # PDF mit Vorschau der ersten Seite; Zeilen ohne die Spalte (Prüfansicht der Moderation) nur das Original
    return ("full", "preview") if getattr(a, "has_preview", False) else ("full",)


def _url_key() -> bytes:
    """Eigener Schlüssel für Download-Signaturen, abgeleitet aus CF_SECRET_KEY (nicht der Fernet-Schlüssel selbst).
    Ohne Schlüssel keine Links: mit leerem Schlüssel könnte jede:r die Signatur nachrechnen."""
    if not settings.secret_key:
        log.error("CF_SECRET_KEY fehlt: keine Download-Links")
        raise Problem(503, "secret_key_missing", "Der Server ist nicht vollständig eingerichtet")
    return hmac.new(settings.secret_key.encode(), b"clubforge-file-url", hashlib.sha256).digest()


def _url_sig(fid: UUID, variant: str, download: bool, exp: int, name: str, held: bool = False) -> str:
    msg = f"{fid}|{variant}|{int(download)}|{exp}|{int(held)}|{name}".encode()
    return hmac.new(_url_key(), msg, hashlib.sha256).hexdigest()


def _visible_attachment(p, attachment_id: UUID):
    with tx(p.member_id) as conn:
        a = conn.execute(text("""SELECT id, file_id, owner_type, kind, mime, name, has_preview, created_by,
                                         original_mime, video_status
                                 FROM attachment WHERE id = :a"""), {"a": attachment_id}).one_or_none()
    if a is None:
        raise Problem(404, "not_found", "Anhang nicht gefunden")
    return a


def file_url(a, variant: str, download: bool, held: bool = False) -> tuple[str, datetime]:
    """`held`: Der Link gilt auch, solange das Bild oder Video ausgeblendet ist (Migration 0061). Nur für Personen,
    deren Recht darauf schon geprüft ist: hochgeladen (immer, damit der eigene Link keine Meldung verrät) oder
    Prüfansicht (`cf_reported_attachments`, `cf_pending_images`)."""
    if a.kind == "video" and a.video_status != "ok":
        raise Problem(409, "video_not_ready", "Das Video ist noch nicht umgewandelt oder ließ sich nicht umwandeln")
    if variant not in _variants(a):
        raise Problem(422, "invalid_variant", "Diese Variante gibt es für den Anhang nicht")
    mime = a.mime
    # Das Original gibt es nur als Download, nie inline: Anzeigen reicht `full`
    original = getattr(a, "original_mime", None) if download and variant == "full" else None
    if original:
        variant, mime = "original", original
    ttl = VIDEO_TTL if a.kind == "video" and not download and variant == "full" else URL_TTL
    exp = int(time.time()) + ttl
    if settings.s3.presign:  # alles außer Bildern und Videos als Download mit dem erkannten Typ (wie `raw`)
        # auch die Vorschau eines PDF ist ein WebP
        image = not original and (a.kind == "image" or variant == "preview")
        inline = image or a.kind == "video"
        url = Client().presigned_get(object_key(a.file_id, variant), ttl,
                                     filename=a.name if download or not inline else None,
                                     content_type=None if image else mime)
    else:
        q = {"f": str(a.file_id), "v": variant, "d": int(download), "exp": exp, "n": a.name,
             "sig": _url_sig(a.file_id, variant, download, exp, a.name, held), **({"h": 1} if held else {})}
        url = f"{settings.public_url}/api/v1/files/{a.id}/raw?{urlencode(q)}"
    return url, datetime.fromtimestamp(exp, UTC)


@router.get("/files/{attachment_id}/url")
def get_url(attachment_id: UUID, p: CurrentPrincipal, variant: str = "full", download: bool = False) -> dict:
    """Kurzlebige URL ohne Header (Bild-Tag, natives Bild, Download) nach der Rechteprüfung (RLS)."""
    _need_s3()
    a = _visible_attachment(p, attachment_id)
    url, exp = file_url(a, variant, download, a.created_by == p.member_id)
    return {"url": url, "expires_at": exp.isoformat(timespec="milliseconds").replace("+00:00", "Z")}


@router.get("/messages/{message_id}/link-preview/url")
def link_preview_url(message_id: UUID, p: CurrentPrincipal) -> dict:
    """Kurzlebige URL des Bildes einer Linkvorschau, für alle, die die Nachricht lesen dürfen (RLS). Ist die Nachricht
    gemeldet oder in Prüfung, nur noch für die Autor:in, die davon nichts erfährt (Migration 0061)."""
    _need_s3()
    with tx(p.member_id) as conn:
        a = conn.execute(text("""SELECT id, CAST(link_preview->>'image' AS uuid) AS file_id,
                                        'link_preview' AS owner_type, 'image' AS kind, 'image/webp' AS mime,
                                        'vorschau.webp' AS name, author_id
                                 FROM message WHERE id = :m AND link_preview->>'image' IS NOT NULL
                                   AND (author_id = :me OR (link_preview->>'held' IS NULL
                                                            AND moderation_state = 'none'))"""),
                         {"m": message_id, "me": p.member_id}).one_or_none()
    if a is None:
        raise Problem(404, "not_found", "Vorschau nicht gefunden")
    url, exp = file_url(a, "preview", False, a.author_id == p.member_id)
    return {"url": url, "expires_at": exp.isoformat(timespec="milliseconds").replace("+00:00", "Z")}


@router.get("/files/{attachment_id}")
def redirect(attachment_id: UUID, p: CurrentPrincipal, variant: str = "full", download: bool = False):
    _need_s3()
    a = _visible_attachment(p, attachment_id)
    url, _ = file_url(a, variant, download, a.created_by == p.member_id)
    return RedirectResponse(url, status_code=302)


@router.get("/files/{attachment_id}/raw")
def raw(request: Request, attachment_id: UUID, f: UUID, v: str, d: int, exp: int, n: str, sig: str, h: int = 0):
    """Durchreichen ohne Anmeldung, aber nur mit gültiger, kurzlebiger Signatur aus `/url` (wie eine vorsignierte
    S3-URL: die Rechte wurden beim Ausstellen geprüft). Inline nur die neu kodierten Bilder (WebP) und Videos (MP4),
    alles andere als Download; immer mit `nosniff` und einer CSP ohne Skripte. Anders als eine vorsignierte URL endet
    der Link sofort, wenn das Bild oder Video inzwischen ausgeblendet oder der Anhang weg ist (0061); `h` nimmt Prüfende
    und Hochladende aus. Ausschnitte (`Range`) braucht der Player zum Springen, Safari spielt ohne sie gar nicht ab."""
    _need_s3()
    if exp < time.time() or not hmac.compare_digest(sig.encode(), _url_sig(f, v, bool(d), exp, n, bool(h)).encode()):
        raise Problem(403, "forbidden", "Der Link ist abgelaufen")
    if not h:
        with tx(None) as conn:
            if not conn.execute(text("SELECT cf_file_open(:f, :o)"), {"f": f, "o": attachment_id}).scalar_one():
                raise Problem(404, "not_found", "Datei nicht gefunden")
    wanted = request.headers.get("range", "").replace(" ", "")
    try:
        chunks, headers = Client().stream(object_key(f, v), wanted if RANGE.match(wanted) else None)
    except FileNotFoundError:
        raise Problem(404, "not_found", "Datei nicht gefunden") from None
    except RangeError:
        return Response(status_code=416)
    mime = headers.get("content-type", "application/octet-stream")
    hdrs = {"cache-control": "private, max-age=300", "x-content-type-options": "nosniff",
            "content-security-policy": CSP}
    hdrs |= {"accept-ranges": "bytes", **{k: headers[k] for k in ("content-length", "content-range") if k in headers}}
    if d or mime not in INLINE:
        hdrs["content-disposition"] = f"attachment; filename*=UTF-8''{quote(n, safe='')}"
    return StreamingResponse(chunks, 206 if "content-range" in headers else 200, media_type=mime, headers=hdrs)


# ---------------------------------------------------------------- Commands


class AttachmentAdd(BaseModel):
    id: UUID
    file_id: UUID
    owner_type: OwnerType
    owner_id: UUID


class AttachmentRef(BaseModel):
    attachment_id: UUID


class RouteUpdate(BaseModel):
    route_id: UUID
    name: str | None = Field(default=None, min_length=1, max_length=120)
    trim_ends: bool | None = None  # „Start und Ziel ausblenden“, endgültig (das Original wird nicht aufbewahrt)


def _owner_check(conn: Connection, actor: UUID, owner_type: str, owner_id: UUID, adding: bool) -> None:
    """Anhängen darf, wer den Besitzer bearbeiten darf (Strecke an Termin: § 4.3 wie Termin bearbeiten)."""
    match owner_type:
        case "event":
            ev = event_cmds.event_row(conn, owner_id)
            ok = event_cmds.can_edit_event(conn, actor, ev)
        case "occurrence":
            occ = event_cmds._occurrence(conn, owner_id)
            ok = event_cmds.can_edit_occurrence(conn, actor, event_cmds.event_row(conn, occ.event_id), owner_id)
        case "message":
            m = conn.execute(text("""SELECT author_id, conversation_id, deleted_at, moderation_state FROM message
                                     WHERE id = :m"""), {"m": owner_id}).one_or_none()
            if m is None or m.deleted_at is not None:
                raise Problem(404, "not_found", "Nachricht nicht gefunden")
            if adding and m.moderation_state != "none":
                raise Problem(409, "message_moderated", "Die Nachricht wird geprüft oder wurde entfernt")
            conv = _conversation(conn, m.conversation_id)
            if adding:
                ok = m.author_id == actor
                if ok:
                    _check_can_post(conn, actor, conv)
            else:
                ok = m.author_id == actor or _is_moderator(conn, actor, conv)
        case "news_post":
            n = conn.execute(text("SELECT author_id FROM news_post WHERE id = :n"), {"n": owner_id}).one_or_none()
            if n is None:
                raise Problem(404, "not_found", "Neuigkeit nicht gefunden")
            ok = n.author_id == actor or (not adding and authz.db_is_club_admin(conn, actor))
        case "rudel":  # Gruppenbild: wer auch Symbol und Farbe ändert (rudel.ADMIN_FIELDS)
            rudel_cmds._rudel(conn, owner_id)
            rudel_cmds._require_admin(conn, actor, owner_id)
            if adding:  # gesperrt: gleichzeitige Uploads ergeben ein Bild, und Archivieren überholt keinen
                rudel_cmds._require_open(rudel_cmds._rudel(conn, owner_id, lock=True))
                if conn.execute(text("SELECT cf_group_image_held(:r)"), {"r": owner_id}).scalar_one():
                    raise Problem(409, "image_in_review", IMAGE_IN_REVIEW)
            ok = True
        case _:  # Profilbild: die Person selbst; entfernen auch Vereins-Admins (F-ADM)
            ok = owner_id == actor or (not adding and authz.db_is_club_admin(conn, actor))
    if not ok:
        raise Problem(403, "forbidden", "Du darfst hier nichts anhängen" if adding else "Du darfst das nicht entfernen")


def _route_event(conn: Connection, actor: UUID, kind: str, owner_type: str, owner_id: UUID, route_id: UUID) -> None:
    """RouteAdded/RouteChanged nur für Strecken an Termin oder Event (Matrix „Strecke hinzugefügt oder geändert“)."""
    if owner_type in ("event", "occurrence"):
        emit(conn, kind, owner_type, owner_id, actor, {"route_id": route_id})


def attachment_add(conn: Connection, actor: UUID, cmd: AttachmentAdd) -> dict:
    existing = conn.execute(text("SELECT file_id, created_by FROM attachment WHERE id = :a"), {"a": cmd.id}).first()
    if existing is not None:
        if existing.file_id != cmd.file_id or existing.created_by != actor:
            raise Problem(409, "conflict", "ID bereits vergeben")
        return {"id": str(cmd.id), "duplicate": True}
    # RLS: nur eigene Uploads. Die Dateien der Plugins gehören zu ihrem Datensatz und gehen mit ihm
    f = conn.execute(text("""SELECT * FROM file
                             WHERE id = :f AND purge_after IS NULL AND purpose IN ('attachment', 'avatar')"""),
                     {"f": cmd.file_id}).one_or_none()
    if f is None:
        raise Problem(404, "not_found", "Datei nicht gefunden (hochgeladen von jemand anderem oder abgelaufen)")
    if conn.execute(text("SELECT 1 FROM attachment WHERE file_id = :f"), {"f": f.id}).first():
        raise Problem(409, "conflict", "Die Datei ist schon angehängt")
    if (f.purpose == "avatar") != (cmd.owner_type in AVATAR_OWNERS):
        raise Problem(422, "invalid_command", "Profil- und Gruppenbilder gehen nur an Mitglied oder Gruppe, andere "
                                              "Dateien nicht")
    if f.kind == "video" and cmd.owner_type != "message":
        raise Problem(422, "invalid_command", "Videos gibt es nur im Chat")
    _owner_check(conn, actor, cmd.owner_type, cmd.owner_id, adding=True)
    have = conn.execute(text("""SELECT count(*) AS n, count(*) FILTER (WHERE kind = 'gpx') AS gpx,
                                       count(*) FILTER (WHERE kind = 'image') AS img
                                FROM attachment WHERE owner_type = :t AND owner_id = :o"""),
                        {"t": cmd.owner_type, "o": cmd.owner_id}).one()
    if cmd.owner_type in AVATAR_OWNERS:
        conn.execute(text("SELECT cf_drop_attachments(:t, ARRAY[CAST(:o AS uuid)], interval '0')"),
                     {"t": cmd.owner_type, "o": cmd.owner_id})  # neues Bild ersetzt das alte
    elif have.n >= LIMITS[cmd.owner_type]:
        raise Problem(422, "too_many_attachments",
                      say("detail.max_attachments", "Höchstens {max} Anhänge", max=LIMITS[cmd.owner_type]))
    elif f.kind == "gpx" and have.gpx >= MAX_ROUTES:
        raise Problem(422, "too_many_routes", say("detail.max_routes", "Höchstens {max} Strecken", max=MAX_ROUTES))
    elif cmd.owner_type == "news_post" and f.kind == "image" and have.img >= MAX_NEWS_IMAGES:
        raise Problem(422, "too_many_images", say("detail.max_images", "Höchstens {max} Bilder", max=MAX_NEWS_IMAGES))
    conn.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name, width,
                                                 height, has_preview, sort, created_by, original_mime,
                                                 video_status)
                         VALUES (:id, :f, :t, :o, :k, :m, :s, :n, :w, :h, :p, :sort, :by, :om, :vs)"""),
                 {"id": cmd.id, "f": f.id, "t": cmd.owner_type, "o": cmd.owner_id, "k": f.kind, "m": f.mime,
                  "s": f.size, "n": f.name, "w": f.width, "h": f.height,
                  "p": "preview" in f.variants or f.purpose == "avatar", "sort": have.n, "by": actor,
                  "om": f.original_mime, "vs": f.video_status})
    out: dict = {"id": str(cmd.id)}
    if f.kind in ("image", "video") and conn.execute(text("SELECT review_state FROM attachment WHERE id = :a"),
                                          {"a": cmd.id}).scalar_one() == "pending":
        out["pending_approval"] = True
        emit(conn, "ImagePending", "attachment", cmd.id, actor,
             {"owner_type": cmd.owner_type, "owner_id": cmd.owner_id})
    if f.kind == "gpx" and f.route:
        rid = stable("route", cmd.id)
        _insert_route(conn, rid, cmd.id, cmd.owner_type, cmd.owner_id, f.route)
        out["route_id"] = str(rid)
        if f.route.get("status") == "ok":
            _route_event(conn, actor, "RouteAdded", cmd.owner_type, cmd.owner_id, rid)
    return out


ROUTE_COLS = ("distance_m", "ascent_m", "descent_m", "ele_min", "ele_max", "is_loop", "start_lat", "start_lon",
              "end_lat", "end_lon", "point_count")


def _insert_route(conn: Connection, rid: UUID, aid: UUID, owner_type: str, owner_id: UUID, r: dict) -> None:
    conn.execute(text(f"""INSERT INTO route (id, attachment_id, owner_type, owner_id, name, status, bbox, line,
                                             profile, had_timestamps, {', '.join(ROUTE_COLS)})
                          VALUES (:id, :a, :ot, :oi, :name, :status, CAST(:bbox AS jsonb), CAST(:line AS jsonb),
                                  CAST(:profile AS jsonb), :ts, {', '.join(':' + c for c in ROUTE_COLS)})"""),
                 {"id": rid, "a": aid, "ot": owner_type, "oi": owner_id, "name": r["name"], "status": r["status"],
                  "bbox": _json(r.get("bbox")), "line": _json(r.get("line")), "profile": _json(r.get("profile")),
                  "ts": bool(r.get("had_timestamps")), **{c: r.get(c) for c in ROUTE_COLS}})


OWNER_TABLES = {"message": "message", "news_post": "news_post", "event": "event", "occurrence": "occurrence",
                "member": "member", "rudel": "rudel"}
IMAGE_IN_REVIEW = ("Das Bild ist ausgeblendet und wird geprüft. Entfernen lässt es sich nur in der Prüfansicht unter "
                   "„Meldungen“.")


def held_image(conn: Connection, attachment_id: UUID):
    """Ausgeblendetes Bild oder Video (Migration 0061), dessen Besitzer die Person sieht, es selbst aber nicht (RLS)."""
    a = conn.execute(text("SELECT * FROM cf_held_image(:a)"), {"a": attachment_id}).one_or_none()
    if a is None or conn.execute(text(f"SELECT 1 FROM {OWNER_TABLES[a.owner_type]} WHERE id = :o"),
                                 {"o": a.owner_id}).first() is None:
        return None
    return a


def attachment_remove(conn: Connection, actor: UUID, cmd: AttachmentRef) -> dict:
    a = conn.execute(text("SELECT id, owner_type, owner_id, created_by FROM attachment WHERE id = :a"),
                     {"a": cmd.attachment_id}).one_or_none()
    if a is None and (held := held_image(conn, cmd.attachment_id)) is not None:
        _owner_check(conn, actor, held.owner_type, held.owner_id, adding=False)
        if held.kind == "video":
            raise Problem(409, "image_in_review", "Das Video ist ausgeblendet und wird geprüft. Entfernen lässt es "
                                                  "sich nur in der Prüfansicht unter „Meldungen“.")
        raise Problem(409, "image_in_review", IMAGE_IN_REVIEW)
    if a is None:
        return {"attachment_id": str(cmd.attachment_id), "duplicate": True}  # schon entfernt (oder nie sichtbar)
    # Das Gruppenbild gehört der Gruppe: Wer sie nicht mehr verwaltet, nimmt auch das selbst hochgeladene nicht weg
    if a.created_by != actor or a.owner_type == "rudel":
        _owner_check(conn, actor, a.owner_type, a.owner_id, adding=False)
    conn.execute(text("SELECT cf_remove_attachment(:a)"), {"a": a.id})
    return {"attachment_id": str(a.id)}


def route_update(conn: Connection, actor: UUID, cmd: RouteUpdate) -> dict:
    r = conn.execute(text("""SELECT r.id, r.attachment_id, r.owner_type, r.owner_id, r.status, r.trimmed_m, r.name,
                                    a.file_id, a.created_by
                             FROM route r JOIN attachment a ON a.id = r.attachment_id WHERE r.id = :r
                             FOR UPDATE OF r"""), {"r": cmd.route_id}).one_or_none()
    if r is None:
        raise Problem(404, "not_found", "Strecke nicht gefunden")
    # Der Name ist Text, den andere lesen: auch an der eigenen Strecke nur mit dem Recht von heute. Start und Ziel darf
    # die Person dagegen immer ausblenden.
    if r.created_by != actor or cmd.name is not None:
        _owner_check(conn, actor, r.owner_type, r.owner_id, adding=True)
    if cmd.name is not None:
        wordfilter.check(conn, cmd.name)
    changed = False
    if cmd.name is not None and cmd.name.strip() != r.name:
        conn.execute(text("UPDATE route SET name = :n, updated_at = now() WHERE id = :r"),
                     {"n": cmd.name.strip(), "r": r.id})
        changed = True
    if cmd.trim_ends and r.trimmed_m == 0:
        if r.status != "ok":
            raise Problem(422, "invalid_command", "Die Strecke konnte nicht gelesen werden")
        _need_s3()
        c = Client()
        key = object_key(r.file_id, "full")
        try:
            g = gpx.parse(c.get(key))
            segments = gpx.trim(g.segments)
        except (gpx.GpxInvalid, gpx.GpxUnsafe) as e:
            raise Problem(422, "invalid_command", str(e)) from None
        if not segments:
            raise Problem(422, "invalid_command", "Strecke zu kurz zum Ausblenden von Start und Ziel")
        data = gpx.write(g.name, segments)
        c.put(key, data, "application/gpx+xml")  # AK5: auch aus der Datei entfernt, das Original bleibt nicht
        ev = gpx.evaluate(segments)
        conn.execute(text(f"""UPDATE route SET trimmed_m = :t, bbox = CAST(:bbox AS jsonb), line = CAST(:line AS jsonb),
                                 profile = CAST(:profile AS jsonb), updated_at = now(),
                                 {', '.join(f'{c_} = :{c_}' for c_ in ROUTE_COLS)} WHERE id = :r"""),
                     {"t": int(gpx.TRIM_M), "bbox": _json(ev["bbox"]), "line": _json(ev["line"]),
                      "profile": _json(ev["profile"]), "r": r.id, **{c_: ev[c_] for c_ in ROUTE_COLS}})
        conn.execute(text("UPDATE attachment SET size = :s, updated_at = now() WHERE id = :a"),
                     {"s": len(data), "a": r.attachment_id})
        changed = True
    if changed and r.status == "ok":
        _route_event(conn, actor, "RouteChanged", r.owner_type, r.owner_id, r.id)
    return {"route_id": str(r.id), "changed": changed}


HANDLERS: dict = {
    "attachment.add": (AttachmentAdd, attachment_add),
    "attachment.remove": (AttachmentRef, attachment_remove),
    "route.update": (RouteUpdate, route_update),
}


# ---------------------------------------------------------------- Worker: Dateien löschen


def purge_files(now: datetime | None = None, batch: int = 200, only: list[UUID] | None = None) -> int:
    """Dateien entfernter Anhänge (ab `purge_after`) und nie angehängte Uploads (nach 7 Tagen) aus S3 und der
    Datenbank löschen. Bilder der Linkvorschau und Dateien der Plugins hängen an keinem Anhang und gehen nur über
    `purge_after`. Ohne S3 nichts
    zu tun. Scheitert eine Datei, bleibt sie für den nächsten Lauf, die anderen gehen. `only` beschränkt auf bestimmte
    Dateien (Tests)."""
    if not enabled():
        return 0
    now = now or datetime.now(UTC)
    c, n = Client(), 0
    with engine.begin() as conn:
        rows = conn.execute(text("""SELECT f.id, f.variants FROM file f
                                    WHERE NOT EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id)
                                      AND (f.purge_after <= :now
                                           OR (f.purge_after IS NULL AND f.created_at <= :orphan
                                               AND f.purpose NOT IN ('link_preview', 'plugin')))
                                      AND (CAST(:only AS uuid[]) IS NULL OR f.id = ANY(:only))
                                    ORDER BY f.created_at LIMIT :n FOR UPDATE SKIP LOCKED"""),
                            {"now": now, "orphan": now - ORPHAN_AFTER, "n": batch, "only": only}).all()
        for r in rows:
            try:
                for variant in r.variants:
                    c.delete(object_key(r.id, variant))
            except Exception as e:  # noqa: BLE001 – eine Datei hält den Stapel nicht auf
                log.warning("Datei %s nicht gelöscht: %s", r.id, e)
                continue
            conn.execute(text("DELETE FROM file WHERE id = :f"), {"f": r.id})
            n += 1
    if n:
        log.info("%d Dateien gelöscht", n)
    return n


# ---------------------------------------------------------------- Worker: PDF-Vorschau
# Gerendert wird im Dienst `pdfrender` (pdfrender.py: ohne Netz, ohne Geheimnisse); der Worker reicht die Datei über das
# gemeinsame Verzeichnis durch, wartet mit Frist und macht aus dem PNG die WebP-Vorschau. Eigener Faden im Worker.

PDF_DIR = Path(os.environ.get("CF_PDFRENDER_DIR", "/pdfrender"))
PDF_WAIT_S = 30  # Frist für eine Datei (pdfrender selbst bricht nach pdfrender.TIMEOUT_S ab)
PDF_READY_S = 30  # so alt darf das Lebenszeichen von pdfrender sein
PDF_STALE = timedelta(minutes=10)  # hängengebliebenes `rendering` wieder freigeben
PDF_ATTEMPTS = 3
_pdf_hint = {"off": False}


class PreviewRetry(Exception):
    """Vorübergehend (pdfrender antwortet nicht rechtzeitig): später noch einmal versuchen."""


def pdfrender_ready() -> bool:
    try:
        return time.time() - (PDF_DIR / "ready").lstat().st_mtime < PDF_READY_S
    except OSError:
        return False


# Das Austauschverzeichnis ist für pdfrender beschreibbar (0777, ohne Sticky-Bit). Gilt pdfrender als übernommen, kann
# es dort Symlinks, FIFOs oder ein Verzeichnis `in`/`out` als Symlink ablegen; der Worker (Eigentümer von /keys) darf
# dem nie folgen. Deshalb alles relativ zu Verzeichnis-Deskriptoren, die selbst ohne Symlink geöffnet wurden.
_ERR_REASONS = re.compile(r"^(Zeitlimit|keine Ausgabe|pdftoppm endete mit -?\d{1,3})$")
_ERR_MAX = 200


def _xdir(root: Path, name: str) -> int:
    return os.open(root / name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)


def _xdirs(root: Path | None = None) -> tuple[int, int]:
    """`in` und `out` des Austauschverzeichnisses, ohne Angabe von pdfrender (`videos.py` nutzt dieselben Helfer)."""
    root = root or PDF_DIR
    try:
        din = _xdir(root, "in")
    except OSError:
        raise PreviewRetry("Austauschverzeichnis fehlt oder ist ungültig") from None
    try:
        return din, _xdir(root, "out")
    except OSError:
        os.close(din)
        raise PreviewRetry("Austauschverzeichnis fehlt oder ist ungültig") from None


def _xunlink(name: str, dfd: int) -> None:
    try:
        os.unlink(name, dir_fd=dfd)  # folgt keinem Symlink
    except FileNotFoundError:
        pass


def _xopen(name: str, dfd: int, limit: int) -> int | None:
    """Ergebnis eines Dienstes öffnen: nur eine gewöhnliche Datei bis `limit` Bytes; fehlt sie, `None`."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
    except FileNotFoundError:
        return None
    except OSError:  # Symlink (ELOOP) o. ä.
        raise pdfrender.RenderError("unerwartete Ausgabe") from None
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > limit:
        os.close(fd)
        raise pdfrender.RenderError("unerwartete Ausgabe")
    return fd


def _xread(name: str, dfd: int, limit: int) -> bytes | None:
    """Wie `_xopen`, gleich mit Inhalt."""
    fd = _xopen(name, dfd, limit)
    if fd is None:
        return None
    with os.fdopen(fd, "rb") as f:
        data = f.read(limit + 1)
    if len(data) > limit:
        raise pdfrender.RenderError("unerwartete Ausgabe")
    return data


def _xwrite(name: str, dfd: int, data: bytes | Iterable[bytes]) -> None:
    _xunlink(name, dfd)
    try:
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=dfd)
    except FileExistsError:  # zwischen Löschen und Anlegen neu entstanden: nur pdfrender selbst kann das
        raise PreviewRetry("Austauschdatei belegt") from None
    try:
        os.fchmod(fd, 0o644)  # unabhängig von der umask für pdfrender (andere UID) lesbar
        for chunk in (data,) if isinstance(data, bytes) else data:
            view = memoryview(chunk)
            while view:
                view = view[os.write(fd, view):]
    finally:
        os.close(fd)


def pdf_preview(file_id: UUID, data: bytes, wait: float = PDF_WAIT_S) -> bytes:
    """Erste Seite als WebP (≤ 512 px) über pdfrender. Wirft `pdfrender.RenderError` (PDF unbrauchbar) oder
    `PreviewRetry` (keine Antwort in der Frist)."""
    fid = str(file_id)
    src, part, png, err = f"{fid}.pdf", f"{fid}.part", f"{fid}.png", f"{fid}.err"
    din, dout = _xdirs()
    try:
        _xwrite(part, din, data)
        os.replace(part, src, src_dir_fd=din, dst_dir_fd=din)  # ersetzt einen Eintrag am Ziel, folgt ihm nicht
        deadline = time.time() + wait
        while time.time() < deadline:
            reason = _xread(err, dout, _ERR_MAX)
            if reason is not None:
                # nie den Inhalt weitergeben: nur Gründe, die pdfrender.py selbst schreibt
                why = reason.decode("utf-8", "replace").strip()
                raise pdfrender.RenderError(why if _ERR_REASONS.match(why) else "unerwartete Ausgabe")
            out = _xread(png, dout, pdfrender.OUTPUT)
            if out is not None:
                try:
                    im = _open_image(out)  # aus der Sandbox: wie ein Upload prüfen
                except Problem as e:
                    raise pdfrender.RenderError(e.detail) from None
                if im is None or max(im.size) > 2 * pdfrender.RENDER_PX:
                    raise pdfrender.RenderError("unerwartete Ausgabe")
                return _webp(im.convert("RGB"), PREVIEW_PX)
            time.sleep(0.2)
        raise PreviewRetry("pdfrender antwortet nicht")
    finally:
        for name, dfd in ((src, din), (part, din), (png, dout), (err, dout)):
            _xunlink(name, dfd)
        os.close(din)
        os.close(dout)


def make_previews(batch: int = 5) -> int:
    """Vorschauen angehängter PDFs (`file.preview_status = pending`). Die Zeile wird als `rendering` markiert und die
    Transaktion geschlossen, bevor S3 und pdfrender arbeiten; das Ergebnis kommt in einer eigenen Transaktion. Ohne S3
    oder ohne laufenden pdfrender nichts zu tun (ein Hinweis im Log)."""
    if not enabled():
        return 0
    with engine.begin() as conn:  # hängengeblieben (Worker beendet): wieder freigeben, nach drei Versuchen aufgeben
        conn.execute(text("""UPDATE file SET preview_status = CASE WHEN preview_attempts >= :max THEN 'failed'
                                                                   ELSE 'pending' END
                             WHERE preview_status = 'rendering' AND preview_started_at < now() - :stale"""),
                     {"max": PDF_ATTEMPTS, "stale": PDF_STALE})
    if not pdfrender_ready():
        if not _pdf_hint["off"]:
            log.warning("PDF-Vorschau aus: Dienst pdfrender läuft nicht (Lebenszeichen in %s fehlt)", PDF_DIR)
            _pdf_hint["off"] = True
        return 0
    if _pdf_hint["off"]:
        log.info("PDF-Vorschau wieder an: pdfrender läuft")
        _pdf_hint["off"] = False
    c, n = Client(), 0
    for _ in range(batch):
        with engine.begin() as conn:
            f = conn.execute(text("""UPDATE file SET preview_status = 'rendering', preview_started_at = now(),
                                                     preview_attempts = preview_attempts + 1
                                     WHERE id = (SELECT f.id FROM file f
                                                 WHERE f.preview_status = 'pending'
                                                   AND EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id)
                                                 ORDER BY f.created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
                                     RETURNING id, preview_attempts""")).one_or_none()
        if f is None:
            break
        status = "failed"
        try:
            c.put(object_key(f.id, "preview"), pdf_preview(f.id, c.get(object_key(f.id, "full"))), "image/webp")
            status = "ok"
        except (pdfrender.RenderError, FileNotFoundError) as e:  # kaputt oder zu aufwendig, Objekt fehlt
            log.info("PDF-Vorschau für %s nicht möglich: %s", f.id, e)
        except Exception as e:  # noqa: BLE001 – S3 oder pdfrender gerade nicht da: später erneut, höchstens dreimal
            log.warning("PDF-Vorschau für %s verschoben: %s", f.id, e)
            status = "failed" if f.preview_attempts >= PDF_ATTEMPTS else "pending"
        with engine.begin() as conn:
            done = conn.execute(text("""UPDATE file SET preview_status = :s,
                                          variants = CASE WHEN :s <> 'ok' OR variants ? 'preview' THEN variants
                                                          ELSE variants || '["preview"]' END
                                        WHERE id = :f AND preview_status = 'rendering'"""),
                                {"s": status, "f": f.id}).rowcount
            if done and status == "ok":
                conn.execute(text("UPDATE attachment SET has_preview = true, updated_at = now() WHERE file_id = :f"),
                             {"f": f.id})
        n += status == "ok"
    return n


def cleanup_previews(root: Path | None = None) -> None:
    """Beim Start des Worker-Fadens: eigene Reste im Austauschverzeichnis (abgebrochene Übergaben) entfernen. Nur
    Einträge direkt in `in`/`out`, über Verzeichnis-Deskriptoren: zeigt `in` als Symlink woandershin, passiert
    nichts."""
    try:
        dirs = _xdirs(root)
    except PreviewRetry:
        return
    for dfd in dirs:
        try:
            for name in os.listdir(dfd):
                try:
                    _xunlink(name, dfd)
                except OSError:  # z. B. ein Verzeichnis
                    pass
        finally:
            os.close(dfd)


def ensure_bucket() -> None:
    """Beim Start der API: Bucket anlegen, falls er fehlt (VaultS3); Fehler nur protokollieren."""
    if not enabled():
        return
    try:
        if Client(timeout=10).ensure_bucket():
            log.info("Bucket %s angelegt", settings.s3.bucket)
    except Exception as e:  # noqa: BLE001 – die API startet auch ohne erreichbaren Speicher
        log.warning("S3 nicht erreichbar: %s", e)
