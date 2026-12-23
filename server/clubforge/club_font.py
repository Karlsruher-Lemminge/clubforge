"""Schrift der Instanz (SPEC-darstellung F-DAR-01 AK5): eine Vereinsschrift, die der Betrieb in deploy/branding ablegt.

Vereinseigene oder kommerzielle Schriften kommen nie in App, Image oder Repo (AK2): Die Lizenz hält der Verein, nicht
das Produkt, und sie erlaubt selten, die Dateien an andere weiterzugeben. Der Betrieb legt die Dateien auf dem
Server ab und nennt sie in `CLUB_CUSTOM_FONT_*`; erst dann bietet die
Verwaltung das Schriftpaar `custom` an, und das Manifest nennt die Dateien (`theme.custom_font`). Die App lädt sie zur
Laufzeit vom Vereinsserver; fehlen sie oder scheitert das Laden, gilt das Standardpaar.

Je Rolle (Titel, Text, Fett) zwei Dateien mit gleichem Namen: `.woff2` für Web und Desktop-App, `.ttf` für iOS und
Android. Ausgeliefert unter dem sha256 des Inhalts, unveränderlich: So bleibt die Schrift auch offline im Cache.
"""

import hashlib
import logging
import os
import re
from dataclasses import dataclass

from fastapi import APIRouter, Response

from .config import CUSTOM_FONT, DEFAULT_FONT, Club
from .errors import Problem

log = logging.getLogger("clubforge.club_font")
router = APIRouter(prefix="/api/v1/branding/font")

BRAND_DIR = "/branding"
ROLES = ("display", "regular", "bold")
FORMATS = {"woff2": "font/woff2", "ttf": "font/ttf"}
MAGIC = {"woff2": (b"wOF2",), "ttf": (b"\x00\x01\x00\x00", b"true", b"OTTO")}
MAX_FONT = 2 * 1024 * 1024


@dataclass(frozen=True)
class FontFile:
    path: str
    sha256: str


@dataclass(frozen=True)
class CustomFont:
    name: str
    # Rolle → Format → Datei
    files: dict[str, dict[str, FontFile]]
    # Faktor auf die Schriftgrößen der App (Titel, Text), wie `displayScale`/`bodyScale` der gebündelten Paare
    display_scale: float
    body_scale: float

    def find(self, sha: str, fmt: str) -> FontFile | None:
        return next((f[fmt] for f in self.files.values() if f[fmt].sha256 == sha), None)


def _scale(name: str) -> float:
    try:
        v = float(os.environ.get(name) or 1)
    except ValueError:
        return 1.0
    return v if 0.5 <= v <= 1.5 else 1.0


def _base(value: str) -> str | None:
    """Dateiname relativ zu deploy/branding, ohne Endung; nie außerhalb des Verzeichnisses."""
    value = value.strip().removesuffix(".woff2").removesuffix(".ttf")
    if not value or value.startswith("/") or ".." in value.split("/"):
        return None
    return value


_cache: tuple[tuple, CustomFont | None] | None = None
_warned: set[str] = set()


def _warn(msg: str) -> None:
    if msg not in _warned:
        _warned.add(msg)
        log.warning("Schrift der Instanz: %s", msg)


def load() -> CustomFont | None:
    """Die Schrift aus CLUB_CUSTOM_FONT_*, wenn alle Dateien da und lesbar sind; sonst None (einmal im Log)."""
    global _cache
    name = (os.environ.get("CLUB_CUSTOM_FONT") or "").strip()
    if not name:
        return None
    raw = {r: os.environ.get(f"CLUB_CUSTOM_FONT_{r.upper()}") or "" for r in ROLES}
    # Ohne eigene Titel-Schrift setzt der fette Schnitt die Titel
    raw["display"] = raw["display"] or raw["bold"]
    bases = {r: _base(v) for r, v in raw.items()}
    if missing := [r for r, b in bases.items() if b is None]:
        _warn(f"CLUB_CUSTOM_FONT_{missing[0].upper()} fehlt oder ist ungültig")
        return None
    paths = {(r, fmt): os.path.join(BRAND_DIR, f"{b}.{fmt}") for r, b in bases.items() for fmt in FORMATS}
    try:
        stats = tuple((p, (st := os.stat(p)).st_mtime_ns, st.st_size) for p in paths.values())
    except OSError as e:
        _warn(f"{e.filename} fehlt")
        return None
    key = (name, stats, _scale("CLUB_CUSTOM_FONT_DISPLAY_SCALE"), _scale("CLUB_CUSTOM_FONT_BODY_SCALE"))
    if _cache and _cache[0] == key:
        return _cache[1]
    files: dict[str, dict[str, FontFile]] = {r: {} for r in ROLES}
    found: CustomFont | None = None
    for (role, fmt), path in paths.items():
        with open(path, "rb") as f:
            data = f.read(MAX_FONT + 1)
        if len(data) > MAX_FONT or not data.startswith(MAGIC[fmt]):
            _warn(f"{path} ist keine {fmt}-Datei oder größer als 2 MB")
            break
        files[role][fmt] = FontFile(path, hashlib.sha256(data).hexdigest())
    else:
        found = CustomFont(name, files, key[2], key[3])
    _cache = (key, found)
    return found


def effective(brand: dict, club: Club) -> str:
    """Schriftpaar, das gilt: Marke aus der Verwaltung vor CLUB_FONT; `custom` nur, solange die Dateien da sind."""
    font = brand.get("font") or club.font
    if font == CUSTOM_FONT and load() is None:
        font = club.font if club.font != CUSTOM_FONT else DEFAULT_FONT
    return font


def manifest_entry(public_url: str) -> dict | None:
    """`theme.custom_font` im Manifest: Name, Größenfaktoren und je Rolle die Adressen beider Formate."""
    f = load()
    if f is None:
        return None
    base = public_url.rstrip("/") + router.prefix
    return {"name": f.name, "display_scale": f.display_scale, "body_scale": f.body_scale,
            "files": {r: {fmt: f"{base}/{ff.sha256}.{fmt}" for fmt, ff in fs.items()} for r, fs in f.files.items()}}


def font_face_css(public_url: str = "") -> str:
    """@font-face und Familien für die Seiten des Servers (Datenschutz, Kontolöschung); leer ohne Schrift."""
    f = load()
    if f is None:
        return ""
    base = public_url.rstrip("/") + router.prefix
    faces = "".join(f"@font-face{{font-family:'cf-{r}';src:url('{base}/{fs['woff2'].sha256}.woff2') format('woff2');"
                    "font-display:swap}" for r, fs in f.files.items())
    return (f"{faces}body{{font-family:'cf-regular',Lato,'Helvetica Neue',Arial,sans-serif}}"
            "h1,h2{font-family:'cf-display','cf-regular',sans-serif;font-weight:normal}"
            "h3,h4,h5,strong,b,th{font-family:'cf-bold','cf-regular',sans-serif;font-weight:normal}")


@router.get("/{file}", include_in_schema=False)
def font_file(file: str) -> Response:
    """Öffentlich wie Logos (Manifest, Anmeldung, Seiten des Servers); der Name ist der Inhalt."""
    m = re.fullmatch(r"([0-9a-f]{64})\.(woff2|ttf)", file)
    f = load() if m else None
    found = f.find(m[1], m[2]) if f and m else None
    if found is None:
        raise Problem(404, "not_found", "Nicht gefunden")
    try:
        with open(found.path, "rb") as fh:
            data = fh.read(MAX_FONT + 1)
    except OSError:
        raise Problem(404, "not_found", "Nicht gefunden") from None
    if hashlib.sha256(data).hexdigest() != found.sha256:
        # Datei wurde gerade ersetzt: der nächste Abruf des Manifests nennt den neuen Namen
        raise Problem(404, "not_found", "Nicht gefunden")
    return Response(data, media_type=FORMATS[m[2]], headers={
        "Cache-Control": "public, max-age=31536000, immutable", "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff"})
