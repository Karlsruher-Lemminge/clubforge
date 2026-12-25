#!/usr/bin/env python3
"""Erzeugt den Inhalt des öffentlichen Repos für Plugin-Autor:innen und prüft ihn. Aufruf: scripts/plugin-repo.sh <Ziel>

Der Code von clubforge bleibt privat; Quelle ist nur dieses Repo, dort wird nichts von Hand gepflegt. Gelesen wird der
committete Stand (HEAD), damit nichts Halbfertiges hinausgeht; `--worktree` nimmt zum Ausprobieren die Dateien, wie sie
gerade sind. Veröffentlicht wird hier nichts.

Geprüft wird das Ergebnis, nicht die Quelle: Links nur auf Dateien im Ziel, keine Verweise auf privaten Code, keine
fremden Hosts, Mailadressen, Schlüssel oder echten Namen. Welche Namen verboten sind, steht absichtlich nicht hier: Sie
kommen aus der Git-Historie (Autor:innen, Organisation) und aus der Datei in CF_PRIVATE_WORDS (ein Wort je Zeile).

Rückgabe: 0 in Ordnung, 1 Funde (der Ordner bleibt zum Ansehen liegen), 2 falscher Aufruf."""

from __future__ import annotations

import argparse
import importlib.util
import io
import os
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = "scripts/plugin-repo"
MARKER = ".clubforge-plugin-repo"

SOURCES = (
    "VERSION",  # plugin.py nennt danach das passende Server-Image
    "docs/plugins",
    "docs/api/anmeldung.md",
    "docs/api/integration.md",
    "docs/api/regeln.md",
    "docs/api/webhooks.md",
    "docs/beispiele/hallenbelegung.py",
    "plugins/vorlagen",
    "scripts/plugin.py",
    TEMPLATES,
)

# Was auf Seiten verweist, die es dort nicht gibt. Jeder Eintrag muss genau einmal passen, sonst bricht der Lauf ab
REPLACE = (
    ("docs/api/anmeldung.md", "die Anmeldeseite, siehe [Protokoll](../mcp/protokoll.md)", "die Anmeldeseite"),
    ("docs/api/anmeldung.md", " ([Einzelheiten](../betrieb/anmeldung.md))", ""),
    ("docs/api/integration.md", "[persönliche API](persoenlich.md)", "persönliche API (hier nicht beschrieben)"),
    ("docs/api/regeln.md", "; sie stehen [dort](persoenlich.md)", ""),
    ("docs/api/regeln.md", "[Changelog](../../CHANGELOG.md)", "Changelog"),
    ("docs/api/regeln.md", " ([Versionen](../versionen.md))", ""),
    (
        "docs/plugins/datenschutz.md",
        "steht unter [Datenschutz im Betrieb](../betrieb/datenschutz.md)",
        "weiß, wer clubforge bei euch betreibt",
    ),
)
# Herkunftsangaben in erzeugten Dateien, überall
ORIGIN = (
    (re.compile(r"Erzeugt aus [^,\n]+, nicht von Hand ändern"), "Erzeugt, nicht von Hand ändern"),
    (re.compile(r" \(Entwurf Plugin-System § [\d.]+, ADR \d+\)"), ""),
    (re.compile(r" Gleich `_HIDDEN` in server/clubforge/plugins/manifest\.py;"), ""),
    (re.compile(r" \(§ [\d.]+\); gleich `clubforge\.plugins\.scopes\.ACT_COMMANDS`"), ""),
)
MAINTAIN = re.compile(r"\n## An dieser Dokumentation arbeiten\n.*\Z", re.S)
OTHER = (
    "- [Integrations-API](../api/integration.md): Schnittstelle für Programme mit Dienstkonto\n",
    "- [Webhooks](../api/webhooks.md): Ereignisse an eigene Programme\n",
)

PRIVATE = re.compile(
    r"server/(?:clubforge|tests|alembic)|packages/|\b(?:apps|deploy|e2e)/|docs/(?:adr|betrieb|spec|superpowers|mcp)\b|"
    r"scripts/(?!plugin\.py)[\w-]+\.\w+|\bADR[ -]?\d|\bSPEC(?:-\w+)?\b|\bEntwurf\b[^\n]{0,30}§|CLAUDE\.md|"
    r"clubforge:dev|ghcr\.io"
)
MAY_NAME_PRIVATE = {"scripts/plugin.py"}  # sucht den Code neben sich und kommt ohne ihn aus

HOST = re.compile(
    r"(?<![\w.@/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"
    r"(?:de|com|net|org|io|dev|eu|email|app|cloud|me|info|local|lan|internal|home)\b(?!\()",
    re.I,
)
URL = re.compile(r"\b(?:https?|wss?|ssh|git)://([^\s/\"'`<>)\\,;]*)", re.I)
HOSTS_OK = {"json-schema.org", "caddyserver.com", "127.0.0.1", "localhost"}
MAIL = re.compile(r"[\w.%+-]+@([\w-]+(?:\.[\w-]+)+)")
IP = re.compile(r"(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])")
SECRETS = (
    ("Zugang", re.compile(r"\b(?:cf[a-z]_|whsec_|gh[a-z]_|github_pat_|dckr_pat_|sk-|xox[a-z]-|AKIA)[A-Za-z0-9_-]{12,}")),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.")),
    ("privater Schlüssel", re.compile(r"-----BEGIN [A-Z ]*(?:KEY|CERTIFICATE)")),
    ("langer Schlüssel", re.compile(r"(?<![\w+#.-])(?=[\w+-]*\d)(?=[\w+-]*[A-Za-z])[A-Za-z0-9+_-]{40,}={0,2}(?!\w)")),
)
SIGNATURE = re.compile(r"\bv1=[0-9a-f]{64}\b")  # Beispiel mit einem Geheimnis, das es nur im Test gab
NAME_FIELD = re.compile(r'"(?:display_name|first_name|last_name)"\s*:\s*"([^"]*)"')
NAMES_OK = {"", "Ada", "Admin", "Otto", "Beispiel", "Mia"}


def git(*args: str) -> bytes:
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True).stdout


def read(worktree: bool) -> dict[str, bytes]:
    if worktree:
        names = git("ls-files", "-z", "-co", "--exclude-standard", "--", *SOURCES).decode().split("\0")
        return {n: (ROOT / n).read_bytes() for n in names if n and (ROOT / n).is_file()}
    files = {}
    with tarfile.open(fileobj=io.BytesIO(git("archive", "HEAD", "--", *SOURCES))) as tar:
        for m in tar.getmembers():
            if m.issym() or m.islnk():
                raise SystemExit(f"{m.name}: Verweise (Symlinks) gehören nicht ins öffentliche Repo")
            if m.isfile():
                files[m.name] = tar.extractfile(m).read()
    return files


def docs_tool():
    spec = importlib.util.spec_from_file_location("plugin_docs", ROOT / "scripts/plugin-docs.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def transform(files: dict[str, bytes], version: str) -> dict[str, str]:
    out = {}
    for name, raw in files.items():
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise SystemExit(f"{name}: keine Textdatei, das kann hier niemand prüfen") from None
        if name.startswith(TEMPLATES + "/"):
            name = name.removeprefix(TEMPLATES + "/")
            text = text.replace("{version}", version).replace("{image}", f"clubforgeapp/clubforge:{version}")
        for pattern, new in ORIGIN:
            text = pattern.sub(new, text)
        out[name] = text
    for name, old, new in REPLACE:
        if out[name].count(old) != 1:
            raise SystemExit(f"{name}: {old!r} steht dort nicht genau einmal, bitte REPLACE in plugin-repo.py anpassen")
        out[name] = out[name].replace(old, new)
    out["docs/plugins/AGENTS.md"] = MAINTAIN.sub("", out["docs/plugins/AGENTS.md"])
    out[MARKER] = "Dieser Ordner wird erzeugt und dabei jedes Mal ganz neu geschrieben.\n"
    return out


def write(target: Path, files: dict[str, str]) -> None:
    if target.exists():
        if not target.is_dir():
            raise SystemExit(f"{target} ist kein Ordner")
        old = [p for p in target.iterdir() if p.name != ".git"]
        if old and not (target / MARKER).is_file():
            raise SystemExit(f"{target} ist nicht leer und nicht von hier. Es wird nichts gelöscht")
        for p in old:
            shutil.rmtree(p) if p.is_dir() and not p.is_symlink() else p.unlink()
    for name, text in files.items():
        p = target / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(text.encode("utf-8"))
    (target / "scripts/plugin.py").chmod(0o755)


def links(tool, target: Path, files: dict[str, str]) -> list[str]:
    tool.DOCS = target
    texts = {target / n: t for n, t in files.items() if n.endswith((".md", "llms.txt", "llms-full.txt"))}
    out = tool.broken(texts)
    for p, text in texts.items():
        for m in tool.LINK.finditer(tool.FENCE.sub("", text)):
            path = m[2].partition("#")[0]
            if path and not re.match(r"[a-z]+:", path) and not (p.parent / path).resolve().is_relative_to(target):
                out.append(f"{p.relative_to(target)}: {m[2]} führt aus dem Repo hinaus")
    return out


def private_words() -> set[str]:
    """Namen der Autor:innen und der Organisation, dazu eigene Wörter. „clubforge“ ist der Name des Produkts."""
    raw = git("log", "--format=%an%n%cn").decode().splitlines()
    raw += [m.partition("@")[2].rsplit(".", 1)[0] for m in git("log", "--format=%ae").decode().splitlines()]
    raw += re.findall(r"[:/]([\w.-]+)/[\w.-]+$", git("remote", "-v").decode().replace(" (fetch)", ""), re.M)
    if extra := os.environ.get("CF_PRIVATE_WORDS"):
        raw += Path(extra).read_text(encoding="utf-8").splitlines()
    words = {w.lower() for line in {*raw} for w in re.split(r"[^\w]+", line)} | {r.strip().lower() for r in raw}
    common = {"clubforge", "github", "users", "noreply", "dependabot", "web-flow", "actions", "anthropic", "claude"}
    return {w for w in words if len(w) >= 4 and w not in common and not w.isdigit() and "[bot]" not in w
            and "noreply" not in w}


def allowed(host: str) -> bool:
    if "[" in host:  # Muster in einem Schema, keine Adresse
        return True
    host = host.lower().rpartition("@")[2]
    host = host.partition(":")[0].strip(".")
    return not re.search(r"[a-z0-9]", host) or host in HOSTS_OK or host == "example.org" or host.endswith(".example.org")


def leaks(files: dict[str, str], words: set[str]) -> list[str]:
    out = []
    names = re.compile("|".join(sorted(map(re.escape, words), key=len, reverse=True)), re.I) if words else None
    for name, text in files.items():
        for n, line in enumerate(text.splitlines(), 1):
            def found(what: str, value: str, at: int = n, file: str = name) -> None:
                out.append(f"{file}:{at}: {what}: {value[:80]}")

            plain = urllib.parse.unquote(line)
            if name not in MAY_NAME_PRIVATE and (m := PRIVATE.search(line)):
                found("Verweis auf Privates", m[0])
            for text_ in {line, plain}:
                for m in URL.finditer(text_):
                    if not allowed(m[1]):
                        found("fremde Adresse", m[0])
                for m in HOST.finditer(text_):
                    if not allowed(m[0]):
                        found("fremder Host", m[0])
                for m in MAIL.finditer(text_):
                    if not allowed(m[1]):
                        found("Mailadresse", m[0])
            for m in IP.finditer(line):
                if m[0] not in HOSTS_OK:
                    found("IP-Adresse", m[0])
            rest = SIGNATURE.sub("", line)
            for what, pattern in SECRETS:
                if m := pattern.search(rest):
                    found(what, m[0])
            for m in NAME_FIELD.finditer(line):
                if not set(m[1].split()) <= NAMES_OK:
                    found("Personenname, bitte ansehen", m[1])
            if names and (m := names.search(line)):
                found("verbotenes Wort", m[0])
    return out


def main() -> int:
    p = argparse.ArgumentParser(prog="plugin-repo.sh", description=__doc__.split("\n\n")[0])
    p.add_argument("target", type=Path)
    p.add_argument("--worktree", action="store_true", help="Dateien, wie sie gerade sind, statt HEAD")
    a = p.parse_args()
    target = a.target.resolve()
    if target.is_relative_to(ROOT):
        p.error("Der Zielordner muss außerhalb dieses Repos liegen")

    sources = read(a.worktree)
    version = sources["VERSION"].decode().strip()
    files, tool = transform(sources, version), docs_tool()
    tool.DOCS, tool.OTHER = target / "docs/plugins", OTHER
    write(target, files)
    built = tool.llms({p: files[p.relative_to(target).as_posix()] for p in tool.pages()})
    files.update({f"docs/plugins/{n}": t for n, t in built.items()})
    write(target, files)

    problems = links(tool, target, files) + leaks(files, private_words())
    for x in problems:
        print(x, file=sys.stderr)
    print(f"{len(files)} Dateien in {target}, Stand clubforge {version}")
    if a.worktree:
        print("Hinweis: --worktree enthält nicht committete Dateien und ist nicht zum Veröffentlichen gedacht")
    tagged = subprocess.run(["git", "-C", str(ROOT), "diff", "--quiet", f"v{version}", "HEAD", "--", "server/clubforge",
                             "packages"], capture_output=True).returncode
    if tagged:
        print(f"Hinweis: Der Code ist nicht der von v{version}. Zum Veröffentlichen von einem Release aus erzeugen,")
        print("sonst beschreibt die Doku eine Version, die es noch nicht gibt")
    if "PLATZHALTER" in files["LICENSE"]:
        print("Hinweis: LICENSE ist ein Platzhalter und muss vor dem Veröffentlichen feststehen")
    print(f"{len(problems)} Funde" if problems else "Keine Funde. Vor dem Veröffentlichen trotzdem ansehen")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
