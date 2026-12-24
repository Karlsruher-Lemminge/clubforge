"""Web-Paket eines Plugins lesen und ablegen (Schnittstellen § 4, Entwurf Plugin-System § 3.2).

Das ZIP kommt von Fremden. Gelesen wird es hier selbst statt mit `zipfile`: Größe, Name und Lage stehen in einem ZIP
doppelt, und wo sich beide Angaben widersprechen, nähme jeder Leser eine andere. Angenommen wird deshalb nur ein Archiv,
in dem alles zusammenpasst: ein Verzeichnis genau am Ende, keine Überschneidungen, Größen und Prüfsummen wie angegeben,
nur gewöhnliche Dateien. Entpackt wird höchstens bis zur Grenze, gleich was das Verzeichnis behauptet.

Es entsteht nie eine Datei auf der Platte. Namen dürfen nur `[A-Za-z0-9._/-]` enthalten: Kodierte Pfade weist Caddy ab
(§ 4), eine solche Datei wäre also nie erreichbar."""

import hashlib
import re
import stat
import struct
import zlib
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Connection, text

from .manifest import FILENAME, MAX_BYTES, Manifest, ManifestError
from .record_schema import Issue

MAX_ZIP = 12_000_000  # wie die Grenze in Caddy
MAX_UNPACKED = 10 * 1024 * 1024
MAX_FILES = 500
MAX_ENTRIES = 1000  # samt Ordnern
MAX_PATH = 200

_NAME = re.compile(r"[A-Za-z0-9._/-]+")
_END = struct.Struct("<4sHHHHLLH")
_CENTRAL = struct.Struct("<4sHHHHHHLLLHHHHHLL")
_LOCAL = struct.Struct("<4sHHHHHLLLHH")
_STORED, _DEFLATED = 0, 8
_ENCRYPTED, _SIZES_LATER = 0x1, 0x8

# Fest statt `mimetypes`: Das liest Tabellen des Systems, und mit `nosniff` lädt ein Modul nur mit dem richtigen Typ
MIME = {
    "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
    "mjs": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8",
    "json": "application/json; charset=utf-8", "map": "application/json; charset=utf-8",
    "txt": "text/plain; charset=utf-8", "csv": "text/csv; charset=utf-8", "svg": "image/svg+xml", "png": "image/png",
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "avif": "image/avif",
    "ico": "image/x-icon", "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf",
    "mp3": "audio/mpeg", "mp4": "video/mp4", "webm": "video/webm", "wasm": "application/wasm",
    "pdf": "application/pdf",
}


class PackageError(ManifestError):
    """Das ZIP ist unbrauchbar. Ein `ManifestError`, damit der Upload beides gleich beantwortet; `path` ist der Name
    der Datei im Paket."""


@dataclass(frozen=True)
class _Entry:
    name: str
    flags: int
    method: int
    crc: int
    packed: int
    size: int
    mode: int
    offset: int


def mime(path: str) -> str:
    _, dot, ext = path.rsplit("/", 1)[-1].rpartition(".")
    return MIME.get(ext.lower() if dot else "", "application/octet-stream")


def _directory(raw: bytes) -> tuple[list[_Entry], int]:
    """Einträge des Verzeichnisses und sein Anfang. Es steht genau vor dem Ende: kein Kommentar, nichts angehängt."""
    broken = PackageError([Issue("", "Die Datei ist kein lesbares ZIP-Archiv")])
    if len(raw) < _END.size:
        raise broken
    sig, disk, start_disk, here, total, length, start, comment = _END.unpack_from(raw, len(raw) - _END.size)
    if sig != b"PK\x05\x06" or disk or start_disk or here != total or comment:
        raise broken
    if start + length != len(raw) - _END.size:  # schließt ZIP64 aus: Dessen Zusätze stünden dazwischen
        raise broken
    if total > MAX_ENTRIES:
        raise PackageError([Issue("", "Das Paket hat zu viele Dateien")])
    out, at = [], start
    for _ in range(total):
        if at + _CENTRAL.size > start + length:
            raise broken
        (sig, _made, _need, flags, method, _t, _d, crc, packed, size, n, extra, note, disk, _attr, mode,
         offset) = _CENTRAL.unpack_from(raw, at)
        name = raw[at + _CENTRAL.size:at + _CENTRAL.size + n]
        at += _CENTRAL.size + n + extra + note
        if sig != b"PK\x01\x02" or disk or len(name) != n or at > start + length:
            raise broken
        out.append(_Entry(name.decode("latin-1"), flags, method, crc, packed, size, mode >> 16, offset))
    if at != start + length:
        raise broken
    return out, start


def _check_name(name: str) -> str:
    """Pfad ohne `/` am Ende eines Ordners. In der Meldung steht nur ein Name, der selbst unbedenklich ist."""
    if not _NAME.fullmatch(name):
        raise PackageError([Issue("", "Dateinamen im Paket dürfen nur A–Z, a–z, 0–9, Punkt, Strich, Unterstrich und "
                                      "Schrägstrich enthalten")])
    path = name.removesuffix("/")
    if len(path) > MAX_PATH or any(part.startswith(".") or not part for part in path.split("/")):
        raise PackageError([Issue(name[:MAX_PATH], "Nur ein Pfad im Paket ohne Punkt-Ordner")])
    return path


def _content(raw: bytes, e: _Entry, limit: int, room: int) -> tuple[bytes, int]:
    """Inhalt und Ende eines Eintrags; entpackt höchstens `room` Bytes."""
    lies = PackageError([Issue(e.name, "Angaben im ZIP-Archiv widersprechen sich")])
    if e.offset + _LOCAL.size > limit:
        raise lies
    sig, _need, flags, method, _t, _d, crc, packed, size, n, extra = _LOCAL.unpack_from(raw, e.offset)
    start = e.offset + _LOCAL.size + n + extra
    name = raw[e.offset + _LOCAL.size:e.offset + _LOCAL.size + n].decode("latin-1")
    if sig != b"PK\x03\x04" or name != e.name or flags != e.flags or method != e.method or start + e.packed > limit:
        raise lies
    if not flags & _SIZES_LATER and (crc, packed, size) != (e.crc, e.packed, e.size):
        raise lies
    data = raw[start:start + e.packed]
    if e.method == _DEFLATED:
        z = zlib.decompressobj(-zlib.MAX_WBITS)
        try:
            data = z.decompress(data, room + 1)
        except zlib.error:
            raise lies from None
        if len(data) > room:
            raise PackageError([Issue("", "Das Paket ist entpackt größer als 10 MB")])
        if not z.eof or z.unused_data:
            raise lies
    if len(data) != e.size or zlib.crc32(data) != e.crc:
        raise lies
    return data, start + e.packed


def _files(entries: list[_Entry]) -> Iterator[_Entry]:
    seen: set[str] = set()
    for e in entries:
        path = _check_name(e.name)
        if path in seen:
            raise PackageError([Issue(path, "Ein Dateiname kommt im Paket mehrfach vor")])
        seen.add(path)
        folder, kind = e.name.endswith("/"), stat.S_IFMT(e.mode)
        if kind not in ((0, stat.S_IFDIR) if folder else (0, stat.S_IFREG)) or (folder and e.size):
            raise PackageError([Issue(path, "Verweise und Sonderdateien sind im Paket nicht erlaubt")])
        if e.flags & _ENCRYPTED or e.method not in (_STORED, _DEFLATED):
            raise PackageError([Issue(path, "Verschlüsselte oder ungewöhnlich gepackte Dateien sind nicht erlaubt")])
        if not folder:
            yield e


def read_zip(raw: bytes) -> tuple[bytes, dict[str, bytes]]:
    """Manifest und übrige Dateien (Pfad → Inhalt) eines Pakets; wirft `PackageError`. Das Manifest liegt ganz oben und
    ist hier noch nicht geprüft."""
    if len(raw) > MAX_ZIP:
        raise PackageError([Issue("", "Das Paket ist zu groß")])
    entries, limit = _directory(raw)
    wanted = list(_files(entries))
    if len(wanted) > MAX_FILES:
        raise PackageError([Issue("", "Das Paket hat zu viele Dateien")])
    if sum(e.size for e in wanted) > MAX_UNPACKED:  # sagt es selbst; ob es stimmt, prüft `_content`
        raise PackageError([Issue("", "Das Paket ist entpackt größer als 10 MB")])
    files: dict[str, bytes] = {}
    room, end = MAX_UNPACKED, 0
    for e in sorted(wanted, key=lambda e: e.offset):
        if e.offset < end:  # mehrere Einträge auf denselben Daten: das Muster einer Zip-Bombe
            raise PackageError([Issue(e.name, "Angaben im ZIP-Archiv widersprechen sich")])
        if e.name == FILENAME and e.size > MAX_BYTES:
            raise PackageError([Issue("", "Das Manifest ist zu groß")])
        files[e.name], end = _content(raw, e, limit, room)
        room -= len(files[e.name])
    manifest = files.pop(FILENAME, None)
    if manifest is None:
        raise PackageError([Issue("", "Im Paket fehlt clubforge-plugin.json in der obersten Ebene")])
    return manifest, files


def check_pages(m: Manifest, files: Mapping[str, bytes]) -> None:
    """Jede Seite aus dem Web-Paket braucht ihre Datei; wirft `PackageError` mit der Stelle im Manifest."""
    missing = [Issue(f"/pages/{i}/path", "Diese Datei fehlt im Paket") for i, p in enumerate(m.pages)
               if p.kind == "app" and p.path not in files]
    if missing:
        raise PackageError(missing)


def store(conn: Connection, version_id: UUID, files: Mapping[str, bytes]) -> None:
    """Dateien einer neuen Fassung ablegen, in der Transaktion der Installation (nur Vereins-Admins, RLS)."""
    if files:
        conn.execute(text("""INSERT INTO plugin_file (version_id, path, content, sha256, mime)
                             VALUES (:v, :p, :c, :s, :m)"""),
                     [{"v": version_id, "p": p, "c": c, "s": hashlib.sha256(c).hexdigest(), "m": mime(p)}
                      for p, c in files.items()])
