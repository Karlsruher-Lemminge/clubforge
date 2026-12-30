"""Tatsachen aus dem Code für `docs/plugins/referenz/` (`schema/referenz.v1.json`): Grenzen, Fehlercodes, Stellen,
Webhooks und Endpunkte des Dienstes. `generate` schreibt sie, `scripts/plugin-docs.py` baut daraus Tabellen.

Eigenes Modul statt eines Teils von `generate`: Es lädt halb clubforge, das Manifest-Modell dagegen nichts."""

import ast
import re
from pathlib import Path

from .. import integrations, notify_recipients, webhooks
from ..terms import Group, fmt
from . import (
    admin,
    anonymous,
    bridge,
    chat,
    files,
    manifest,
    notices,
    package,
    record_schema,
    records,
    scopes,
    stats,
    tokens,
)

# Im Manifest erlaubt, aber ohne Endpunkt dahinter. `test_plugin_reference.py` schlägt an, sobald eines geprüft wird
UNWIRED_SCOPES = frozenset({
    "news:write",
    *(f"act:{c}" for c in scopes.ACT_COMMANDS)})

# Felder in `data` eines Webhooks an ein Plugin
WEBHOOK_DATA = {
    **dict.fromkeys(("EventCreated", "EventUpdated", "EventDeleted"), ("event_id",)),
    **dict.fromkeys(("OccurrenceChanged", "OccurrenceRescheduled", "OccurrenceCancelled", "OccurrenceUncancelled",
                     "OccurrenceDeleted"), ("occurrence_id", "event_id")),
    "CommitmentChanged": ("occurrence_id", "event_id", "counts"),
    "NewsPublished": ("news_post_id", "audience", "rudel_ids"),
    **dict.fromkeys(("RudelMemberJoined", "RudelMemberAdded", "RudelMemberLeft"), ("rudel_id", "person")),
    "ExtensionAction": ("record_id", "namespace", "type", "key", "owner_type", "owner_id", "action", "person"),
    **dict.fromkeys(("ExtensionSubmitted", "ExtensionDeleted"), ("record_id", "collection", "person")),
    **dict.fromkeys(("MemberDeactivated", "MemberAnonymized"), ("person",)),
    "ConsentRevoked": ("person", "kind", "scope"),
    "BotMentioned": ("message_id", "conversation_id", "rudel_id", "person"),
    "PluginSettingsChanged": ("slug",),
    "PluginScheduled": ("slug", "schedule", "due_at"),
    "PluginUninstalled": ("slug",),
}

_HERE = Path(__file__).parent
GROUP = Group("Gruppe", "Gruppen", "f")  # nicht der Begriff der Instanz, auf der erzeugt wird
# Wer die Antwort bekommt → wo die Fehler entstehen
_SURFACES = {
    "seite": ("bridge.py", "records.py", "linked.py", "session.py", "registry.py", "consent.py", "tokens.py",
              "notices.py",
              "stats.py", "files.py", "../files.py", "../documents.py", "../conduct.py"),
    "dienst": ("../integrations.py", "../service_events.py", "records.py", "registry.py", "notices.py",
               "files.py", "chat.py"),
    "verwaltung": ("admin.py",),
}
# Aus `../files.py` nur, was beim Hochladen und Lesen einer Plugin-Datei vorkommt
_UPLOAD = {"_need_s3", "process", "_image_variants", "_open_image", "_read_body", "_process_limited", "_in_slot",
           "receive", "store"}
# `records.py` und `registry.py` bedienen Seiten, App und Dienst; das hier bekommt ein Dienst nie, weil niemand handelt
_NOT_SERVICE = {"plugin_forbidden", "consent_required", "identity_none", "no_subject", "online_only", "blocked_word",
                "record_key_used", "notice_not_found", "invalid_target", "no_files", "unsupported_type", "too_large"}
# Diese gehören zur App, zum Übergang aus der App und zur öffentlichen Seite; über die Brücke kommen sie nicht vor
_NOT_PAGE = {"access_required", "app_required", "invalid_session", "invalid_scope", "online_only", "invalid_role"}
_ONLY_PERSON = ("Eine Plugin-Seite", "Über Seiten", "Deine Einträge", "Du hast", "Das darfst", "Der Platz für Dateien")


def _text(node: ast.expr) -> str | None:
    """Fester Satz, `say(…, "Satz")` oder eine f-Zeichenkette mit Platzhaltern"""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(v.value if isinstance(v, ast.Constant) else "…" for v in node.values)
    if isinstance(node, ast.IfExp):
        return " oder ".join(t for t in (_text(node.body), _text(node.orelse)) if t)
    if isinstance(node, ast.Call) and getattr(node.func, "id", "") in ("say", "say_group") and len(node.args) > 1:
        t = _text(node.args[1])
        return t if t is None else re.sub(r"\{\w+\}", "…", fmt(t, GROUP) if node.func.id == "say_group" else t)
    return None


def _raised(path: Path, only: set[str] | None = None) -> list[tuple[int, int, str, str]]:
    """(Zeile, Status, Code, Text) jeder Stelle, die ein `Problem` baut; `only`: nur in diesen Funktionen"""
    out = []
    tree = ast.parse(path.read_text(encoding="utf-8"))
    roots = [tree] if only is None else [f for f in tree.body if getattr(f, "name", None) in only]
    for n in (n for r in roots for n in ast.walk(r)):
        if not isinstance(n, ast.Call) or len(n.args) < 2 or not isinstance(n.args[0], ast.Constant):
            continue
        name = getattr(n.func, "id", None) or getattr(n.func, "attr", None)
        if name not in ("Problem", "__init__") or not isinstance(n.args[0].value, int):
            continue
        code, say = _text(n.args[1]), (_text(n.args[2]) or "") if len(n.args) > 2 else ""
        if code == "token_…":  # f-Zeichenkette in `integrations.py`, je nach Grund
            out += [(n.lineno, 401, "token_expired", "Token abgelaufen"),
                    (n.lineno, 401, "token_revoked", "Token widerrufen")]
        else:
            out.append((n.lineno, n.args[0].value, code, say))
    return sorted(out)


def errors() -> dict[str, list[dict]]:
    # ab hier Commands der App und die Verwaltung, nicht mehr die Schnittstelle des Dienstes
    cut = next(i for i, line in enumerate((_HERE / "../integrations.py").read_text(encoding="utf-8").splitlines(), 1)
               if line.startswith("class ExtAction"))
    out = {}
    for surface, sources in _SURFACES.items():
        found: dict[tuple[int, str], list[str]] = {}
        for f in sources:
            for line, status, code, text in _raised(_HERE / f, _UPLOAD if f == "../files.py" else None):
                if f == "../files.py" and text.startswith("Als Profilbild"):
                    continue
                if surface == "seite" and (code in _NOT_PAGE or text.startswith("Eine Plugin-Seite")):
                    continue
                if surface == "dienst" and (code in _NOT_SERVICE or text.startswith(_ONLY_PERSON)
                                            or f == "../integrations.py" and line >= cut):
                    continue
                texts = found.setdefault((status, code), [])
                if text and text not in texts:
                    texts.append(text)
        out[surface] = [{"status": s, "code": c, "texts": t} for (s, c), t in sorted(found.items())]
    return out


def _mb(n: int) -> str:
    return f"{n / 1_000_000:g} MB".replace(".", ",") if n % (1 << 20) else f"{n >> 20} MiB"


def _kb(n: int) -> str:
    return f"{n >> 10} KiB" if n % 1024 == 0 else f"{n // 1000} KB"


def _n(n: int) -> str:
    return f"{n:,}".replace(",", ".")


def _span(seconds: float) -> str:
    for size, one, many in ((86400, "Tag", "Tage"), (3600, "Stunde", "Stunden"), (60, "Minute", "Minuten")):
        if seconds >= size and seconds % size == 0:
            return f"{int(seconds // size)} {one if seconds == size else many}"
    return f"{seconds:g} Sekunden"


def limits() -> dict[str, list[list[str]]]:
    i, r, s, w, p, n = integrations, records, record_schema, webhooks, package, notices
    # die Vorgabe, nicht was auf dieser Instanz eingestellt ist
    rate = re.search(r'"CF_INTEGRATION_RATE_LIMIT", "(\d+)"', (_HERE / "../config.py").read_text(encoding="utf-8"))[1]
    return {
        "Paket und Manifest": [
            ["Manifest", _kb(manifest.MAX_BYTES)], ["ZIP", _mb(p.MAX_ZIP)], ["ZIP entpackt", _mb(p.MAX_UNPACKED)],
            ["Dateien im ZIP", _n(p.MAX_FILES)], ["Einträge im ZIP mit Ordnern", _n(p.MAX_ENTRIES)],
            ["Länge eines Pfads im ZIP", f"{p.MAX_PATH} Zeichen"],
            ["Wert einer Einstellung", f"{_n(admin.MAX_TEXT)} Zeichen"]],
        "Schema einer Sammlung": [
            ["Schema als JSON", _kb(s.MAX_SCHEMA_BYTES)], ["Ebenen aus Objekten und Listen", str(s.MAX_DEPTH)],
            ["Felder über alle Ebenen", str(s.MAX_PROPERTIES)], ["Werte in `enum`", str(s.MAX_ENUM)],
            ["Länge eines Textes, auch ohne `maxLength`", f"{_n(s.MAX_TEXT)} Zeichen"],
            ["Einträge einer Liste, auch ohne `maxItems`", str(s.MAX_ITEMS)],
            ["Betrag einer Zahl", "2^53 − 1"], ["Gemeldete Fehler je Datensatz", str(s.MAX_ISSUES)]],
        "Datensätze mit `sync: false`": [
            ["Ein Datensatz", _kb(s.ONLINE_BYTES)], ["Datensätze je Plugin", _n(r.MAX_ROWS)],
            ["Daten je Plugin", _mb(r.MAX_BYTES)],
            ["Datensätze je Person", str(r.MAX_PER_PERSON)],
            ["Daten je Person", _mb(r.MAX_BYTES // r.PERSON_SHARE)],
            ["Alle Seiten ohne Zustimmung zusammen",
             f"{_n(r.MAX_ROWS // r.PAGES_SHARE)} Datensätze, {_mb(r.MAX_BYTES // r.PAGES_SHARE)}"]],
        "Dateien an Datensätzen": [
            ["Eine Datei", "20 MB, Bilder 10 MB; das Manifest kann weniger verlangen (`max_mb`)"],
            ["Dateien je Datensatz", str(r.MAX_FILES)], ["Dateien je Plugin", f"{files.MAX_BYTES // 1_000_000_000} GB"],
            ["Dateien je Person in einem Plugin", _mb(files.MAX_BYTES // files.PERSON_SHARE)],
            ["Hochgeladen, aber noch an keinem Datensatz", _span(files.KEEP.total_seconds())]],
        "Datensätze mit `sync: true` und Karten (`/ext`), gemeinsam": [
            ["Ein Datensatz", _kb(s.SYNC_BYTES)], ["Datensätze je Plugin", _n(i.NS_MAX_ROWS)],
            ["Daten je Plugin", _mb(i.NS_MAX_BYTES)], ["Datensätze an derselben Stelle", str(i.MAX_PER_OWNER)],
            ["Datensätze je Person", str(r.MAX_PER_PERSON)],
            ["Daten je Person", _kb(i.NS_MAX_BYTES // r.PERSON_SHARE)],
            ["Alle Seiten ohne Zustimmung zusammen",
             f"{_n(i.NS_MAX_ROWS // r.PAGES_SHARE)} Datensätze, {_mb(i.NS_MAX_BYTES // r.PAGES_SHARE)}"],
            ["Gelöschtes zählt noch mit", _span(i.PURGE_AFTER.total_seconds())]],
        "Zugänge": [
            ["Plugin-Token (`identity.token`)", _span(tokens.TTL_S)],
            ["Zugang ohne Person (`access.token`)", f"{_span(anonymous.GRID_S)} bis {_span(2 * anonymous.GRID_S)}"],
            ["Token des Dienstes (`cfi_…`)", _span(admin.TOKEN_DAYS * 86400)],
            ["Altes Token nach einem Wechsel", _span(admin.TOKEN_GRACE.total_seconds())],
            ["Erinnerung vor dem Ablauf", _span(admin.TOKEN_WARN.total_seconds())]],
        "Dienst": [
            ["Anfragen je Token", f"{rate} je Minute (Vorgabe)"],
            ["Benachrichtigungen",
             f"{i.NOTIFY_PER_HOUR} je Stunde, davon an den Verein {i.NOTIFY_CLUB_PER_DAY} am Tag"],
            ["Benachrichtigungen an einzelne Personen", f"{n.PERSONS_PER_HOUR} Personen je Stunde, {n.MAX_PERSONS} je "
             "Anfrage"],
            ["Benachrichtigungen an eine Rolle", f"{n.ROLE_PER_HOUR} je Stunde und Rolle"],
            ["Nachrichten in Kanälen", f"{chat.CHANNEL_PER_HOUR} je Kanal und Stunde, {chat.PLUGIN_PER_DAY} am Tag"],
            ["Zeitraum bei `GET /events`", "400 Tage"], ["Termine je Seite in der Brücke", str(bridge.EVENTS_LIMIT)],
            ["Zeitraum bei `stats.series`", f"{stats.MAX_MONTHS} Monate"],
            ["Antworten je Seite bei `stats.commitments`", _n(stats.PAGE)],
            ["Knopfdrücke je Person und Karte", f"{i.ACTION_PER_MINUTE} je Minute"]],
        "Benachrichtigungen von einer Seite": [
            ["Je Person, die die Seite benutzt", f"{n.PAGE_PER_HOUR} je Stunde, {n.PAGE_PER_DAY} am Tag"],
            ["Was eine Person von einem Plugin bekommt, Seite und Dienst je für sich",
             f"{notify_recipients.PLUGIN_PER_PERSON} am Tag, weitere entfallen still"],
            ["Davon ausgelöst von derselben anderen Person",
             f"{notify_recipients.PLUGIN_PER_SENDER} am Tag, weitere entfallen still"]],
        "Webhooks": [
            ["Zeit für eine Zustellung, alles zusammen", _span(w.TOTAL)],
            ["Versuche", str(w.MAX_ATTEMPTS)],
            ["Abstände der Versuche", ", ".join(_span(b.total_seconds()) for b in w.BACKOFF)],
            ["Versuche bei " + " und ".join(f"`{d}`" for d in w.DELETIONS),
             f"{len(w.LONG_BACKOFF) + 1}, die späteren täglich"],
            ["Fehlversuche in Folge bis zum Abschalten", str(w.DISABLE_AFTER)],
            ["Gelesene Antwort", _kb(w.MAX_RESPONSE)]],
    }


def _endpoints() -> list[dict]:
    out = []
    for path, methods in integrations.api.openapi()["paths"].items():
        for method, op in methods.items():
            out.append({"method": method.upper(), "path": path.replace("{type_}", "{type}").replace("{id_}", "{id}"),
                        "summary": op["summary"],
                        "query": [{"name": q["name"], "required": q.get("required", False)}
                                  for q in op.get("parameters", []) if q["in"] == "query"]})
    # Die Reihenfolge der Routen hängt davon ab, welches Modul zuerst geladen wird
    return sorted(out, key=lambda e: e["path"])


def _ui() -> dict:
    return {t: {"owners": list(integrations.UI_PLACEMENT[t]), "schema": m.model_json_schema()}
            for t, m in integrations.UI_SCHEMAS.items()}


def facts() -> dict:
    sent = {**webhooks.CATALOG, **webhooks.PLUGIN_CATALOG}
    return {
        "$comment": "Erzeugt aus server/clubforge/plugins/reference.py, nicht von Hand ändern",
        "unwired_scopes": [k for k in scopes.SCOPES if k in UNWIRED_SCOPES],
        "slots": {k: sorted(v) if v is not None else None for k, v in manifest.SLOTS.items()},
        "reserved_ids": sorted(manifest.RESERVED_IDS), "reserved_roles": sorted(manifest.RESERVED_ROLES),
        "mime": package.MIME,
        "webhooks": [
            {"type": k, "scope": v, "label": fmt(scopes.EVENTS[k].de, GROUP), "sent": k in sent,
             "always": k in scopes.ALWAYS_SENT, "data": list(WEBHOOK_DATA[k]) if k in sent else None}
            for k, v in scopes.WEBHOOKS.items()],
        "keywords": {k: sorted(v) for k, v in record_schema._KEYWORDS.items()},
        "formats": list(record_schema.FORMATS),
        "limits": limits(), "errors": errors(), "endpoints": _endpoints(), "ui": _ui(),
    }
