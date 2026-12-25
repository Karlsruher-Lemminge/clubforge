#!/usr/bin/env python3
"""Plugin prüfen und packen, ohne laufendes clubforge und nur mit der Python-Standardbibliothek (ab 3.9).

    scripts/plugin.py check <manifest.json | ordner | paket.zip>
    scripts/plugin.py pack  <ordner> [-o datei.zip]
    scripts/plugin.py serve <ordner> [--port 8400] [--termine <datei.json>]

Zuerst kommt eine schnelle eigene Prüfung, danach der Prüfer des Servers im Image (`docker run`, ohne Netz). Nur er
entscheidet wie beim Hochladen; `--quick` lässt ihn weg. Das Image lädst du einmal mit `docker pull`; welches, sagt das
Skript. Ein anderes nennt CF_IMAGE. Liegt der Code von clubforge daneben, gilt dieser statt des Codes im Image.

`serve` zeigt die Seiten des Plugins in einem nachgebauten clubforge (plugin_serve.py), nur auf diesem Rechner.

Rückgabe: 0 in Ordnung, 1 Fehler gefunden, 2 falscher Aufruf, 3 die volle Prüfung lief nicht.

Das ZIP ist bei gleichem Inhalt immer gleich: Der Server erkennt eine Fassung an ihrer Prüfsumme und lehnt dieselbe
Versionsnummer mit anderen Bytes ab (`version_exists`). Deshalb feste Zeit, feste Reihenfolge und keine Kompression,
deren Ergebnis von der zlib abhinge."""

from __future__ import annotations

import argparse
import importlib.util
import io
import json
import os
import re
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
FILENAME = "clubforge-plugin.json"
# Wie plugins/package.py und plugins/manifest.py; server/tests/test_plugin_tool.py hält sie gleich
MAX_ZIP = 12_000_000
MAX_UNPACKED = 10 * 1024 * 1024
MAX_FILES = 500
MAX_PATH = 200
MAX_MANIFEST = 262_144
KNOWN_TYPES = frozenset("html js mjs css json map txt csv svg png jpg jpeg gif webp avif ico woff woff2 ttf otf mp3 "
                        "mp4 webm wasm pdf".split())
JUNK = {"__MACOSX", "node_modules", "__pycache__", "Thumbs.db", "desktop.ini"}

# Echte Werte, keine Platzhalter wie `cfi_…`; beim Schlüssel müssen Daten folgen, Bibliotheken nennen nur die Kopfzeile
SECRETS = (
    ("ein Token von clubforge", re.compile(rb"(?<![A-Za-z0-9])cf[a-z]_[A-Za-z0-9_-]{20,}")),
    ("ein Webhook-Geheimnis", re.compile(rb"(?<![A-Za-z0-9])whsec_[A-Za-z0-9_-]{20,}")),
    ("einen privaten Schlüssel", re.compile(rb"BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----"
                                            rb"(?:\s|\\[nr])*[A-Za-z0-9+/:-]{16}")),
)

OK, FAILED, USAGE, INCOMPLETE = 0, 1, 2, 3

# Läuft im Server-Image: dieselben Schritte wie `_upload` in plugins/admin.py, soweit sie ohne Datenbank gehen
CHECKER = """
import json, sys
try:
    from clubforge.plugins.manifest import ManifestError, parse_manifest
    from clubforge.plugins.package import check_pages, read_zip
except ModuleNotFoundError as e:
    print(json.dumps({"missing": str(e)}))
    sys.exit()
raw = sys.stdin.buffer.read()
out = {"issues": []}
try:
    if sys.argv[1] == "zip":
        source, files = read_zip(raw)
        m = parse_manifest(source)
        check_pages(m, files)
    else:
        m = parse_manifest(raw)
        out["package"] = m.has_package
except ManifestError as e:
    out["issues"] = [[i.path, i.message] for i in e.issues]
print(json.dumps(out))
"""


class Stop(Exception):
    def __init__(self, code: int, *lines: str):
        self.code, self.lines = code, lines


def skipped(name: str) -> bool:
    return name in JUNK or name.startswith(".")


def read_folder(root: Path, out: Path | None = None) -> tuple[dict[str, bytes], list[str]]:
    """Dateien eines Plugin-Ordners (Pfad im Paket → Inhalt) und was übergangen wurde"""
    files: dict[str, bytes] = {}
    left: list[str] = []
    problems: list[str] = []
    size = 0

    def walk(folder: Path) -> None:
        nonlocal size
        for p in sorted(folder.iterdir()):
            name = p.relative_to(root).as_posix()
            if skipped(p.name) or (folder == root and p.suffix.lower() == ".zip") or (out and p.resolve() == out):
                left.append(name)
            elif p.is_symlink():
                problems.append(f"{name}: Verweise (Symlinks) nimmt der Server nicht an")
            elif p.is_dir():
                walk(p)
            elif not p.is_file():
                problems.append(f"{name}: keine gewöhnliche Datei")
            elif not re.fullmatch(r"[A-Za-z0-9._/-]+", name):
                problems.append(f"{name}: Erlaubt sind in Namen nur A–Z, a–z, 0–9, Punkt, Strich und Unterstrich")
            elif len(name) > MAX_PATH:
                problems.append(f"{name}: Der Pfad hat mehr als {MAX_PATH} Zeichen")
            else:
                size += p.stat().st_size
                if size > MAX_UNPACKED:
                    raise Stop(FAILED, "Die Dateien sind zusammen größer als 10 MB")
                files[name] = p.read_bytes()

    walk(root)
    if len(files) > MAX_FILES:
        problems.append(f"{len(files)} Dateien, erlaubt sind {MAX_FILES}")
    if FILENAME not in files:
        problems.append(f"{FILENAME} fehlt in {root}")
    if problems:
        raise Stop(FAILED, *problems)
    return files, left


def build_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for name in sorted(files, key=lambda n: (n != FILENAME, n)):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3  # sonst stünde dort das System, auf dem gepackt wird
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            z.writestr(info, files[name])
    return buf.getvalue()


def quick(raw: bytes, files: dict[str, bytes] | None) -> tuple[dict, list[str]]:
    """Die häufigsten Fehler, ohne Docker. `files` fehlt, wenn nur das Manifest da ist."""
    if len(raw) > MAX_MANIFEST:
        raise Stop(FAILED, "Das Manifest ist zu groß")
    try:
        m = json.loads(raw.decode("utf-8"))
    except UnicodeDecodeError:
        raise Stop(FAILED, "Das Manifest ist nicht in UTF-8 gespeichert") from None
    except json.JSONDecodeError as e:
        raise Stop(FAILED, f"Das Manifest ist kein gültiges JSON: Zeile {e.lineno}, Spalte {e.colno}: "
                           f"{e.msg}") from None
    except RecursionError:
        raise Stop(FAILED, "Das Manifest ist zu tief verschachtelt") from None
    if not isinstance(m, dict):
        raise Stop(FAILED, "Das Manifest muss ein JSON-Objekt sein")
    needed = ("manifest", "id", "version", "min_clubforge", "name", "publisher")
    problems = [f"/{k}: fehlt" for k in needed if k not in m]
    if "id" in m and not (isinstance(m["id"], str) and re.fullmatch(r"[a-z][a-z0-9-]{1,39}", m["id"])):
        problems.append("/id: Kleinbuchstaben, Ziffern und Strich, 2 bis 40 Zeichen, vorn ein Buchstabe")
    for k in ("version", "min_clubforge"):
        if k in m and not (isinstance(m[k], str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", m[k])):
            problems.append(f"/{k}: drei Zahlen, etwa 1.0.0")
    if files is not None:
        for i, p in enumerate(m["pages"] if isinstance(m.get("pages"), list) else []):
            if isinstance(p, dict) and p.get("kind") == "app" and p.get("path") not in files:
                problems.append(f"/pages/{i}/path: Die Datei {p.get('path')!r} fehlt im Paket")
    return m, problems


def hints(files: dict[str, bytes]) -> list[str]:
    """Was der Server annimmt, im Browser aber nicht läuft oder unbeabsichtigt öffentlich wird"""
    out = []
    for name, content in sorted(files.items()):
        ext = name.rsplit("/", 1)[-1].rpartition(".")[2].lower()
        if ext not in KNOWN_TYPES:
            out.append(f"{name}: unbekannte Endung, wird als Download ausgeliefert. Alles im Paket ist öffentlich")
        if ext != "html":
            continue
        html = re.sub(r"<!--.*?-->", "", content.decode("utf-8", "replace"), flags=re.S)
        for attrs, body in re.findall(r"<script\b([^>]*)>(.*?)</script\s*>", html, flags=re.S | re.I):
            if not re.search(r"\bsrc\s*=", attrs, re.I) and body.strip():
                out.append(f"{name}: Skript im HTML. Die Sandbox führt nur eigene Dateien aus: <script src=\"…\">")
        if re.search(r"<[^>]*\son[a-z]+\s*=", html, re.I):
            out.append(f"{name}: on…-Attribut im HTML. Die Sandbox führt es nicht aus: addEventListener benutzen")
        for url in re.findall(r"<(?:script|link|img)\b[^>]*?\b(?:src|href)\s*=\s*[\"']?((?:https?:)?/[^\"'\s>]*)",
                              html, re.I):
            out.append(f"{name}: {url} liegt nicht im Paket und wird nicht geladen. Relative Pfade benutzen")
    return out


def secrets(files: dict[str, bytes]) -> list[str]:
    """Der Wert selbst steht nicht in der Meldung: Sie landet in Protokollen und Chats"""
    return [f"{name}: enthält {what}. Alles im Paket ist öffentlich. Nimm den Wert heraus und erneuere ihn, falls er "
            "schon jemandem vorlag" for name, content in sorted(files.items()) for what, pattern in SECRETS
            if pattern.search(content.replace(b"\0", b""))]  # ohne Nullbytes, sonst bliebe UTF-16 unbemerkt


def with_code() -> bool:
    return (REPO / "server/clubforge/plugins/package.py").is_file()


def default_image() -> str:
    if with_code():
        return "clubforge:dev"
    try:
        version = (REPO / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:  # nur das Skript kopiert
        version = "latest"
    return f"clubforgeapp/clubforge:{version}"


def docker_check(raw: bytes, kind: str) -> list[str]:
    image = os.environ.get("CF_IMAGE") or default_image()
    not_run = "Die volle Prüfung lief nicht"
    try:
        known = subprocess.run(["docker", "image", "inspect", image], capture_output=True, text=True)
    except FileNotFoundError:
        raise Stop(INCOMPLETE, f"{not_run}: Docker ist nicht installiert. Nur schnell prüfen: --quick") from None
    if known.returncode:
        if "no such image" in known.stderr.lower():
            raise Stop(INCOMPLETE, f"{not_run}: Das Image {image} gibt es auf diesem Rechner nicht.",
                       *([] if image == "clubforge:dev" else [f"Einmal laden: docker pull {image}"]),
                       "Mit CF_IMAGE=<image> ein vorhandenes Server-Image nennen oder nur schnell prüfen: --quick")
        raise Stop(INCOMPLETE, f"{not_run}: Docker antwortet nicht: {known.stderr.strip()[:300]}")
    mount = []
    if with_code():
        mount = ["-v", f"{REPO / 'server'}:/repo:ro", "-w", "/repo", "-e", "PYTHONPATH=/repo", "-e",
                 "PYTHONDONTWRITEBYTECODE=1"]
    run = subprocess.run(["docker", "run", "--rm", "-i", "--pull=never", "--network=none", *mount, "--entrypoint",
                          "python", image, "-c", CHECKER, kind], input=raw, capture_output=True)
    try:
        answer = json.loads(run.stdout.decode().strip().splitlines()[-1])
    except (IndexError, ValueError):
        last = (run.stderr.decode(errors="replace").strip().splitlines() or ["keine Ausgabe"])[-1]
        raise Stop(INCOMPLETE, f"{not_run}: Der Prüfer im Image {image} ist gescheitert: {last[:300]}") from None
    if "missing" in answer:
        raise Stop(INCOMPLETE, f"{not_run}: Im Image {image} fehlt der Prüfer ({answer['missing']}).",
                   "Mit CF_IMAGE=<image> ein Image nennen, das Plugins kennt")
    if answer.get("package"):
        print("Hinweis: Dieses Plugin hat eigene Seiten. Hochladen lässt es sich nur als ZIP (pack).")
    return [f"{path or 'Paket'}: {message}" for path, message in answer["issues"]]


def verify(raw: bytes, kind: str, source: bytes, files: dict[str, bytes] | None, fast: bool) -> dict:
    if found := secrets(files or {FILENAME: source}):
        raise Stop(FAILED, *found)
    m, problems = quick(source, files)
    for h in hints(files or {}):
        print(f"Hinweis: {h}")
    if problems:
        raise Stop(FAILED, *problems)
    if fast:
        print("Schnell geprüft. Ob der Server das Plugin annimmt, zeigt erst die volle Prüfung (ohne --quick).")
        return m
    if problems := docker_check(raw, kind):
        raise Stop(FAILED, *problems)
    print(f"In Ordnung: {m['id']} {m['version']} (braucht clubforge {m['min_clubforge']} oder neuer)")
    print("Nicht prüfbar ohne Zielserver: seine Version und ob Name und Versionsnummer dort noch frei sind.")
    return m


def note(left: list[str]) -> None:
    if left:
        print(f"Nicht im Paket: {', '.join(left[:10])}{' …' if len(left) > 10 else ''}")


def check(target: Path, fast: bool) -> None:
    if target.is_dir():
        files, left = read_folder(target)
        note(left)
        verify(build_zip(files), "zip", files[FILENAME], files, fast)
        return
    if not target.is_file():
        raise Stop(USAGE, f"{target} gibt es nicht")
    if target.stat().st_size > MAX_ZIP:
        raise Stop(FAILED, "Die Datei ist größer als 12 MB")
    raw = target.read_bytes()
    if not raw.startswith(b"PK"):
        verify(raw, "json", raw, None, fast)
        return
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            foreign = [i.filename for i in infos if any(skipped(part) for part in i.filename.split("/"))]
            if foreign:
                raise Stop(FAILED, f"{foreign[0]}: Solche Dateien nimmt der Server nicht an. Mit pack neu packen")
            if sum(i.file_size for i in infos) > MAX_UNPACKED:
                raise Stop(FAILED, "Das Paket ist entpackt größer als 10 MB")
            files = {i.filename: z.read(i) for i in infos}
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, OSError, ValueError) as e:
        raise Stop(FAILED, f"Das ZIP ist nicht lesbar: {e}") from None
    if FILENAME not in files:
        inside = next((n for n in files if n.endswith("/" + FILENAME)), None)
        raise Stop(FAILED, f"{FILENAME} muss ganz oben im ZIP liegen" + (f", nicht unter {inside}" if inside else ""))
    verify(raw, "zip", files[FILENAME], files, fast)


def pack(folder: Path, out: Path | None, fast: bool) -> None:
    if not folder.is_dir():
        raise Stop(USAGE, f"{folder} ist kein Ordner")
    files, left = read_folder(folder, out.resolve() if out else None)
    note(left)
    raw = build_zip(files)
    m = verify(raw, "zip", files[FILENAME], files, fast)
    out = out or Path(f"{m['id']}-{m['version']}.zip")
    try:
        out.write_bytes(raw)
    except OSError as e:
        raise Stop(USAGE, f"{out} lässt sich nicht schreiben: {e.strerror}") from None
    print("Im Paket und damit öffentlich:")
    for name in sorted(files):
        print(f"  {name}")
    print(f"Gepackt: {out} ({len(files)} Dateien, {len(raw)} Bytes)")


def serve(folder: Path, port: int, events: Path | None = None) -> None:
    if not folder.is_dir():
        raise Stop(USAGE, f"{folder} ist kein Ordner")
    beside = Path(__file__).resolve().with_name("plugin_serve.py")
    if not beside.is_file():
        raise Stop(USAGE, f"{beside} fehlt. serve braucht den ganzen Ordner des Repos, nicht nur dieses Skript")
    spec = importlib.util.spec_from_file_location("plugin_serve", beside)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    files, left = read_folder(folder)
    note(left)
    _, problems = quick(files[FILENAME], files)
    if problems:
        raise Stop(FAILED, *problems)
    for h in hints(files):
        print(f"Hinweis: {h}")
    server = module.serve(folder, port, sys.modules[__name__], events)
    print(f"Ausprobieren: http://127.0.0.1:{server.server_address[1]}/   Beenden mit Strg+C")
    print("Das ist ein Nachbau. Rechte und Freigabe prüft erst dein Testverein, das Manifest erst check.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.server_close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="plugin.py", description="clubforge-Plugin prüfen, packen und ausprobieren",
                                epilog="Rückgabe: 0 in Ordnung, 1 Fehler gefunden, 2 falscher Aufruf, 3 volle Prüfung "
                                       "lief nicht. CF_IMAGE nennt das Server-Image (Vorgabe "
                                       f"{default_image()}).")
    sub = p.add_subparsers(dest="command", required=True)
    c = sub.add_parser("check", help="Manifest, Ordner oder ZIP prüfen")
    c.add_argument("target", type=Path)
    k = sub.add_parser("pack", help="Ordner prüfen und als ZIP packen")
    k.add_argument("target", type=Path)
    k.add_argument("-o", "--output", type=Path)
    v = sub.add_parser("serve", help="Seiten im eigenen Browser ausprobieren, ohne clubforge")
    v.add_argument("target", type=Path)
    v.add_argument("--port", type=int, default=8400)
    v.add_argument("--termine", type=Path, metavar="DATEI", help="eigene Termine als JSON, Form wie events.list")
    for s in (c, k):
        s.add_argument("--quick", action="store_true", help="ohne den Prüfer des Servers")
    a = p.parse_args(argv)
    try:
        if a.command == "check":
            check(a.target, a.quick)
        elif a.command == "serve":
            serve(a.target, a.port, a.termine)
        else:
            pack(a.target, a.output, a.quick)
    except Stop as e:
        for line in e.lines:
            print(line if e.code != FAILED else f"Fehler: {line}", file=sys.stderr)
        return e.code
    return OK


if __name__ == "__main__":
    sys.exit(main())
