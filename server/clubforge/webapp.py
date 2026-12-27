"""Web-App-Manifest und App-Symbole je Verein (F-AUTH-05: PWA installieren, Issue #4 und #8).

Der Web-Export ist für jeden Verein derselbe; `index.html` verweist deshalb fest auf
`/api/v1/webapp/manifest.webmanifest` und `/api/v1/webapp/apple-touch-icon.png`, und der Server füllt sie aus der
Vereinsmarke: Name, Kurzname und Farbe wie im Instanz-Manifest (Admin-Bereich vor CLUB_*), `display: standalone`,
`start_url` und `scope` `/` (die Anmeldung über `/api/v1/auth/callback` liegt im Bereich und kommt so im installierten
Fenster zurück). Öffentlich wie `/.well-known/clubforge.json`, ohne Mitgliederdaten.

`share_target` (F-CHAT-12) macht die installierte App zum Ziel von „Teilen“. Das Formular nimmt der Service Worker auf
dem Gerät an (apps/mobile/public/sw.js), der Server bekommt nichts davon; ohne Worker leitet Caddy nur zur Seite weiter.

Symbole: aus dem ersten Rasterbild der Marke (Favicon, Logo, Logo für hellen Grund; erst aus der Datenbank, dann die
Dateien unter /branding aus CLUB_*), mit Pillow auf eine deckende Fläche gesetzt: iOS füllt Transparenz schwarz, und
`maskable` verlangt eine volle Fläche, deren Inhalt in der Schutzzone (Kreis mit 80 % Durchmesser) liegt. Ein SVG wird
nicht gerastert (kein Renderer im Image, und ein hochgeladenes SVG ist ein Dokument); dann gilt wie ohne Marke das
clubforge-Symbol (`brand/icon.png`, im Image aus apps/mobile/assets/brand kopiert).
"""

import hashlib
import io
import json
import logging
import os
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter, Request, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import text

from . import club_config
from .config import CLUBFORGE_INK, settings
from .errors import Problem
from .manifest import club_names

log = logging.getLogger("clubforge.webapp")
router = APIRouter(prefix="/api/v1/webapp")

# CLUB_FAVICON usw. mit diesem Anfang meinen Dateien in deploy/branding (im Container unter BRAND_DIR)
BRAND_PREFIX = "/branding/"
BRAND_DIR = "/branding"
FALLBACK = Path(__file__).parent / "brand" / "icon.png"
RASTER = {"image/png", "image/jpeg", "image/webp", "image/x-icon"}
BY_EXT = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp", "ico": "image/x-icon"}
FORMATS = {"PNG", "JPEG", "WEBP", "ICO"}
# Logos dürfen höchstens 512 KB groß sein, können aber zu riesigen Bildern aufgehen: Größe im Kopf vor dem Dekodieren
MAX_PIXELS = 25_000_000
# Datei → (Zweck, Kantenlänge). `apple` ist das apple-touch-icon (180 px, iOS rundet die Ecken selbst ab).
ICONS = {
    "icon-192.png": ("any", 192),
    "icon-512.png": ("any", 512),
    "icon-maskable-192.png": ("maskable", 192),
    "icon-maskable-512.png": ("maskable", 512),
    "apple-touch-icon.png": ("apple", 180),
}
# Anteil der Kante, den das Logo einnimmt: maskable bleibt im Kreis der Schutzzone, die anderen mit etwas Rand
FIT = {"any": 0.86, "apple": 0.86, "maskable": 0.66}

# Was andere Apps zum Teilen anbieten dürfen, wie ACCEPT_* in packages/core/src/attachments.ts: Typ und Endung, weil
# manche Dateimanager keinen Typ nennen
SHARE_FILES = [
    "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif", "application/pdf",
    "application/zip", "application/gpx+xml", "application/msword", "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif",
    ".pdf", ".zip", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".doc", ".xls", ".gpx",
]
SHARE_VIDEOS = [
    "video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/3gpp",
    ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".3gp",
]


@dataclass(frozen=True)
class Source:
    """Bildquelle eines Symbols. `key` ist unveränderlich für denselben Inhalt (Cache, Version in den URLs)."""

    key: tuple
    kind: str  # "db", "file" oder "fallback"
    ref: str


def _brand(cfg: dict) -> dict:
    return cfg.get("brand") or {}


def theme_color(cfg: dict) -> str:
    """Dunkle Vereinsfarbe wie `theme.light.navy` im Instanz-Manifest (die App setzt sie auch als theme-color)."""
    return _brand(cfg).get("dark") or settings.club.dark or CLUBFORGE_INK


def candidates(cfg: dict) -> list[Source]:
    """Mögliche Quellen in Rangfolge; ob sie sich dekodieren lassen, zeigt erst `_render`."""
    b, c = _brand(cfg), settings.club
    out = [Source(("db", b[k]), "db", b[k]) for k in ("favicon", "logo", "logo_light") if b.get(k)]
    for value in (c.favicon, c.logo, c.logo_light):
        if not value.startswith(BRAND_PREFIX):
            continue  # https://… lädt der Server nicht selbst nach
        name = value[len(BRAND_PREFIX):]
        if "/" in name or ".." in name or BY_EXT.get(name.rsplit(".", 1)[-1].lower()) is None:
            continue  # SVG oder unbekannter Typ
        try:
            st = os.stat(os.path.join(BRAND_DIR, name))
        except OSError:
            continue
        out.append(Source(("file", name, st.st_mtime_ns, st.st_size), "file", name))
    return out


def _db_asset(sha: str) -> tuple[str, bytes] | None:
    """Typ und Inhalt eines hochgeladenen Logos (öffentlich wie /api/v1/branding/<sha>)."""
    from .db import engine

    with engine.connect() as conn:
        row = conn.execute(text("SELECT content_type, data FROM cf_club_asset(:s)"), {"s": sha}).first()
    return (row.content_type, bytes(row.data)) if row else None


def _load(src: Source) -> bytes | None:
    """Rohdaten einer Quelle; None, wenn es sie nicht (mehr) gibt oder sie kein Rasterbild ist."""
    try:
        if src.kind == "fallback":
            return FALLBACK.read_bytes()
        if src.kind == "file":
            with open(os.path.join(BRAND_DIR, src.ref), "rb") as f:
                return f.read()
        found = _db_asset(src.ref)
        return found[1] if found and found[0] in RASTER else None
    except OSError:
        return None
    except Exception as e:  # noqa: BLE001 – ohne Datenbank gilt die nächste Quelle
        log.warning("Logo %s nicht lesbar: %s", src.ref, e)
        return None


def _open(data: bytes) -> Image.Image | None:
    """Rasterbild als RGBA oder None (kein Bild, beschädigt, zu groß); nie eine Ausnahme."""
    try:
        im = Image.open(io.BytesIO(data))
        if im.format not in FORMATS or im.width * im.height > MAX_PIXELS:
            return None
        if im.format == "JPEG":
            im.draft("RGB", (1024, 1024))
        im.load()  # ICO: Pillow nimmt die größte Fassung
        return im.convert("RGBA")
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, UnidentifiedImageError, OSError,
            SyntaxError, ValueError):
        return None


def _rgb(color: str) -> tuple[int, int, int]:
    c = color.lstrip("#")
    try:
        return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
    except (ValueError, IndexError):
        return _rgb(CLUBFORGE_INK)


def plate(im: Image.Image, dark: str) -> tuple[int, int, int]:
    """Fläche hinter dem Logo. Ein deckendes Bild bringt seine eigene mit (Farbe der Ecke); ein helles Logo mit
    Transparenz (das Logo „für dunklen Grund“) kommt auf die dunkle Vereinsfarbe, ein dunkles auf Weiß."""
    if im.getchannel("A").getextrema()[0] == 255:
        r, g, b, _ = im.getpixel((0, 0))
        return r, g, b
    small = im.copy()
    small.thumbnail((64, 64))
    raw = small.tobytes()  # RGBA, je Pixel vier Bytes
    seen = [(raw[i], raw[i + 1], raw[i + 2]) for i in range(0, len(raw), 4) if raw[i + 3] >= 128]
    if not seen:
        return 255, 255, 255
    lum = sum(0.2126 * r + 0.7152 * g + 0.0722 * b for r, g, b in seen) / len(seen) / 255
    return _rgb(dark) if lum > 0.6 else (255, 255, 255)


def render(data: bytes, purpose: str, size: int, dark: str, full_bleed: bool = False) -> bytes | None:
    """PNG der Kantenlänge `size`, deckend (RGB). `full_bleed`: das Bild ist schon ein fertiges, quadratisches Symbol
    mit Schutzzone (clubforge-Symbol) und wird nur skaliert."""
    im = _open(data)
    if im is None:
        return None
    if full_bleed:
        out = ImageOps.fit(im, (size, size), Image.Resampling.LANCZOS)
    else:
        out = Image.new("RGBA", (size, size), (*plate(im, dark), 255))
        box = round(size * FIT[purpose])
        glyph = ImageOps.contain(im, (box, box), Image.Resampling.LANCZOS)
        out.alpha_composite(glyph, ((size - glyph.width) // 2, (size - glyph.height) // 2))
    buf = io.BytesIO()
    out.convert("RGB").save(buf, "PNG", optimize=True)
    return buf.getvalue()


# Fertige Symbole: Inhalt hängt nur an Quelle, Zweck, Größe und Farbe; wenige Einträge reichen
_rendered: OrderedDict[tuple, bytes] = OrderedDict()
_RENDERED_MAX = 32
FALLBACK_SOURCE = Source(("fallback",), "fallback", "")


def _cached(src: Source, purpose: str, size: int, dark: str) -> bytes | None:
    key = (src.key, purpose, size, dark)
    if key in _rendered:
        _rendered.move_to_end(key)
        return _rendered[key]
    data = _load(src)
    png = render(data, purpose, size, dark, full_bleed=src.kind == "fallback") if data else None
    if png is not None:
        _rendered[key] = png
        while len(_rendered) > _RENDERED_MAX:
            _rendered.popitem(last=False)
    return png


def _fallback_png(size: int) -> bytes:
    """Letzter Ausweg ohne Bilddatei (z. B. außerhalb des Images): eine Fläche in Tinte."""
    buf = io.BytesIO()
    Image.new("RGB", (size, size), _rgb(CLUBFORGE_INK)).save(buf, "PNG")
    return buf.getvalue()


def icon(cfg: dict, purpose: str, size: int) -> tuple[bytes, Source]:
    """Symbol aus der ersten verwendbaren Quelle, sonst aus dem clubforge-Symbol."""
    dark = theme_color(cfg)
    for src in [*candidates(cfg), FALLBACK_SOURCE]:
        png = _cached(src, purpose, size, dark)
        if png is not None:
            return png, src
    return _fallback_png(size), FALLBACK_SOURCE


def icon_version(cfg: dict) -> str:
    """Kurze Kennung der Symbole für `?v=` in den Manifest-URLs: wechselt mit Logo und Farbe."""
    dark = theme_color(cfg)
    _, src = icon(cfg, "any", 192)
    return hashlib.sha256(repr((src.key, dark)).encode()).hexdigest()[:12]


def share_target(cfg: dict) -> dict:
    """Ziel für „Teilen“ (W3C Web Share Target): Text und Links immer, Dateien nur, wo sie sich anhängen lassen."""
    on = club_config.modules(cfg)
    params: dict = {"title": "title", "text": "text", "url": "url"}
    if on["attachments"]:
        params["files"] = [{"name": "files", "accept": SHARE_FILES + (SHARE_VIDEOS if on["videos"] else [])}]
    return {"action": "/share", "method": "POST", "enctype": "multipart/form-data", "params": params}


def build_webmanifest(cfg: dict) -> dict:
    """Web-App-Manifest (W3C Web Application Manifest) aus der Vereinskonfiguration und CLUB_*."""
    name, short_name = club_names(settings.club, _brand(cfg))
    color = theme_color(cfg)
    v = icon_version(cfg)
    icons = [{"src": f"{router.prefix}/{file}?v={v}", "sizes": f"{size}x{size}", "type": "image/png",
              "purpose": purpose}
             for file, (purpose, size) in ICONS.items() if purpose != "apple"]
    return {
        # feste Kennung: ein neuer Name oder ein neues Logo ist dieselbe installierte App
        "id": "/",
        "name": name,
        "short_name": short_name,
        "lang": "de",
        "dir": "ltr",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "theme_color": color,
        "background_color": color,
        "icons": icons,
        "share_target": share_target(cfg),
    }


@router.get("/manifest.webmanifest", include_in_schema=False)
def webmanifest(request: Request) -> Response:
    body = json.dumps(build_webmanifest(club_config.cached()), ensure_ascii=False, separators=(",", ":")).encode()
    etag = '"' + hashlib.sha256(body).hexdigest()[:32] + '"'
    headers = {"ETag": etag, "Cache-Control": "public, max-age=300"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/manifest+json", headers=headers)


@router.get("/{file}", include_in_schema=False)
def webapp_icon(file: str, request: Request) -> Response:
    if file not in ICONS:
        raise Problem(404, "not_found", "Nicht gefunden")
    purpose, size = ICONS[file]
    cfg = club_config.cached()
    png, _ = icon(cfg, purpose, size)
    # Mit der aktuellen Version (URLs aus dem Manifest) unveränderlich, sonst (apple-touch-icon aus index.html) kurz
    current = request.query_params.get("v") == icon_version(cfg)
    cache = "public, max-age=31536000, immutable" if current else "public, max-age=3600"
    return Response(png, media_type="image/png", headers={"Cache-Control": cache, "X-Content-Type-Options": "nosniff"})
