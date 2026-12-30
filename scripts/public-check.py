#!/usr/bin/env python3
"""Prüft, dass nichts Privates im Repo steht. Aufruf: scripts/public-check.py [--no-words] [Ordner]

Ohne Ordner prüft es den committeten Stand dieses Repos, sonst einen fertigen Export (scripts/export-oeffentlich.sh).
Für alle Dateien: verbotene Wörter, Ordner eines Rechners, Mailadressen außerhalb der Beispiel-Endungen, Zugänge,
Links auf fehlende Dateien. Strenger ist es bei der Doku und den Vorlagen für Plugins (STRICT), weil daraus kopiert
wird: dort auch fremde Hosts, IP-Adressen, Telefonnummern, Passwörter und Namen.

Welche Wörter verboten sind, steht absichtlich nicht hier: Sie kommen aus der Datei in CF_PRIVATE_WORDS (ein Wort je
Zeile, # leitet einen Kommentar ein). Ohne diese Datei bricht der Lauf ab; `--no-words` ist für Tests und CI.

Rückgabe: 0 in Ordnung, 1 Funde, 2 falscher Aufruf."""

from __future__ import annotations

import argparse
import importlib.util
import io
import ipaddress
import os
import re
import shutil
import subprocess
import sys
import tarfile
import unicodedata
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STRICT = (
    "docs/plugins/",
    "docs/api/anmeldung.md",
    "docs/api/integration.md",
    "docs/api/regeln.md",
    "docs/api/webhooks.md",
    "docs/beispiele/hallenbelegung.py",
    "plugins/beispiele/",
    "plugins/vorlagen/",
    "scripts/plugin.py",
    "scripts/plugin_serve.",
)
# Prüfmuster und ihre Testfälle treffen sich selbst
SKIP = {"scripts/public-check.py", "scripts/test-public-check.py", "pnpm-lock.yaml"}
INTERNAL = "docs/superpowers/"  # kommt nicht in den Export
# Öffentliche Konten und die Organisation auf GitHub und Docker Hub; stehen in Adressen, Signaturen und Images
PUBLIC_NAMES = re.compile(r"karlsruher-{1,2}lemminge(?!\.(?!github\.io\b)\w)|\bcygnusbn?(?![\w.])", re.I)

# Hosts: Jede zweibuchstabige Endung gilt als Land, dazu übliche lange. Ausgenommen sind Endungen, die hier Dateien
# oder Felder im Code sind (`app.js`, `owner.id`). In Adressen und nach einem @ zählt nur die Erlaubnisliste
CODE_ENDINGS = "js|ts|py|sh|md|db|id|ok|bg|ab|v1"
HOST = re.compile(
    rf"(?<![\w.@])(?:\w(?:[\w-]*\w)?\.)+(?!(?:{CODE_ENDINGS})\b)"
    r"(?:[a-z]{2}|xn--[a-z0-9-]+|com|net|org|info|biz|edu|gov|app|dev|cloud|email|club|team|sport|social|online|site|shop|"
    r"store|tech|digital|network|systems|host|blog|xyz|eus|berlin|bayern|hamburg|koeln|cologne|ruhr|saarland|nrw|wien|"
    r"tirol|swiss|local|lan|internal|intranet|home|corp|box|arpa|onion)\b(?![\w(-]|\.\w)",
    re.I,
)
URL = re.compile(r"\b[a-z][a-z0-9+.-]*://([^\s/\"'`<>)\\,;]*)", re.I)
HOSTS_OK = {"json-schema.org", "caddyserver.com", "127.0.0.1", "0.0.0.0", "localhost"}
RESERVED = {"example", "test", "invalid", "localhost", "local"}  # RFC 2606 und 6762
# Beispiele, Adressen von Diensten und Angaben zu fremder Software
# Der Copyright-Vermerk eines mitgelieferten Modells muss wörtlich stehen bleiben (server/clubforge/models)
MAIL_OK = re.compile(
    r"^shiqi\.yu@gmail\.com$|"
    r"@(?:[\w-]+\.)*example\.(?:org|com|net)$|^-?git@github\.com$|^noreply@anthropic\.com$|@users\.noreply\.github\.com$|"
    r"@group\.calendar\.google\.com$|@verein-fiktiv\.iam\.gserviceaccount\.com$|^vor\.?name@(?:gmail|googlemail)\.com$|"
    r"^pw@fcm\.googleapis\.com$|^team@latofonts\.com$",
    re.I,
)
MAIL = re.compile(r"[\w.%+-]+@([\w-]+(?:\.[\w-]+)+)")
IP = re.compile(r"(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?!\w|\.\d)")
IP6 = re.compile(r"(?<![\w:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])", re.I)
# Übergangsnetze, die der Dienst ablehnt, und das Netz für Beispiele (RFC 3849)
IP6_OK = {"64:ff9b::", "64:ff9b:1::", "2001::", "2002::"}
IP6_EXAMPLES = ipaddress.ip_network("2001:db8::/32")
UUID = re.compile(r"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b", re.I)
PHONE = re.compile(
    r"(?<![\w.:/-])(?:(?:\+|00)[1-9][\d ()/.-]{7,}\d|"
    r"\(?0[1-9]\d{1,4}\)?(?: ?[/-] ?| )\d[\d -]{3,}\d|0[1-9]\d{8,11})(?![\w-])"
)
FOLDER = re.compile(
    r"(?<![\w.])/(?:Users|home|srv|root|Volumes|private|mnt)/[\w.-]+|\b[A-Z]:\\+Users\b|~/(?:git/|\.)[\w.-]*"
)
HOME = re.compile(r"/Users/[\w.-]+|~/git/[\w.-]*")  # außerhalb von STRICT: /srv, /root, ~/.ssh gehören zum Betrieb
SECRETS = (
    (
        "Zugang",
        re.compile(
            r"(?<![A-Za-z0-9])(?:cf[a-z]{1,2}_|whsec_|gh[a-z]_|github_pat_|gl[a-z]{2,6}-|dckr_pat_|sk-(?!ecdsa|ssh)|sk_|xox[a-z]-|AKIA|"
            r"AIza|ya29\.|GOCSPX-)[A-Za-z0-9_-]{12,}"
        ),
    ),
    ("Zugang in Adresse", re.compile(r"://[^\s/@\"'`<>]*:[^\s@\"'`<>]+@")),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.")),
    ("privater Schlüssel", re.compile(r"-----BEGIN [A-Z ]*(?:KEY|CERTIFICATE)")),
    (
        "langer Schlüssel",
        re.compile(
            r"(?<![A-Za-z0-9])(?:(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{32,}(?![A-Za-z0-9])|"
            r"(?=[\w+/-]*\d)(?=[\w+/-]*[a-z])(?=[\w+/-]*[A-Z])[\w+/-]{32,}|"
            r"(?<![+#.-])(?=[\w+-]*\d)(?=[\w+-]*[A-Za-z])[\w+-]{40,}(?!\w))",
            re.A,
        ),
    ),
)
# Zuweisungen an Umgebungsvariablen und Texte in Anführungszeichen; Platzhalter beginnen mit … < $ { oder enden auf …
PASSWORD = re.compile(
    r"\b(?:[A-Z][A-Z0-9_]*(?:PASS|PWD|SECRET|TOKEN|KEY)[A-Z0-9_]*=[\"']?|"
    r"(?i:[\w-]*(?:passwor[dt]|passwd|secret|geheimnis|token|api_?key))[\"']?\s*[:=]\s*[\"']|"
    r"(?i:passwor[dt]|passwd)\s*[:=]\s*(?=\S*[^\sA-Za-zäöüß]\S))([^\s\"',;)`]{4,})"
)
PLACEHOLDER = re.compile(r"[…<${]|\w*(?:…|\.\.\.)|\d{4}-\d\d-\d\dT")
SIGNATURE = re.compile(r"\bv1=[0-9a-f]{64}\b")  # Beispiel mit einem Geheimnis, das es nur im Test gab
NAME_FIELD = re.compile(
    r"[\"']?\b(?:display_?name|first_?name|last_?name|vorname|nachname)[\"']?\s*[:=]\s*[\"']([^\"']*)", re.I
)
# Bei `name` und Ähnlichem zählt, was wie Vor- und Nachname aussieht, beim Herausgeber jeder Name
FULL_NAME = re.compile(
    r"[\"']?\b(?:name|author|autorin|autor|contact|kontakt|owner|person|from|to)[\"']?\s*[:=]\s*[\"']"
    r"([A-ZÄÖÜ][\w'’-]+(?: (?:von|van|de|der|zu|[A-ZÄÖÜ]\.))*(?: [A-ZÄÖÜ][\w'’-]+)+)[\"']"
)
PUBLISHER = re.compile(r"\"publisher\"\s*:\s*\{\s*\"name\"\s*:\s*\"([^\"]*)")
NAMES_OK = {"", "Ada", "Admin", "Otto", "Beispiel", "Mia", "Beispielverein"}


def git(*args: str) -> bytes:
    return subprocess.run(["git", "-C", str(ROOT), *args], check=True, capture_output=True).stdout


def read(folder: Path | None) -> dict[str, bytes]:
    if folder:
        if (folder / ".git").exists():  # Arbeitsordner: was Git ignoriert (node_modules …), kommt nicht hinaus
            listed = subprocess.run(["git", "-C", str(folder), "ls-files", "-z", "--cached", "--others",
                                     "--exclude-standard"], check=True, capture_output=True).stdout
            found = (folder / os.fsdecode(n) for n in listed.split(b"\0") if n)
        else:
            found = folder.rglob("*")
        paths = [p for p in found if p.is_file() and not p.is_symlink()]
        return {n: p.read_bytes() for p in paths if not (n := p.relative_to(folder).as_posix()).startswith(".git/")}
    with tarfile.open(fileobj=io.BytesIO(git("archive", "HEAD"))) as tar:
        return {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}


def docs_tool():
    spec = importlib.util.spec_from_file_location("plugin_docs", ROOT / "scripts/plugin-docs.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def links(root: Path, files: dict[str, str]) -> list[str]:
    tool = docs_tool()
    tool.DOCS = root
    code = re.compile(r"`[^`\n]*\]\([^`\n]*`")  # Beispiele wie `[Text](Adresse)`
    return tool.broken({root / n: code.sub("", t) for n, t in files.items() if n.endswith(".md")})


def private_words(path: Path) -> set[str]:
    lines = (x.partition("#")[0].strip().lower() for x in path.read_text(encoding="utf-8").splitlines())
    return {w for w in lines if w}


def allowed(host: str) -> bool:
    if "[" in host:  # Muster in einem Schema; eine IPv6-Adresse findet IP6
        return True
    host = host.lower().rpartition("@")[2]
    host = host.partition(":")[0].strip(".")
    return not re.search(r"\w", host) or host in HOSTS_OK or f".{host}".endswith(".example.org")


def foreign_ip6(value: str) -> bool:
    try:
        ip = ipaddress.IPv6Address(value)
    except ValueError:  # Uhrzeit, CSS
        return False
    return str(ip) not in IP6_OK and int(ip) > 0xFFFF and ip not in IP6_EXAMPLES  # kleine Werte: `[::2]` in Python


def mail_ok(mail: str) -> bool:
    host = mail.lower().rpartition("@")[2]
    ending = host.rpartition(".")[2]
    return ending in RESERVED or not re.fullmatch(r"[a-z]{2,}", ending) or ending == "png" or bool(MAIL_OK.search(mail))


def word_pattern(words: set[str]) -> re.Pattern | None:
    def one(w: str) -> str:  # kurze Wörter nur für sich, sonst träfen sie überall
        w = re.escape(unicodedata.normalize("NFC", w))
        return rf"(?<![^\W_]){w}(?![^\W_])" if len(w) < 5 else w

    return re.compile("|".join(map(one, sorted(words, key=len, reverse=True))), re.I) if words else None


def binary_words(files: dict[str, bytes], words: set[str]) -> list[str]:
    """Metadaten in Bildern und Schriften; kurze Wörter träfen dort zufällig"""
    names, out = word_pattern(words), []
    long = word_pattern({w for w in words if len(w) >= 6})
    for name, raw in files.items():
        if names and (m := names.search(name)):
            out.append(f"{name}:0: verbotenes Wort: {m[0]}")
        for data in (raw.decode("latin-1"), raw.decode("utf-8", "ignore")) if long else ():
            if m := long.search(data):
                out.append(f"{name}: verbotenes Wort im Inhalt: {m[0]}")
                break
    return out


def leaks(files: dict[str, str], words: set[str], strict: tuple[str, ...] = STRICT) -> list[str]:
    """Funde als `datei:zeile: was: wert`; Zeile 0 ist der Dateiname"""
    out = []

    names = word_pattern(words)
    for name, text in files.items():
        hard = name.startswith(strict)
        for n, raw in enumerate([name, *text.splitlines()]):
            line = unicodedata.normalize("NFC", raw)
            hits: dict[tuple[str, str], None] = {}

            def found(what: str, value: str, into: dict = hits) -> None:
                into[what, value[:80]] = None

            for x in dict.fromkeys((line, urllib.parse.unquote(line))):
                for m in MAIL.finditer(x):
                    if not (allowed(m[1]) if hard else mail_ok(m[0])):
                        found("Mailadresse", m[0])
                if m := (FOLDER if hard else HOME).search(x):
                    found("Ordner eines Rechners", m[0])
                rest = SIGNATURE.sub("", x)
                for what, rx in SECRETS if hard else SECRETS[:1]:
                    if m := rx.search(rest):
                        found(what, m[0])
                if names and (m := names.search(PUBLIC_NAMES.sub("", x))):
                    found("verbotenes Wort", m[0])
                if not hard:
                    continue
                for m in URL.finditer(x):
                    if not allowed(m[1]):
                        found("fremde Adresse", m[0])
                for m in HOST.finditer(x):
                    if not allowed(m[0]):
                        found("fremder Host", m[0])
                for m in IP.finditer(x):
                    # „1.000.000.000“ ist eine Zahl mit Tausenderpunkten
                    if m[0] not in HOSTS_OK and not m[0].endswith(".000.000.000"):
                        found("IP-Adresse", m[0])
                for m in IP6.finditer(x):
                    if foreign_ip6(m[0]):
                        found("IP-Adresse", m[0])
                if m := PHONE.search(UUID.sub("", x)):
                    found("Telefonnummer", m[0])
                for m in PASSWORD.finditer(x):
                    if not PLACEHOLDER.match(m[1]):
                        found("Passwort oder Schlüssel", m[0])
                for rx in (NAME_FIELD, FULL_NAME, PUBLISHER):
                    for m in rx.finditer(x):
                        if not set(m[1].split()) <= NAMES_OK:
                            found("Name, bitte ansehen", m[1])
            out += [f"{name}:{n}: {what}: {value}" for what, value in hits]
    return out


def main() -> int:
    p = argparse.ArgumentParser(prog="public-check.py", description=__doc__.split("\n\n")[0])
    p.add_argument("folder", type=Path, nargs="?")
    p.add_argument("--no-words", action="store_true", help="ohne CF_PRIVATE_WORDS, nur für Tests und CI")
    a = p.parse_args()
    extra = Path(w) if (w := os.environ.get("CF_PRIVATE_WORDS")) else None
    words = private_words(extra) if extra and extra.is_file() and not a.no_words else set()
    if not a.no_words and not words:
        p.error("CF_PRIVATE_WORDS muss eine Datei mit Wörtern nennen, die nicht hinausdürfen (eines je Zeile)")
    if a.folder and not a.folder.is_dir():
        p.error(f"{a.folder} ist kein Ordner")

    # Binärdateien nur nach Wörtern durchsuchen; latin-1 nimmt jedes Byte an
    text, binary = {}, {}
    for name, raw in read(a.folder and a.folder.resolve()).items():
        if name in SKIP or name.startswith(INTERNAL):
            continue
        try:
            text[name] = raw.decode("utf-8")
        except UnicodeDecodeError:
            binary[name] = raw
    problems = leaks(text, words) + binary_words(binary, words)
    problems += links((a.folder or ROOT).resolve(), text)
    for x in problems:
        print(x, file=sys.stderr)
    if a.no_words:
        print("Hinweis: --no-words hat verbotene Wörter nicht geprüft. So nicht veröffentlichen")
    print(f"{len(text) + len(binary)} Dateien, " + (f"{len(problems)} Funde" if problems else "keine Funde"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
