"""`scripts/plugin.py serve`: Plugin-Seiten im eigenen Browser ausprobieren, ohne clubforge. Nur Standardbibliothek.

Hier läuft kein clubforge, sondern ein Nachbau mit erfundenen Personen, Gruppen und Terminen. Kopfzeilen und Werte des
Rahmens sind die echten, Methoden und Parameter kommen aus docs/plugins/sdk/bridge.v1.json, das Schema der Sammlungen
prüft dieselbe Logik wie der Server. Rechte und Fehler der Sammlungen sind nachgebaut; Tests bei clubforge vergleichen
alles davon mit dem Server. Endgültig zählt nur der Testverein.

Alles liegt im Speicher und ist nach dem Beenden weg. Der Server hört nur auf 127.0.0.1."""

from __future__ import annotations

import base64
import binascii
import json
import math
import re
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

UTC = timezone.utc  # noqa: UP017 – datetime.UTC gibt es erst ab Python 3.11
HERE = Path(__file__).resolve().parent
HOST_PAGE = HERE / "plugin_serve.html"
BERLIN = "Europe/Berlin"
EVENTS_PAGE = 3  # clubforge liefert 500; hier so wenige, dass fehlendes Blättern sofort auffällt
BRIDGE = HERE.parent / "docs/plugins/sdk/bridge.v1.json"

# Gleich wie auf dem Server, geprüft von test-plugin-serve.py bei clubforge
HEADERS = {
    "Content-Security-Policy": [
        "sandbox allow-scripts allow-forms allow-downloads",
        "default-src 'none'",
        "script-src {package}",
        "style-src {package} 'unsafe-inline'",
        "img-src {package} data: blob:",
        "font-src {package} data:",
        "media-src {package} blob:",
        "connect-src {package} {connect}",
        "worker-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors {app}",
    ],
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()",
}
FRAME = {"sandbox": "allow-scripts allow-forms allow-downloads", "referrerpolicy": "no-referrer", "allow": ""}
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

# Ebenso Grenzen und Prüfung des Schemas
MAX_TEXT, MAX_ITEMS, MAX_NUMBER, MAX_ISSUES = 10_000, 500, 2**53 - 1, 20
SYNC_BYTES, ONLINE_BYTES = 16_384, 65_536
MAX_FILES = 20


def package_headers(origin: str, slug: str, version: str, hosts=()) -> dict[str, str]:
    values = {"app": origin, "package": f"{origin}/plugins/{slug}/{version}/",
              "connect": " ".join("https://" + h for h in sorted(hosts))}

    def fill(v) -> str:
        return "; ".join(re.sub(r"\{(\w+)\}", lambda m: values[m[1]], p).strip()
                         for p in (v if isinstance(v, list) else [v]))

    return {k: fill(v) for k, v in HEADERS.items()}


# ---------------------------------------------------------------- Schema der Sammlungen


def json_bytes(value) -> int | None:
    try:
        return len(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    except (TypeError, ValueError, RecursionError):
        return None


def split_type(schema: dict) -> tuple:
    t = schema.get("type", "string" if "enum" in schema else None)
    if isinstance(t, list):
        return next((x for x in t if x != "null"), None), "null" in t
    return t, False


def validate(schema: dict, value, max_bytes: int = ONLINE_BYTES) -> list[tuple[str, str]]:
    """Fehler als (Pfad, Meldung), mit denselben Sätzen wie der Server"""
    size = json_bytes(value)
    if size is None:
        return [("", "Der Datensatz ist kein gültiges JSON")]
    if size > max_bytes:
        return [("", "Der Datensatz ist zu groß")]
    issues: list[tuple[str, str]] = []
    _value(schema, value, "", issues)
    return issues[:MAX_ISSUES]


def _clean(s: str) -> bool:
    return "\x00" not in s and not any("\ud800" <= c <= "\udfff" for c in s)


def _format_ok(fmt: str, v: str) -> bool:
    try:
        if fmt == "date":
            return date.fromisoformat(v).isoformat() == v
        if fmt == "date-time":  # `Z` liest Python erst ab 3.11
            return "T" in v and datetime.fromisoformat(re.sub("Z$", "+00:00", v)).tzinfo is not None
        if fmt in ("uuid", "file"):
            return str(uuid.UUID(v)) == v.lower()
        u = urlsplit(v)
        return (u.scheme == "https" and bool(u.hostname) and not u.username and not u.password
                and not any(c.isspace() for c in v))
    except ValueError:
        return False


def file_ids(schema: dict, value) -> set[str]:
    if isinstance(value, dict):
        fields = schema.get("properties", {})
        return {i for k, v in value.items() if k in fields for i in file_ids(fields[k], v)}
    if isinstance(value, list):
        return {i for v in value for i in file_ids(schema.get("items", {}), v)}
    return {value.lower()} if isinstance(value, str) and schema.get("format") == "file" else set()


def file_kind(data: bytes) -> tuple[str, str] | None:
    """(Art im Manifest, MIME) am Inhalt; grob, der Server unterscheidet genauer"""
    for start, mime in ((b"\xff\xd8\xff", "image/jpeg"), (b"\x89PNG\r\n\x1a\n", "image/png"), (b"GIF8", "image/gif")):
        if data.startswith(start):
            return "image", mime
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image", "image/webp"
    if data.startswith(b"%PDF-"):
        return "pdf", "application/pdf"
    return ("office", "application/octet-stream") if data.startswith((b"PK\x03\x04", b"\xd0\xcf\x11\xe0")) else None


def _value(schema: dict, v, path: str, issues: list) -> None:
    kind, nullable = split_type(schema)
    if len(issues) >= MAX_ISSUES or (v is None and nullable):
        return

    def bad(message: str, at: str = "") -> None:
        issues.append((path + at, message))

    if kind == "string":
        if not isinstance(v, str):
            bad("Hier fehlt ein Text")
        elif not _clean(v):
            bad("Der Text enthält unzulässige Zeichen")
        elif not schema.get("minLength", 0) <= len(v) <= schema.get("maxLength", MAX_TEXT):
            bad("Der Text ist zu kurz oder zu lang")
        elif "format" in schema and not _format_ok(schema["format"], v):
            bad("Der Text hat nicht das verlangte Format")
        elif "enum" in schema and v not in schema["enum"]:
            bad("Der Wert steht nicht zur Auswahl")
    elif kind in ("number", "integer"):
        if not isinstance(v, (int, float)) or isinstance(v, bool) or (isinstance(v, float) and not math.isfinite(v)):
            bad("Hier fehlt eine Zahl")
        elif kind == "integer" and v != int(v):
            bad("Hier fehlt eine ganze Zahl")
        elif not max(schema.get("minimum", -MAX_NUMBER), -MAX_NUMBER) <= v <= schema.get("maximum", MAX_NUMBER):
            bad("Die Zahl liegt außerhalb des erlaubten Bereichs")
        elif "enum" in schema and v not in schema["enum"]:
            bad("Der Wert steht nicht zur Auswahl")
    elif kind == "boolean":
        if not isinstance(v, bool):
            bad("Hier fehlt Ja oder Nein")
    elif kind == "array":
        if not isinstance(v, list):
            bad("Hier fehlt eine Liste")
        elif not schema.get("minItems", 0) <= len(v) <= schema.get("maxItems", MAX_ITEMS):
            bad("Die Liste hat zu wenige oder zu viele Einträge")
        else:
            for i, x in enumerate(v):
                _value(schema["items"], x, f"{path}/{i}", issues)
    elif not isinstance(v, dict):
        bad("Hier fehlt ein Objekt")
    else:
        fields = schema["properties"]
        for name in schema.get("required", []):
            if name not in v:
                bad("Dieses Feld ist Pflicht", f"/{name}")
        for name, x in v.items():
            if name not in fields:
                bad("Dieses Feld gibt es nicht", f"/{str(name)[:60]}")
            else:
                _value(fields[name], x, f"{path}/{name}", issues)


def param_problem(schema: dict, v, path: str = "") -> str | None:
    """Parameter einer Methode, wie `schemaProblem` im SDK"""
    kind = schema.get("type")
    if v is None:
        return None if schema.get("nullable") else f"{path or '/'}: fehlt"
    ok = {"string": isinstance(v, str), "object": isinstance(v, dict), "boolean": isinstance(v, bool),
          "array": isinstance(v, list),
          "integer": isinstance(v, (int, float)) and not isinstance(v, bool) and v == int(v)}.get(kind, True)
    if not ok:
        return f"{path or '/'}: falscher Typ"
    if kind == "string":
        if "enum" in schema and v not in schema["enum"]:
            return f"{path}: unbekannter Wert"
        if not schema.get("minLength", 0) <= len(v) <= schema.get("maxLength", math.inf):
            return f"{path}: Länge"
        if "pattern" in schema and not re.fullmatch(schema["pattern"], v, re.ASCII):
            return f"{path}: Form"
    if kind == "binary" and (not isinstance(v, bytes) or not 0 < len(v) <= schema["maxBytes"]):
        return f"{path}: ArrayBuffer bis {schema['maxBytes']} Bytes"
    if kind == "integer" and not schema.get("minimum", -math.inf) <= v <= schema.get("maximum", math.inf):
        return f"{path}: Bereich"
    if kind == "array":
        if len(v) > schema["maxItems"]:
            return f"{path}: höchstens {schema['maxItems']} Einträge"
        return next(filter(None, (param_problem(schema["items"], x, f"{path}/{i}") for i, x in enumerate(v))), None)
    if kind == "object" and "properties" in schema:
        for name in schema.get("required", []):
            if name not in v:
                return f"{path}/{name}: fehlt"
        for name, x in v.items():
            if name not in schema["properties"]:
                return f"{path}/{name}: unbekanntes Feld"
            if problem := param_problem(schema["properties"][name], x, f"{path}/{name}"):
                return problem
    return None


# ---------------------------------------------------------------- Erfundener Verein


EMPTY_PDF = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj "
             b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")


class Fail(Exception):
    """Fehler, wie ihn die Seite bekommt; `hint` steht nur im Protokoll des Nachbaus"""

    def __init__(self, code: str, details: dict | None = None, hint: str = ""):
        super().__init__(code)
        self.code, self.details, self.hint = code, details, hint


def rejected(problem: str, hint: str = "") -> Fail:
    return Fail("rejected", {"problem": problem}, hint)


# wie der Server: Er nimmt in Grenzen nur, was auch seine Datenbank liest
INSTANT = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,6})?)?(Z|[+-](0\d|1[0-4]):[0-5]\d)")


def moment(v) -> datetime | None:
    """Zeitpunkt aus `date` (Mitternacht) oder `date-time`"""
    try:
        t = datetime.fromisoformat(re.sub("Z$", "+00:00", v))
    except (TypeError, ValueError):
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def busiest(spans: list[tuple[datetime, datetime]]) -> int:
    """Wie viele Zeiträume höchstens gleichzeitig laufen; das Ende zählt nicht mit"""
    now = most = 0
    for _, step in sorted([(a, 1) for a, _ in spans] + [(b, -1) for _, b in spans]):
        now += step
        most = max(most, now)
    return most


def fixed(name: str) -> str:
    """Gleiche ID bei jedem Start"""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"plugin-serve/{name}"))


GROUPS = {fixed("laufen"): "Laufen", fixed("schwimmen"): "Schwimmen"}
LAUFEN, SCHWIMMEN = GROUPS
NOTICES_PER_HOUR = 5  # wie `notices.PAGE_PER_HOUR`
PEOPLE = {
    "ada": {"name": "Ada Admin", "admin": True, "groups": {LAUFEN, SCHWIMMEN}, "leads": set(),
            "born": 1980, "gender": "w"},
    "mia": {"name": "Mia Beispiel", "admin": False, "groups": {LAUFEN}, "leads": {LAUFEN},
            "born": 2001, "gender": "w"},
    "otto": {"name": "Otto Beispiel", "admin": False, "groups": {SCHWIMMEN}, "leads": set(),
             "born": 1975, "gender": "m"},
}


def iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def sample_events() -> list[dict]:
    """Um den Start herum, damit immer etwas bevorsteht"""
    midnight = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)

    def event(name: str, day: int, hour: int, hours: int, **more) -> dict:
        start = midnight + timedelta(days=day, hours=hour)
        return {"id": fixed(f"termin/{name}"), "event_id": fixed(f"serie/{name}"), "title": name,
                "start_at": iso(start), "end_at": iso(start + timedelta(hours=hours)), "all_day": False,
                "location": "Sporthalle", "cancelled_at": None, "cancel_reason": None, "rudel_ids": [],
                "capacity": None, "going": 7, "maybe": 2, "waitlist": 0, **more}

    return [
        event("Letztes Training", -3, 18, 2),
        event("Lauftreff", 1, 18, 1, rudel_ids=[LAUFEN], location="Stadtpark"),
        event("Schwimmtraining", 2, 19, 2, rudel_ids=[SCHWIMMEN], location="Hallenbad", capacity=12, going=12,
              waitlist=3),
        event("Vereinsabend", 5, 19, 3, cancelled_at=iso(midnight), cancel_reason="Halle gesperrt"),
        event("Sommerfest", 9, 0, 48, all_day=True, location=None),
        event("Mitgliederversammlung", 20, 19, 2, capacity=80),
    ]


def read_events(path: Path) -> list[dict]:
    """Eigene Termine aus einer JSON-Datei, Form wie `events.list`. Pflicht sind `title`, `start_at` und `end_at`; was sonst
    fehlt, wird ergänzt. Zeiten ohne Zeitzone gelten in Europe/Berlin, `rudel_ids` nimmt auch die Namen der Gruppen."""
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise ValueError(f"{path} lässt sich nicht lesen: {e.strerror}") from None
    except ValueError as e:
        raise ValueError(f"{path} ist kein JSON: {e}") from None
    if not isinstance(rows, list):
        raise ValueError(f"{path}: Hier gehört eine Liste von Terminen hin")
    names = {name: i for i, name in GROUPS.items()}
    fields = {m["name"]: m for m in json.loads(BRIDGE.read_text(encoding="utf-8"))["methods"]}["events.list"]
    fields = fields["result"]["properties"]["occurrences"]["items"]["properties"]
    out = []
    for n, row in enumerate(rows):
        where = f"{path}: Termin {n + 1}"
        if not isinstance(row, dict) or not isinstance(row.get("title"), str):
            raise ValueError(f"{where} braucht title, start_at und end_at")
        if unknown := sorted(set(row) - set(fields)):
            raise ValueError(f"{where}: unbekanntes Feld {unknown[0]}")
        e = {"id": fixed(f"datei/{n}"), "event_id": fixed(f"reihe/{row['title']}"), "all_day": False, "location": None,
             "cancelled_at": None, "cancel_reason": None, "rudel_ids": [], "capacity": None, "going": 0, "maybe": 0,
             "waitlist": 0, **row}
        for k in ("start_at", "end_at", "cancelled_at"):
            if e.get(k) is None and k == "cancelled_at":
                continue
            try:
                t = datetime.fromisoformat(re.sub("Z$", "+00:00", e[k]))
                e[k] = iso(t if t.tzinfo else t.replace(tzinfo=ZoneInfo(BERLIN)))
            except ZoneInfoNotFoundError:
                raise ValueError(f"{where}: Dieses Python kennt {BERLIN} nicht. Gib die Zeitzone mit an, etwa "
                                 "2026-10-05T18:00+02:00") from None
            except (KeyError, TypeError, ValueError):
                raise ValueError(f"{where}: {k} braucht die Form 2026-10-05T18:00") from None
        if not isinstance(e["rudel_ids"], list) or not all(isinstance(g, str) for g in e["rudel_ids"]):
            raise ValueError(f"{where}: rudel_ids ist eine Liste, möglich sind {', '.join(names)}")
        e["rudel_ids"] = [names.get(g, g) for g in e["rudel_ids"]]
        if unknown := [g for g in e["rudel_ids"] if g not in GROUPS]:
            raise ValueError(f"{where}: Die Gruppe {unknown[0]} gibt es im Nachbau nicht, möglich sind {', '.join(names)}")
        if wrong := next((k for k, v in e.items() if k != "rudel_ids" and param_problem(fields[k], v)), None):
            raise ValueError(f"{where}: {wrong} passt nicht, siehe events.list in docs/plugins/referenz/bruecke.md")
        if e["end_at"] < e["start_at"]:
            raise ValueError(f"{where} endet vor dem Beginn")
        out.append(e)
    if len({e["id"] for e in out}) < len(out):
        raise ValueError(f"{path}: Zwei Termine haben dieselbe id")
    return out


class Club:
    def __init__(self, folder: Path, tool, events: Path | None = None):
        self.folder, self.tool, self.lock = folder.resolve(), tool, threading.RLock()
        self.events_file = events
        self.bridge = json.loads(BRIDGE.read_text(encoding="utf-8"))
        self.methods = {m["name"]: m for m in self.bridge["methods"]}
        self.events, self.records, self.log = sample_events(), [], []
        self.files: dict[str, dict] = {}  # `record` ist leer, bis ein Datensatz sie nennt
        self.gone: set[tuple] = set()  # `named` gelöschter Datensätze mit `sync`
        self.sent: dict[tuple, set[str]] = {}  # je Seite und `key`: Inhalte, die gespeichert sein können (handlers.ts)
        self.notified: list[tuple] = []  # Benachrichtigungen der letzten Stunde
        self.documents: dict[tuple[str, str], dict] = {}
        self.hint = ""  # Zusatz im Protokoll zum letzten Aufruf
        self.page = ""  # die geöffnete Seite, von der ein Aufruf kommt
        self.consent = {p: False for p in PEOPLE}
        self.optional: set[str] = set()
        self.bound = False  # Beschränkung auf die Gruppe Laufen
        self.fail: dict | None = None
        self.count = 0
        self.settings: dict = {}
        self.load()
        self.roles = {p: {r["id"] for r in self.m.get("roles", [])} if p == "mia" else set() for p in PEOPLE}

    def load(self) -> None:
        """Bei jedem Neuladen: So wirkt eine Änderung an Manifest oder Terminen ohne Neustart, die Datensätze bleiben"""
        path = self.folder / self.tool.FILENAME
        if not path.is_file():
            raise self.tool.Stop(self.tool.FAILED, f"{self.tool.FILENAME} fehlt in {self.folder}")
        m, problems = self.tool.quick(path.read_bytes(), None)
        if problems:
            raise self.tool.Stop(self.tool.FAILED, *problems)
        if self.events_file:
            try:
                self.events = read_events(self.events_file)
            except ValueError as e:
                raise self.tool.Stop(self.tool.USAGE, str(e)) from None
        self.m = m

    # -------------------------------------------------------- Personen

    def subject(self, person: str) -> str:
        return fixed(f"kennung/{self.m['id']}/{person}")

    def known(self, subject: str) -> str | None:
        """Ohne Zustimmung gilt eine Kennung als unbekannt"""
        return next((p for p in PEOPLE if self.consent[p] and self.subject(p) == subject), None)

    def shown(self, person: str | None) -> str | None:
        return self.subject(person) if person and self.consent[person] else None

    def plugin_roles(self, me: str) -> set[str]:
        own = {r["id"] for r in self.m.get("roles", [])} & self.roles[me]
        return own | {"club_admin"} if PEOPLE[me]["admin"] else own

    def scopes(self) -> list[str]:
        return [*self.m.get("scopes", []), *(s for s in self.m.get("optional_scopes", []) if s in self.optional)]

    def group(self, me: str) -> dict | None:
        """`private_group`: hier immer Schwimmen, damit es drinnen, draußen und Leitung (Ada) gibt"""
        if not self.m.get("private_group") or SCHWIMMEN not in PEOPLE[me]["groups"]:
            return None
        return {"id": SCHWIMMEN, "name": GROUPS[SCHWIMMEN],
                "admin": PEOPLE[me]["admin"] or SCHWIMMEN in PEOPLE[me]["leads"]}

    def pages(self, me: str) -> list[dict]:
        if self.m.get("private_group") and not self.group(me):
            return []
        placed = [s for s in self.m.get("slots", []) if s.get("page")]
        roles = self.plugin_roles(me)
        shown = {s["page"] for s in placed if s.get("visible_to") is None or roles & set(s["visible_to"])}
        return [p for p in self.m.get("pages", []) if p["id"] in shown or p["id"] not in {s["page"] for s in placed}]

    def hosts(self) -> set[str]:
        hosts = set(self.m.get("connect_hosts", []))
        if url := (self.m.get("service") or {}).get("url"):
            hosts.add(urlsplit(url).hostname or "")
        return {h for h in hosts if re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)*", h)}

    # -------------------------------------------------------- Rechte an Datensätzen

    def target(self, kind: str, owner: str | None) -> dict | None:
        key = {"event": "event_id", "occurrence": "id"}[kind]
        return next((e for e in self.events if e[key] == owner), None)

    def sees(self, me: str, groups: list[str]) -> bool:
        return not groups or bool(PEOPLE[me]["groups"] & set(groups))

    def sees_owner(self, me: str, kind: str, owner: str | None) -> bool:
        if kind == "member" or not self.owner_ok(kind, owner, False):
            return kind == "member" and owner == me
        return kind == "rudel" or self.sees(me, self.target(kind, owner)["rudel_ids"])

    def refused(self, c: dict) -> Fail:
        if c["owner"] == "club" and self.bound:
            return rejected("limited_to_groups", "Freigabe nur für Gruppen: am Verein (owner: club) darf dann niemand schreiben")
        return Fail("forbidden")

    def owner_ok(self, kind: str, owner: str | None, bound: bool) -> bool:
        bound = bound and self.bound
        if kind == "club":
            return owner is None and not bound
        if kind == "member":
            return owner in PEOPLE
        if self.m.get("private_group"):
            return owner == SCHWIMMEN
        if kind == "rudel":
            return owner in GROUPS and (not bound or owner == LAUFEN)
        t = self.target(kind, owner)
        return t is not None and (not bound or not t["rudel_ids"] or LAUFEN in t["rudel_ids"])

    def may(self, me: str, c: dict, right: str, owner: str | None, author: str | None) -> bool:
        """`right`: read, write, create, delete. Personen und Autor:innen als Name aus PEOPLE"""
        kind, rights = c["owner"], c["read" if right == "read" else "write"]
        by_role = any(f"role:{r}" in rights for r in self.plugin_roles(me))
        unnamed = not self.consent[me] and (owner == me or (right != "create" and (author == me or owner is None)))
        if owner is None and kind != "club":
            if unnamed and right == "read":
                return by_role or "editors" in rights or ("viewers" in rights and kind != "member")
            return by_role or bool({"author", "viewers", "editors"} & set(rights))
        if not self.owner_ok(kind, owner, right in ("write", "create")):
            return False
        if right == "delete" and author == me and not unnamed:
            return True
        editor = False
        if kind == "club":
            viewer = True
        elif kind == "member":
            if right in ("write", "create") and self.bound and not by_role and LAUFEN not in PEOPLE[me]["groups"]:
                return False
            viewer = owner == me and not unnamed
        else:
            groups = [owner] if kind == "rudel" else self.target(kind, owner)["rudel_ids"]
            viewer = self.sees(me, groups)
            editor = "editors" in rights and (kind == "rudel" or viewer) and bool(
                PEOPLE[me]["admin"] or PEOPLE[me]["leads"] & set(groups))
        return (by_role or editor or ("viewers" in rights and viewer)
                or ("author" in rights and author == me and not unnamed
                    and (right == "read" or kind != "member" or viewer) and (right != "create" or viewer)))

    # -------------------------------------------------------- Methoden

    def collection(self, name: str) -> dict:
        c = self.m.get("collections", {}).get(name)
        if c is None:
            raise Fail("not_found", hint=f"Sammlung {name} steht nicht im Manifest")
        return c

    def need_name(self, me: str, c: dict) -> None:
        personal = "author" in c["read"] or (c["owner"] == "member" and "viewers" in c["read"])
        if personal and not self.consent[me] and not self.may(me, c, "read", None, None):
            raise Fail("consent_required")

    def readable(self, me: str, name: str) -> list[dict]:
        c = self.collection(name)
        return [r for r in self.records if r["collection"] == name and self.may(me, c, "read", r["owner"], r["author"])]

    def person_fields(self, name: str) -> set[str]:
        forms = [b for b in self.m.get("blocks", []) if b.get("type") == "ui.form" and b.get("collection") == name]
        return {f["field"] for b in forms for f in b.get("fields", []) if f.get("kind") == "member"}

    def out(self, me: str, r: dict) -> dict:
        c = self.collection(r["collection"])
        owner = {"type": c["owner"]}
        if c["owner"] != "club":
            owner["id"] = self.shown(r["owner"]) if c["owner"] == "member" else r["owner"]
        data = dict(r["data"])
        for f in self.person_fields(r["collection"]) & set(data):
            if person := self.by_subject(data[f]):
                data[f] = self.shown(person)
        author = r["author"] if r["author"] == me or not c.get("sync") else None
        return {"id": r["id"], "collection": r["collection"], "owner": owner, "author": self.shown(author),
                "mine": r["author"] == me if self.consent[me] else None, "data": data, "version": r["version"],
                "created_at": r["created_at"], "updated_at": r["updated_at"], **self.linked(r, c.get("link")),
                **({"files": [f["info"] for f in self.files.values() if f["record"] == r["id"]]} if "files" in c else {})}

    # Verknüpfte Sammlungen (server/clubforge/plugins/linked.py). Den Termin selbst und seine Zusagen gibt es hier nicht.

    def linked(self, r: dict, link: dict | None) -> dict:
        if link and link["kind"] == "signup":
            return {"name": PEOPLE[r["author"]]["name"]}
        if link and r["data"].get(link["start_date"]):
            return {"event": {"path": f"/events/{r['id']}", "cancelled": False}}
        return {}

    def check_link(self, name: str, link: dict | None, author: str, data: dict, old: dict | None) -> None:
        if link and link["kind"] == "event":
            day, clock = ([data.get(link.get(f"{x}_{y}")) for x in ("start", "end")] for y in ("date", "time"))
            for v in filter(None, clock):
                if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", v):
                    raise rejected("invalid_period", "Eine Uhrzeit hat die Form 18:30")
            last = day[1] or day[0]
            if (clock[1] and not clock[0]) or (day[1] and (not day[0] or last < day[0])) or (
                    day[0] and clock[1] and (last, clock[1]) <= (day[0], clock[0])) or (
                    day[0] and last > day[0] and bool(clock[0]) != bool(clock[1])):
                raise rejected("invalid_period", "Ende ohne Beginn oder davor")
        elif link:
            if old and old["data"][link["record"]] != data[link["record"]]:
                raise rejected("unknown_event", "Eine Eintragung wechselt nicht zu einer anderen Veranstaltung")
            target = next((r for r in self.records
                           if (r["collection"], r["id"]) == (link["collection"], data[link["record"]])), None)
            if target is None:
                raise rejected("unknown_event")
            others = [r for r in self.records if r["collection"] == name and r is not old
                      and r["data"][link["record"]] == target["id"]]
            if any(r["author"] == author for r in others):
                raise rejected("limit_reached", "schon eingetragen")
            role = data.get(link.get("role"))
            most = target["data"].get((link.get("max_by_role") or {}).get(role))
            if most is not None and sum(r["data"].get(link["role"]) == role for r in others) >= most:
                raise rejected("limit_reached", f"Aufgabe {role}: {most} von {most} belegt")

    def unlink(self, me: str, r: dict, link: dict | None) -> None:
        if link and link["kind"] == "event":
            names = {n: c["link"] for n, c in self.m["collections"].items() if (c.get("link") or {}).get("kind") == "signup"}
            self.records = [x for x in self.records if x["collection"] not in names
                            or x["data"][names[x["collection"]]["record"]] != r["id"]]
        elif link:
            other = self.m["collections"][link["collection"]]["link"]
            target = next((x for x in self.records if x["id"] == r["data"][link["record"]]), None)
            day, days = target and target["data"].get(other["start_date"]), other.get("decline_until_days")
            if day and days is not None and not self.group(me)["admin"] and (
                    datetime.now().date() > datetime.fromisoformat(day).date() - timedelta(days=days)):
                raise Fail("rejected", {"problem": "decline_closed", "days": days},
                           f"Austragen geht nur bis {days} Tage vorher")

    def by_subject(self, v) -> str | None:
        return next((p for p in PEOPLE if self.subject(p) == v), None)

    def owner(self, me: str, o: dict) -> str | None:
        if o["type"] == "member" and o.get("id") is None:
            if not self.consent[me]:
                raise Fail("consent_required")
            person = me
        elif o["type"] == "member":
            person = self.known(o["id"])
            if person is None:
                raise rejected("invalid_owner", "Diese Kennung gibt es nicht, oder die Person hat nicht zugestimmt")
        else:
            person = o.get("id")
        return person

    @staticmethod
    def fits(kind: str, owner: str | None, wanted: str) -> None:
        if kind != wanted or (kind == "club") != (owner is None):
            raise rejected("invalid_owner", f"Hier gehört ein Besitzer der Art {wanted} hin, außer bei club mit id")

    def records_list(self, me: str, p: dict) -> dict:
        c = self.collection(p["collection"])
        kind, owner = c["owner"], None
        if "owner" in p:
            kind, owner = p["owner"]["type"], self.owner(me, p["owner"])
            self.fits(kind, owner, kind)
        if p.get("mine") and not self.consent[me]:
            raise Fail("consent_required")
        self.need_name(me, c)
        if kind != c["owner"]:
            raise rejected("invalid_owner", f"Die Sammlung hat owner = {c['owner']}")
        rows = [r for r in self.readable(me, p["collection"])
                if ("owner" not in p or r["owner"] == owner)
                and (not p.get("mine") or r["author"] == me)]
        rows.reverse()
        if "cursor" in p:
            if not re.fullmatch("[0-9]{1,9}", p["cursor"]):
                raise rejected("invalid_cursor")
            rows = [r for r in rows if r["nr"] < int(p["cursor"])]
        limit = p.get("limit", 50)
        page = rows[:limit]
        return {"records": [self.out(me, r) for r in page],
                "next_cursor": str(page[-1]["nr"]) if limit < len(rows) else None}

    def find(self, me: str, p: dict, own: bool) -> dict:
        """`own`: auch Eigenes ohne Leserecht, für eine Seite ohne Zustimmung nicht"""
        self.collection(p["collection"])
        for r in self.records:
            if r["id"] == p["id"] and r["collection"] == p["collection"] and (
                    r in self.readable(me, p["collection"]) or (own and r["author"] == me and self.consent[me])):
                return r
        raise Fail("not_found")

    def records_get(self, me: str, p: dict) -> dict:
        self.need_name(me, self.collection(p["collection"]))
        return self.out(me, self.find(me, p, False))

    def records_put(self, me: str, p: dict) -> dict:
        if "key" not in p:
            return self.put(me, p)
        if "id" in p:
            raise Fail("invalid_params", hint="key gibt es nur beim Anlegen, also ohne id")
        at, content = (self.page, p["collection"], p["key"]), json.dumps([p["owner"], p["data"]])
        sent = self.sent.get(at, set()) if self.page else set()
        try:
            r = self.put(me, p)
        except Fail as e:
            if (e.details or {}).get("problem") == "record_id_taken" and sent - {content}:
                raise rejected("record_key_used", "von dieser Seite schon mit anderem Inhalt geschickt") from None
            raise
        self.sent[at] = {content}
        return r

    def put(self, me: str, p: dict) -> dict:
        c, old = self.collection(p["collection"]), None
        unnamed = p["owner"].get("id", "") is None
        if "id" in p:
            owner = None if unnamed else self.owner(me, p["owner"])
            old = self.find(me, p, bool(c.get("sync")))
            data = self.with_people(me, c, p, old)
            if not unnamed and (p["owner"]["type"], owner) != (c["owner"], old["owner"]):
                raise rejected("invalid_owner", "Der Besitzer lässt sich nicht ändern")
            if not self.may(me, c, "write", old["owner"], old["author"]):
                raise self.refused(c)
            if p.get("version", old["version"]) != old["version"]:
                raise Fail("conflict")
        else:
            if unnamed:
                raise Fail("invalid_params", hint="owner.id ist null; „an mir selbst“ ist { type: 'member' } ohne id")
            owner = self.owner(me, p["owner"])
            data = self.with_people(me, c, p, None)
            self.fits(p["owner"]["type"], owner, c["owner"])
            if "key" in p and (known := self.by_key(me, p, owner, data)):
                return self.out(me, known)
            if not self.may(me, c, "create", owner, me):
                general = c["owner"] != "club" and self.may(me, c, "write", None, me)
                if general and not self.sees_owner(me, c["owner"], owner):
                    raise rejected("invalid_owner", "Diesen Besitzer gibt es nicht, oder die Person sieht ihn nicht")
                raise self.refused(c)
        if any(x.get("author") for x in c.get("limits", [])) and not self.consent[me]:
            raise Fail("consent_required")
        self.check(c, data)
        self.check_limits(p["collection"], c, old["owner"] if old else owner, old["author"] if old else me, data, old)
        self.check_link(p["collection"], c.get("link"), old["author"] if old else me, data, old)
        now = iso(datetime.now(UTC))
        files = file_ids(c["schema"], data)
        if len(files) > MAX_FILES:
            raise rejected("invalid_record", f"höchstens {MAX_FILES} Dateien je Datensatz")
        for i in files:
            f = self.files.get(i)
            if f is None or f["collection"] != p["collection"] or (
                    f["record"] != (old and old["id"]) if f["record"] else f["by"] != me):
                raise rejected("unknown_file", f"{i}: nicht hochgeladen, von jemand anderem oder an einem anderen Datensatz")
        if old:
            self.link(old["id"], files)
            old.update(data=data, version=old["version"] + 1, updated_at=now)
            return self.out(me, old)
        self.count += 1
        new = {"nr": self.count, "id": str(uuid.uuid4()), "collection": p["collection"],
               "owner": owner, "author": me, "data": data,
               "version": 1, "created_at": now, "updated_at": now, "named": self.named(me, p)}
        self.records.append(new)
        self.link(new["id"], files)
        return self.out(me, new)

    def link(self, record: str, files: set[str]) -> None:
        """Der Datensatz nennt genau diese Dateien; was er nicht mehr nennt, ist weg"""
        self.files = {i: f for i, f in self.files.items() if f["record"] != record or i in files}
        for i in files:
            self.files[i]["record"] = record

    def files_upload(self, me: str, p: dict) -> dict:
        """Der Server kodiert Bilder neu als WebP, höchstens 2048 Pixel; hier bleibt die Datei, wie sie ist"""
        c = self.collection(p["collection"])
        if (rules := c.get("files")) is None:
            raise rejected("no_files", "Die Sammlung hat keine Angabe files")
        if not self.consent[me]:
            raise Fail("consent_required")
        if not self.may(me, c, "write", None, me) and c["owner"] != "club":
            raise Fail("forbidden")
        found = file_kind(p["data"])
        if found is None or found[0] not in rules.get("types", ["image", "pdf"]):
            raise rejected("unsupported_type", "Diese Art Datei nimmt die Sammlung nicht an (files.types)")
        # Bei Bildern zählt `max_mb` auf dem Server erst die kleinere neue Fassung, die es hier nicht gibt
        if len(p["data"]) > (10 if found[0] == "image" else rules.get("max_mb", 10)) * 1024 * 1024:
            raise rejected("too_large", "Die Datei ist größer als files.max_mb")
        info = {"id": str(uuid.uuid4()), "name": p["name"], "kind": "image" if found[0] == "image" else "file",
                "mime": found[1], "size": len(p["data"]), "width": None, "height": None}
        self.files[info["id"]] = {"collection": p["collection"], "by": me, "record": None, "info": info,
                                  "data": p["data"]}
        return info

    def files_read(self, me: str, p: dict) -> dict:
        self.records_get(me, {"collection": p["collection"], "id": p["record"]})
        f = self.files.get(p["id"])
        if f is None or f["record"] != p["record"] or (p.get("variant") == "preview" and f["info"]["kind"] != "image"):
            raise Fail("not_found")
        return {"data": f["data"], "mime": f["info"]["mime"]}

    def named(self, me: str, p: dict) -> tuple | None:
        """Woran der Server ein Anlegen mit `key` wiedererkennt (dort die ID): an der Person, wenn sie zugestimmt hat,
        sonst an der offenen Seite"""
        if "key" not in p or not (self.consent[me] or self.page):
            return None
        return (p["collection"], p["key"], *(("person", me) if self.consent[me] else ("seite", self.page)))

    def by_key(self, me: str, p: dict, owner: str | None, data: dict) -> dict | None:
        c, named = self.collection(p["collection"]), self.named(me, p)
        made = {r["named"]: r for r in self.records if r["named"]}
        if not self.consent[me]:
            if named in made or named in self.gone:
                raise rejected("record_id_taken", "schon angelegt")
            return None
        # die Zustimmung kam vielleicht erst nach dem Anlegen
        r = made.get((p["collection"], p["key"], "seite", self.page))
        r = r if r and r["author"] == me else made.get(named)
        if r and r not in self.readable(me, p["collection"]):
            raise rejected("record_id_taken", "schon angelegt; die Person darf ihn nicht lesen")
        if r and (r["owner"], r["data"]) != (owner, data):
            raise rejected("record_key_used", "mit anderem Inhalt")
        if r is None and named in self.gone:
            raise rejected("record_key_used" if self.may(me, c, "read", owner, me) else "record_id_taken", "gelöscht")
        return r

    @staticmethod
    def check(c: dict, data: dict) -> None:
        if issues := validate(c["schema"], data, SYNC_BYTES if c.get("sync") else ONLINE_BYTES):
            raise rejected("invalid_record", "; ".join(f"{path or '/'}: {why}" for path, why in issues))

    def places(self, wanted, data: dict) -> int:
        """`max` einer Grenze: Zahl, Einstellung oder Feld eines Datensatzes; ohne ihn gibt es keinen Platz"""
        if isinstance(wanted, dict) and "setting" in wanted:
            wanted = self.settings.get(wanted["setting"], wanted["default"])
        elif isinstance(wanted, dict):
            wanted = next((r["data"].get(wanted["field"]) for r in self.records
                           if (r["collection"], r["id"]) == (wanted["collection"], data[wanted["id"]].lower())), 0)
        return math.floor(wanted) if isinstance(wanted, (int, float)) and not isinstance(wanted, bool) else 0

    def check_limits(self, name: str, c: dict, owner: str | None, author: str, data: dict, old: dict | None) -> None:
        fields = c["schema"]["properties"]

        def value(d: dict, f: str):
            v, kind = d.get(f), fields[f].get("format")
            return moment(v) if kind == "date-time" else v.lower() if kind == "uuid" and isinstance(v, str) else v

        def span(d: dict, x: dict) -> tuple | None:
            a, b = moment(d.get(x["from"])), moment(d.get(x["to"]))
            if a and b and fields[x["from"]]["format"] == "date":
                b += timedelta(days=1)  # der Endtag zählt mit
            return (a, b) if a and b and a < b else None

        todo = []
        for x in c.get("limits", []):
            by, ends = x.get("by", []), x.get("overlap")
            used = [*by, *([ends["from"], ends["to"]] if ends else [])]
            if old and all(old["data"].get(f) == data[f] for f in used):
                continue
            if wrong := [f for f in used if fields[f].get("format") == "date-time" and not INSTANT.fullmatch(data[f])]:
                raise rejected("invalid_record", f"/{wrong[0]}: braucht die Form 2027-05-01T18:00:00Z")
            if ends and not span(data, ends):
                raise rejected("invalid_record", f"/{ends['to']}: liegt vor dem Beginn")
            todo.append((x, by, ends))
        for x, by, ends in todo:
            same = [r["data"] for r in self.records
                    if r["collection"] == name and r is not old and (x["within"] == "collection" or r["owner"] == owner)
                    and (not x.get("author") or r["author"] == author)
                    and all(value(r["data"], f) == value(data, f) for f in by)]
            if ends:
                a, b = span(data, ends)
                taken = busiest([s for s in (span(d, ends) for d in same) if s and s[0] < b and s[1] > a])
            else:
                taken = len(same)
            if taken >= (most := self.places(x["max"], data)):
                raise Fail("rejected", {"problem": "limit_reached", "limit": x["id"]},
                           f"Grenze {x['id']}: {taken} von {most} belegt")

    def with_people(self, me: str, c: dict, p: dict, old: dict | None) -> dict:
        """Personenfelder: Nur bekannte Kennungen; ein `null` für eine nicht genannte Person lässt sie stehen"""
        data = dict(p["data"])
        for f in self.person_fields(p["collection"]) & set(data):
            if data[f] is None and old and self.by_subject(old["data"].get(f)) and self.out(me, old)["data"][f] is None:
                data[f] = old["data"][f]
            elif isinstance(data[f], str) and _format_ok("uuid", data[f]) and not self.known(data[f]):
                self.check(c, p["data"])
                raise rejected("unknown_person", f"/{f}: Kennung unbekannt oder ohne Zustimmung")
        return data

    def records_delete(self, me: str, p: dict) -> dict:
        c, r = self.collection(p["collection"]), self.find(me, p, True)
        if not self.may(me, c, "delete", r["owner"], r["author"]):
            raise Fail("forbidden")
        if p.get("version", r["version"]) != r["version"]:
            raise Fail("conflict")
        self.unlink(me, r, c.get("link"))
        self.records.remove(r)
        self.link(r["id"], set())
        if c.get("sync"):
            self.gone.add(r["named"])
        return {}

    def events_list(self, me: str, p: dict) -> dict:
        start, end = (datetime.fromisoformat(re.sub("Z$", "+00:00", p[k])) for k in ("from", "to"))
        if not timedelta(0) < end - start <= timedelta(days=400):
            raise rejected("invalid_query", "Zeitraum zwischen 0 und 400 Tagen")
        after = None
        if "cursor" in p:
            after = tuple(p["cursor"].split("|"))
            if len(after) != 2:
                raise rejected("invalid_query", "Diese Fortsetzung gibt es nicht")
        if p.get("club") and "events:read:club" not in self.scopes():
            raise Fail("missing_scope")
        rows = sorted((e for e in self.events if (p.get("club") or self.sees(me, e["rudel_ids"]))
                       and start <= datetime.fromisoformat(e["start_at"].replace("Z", "+00:00")) < end
                       and (after is None or (e["start_at"], e["id"]) > after)), key=lambda e: (e["start_at"], e["id"]))
        page = rows[:EVENTS_PAGE]
        if p.get("responsibles"):
            if "members:read" not in self.scopes():
                raise Fail("missing_scope")
            if not self.consent[me]:
                raise Fail("consent_required")
            page = [{**e, "responsibles": [{"person": self.shown(k), "display_name": PEOPLE[k]["name"]}
                                           for k in ("mia" if LAUFEN in e["rudel_ids"] else "ada",)]} for e in page]
        return {"occurrences": page,
                "next_cursor": f"{page[-1]['start_at']}|{page[-1]['id']}" if len(rows) > EVENTS_PAGE else None}

    def stats_role(self, me: str) -> None:
        if not self.plugin_roles(me) & set(self.m.get("stats", {}).get("visible_to", [])):
            raise Fail("forbidden", hint="Diese Statistik sehen nur die Rollen unter stats.visible_to")

    def stats_series(self, me: str, p: dict) -> dict:
        """Erfundene, aber je Serie und Zeitraum feste Zahlen; nur Form, Rechte und Zeitraum sind wie bei clubforge"""
        self.stats_role(me)
        months = {"month": 1, "quarter": 3, "year": 12}[p["period"]]
        forms = {"month": r"(\d{4})-(0[1-9]|1[0-2])", "quarter": r"(\d{4})-Q([1-4])", "year": r"(\d{4})()"}

        def index(value: str) -> int:
            if not (m := re.fullmatch(forms[p["period"]], value)):
                raise rejected("invalid_query", "from und to müssen zum Zeitraum passen: 2026-10, 2026-Q4 oder 2026")
            return int(m[1]) * 12 + (int(m[2] or 1) - 1) * months

        a, b = index(p["from"]), index(p["to"]) + months
        if not a < b <= a + 36:
            raise rejected("invalid_query", "Der Zeitraum darf höchstens 36 Monate lang sein")
        today = datetime.now().astimezone().date()
        if b > today.year * 12 + today.month - 1:
            raise rejected("period_open", "Statistik gibt es nur für abgeschlossene Zeiträume")
        if p.get("rudel_id") not in (None, *GROUPS):
            raise rejected("invalid_query", "Diese Gruppe gibt es nicht")
        series = {e["event_id"]: e for e in self.events if p.get("rudel_id") in (None, *e["rudel_ids"])}
        rows, totals = [], []
        for first in range(a, b, months):
            y, m = divmod(first, 12)
            name = {"month": f"{y}-{m + 1:02}", "quarter": f"{y}-Q{m // 3 + 1}", "year": str(y)}[p["period"]]
            here = []
            for n, e in enumerate(sorted(series.values(), key=lambda x: (x["title"], x["event_id"]))):
                k = (first + 5 * n) % 7
                few = n % 4 == 3  # unter fünf Personen: Die Werte fehlen, damit muss eine Seite umgehen
                held = 4 * months
                here.append({"event_id": e["event_id"], "title": e["title"][:200], "rudel_ids": e["rudel_ids"],
                             "period": name, "occurrences": held, "cancelled": k % 2,
                             "going": None if few else held * (6 + k), "people": None if few else 10 + k // 3 * 5,
                             "declined_late": None if few or k < 3 else 5 + k,
                             "attended": None,
                             "occupancy": 60 + k // 2 * 10 if e["capacity"] and not few else None,
                             "decline_rate": None if few else 10 + k // 3 * 10, "attendance_rate": None,
                             "lead_going": None if few else 3 + k, "lead_declined": None if few else 1})
            shown = [r for r in here if r["going"] is not None]
            rows += here
            if here:
                late = [r["declined_late"] for r in shown if r["declined_late"] is not None]
                totals.append({"period": name, "occurrences": sum(r["occurrences"] for r in here),
                               "cancelled": sum(r["cancelled"] for r in here),
                               "going": sum(r["going"] for r in shown) or None, "people": 25 if shown else None,
                               "declined_late": sum(late) if late else None, "attended": None,
                               "occupancy": 70 if any(r["occupancy"] for r in shown) else None,
                               "decline_rate": 20 if shown else None, "attendance_rate": None,
                               "lead_going": 5 if shown else None, "lead_declined": 1 if shown else None,
                               "omitted": sum(r["occurrences"] for r in here if r["going"] is None)})
        return {"members": 64, "attendance": False, "rows": rows, "totals": totals}

    def stats_commitments(self, me: str, p: dict) -> dict:
        self.stats_role(me)
        start, end = (datetime.fromisoformat(re.sub("Z$", "+00:00", p[k])) for k in ("from", "to"))
        if not timedelta(0) < end - start <= timedelta(days=400):
            raise rejected("invalid_query", "Zeitraum zwischen 0 und 400 Tagen")
        if "cursor" in p:
            raise rejected("invalid_query", "Diese Fortsetzung gibt es nicht")
        rows = []
        for e in self.events:
            begin = datetime.fromisoformat(e["start_at"].replace("Z", "+00:00"))
            if not start <= begin < end:
                continue
            for i in range(min(e["going"], 50)):
                first = {"person": fixed(f"statistik/{i}"), "occurrence_id": e["id"], "event_id": e["event_id"],
                         "status": "going", "previous": None, "at": iso(begin - timedelta(days=5 + i % 3, hours=i))}
                rows.append(first)
                if i % 5 == 4:  # sagt am Vortag wieder ab
                    rows.append({**first, "status": "declined", "previous": "going",
                                 "at": iso(begin - timedelta(hours=20))})
        return {"rows": sorted(rows, key=lambda r: (r["at"], r["person"]))[:2000], "next_cursor": None, "restricted": 0}

    def document(self, me: str, p: dict, part: str) -> tuple[str, str]:
        if "documents:write" not in self.scopes():
            raise Fail("missing_scope")
        kind = next((d for d in self.m.get("documents", []) if d["id"] == p["kind"]), None)
        if kind is None:
            raise Fail("not_found")
        rights = kind["write"] + (kind["read"] if part == "read" else [])
        if not any(r == "viewers" or r.removeprefix("role:") in self.plugin_roles(me) for r in rights):
            raise Fail("forbidden")
        return p["kind"], p["key"]

    def documents_put(self, me: str, p: dict) -> dict:
        """Der Server prüft den Inhalt genau und baut daraus das PDF; hier zählt nur, dass es Abschnitte gibt"""
        key = self.document(me, p, "write")
        if not isinstance(p["content"], dict) or not isinstance(p["content"].get("sections"), list):
            raise Fail("invalid_params", hint="content braucht sections")
        self.documents[key] = {"title": p["title"], "changed_at": iso(datetime.now(UTC))}
        return self.documents_status(me, p)

    def documents_status(self, me: str, p: dict) -> dict:
        d = self.documents.get(self.document(me, p, "read"))
        return {"state": "off", "changed_at": d and d["changed_at"], "stored_at": None, "url": None, "folder": None,
                "access": None}

    def documents_read(self, me: str, p: dict) -> dict:
        d = self.documents.get(self.document(me, p, "read"))
        if d is None:
            raise Fail("not_found")
        self.hint = "Der Nachbau baut kein PDF, es ist leer"
        return {"data": EMPTY_PDF, "mime": "application/pdf"}

    def notify_send(self, me: str, p: dict) -> dict:
        """Verschickt nichts; im Protokoll steht, wer was bekäme. Schreibsperre und die Grenze je Tag kennt der
        Nachbau nicht"""
        n = next((x for x in self.m.get("notices", []) if x["id"] == p["notice"]), None)
        if n is None:
            raise Fail("not_found", hint=f"{p['notice']} steht nicht unter notices")
        if "target" in p and not n.get("page"):
            raise rejected("invalid_target", "Ein Ziel braucht eine Vorlage mit page")
        role = n["to"].removeprefix("role:") if n["to"] != "self" else None
        if (scope := "notify:roles" if role else "notify:member") not in self.scopes():
            raise Fail("missing_scope", hint=f"{scope} steht nicht im Manifest oder ist nicht erteilt")
        holders = [k for k in PEOPLE if role in self.plugin_roles(k)]
        if role and not holders:
            raise rejected("empty_role", f"Die Rolle {role} hat gerade niemand")
        now = time.time()
        self.notified = [s for s in self.notified if s[0] > now - 3600]
        if (me, n["id"], p.get("target")) in [s[1:] for s in self.notified]:
            self.hint = "vor weniger als einer Stunde schon verschickt, geht nicht noch einmal hinaus"
            return {}
        if sum(s[1] == me for s in self.notified) >= NOTICES_PER_HOUR:
            raise Fail("rate_limited")
        self.notified.append((now, me, n["id"], p.get("target")))
        to = [PEOPLE[k]["name"] for k in holders if k != me] if role else [PEOPLE[me]["name"]]
        self.hint = f"„{self.m['name']['de']}: {n['title']['de']}“ an {', '.join(to) or 'niemanden außer dir'}"
        return {}

    def members_search(self, me: str, p: dict) -> dict:
        if len(p["query"].strip()) < 2:
            raise rejected("invalid_query", "Mindestens zwei Zeichen")
        if not self.consent[me]:
            raise Fail("consent_required")
        found = [k for k, v in PEOPLE.items() if p["query"].strip().lower() in v["name"].lower()]
        return {"members": [{"person": self.shown(k), "display_name": PEOPLE[k]["name"]}
                            for k in found[:p.get("limit", 20)]]}

    def members_check(self, me: str, p: dict) -> dict:
        if p["year"] - datetime.now(ZoneInfo(BERLIN)).year not in (0, 1):
            raise rejected("invalid_query", "Nur für das laufende und das nächste Jahr")

        def fits(who: dict, c: dict) -> bool:
            age = p["year"] - who["born"]
            return c.get("gender") in (None, who["gender"]) and (c.get("min_age") or 0) <= age <= (
                c.get("max_age") or 999)

        out = []
        for subject in dict.fromkeys(p["people"]):
            who = self.known(subject)
            all_ = {c["id"]: fits(PEOPLE[who], c) for c in self.m.get("checks", [])} if who else {}
            out.append({"person": subject, "fits": [i for i, ok in all_.items() if ok],
                        "fails": [i for i, ok in all_.items() if not ok]})
        return {"people": out}

    def token(self, me: str | None, origin: str) -> dict:
        """Aufbau wie echt, aber ohne gültige Unterschrift: Ein Dienst muss es ablehnen"""
        now, slug = time.time(), self.m["id"]
        if me is None:
            exp = int(now // 3600) * 3600 + 7200
            claims: dict = {"aud": f"plugin-anonym:{slug}", "exp": exp}
        else:
            exp, scopes = int(now) + 300, self.scopes()
            claims = {"iss": origin, "aud": f"plugin:{slug}", "sub": self.subject(me), "iat": round(now, 3), "exp": exp,
                      "ver": self.m["version"]}
            if "identity:name" in scopes:
                claims["name"] = PEOPLE[me]["name"]
            if "identity:roles" in scopes:
                claims.update(roles=sorted(self.plugin_roles(me)), groups=sorted(PEOPLE[me]["groups"]))
            if "members:read" in scopes:
                claims["member_id"] = fixed(f"mitglied/{me}")
        parts = (base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip("=")
                 for x in ({"alg": "EdDSA", "kid": "nachbau", "typ": "JWT"}, claims))
        return {"token": ".".join([*parts, "nachbau"]), "expires_at": iso(datetime.fromtimestamp(exp, UTC))}

    def call(self, me: str, name: str, params: dict, origin: str, page: str = "") -> dict:
        """Reihenfolge wie im Host: Methode, Identität, Parameter, Recht, dann erst die Sache selbst"""
        self.page, self.hint = page, ""
        method = self.methods.get(name)
        if method is None:
            raise Fail("unknown_method")
        anonymous = self.m.get("identity") == "none"
        if anonymous and method["identities"] == ["required"]:
            raise Fail("identity_none")
        if problem := param_problem(method["params"], params):
            raise Fail("invalid_params", hint=problem)
        scope = method["scope"] and method["scope"].replace("<command>", str(params.get("command")))
        if scope and scope not in self.scopes():
            raise Fail("missing_scope", {"scope": scope}, f"{scope} steht nicht im Manifest oder ist nicht erteilt")
        if not method["identities"] or (name == "access.token" and not anonymous):
            raise Fail("unavailable")
        fail = self.fail if self.fail and self.fail["method"] in ("", name) else None
        if fail:
            self.fail = None
            if not fail["saved"]:
                details = {"problem": fail["problem"]} if fail["problem"] else None
                rules = [x["id"] for c in self.m.get("collections", {}).values() for x in c.get("limits", [])]
                if fail["problem"] == "limit_reached" and rules:
                    details["limit"] = rules[0]
                raise Fail(fail["code"], details, "ausgelöst")
        result = self.answer(me, name, params, origin)
        if fail:
            raise Fail(fail["code"], hint="ausgelöst; der Aufruf wurde trotzdem ausgeführt")
        return result

    def answer(self, me: str, name: str, p: dict, origin: str) -> dict:
        if name == "identity.token":
            if not self.consent[me]:
                raise Fail("consent_required")
            return self.token(me, origin)
        if name == "access.token":
            return self.token(None, origin)
        if name == "groups.list":
            return {"groups": [{"id": k, "name": v} for k, v in sorted(GROUPS.items(), key=lambda x: x[1])]}
        run = getattr(self, name.replace(".", "_"), None)
        return run(me, p) if run else {}  # ui.*: zeigt die Seite des Nachbaus selbst

    # -------------------------------------------------------- Bedienung

    def state(self) -> dict:
        counted = {x["max"]["setting"] for c in self.m.get("collections", {}).values() for x in c.get("limits", [])
                   if isinstance(x.get("max"), dict) and "setting" in x["max"]}
        return {
            "plugin": {"id": self.m["id"], "version": self.m["version"], "name": self.m["name"]["de"]},
            "identity": self.m.get("identity", "required"), "frame": FRAME, "limits": self.bridge["limits"],
            "people": [{"id": k, "name": v["name"], "consent": self.consent[k], "roles": sorted(self.roles[k]),
                        "groups": [GROUPS[g] for g in sorted(v["groups"], key=GROUPS.get)],
                        "group": self.group(k),
                        "pages": [{"id": p["id"], "title": p["title"]["de"], "kind": p["kind"], "path": p.get("path")}
                                  for p in self.pages(k)]} for k, v in PEOPLE.items()],
            "roles": [{"id": r["id"], "label": r["label"]["de"]} for r in self.m.get("roles", [])],
            "optional": [{"scope": s, "granted": s in self.optional} for s in self.m.get("optional_scopes", [])],
            "scopes": self.scopes(), "bound": self.bound, "fail": self.fail,
            "fields": [{"key": s["key"], "type": s["type"], "label": s["label"]["de"],
                        "page": bool(s.get("page")),  # nur diese bekommt die Seite; andere wirken in `limits`
                        "options": [o["value"] for o in s.get("options") or []]}
                       for s in self.m.get("settings", [])
                       if (s.get("page") or s["key"] in counted) and s["type"] != "secret"],
            "settings": self.settings, "methods": [m for m, d in self.methods.items() if d["identities"]],
            "records": len(self.records), "log": self.log[-50:],
        }

    def change(self, b: dict) -> None:
        if b.get("person") in PEOPLE:
            if "consent" in b:
                self.consent[b["person"]] = bool(b["consent"])
            if "roles" in b:
                self.roles[b["person"]] = {str(r) for r in b["roles"]}
        if "optional" in b:
            self.optional = {str(s) for s in b["optional"]}
        if "bound" in b:
            self.bound = bool(b["bound"])
        if "settings" in b:
            self.settings = dict(b["settings"])
        if "fail" in b:
            f = b["fail"]
            self.fail = f and {"code": str(f["code"]), "problem": f.get("problem") or "",
                               "method": f.get("method") or "", "saved": bool(f.get("saved"))}
        if b.get("clear"):
            self.records.clear()
            self.files.clear()
            self.gone.clear()
            self.sent.clear()

    def note(self, me: str, method: str, code: str, hint: str) -> None:
        self.log = [*self.log[-49:], {"person": PEOPLE[me]["name"], "method": method, "code": code, "hint": hint[:500]}]

    def file(self, name: str) -> Path | None:
        """Nur, was `pack` auch einpacken würde"""
        parts = name.split("/")
        if not re.fullmatch(r"[A-Za-z0-9._/-]+", name) or any(not x or self.tool.skipped(x) for x in parts):
            return None
        p = self.folder.joinpath(*parts)
        return p if p.is_file() and p.resolve() == p else None


# ---------------------------------------------------------------- HTTP


def handler(club: Club, port: int):
    origin = f"http://127.0.0.1:{port}"

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_) -> None:
            pass

        def handle(self) -> None:
            try:
                super().handle()
            except ConnectionError:  # Neuladen bricht laufende Anfragen ab; das ist kein Fehler des Plugins
                self.close_connection = True

        def send(self, status: int, body: bytes, headers: dict[str, str]) -> None:
            self.send_response(status)
            for k, v in {**headers, "Content-Length": str(len(body))}.items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def json(self, status: int, body: dict) -> None:
            self.send(status, json.dumps(body, ensure_ascii=False).encode(),
                      {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"})

        def do_GET(self) -> None:
            if self.headers.get("Host") != f"127.0.0.1:{port}":  # DNS-Rebinding
                return self.send(302 if self.headers.get("Host") == f"localhost:{port}" else 421, b"",
                                 {"Location": origin + "/"})
            path = unquote(urlsplit(self.path).path)
            if path.startswith("/plugins/"):
                return self.package(path)
            if path == "/" or path.startswith("/plugin/"):
                return self.send(200, HOST_PAGE.read_bytes(), {
                    "Content-Type": MIME["html"], "Cache-Control": "no-store", "X-Frame-Options": "DENY"})
            if path == "/_nachbau/stand":
                if self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
                    return self.send(403, b"", {})
                with club.lock:
                    try:
                        club.load()
                    except club.tool.Stop as e:
                        return self.json(200, {"error": " ".join(e.lines)})
                    return self.json(200, club.state())
            self.send(404, b"Nicht gefunden", {"Content-Type": MIME["txt"]})

        do_HEAD = do_GET

        def package(self, path: str) -> None:
            with club.lock:
                prefix = f"/plugins/{club.m['id']}/{club.m['version']}/"
                headers = package_headers(origin, club.m["id"], club.m["version"], club.hosts())
            found = club.file(path[len(prefix):]) if path.startswith(prefix) else None
            if found is None or self.headers.get("Sec-Fetch-Dest") == "document":
                return self.send(404, b"Nicht gefunden", {**headers, "Content-Type": MIME["txt"]})
            ext = found.name.rpartition(".")[2].lower()
            self.send(200, found.read_bytes(), {**headers, "Content-Type": MIME.get(ext, "application/octet-stream")})

        def do_POST(self) -> None:
            size = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(size) if 0 <= size <= 30_000_000 else b""
            # Nur die eigene Seite: Der abgeschottete Rahmen schickt `Origin: null`, andere Webseiten ihre Adresse
            if self.headers.get("Host") != f"127.0.0.1:{port}" or self.headers.get("Origin") != origin:
                return self.send(403, b"", {"Connection": "close"})
            try:
                b = json.loads(raw)
                with club.lock:
                    if self.path == "/_nachbau/stand":
                        club.change(b)
                        return self.json(200, club.state())
                    if self.path == "/_nachbau/aufruf" and b["person"] in PEOPLE:
                        return self.json(200, self.bridge(b["person"], b["method"], b["params"],
                                                             str(b.get("page") or "")))
            except (ValueError, KeyError, TypeError, AttributeError) as e:
                return self.json(400, {"error": f"{type(e).__name__}: {e}"})
            self.send(404, b"", {})

        def bridge(self, me: str, name: str, params: dict, page: str) -> dict:
            try:
                if name == "files.upload" and isinstance(params, dict) and isinstance(params.get("data"), str):
                    try:  # die Seite des Nachbaus schickt Bytes als Base64
                        params = {**params, "data": base64.b64decode(params["data"], validate=True)}
                    except binascii.Error:
                        raise Fail("invalid_params", hint="data ist kein ArrayBuffer") from None
                result = club.call(me, name, params, origin, page)
                if name in ("files.read", "documents.read"):
                    result = {**result, "data": base64.b64encode(result["data"]).decode()}
            except Fail as e:
                club.note(me, name, e.code, " ".join(filter(None, [(e.details or {}).get("problem"), e.hint])))
                return {"ok": False, "error": {"code": e.code, **({"details": e.details} if e.details else {})}}
            club.note(me, name, "ok", club.hint)
            return {"ok": True, "result": result}

    return Handler


def serve(folder: Path, port: int, tool, events: Path | None = None) -> ThreadingHTTPServer:
    """Fertiger Server; `serve_forever` ruft auf, wer ihn haben will"""
    for needed in (HOST_PAGE, BRIDGE):
        if not needed.is_file():
            raise tool.Stop(tool.USAGE, f"{needed} fehlt. serve braucht den ganzen Ordner des Repos")
    club = Club(folder, tool, events)
    if not any(p.get("kind") == "app" for p in club.m.get("pages", [])):
        raise tool.Stop(tool.FAILED, "Das Plugin hat keine Seite mit \"kind\": \"app\", hier gibt es nichts zu zeigen")
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), BaseHTTPRequestHandler)
    except OSError as e:
        raise tool.Stop(tool.USAGE, f"Port {port} geht nicht: {e.strerror}. Einen anderen nennt --port") from None
    server.daemon_threads = True
    server.RequestHandlerClass = handler(club, server.server_address[1])
    return server
