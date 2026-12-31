"""Schema der Sammlungen: eine kleine Teilmenge von JSON-Schema und ihr Prüfer (Entwurf Plugin-System § 5).

Schema und Werte kommen von fremden Plugins und deren Nutzenden. Deshalb gibt es nur, was in begrenzter Zeit prüfbar
ist: keine regulären Ausdrücke, kein `$ref`, keine Verknüpfungen (`anyOf` …). Ein unbekanntes Schlüsselwort ist ein
Fehler, sonst glaubte jemand an eine Prüfung, die nicht stattfindet.

Strenger als JSON-Schema: Felder, die nicht in `properties` stehen, sind immer unzulässig (`additionalProperties` darf
nur `false` sein), und Texte und Listen haben auch ohne `maxLength`/`maxItems` eine Obergrenze. `format` wird
geprüft."""

import json
import math
from dataclasses import dataclass
from datetime import date, datetime
from urllib.parse import urlsplit
from uuid import UUID

MAX_SCHEMA_BYTES = 16_384
MAX_DEPTH = 5  # Ebenen aus Objekten und Listen
MAX_PROPERTIES = 100  # über alle Ebenen
MAX_ENUM = 200
MAX_TEXT = 10_000  # Zeichen, Standard und Höchstwert für maxLength
MAX_ITEMS = 500  # Standard und Höchstwert für maxItems
MAX_NUMBER = 2**53 - 1  # größer verliert in JavaScript Genauigkeit
MAX_ISSUES = 20

SYNC_BYTES = 16_384  # extension_record (Migration 0026)
ONLINE_BYTES = 65_536  # plugin_record

TYPES = ("object", "array", "string", "number", "integer", "boolean")
FORMATS = ("date", "date-time", "uuid", "uri", "file")  # uri: nur https; file: Kennung einer hochgeladenen Datei
_COMMON = {"type", "title", "description"}
_KEYWORDS = {
    "object": _COMMON | {"properties", "required", "additionalProperties"},
    "array": _COMMON | {"items", "minItems", "maxItems"},
    "string": _COMMON | {"enum", "minLength", "maxLength", "format"},
    "number": _COMMON | {"enum", "minimum", "maximum"},
    "integer": _COMMON | {"enum", "minimum", "maximum"},
    "boolean": _COMMON,
}


@dataclass(frozen=True)
class Issue:
    path: str  # Pfad wie `/groesse/0`; leer für das Ganze
    message: str  # fester deutscher Satz (Englisch in locales/en/problems.json)


class SchemaError(ValueError):
    def __init__(self, issue: Issue) -> None:
        super().__init__(f"{issue.path or '/'}: {issue.message}")
        self.issue = issue


def _is_number(v: object) -> bool:
    return isinstance(v, int | float) and not isinstance(v, bool)


def _clean(s: str) -> bool:
    """NUL und einzelne Surrogate nimmt Postgres in jsonb nicht an."""
    return "\x00" not in s and not any("\ud800" <= c <= "\udfff" for c in s)


def json_bytes(value: object) -> int | None:
    """Größe als JSON in UTF-8, None bei allem, was kein sauberes JSON ist (NaN, Zyklen, fremde Typen, zu tief)."""
    try:
        return len(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    except (TypeError, ValueError, RecursionError):  # UnicodeEncodeError ist ein ValueError
        return None


def split_type(schema: dict) -> tuple[str | None, bool]:
    """(Typ, darf null sein); (None, False), wenn `type` unbrauchbar ist. Ohne `type` gilt mit `enum` Text."""
    t = schema.get("type", "string" if "enum" in schema else None)
    if isinstance(t, list):
        rest = [x for x in t if x != "null"]
        return (rest[0], True) if len(t) == 2 and len(rest) == 1 and rest[0] in TYPES else (None, False)
    return (t, False) if isinstance(t, str) and t in TYPES else (None, False)


def check_schema(schema: object) -> None:
    """Schema einer Sammlung prüfen; wirft `SchemaError` beim ersten Fehler."""
    size = json_bytes(schema)
    if size is None or size > MAX_SCHEMA_BYTES:
        raise SchemaError(Issue("", "Das Schema ist zu groß oder kein gültiges JSON"))
    if not isinstance(schema, dict) or split_type(schema) != ("object", False):
        raise SchemaError(Issue("", "Das Schema muss ein Objekt beschreiben"))
    _check(schema, "", 1, [0])


def _bound(schema: dict, low: str, high: str, limit: int, path: str) -> None:
    for k in (low, high):
        v = schema.get(k, 0)
        if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= limit:
            raise SchemaError(Issue(f"{path}/{k}", "Die Grenze ist keine ganze Zahl im erlaubten Bereich"))
    if low in schema and schema[low] > schema.get(high, limit):
        raise SchemaError(Issue(f"{path}/{low}", "Die untere Grenze liegt über der oberen"))


def _check(schema: object, path: str, depth: int, props: list[int]) -> None:
    if not isinstance(schema, dict):
        raise SchemaError(Issue(path, "Hier fehlt ein Schema"))
    kind, _ = split_type(schema)
    if kind is None:
        raise SchemaError(Issue(f"{path}/type", "Unbekannter Typ"))
    if "enum" in schema and "enum" not in _KEYWORDS[kind]:
        raise SchemaError(Issue(f"{path}/enum", "Eine Auswahl gibt es nur für Texte und Zahlen"))
    if unknown := sorted(set(schema) - _KEYWORDS[kind]):
        raise SchemaError(Issue(f"{path}/{unknown[0]}", "Dieses Schlüsselwort gibt es hier nicht"))
    for k in ("title", "description"):
        if not isinstance(schema.get(k, ""), str):
            raise SchemaError(Issue(f"{path}/{k}", "Hier fehlt ein Text"))
        if not _clean(schema.get(k, "")):  # das Manifest liegt in jsonb
            raise SchemaError(Issue(f"{path}/{k}", "Der Text enthält unzulässige Zeichen"))
    if kind in ("object", "array") and depth > MAX_DEPTH:
        raise SchemaError(Issue(path, "Das Schema ist zu tief verschachtelt"))
    if kind == "string":
        _bound(schema, "minLength", "maxLength", MAX_TEXT, path)
        if "format" in schema and schema["format"] not in FORMATS:
            raise SchemaError(Issue(f"{path}/format", "Unbekanntes Format"))
    elif kind in ("number", "integer"):
        for k in ("minimum", "maximum"):
            v = schema.get(k, 0)
            if not _is_number(v) or abs(v) > MAX_NUMBER:
                raise SchemaError(Issue(f"{path}/{k}", "Die Grenze ist keine Zahl im erlaubten Bereich"))
        if schema.get("minimum", -MAX_NUMBER) > schema.get("maximum", MAX_NUMBER):
            raise SchemaError(Issue(f"{path}/minimum", "Die untere Grenze liegt über der oberen"))
    elif kind == "array":
        _bound(schema, "minItems", "maxItems", MAX_ITEMS, path)
        _check(schema.get("items"), f"{path}/items", depth + 1, props)
    elif kind == "object":
        fields = schema.get("properties")
        if not isinstance(fields, dict) or not fields:
            raise SchemaError(Issue(f"{path}/properties", "Ein Objekt braucht mindestens ein Feld"))
        props[0] += len(fields)
        if props[0] > MAX_PROPERTIES:
            raise SchemaError(Issue(f"{path}/properties", "Das Schema hat zu viele Felder"))
        if schema.get("additionalProperties", False) is not False:
            raise SchemaError(Issue(f"{path}/additionalProperties", "Weitere Felder lassen sich nicht erlauben"))
        required = schema.get("required", [])
        if not isinstance(required, list) or any(not isinstance(r, str) or r not in fields for r in required):
            raise SchemaError(Issue(f"{path}/required", "Ein Pflichtfeld steht nicht in properties"))
        if len(set(required)) != len(required):  # Tausende gleiche Einträge kosteten sonst bei jedem Datensatz Zeit
            raise SchemaError(Issue(f"{path}/required", "Ein Eintrag steht doppelt"))
        for name, sub in fields.items():
            if not 1 <= len(name) <= 60 or not _clean(name) or "/" in name or name == "__proto__":
                raise SchemaError(Issue(f"{path}/properties", "Unzulässiger Feldname"))
            _check(sub, f"{path}/properties/{name}", depth + 1, props)
    if "enum" in schema:  # zuletzt: `_value` rechnet mit den Grenzen und dem Format, die eben geprüft sind
        values = schema["enum"]
        if not isinstance(values, list) or not 1 <= len(values) <= MAX_ENUM:
            raise SchemaError(Issue(f"{path}/enum", "Die Auswahl ist leer oder zu lang"))
        rest = {k: v for k, v in schema.items() if k != "enum"} | {"type": kind}
        for i, v in enumerate(values):
            if _value(rest, v, "", []):
                raise SchemaError(Issue(f"{path}/enum/{i}", "Der Wert passt nicht zum Typ"))
        if len({(type(v) is str, v) for v in values}) != len(values):
            raise SchemaError(Issue(f"{path}/enum", "Ein Wert steht doppelt in der Auswahl"))


def validate(schema: dict, value: object, max_bytes: int = ONLINE_BYTES) -> list[Issue]:
    """Wert gegen ein mit `check_schema` geprüftes Schema prüfen; leere Liste heißt gültig, höchstens MAX_ISSUES
    Einträge. Die Größe kommt zuerst: Sie begrenzt auch die Arbeit der eigentlichen Prüfung."""
    size = json_bytes(value)
    if size is None:
        return [Issue("", "Der Datensatz ist kein gültiges JSON")]
    if size > max_bytes:
        return [Issue("", "Der Datensatz ist zu groß")]
    issues: list[Issue] = []
    _value(schema, value, "", issues)
    return issues[:MAX_ISSUES]


def _format_ok(fmt: str, v: str) -> bool:
    try:
        match fmt:
            case "date":
                return date.fromisoformat(v).isoformat() == v
            case "date-time":  # mit Zeitzone, damit der Zeitpunkt eindeutig ist
                return "T" in v and datetime.fromisoformat(v).tzinfo is not None
            case "uuid" | "file":
                return str(UUID(v)) == v.lower()
            case _:
                u = urlsplit(v)
                return (u.scheme == "https" and bool(u.hostname) and not u.username and not u.password
                        and not any(c.isspace() for c in v))
    except ValueError:
        return False


def _value(schema: dict, v: object, path: str, issues: list[Issue]) -> list[Issue]:
    kind, nullable = split_type(schema)
    if len(issues) >= MAX_ISSUES or (v is None and nullable):
        return issues

    def bad(message: str, at: str = "") -> None:
        issues.append(Issue(path + at, message))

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
        if not isinstance(v, int | float) or isinstance(v, bool) or (isinstance(v, float) and not math.isfinite(v)):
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
                # der Name kommt aus der Eingabe, deshalb nur gekürzt zurückgeben
                bad("Dieses Feld gibt es nicht", f"/{str(name)[:60]}")
            else:
                _value(fields[name], x, f"{path}/{name}", issues)
    return issues


def file_ids(schema: dict, value: object) -> set[UUID]:
    """Dateien, die ein mit `validate` geprüfter Wert nennt"""
    if isinstance(value, dict):
        fields = schema.get("properties", {})
        return {i for k, v in value.items() if k in fields for i in file_ids(fields[k], v)}
    if isinstance(value, list):
        return {i for v in value for i in file_ids(schema.get("items", {}), v)}
    return {UUID(value)} if isinstance(value, str) and schema.get("format") == "file" else set()


def has_files(schema: object, depth: int = 0) -> bool:
    """Kommt `format: file` irgendwo vor? Auch für ein Schema, das `check_schema` noch nicht gesehen hat."""
    if not isinstance(schema, dict) or depth > MAX_DEPTH:
        return False
    fields = schema.get("properties")
    return schema.get("format") == "file" or has_files(schema.get("items"), depth + 1) \
        or (isinstance(fields, dict) and any(has_files(x, depth + 1) for x in fields.values()))


def free_texts(schema: dict, value: object) -> list[str]:
    """Texte, die jemand frei schreibt, ohne Auswahl und ohne `format` (Datum, Kennung, Adresse). `value` darf zu einer
    früheren Fassung des Schemas gehören."""
    if isinstance(value, dict):
        fields = schema.get("properties", {})
        return [t for k, v in value.items() if k in fields for t in free_texts(fields[k], v)]
    if isinstance(value, list):
        return [t for v in value for t in free_texts(schema.get("items", {}), v)]
    return [value] if isinstance(value, str) and "enum" not in schema and "format" not in schema else []
