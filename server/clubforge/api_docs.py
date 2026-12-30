"""Erzeugte Teile von `docs/api/` und `docs/mcp/` (Aufruf: `scripts/api-docs.sh`).

Was im Code schon steht (Funktionen, Eingaben, Antworten, Rechte, Katalog, Grenzen), schreibt niemand ab: Zwischen
`<!-- erzeugt: <Block> <Name> -->` und `<!-- Ende erzeugt -->` setzt dieses Modul den aktuellen Stand ein, der Rest der
Seite bleibt. Die Beispiele sind Aufnahmen echter Aufrufe (`docs/api/aufnahmen/*.json`); `tests/test_api_docs.py` nimmt
sie auf und prüft, dass Seiten, Aufnahmen und Code zusammenpassen. `--check` prüft ohne Datenbank nur die Seiten."""

import json
import re
import sys
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import Any

from fastapi.routing import APIRoute
from pydantic import BaseModel

from . import integrations, webhooks
from . import service_events as se
from .config import settings
from .personal import RIGHT_LABEL, RIGHTS, changes, keys, oauth, principal
from .personal.operations import MAX_DAYS, MAX_MEMBERS, MAX_ROWS, OPERATIONS, Operation

PAGES = ("api", "mcp")
BLOCK = re.compile(r"(<!-- erzeugt: (\S+)(?: ([^>]+?))? -->\n).*?(<!-- Ende erzeugt -->)", re.S)
PERSONAL, INTEGRATION = "/api/v1/personal", "/api/v1/integration"

# Wo das Schema schweigt. Schlüssel ist der Feldname, bei Bedarf mit Modell davor; ohne Eintrag bricht das Erzeugen ab
NOTES = {
    "start_at": "Beginn", "end_at": "Ende", "all_day": "Ganztägig", "cancelled": "Abgesagt",
    "audience": "`club`: an den ganzen Verein, `groups`: nur an die genannten Gruppen",
    "going": "Zahl der Zusagen", "maybe": "Zahl der Antworten „vielleicht“", "waitlist": "Personen auf der Warteliste",
    "guests": "Mitgebrachte Gäste", "capacity": "Höchstzahl der Personen, `null` ohne Grenze",
    "title": "Titel", "location": "Ort", "meeting_url": "Link zum Videotreffen",
    "cancel_reason": "Grund der Absage", "description": "Beschreibung",
    "Group.id": "Gruppe, für `group_id` und `group_ids`", "GroupInfo.id": "Gruppe, für `group_id` und `group_ids`",
    "Events.start": "Erster Tag, der enthalten ist", "Events.end": "Letzter Tag, der enthalten ist",
    "events": "Termine, nach Beginn geordnet", "IdIn.id": "Einzeltermin, bei `get_news` die Neuigkeit",
    "groups": "Gruppen, nach Namen geordnet", "members": "Zahl der Mitglieder", "Members.members": "Treffer",
    "limit": "Höchstens so viele", "news": "Neuigkeiten, neueste zuerst", "more": "Es gibt weitere",
    "News.id": "Neuigkeit, für `get_news`", "NewsDetail.id": "Neuigkeit",
    "published_at": "Veröffentlicht am", "important": "Als „Wichtig“ verschickt",
    "excerpt": "Anfang des Textes ohne Formatierung", "body": "Ganzer Text mit einfacher Formatierung",
    "participants": "Erst Zusagen, dann „vielleicht“, dann Warteliste", "Participant.answer": "Antwort der Person",
    "RespondIn.answer": "Zusage, vielleicht oder Absage", "waitlist_pos": "Platz auf der Warteliste, sonst `null`",
    "duration_min": "Dauer in Minuten", "preview": "Was passieren würde; nur solange `done` `false` ist",
    "confirm_until": "So lange gilt der Code", "text": "Beschreibung oder Text",
    # Integrations-API
    "AccountOut.id": "Dienstkonto", "AccountOut.name": "Name, wie ihn die Verwaltung zeigt", "scopes": "Rechte",
    "AccountOut.rudel_id": "Gruppe, auf die das Konto beschränkt ist, sonst `null`",
    "OccurrenceOut.id": "Einzeltermin", "event_id": "Termin oder Serie, zu der er gehört",
    "cancelled_at": "Abgesagt am, sonst `null`", "rudel_ids": "Nicht private Gruppen, an die er geht",
    "updated_at": "Zuletzt geändert", "MemberOut.id": "Mitglieds-ID", "display_name": "Anzeigename",
    "first_name": "Vorname", "last_name": "Nachname", "joined_year": "Eintrittsjahr",
    "fields": "Profilfelder mit Freigabe „alle Mitglieder“",
    "owner_type": "Woran der Eintrag hängt", "owner_id": "ID dazu; bei `club` weglassen",
    "RecordOut.owner_id": "ID dazu, bei `club` `null`",
    "data": "Inhalt, höchstens 16 KB; bei `ui.*` nach festem Schema", "RecordOut.data": "Inhalt",
    "RecordOut.id": "Eintrag; folgt aus Namespace, Typ und Schlüssel", "namespace": "Namespace", "type": "Typ",
    "key": "Schlüssel", "from": "Beginn des Zeitraums, mit Zeitzone; sonst jetzt",
    "to": "Ende des Zeitraums, ausschließlich; sonst 30 Tage nach `from`",
    "GET /ext/{namespace}.type": "Nur dieser Typ", "cursor": "`next_cursor` der vorigen Antwort, für die nächste Seite",
    "records": "Einträge, nach Typ und Schlüssel geordnet",
    "next_cursor": "Es fehlen Einträge: damit als `cursor` weiterblättern; sonst `null`",
    "NotifyIn.title": "Überschrift", "NotifyIn.body": "Text", "NotifyIn.url": "Pfad in der App, der sich öffnet",
    "NotifyIn.audience": "Ganzer Verein oder Gruppen; genau eins von `audience` und `to`",
    "NotifyIn.to": "Nur für Plugins: [Personen oder eine Rolle]"
                   "(../plugins/referenz/dienst.md#an-personen-oder-eine-rolle)",
    "NotifyTo.persons": "Kennungen, nur mit Zustimmung", "NotifyTo.role": "Rolle des Plugins",
    "ResponsibleOut.id": "Mitglieds-ID", "ResponsibleOut.person": "Kennung beim Plugin, nur mit Zustimmung",
    "OccurrenceOut.cancel_reason": "Grund der Absage",
    "OccurrenceOut.responsibles": "Verantwortliche des Termins und seiner Reihe; `null` ohne das Recht `members:read`",
    "NotifyIn.rudel_ids": "Gruppen, genau bei `audience: rudel`",
    "GroupMembers.member_ids": "Mitglieds-IDs wie in `GET /members`",
    "GET /groups/{rudel_id}/members.rudel_id": "Gruppe",
    "ChangesPage.changes": "Meldungen, die älteste zuerst; leer beim ersten Abruf",
    "ChangesPage.next_cursor": "Beim nächsten Abruf als `cursor` mitgeben, auch wenn nichts dabei war",
    "ChangesPage.more": "`true`: gleich weiterlesen", "ChangeOut.id": "ID des Ereignisses, dieselbe wie im Webhook",
    "ChangeOut.type": "Art, siehe [Katalog](webhooks.md#katalog)", "ChangeOut.data": "IDs und Zustände, je nach Art",
    "ChangeOut.occurred_at": "Wann es geschehen ist",
    "GET /changes.cursor": "`next_cursor` des vorigen Abrufs; ohne beginnt die Liste jetzt",
    "NewsPage.news": "Neuigkeiten, die neueste zuerst", "NewsOut.id": "ID der Neuigkeit",
    "NewsOut.title": "Überschrift", "GroupsOut.groups": "Nach Namen geordnet", "GroupOut.id": "ID der Gruppe",
    "GroupOut.name": "Name",
    "NewsOut.body": "Text mit einfacher Formatierung (Markdown-light)",
    "NewsOut.audience": "`club`: ganzer Verein, `rudel`: Gruppen",
    "NewsOut.rudel_ids": "Nicht private Gruppen, an die sie geht", "NewsOut.important": "Als „Wichtig“ markiert",
    "NewsOut.published_at": "Veröffentlicht", "NewsOut.edited_at": "Zuletzt bearbeitet",
    # Eigene Termine (service_events)
    "local_start": "Beginn in Ortszeit (Europe/Berlin), ohne Zeitzone",
    "rrule": "Wiederholung nach RFC 5545; ohne: ein Termin",
    "until_local": "Letzter Tag der Serie; Pflicht, wenn `rrule` kein `COUNT` hat",
    "visibility": "`club`: ganzer Verein (`events:write:club`), `rudel`: die Gruppen in `rudel_ids`",
    "ServiceEvent.rudel_ids": "Gruppen, genau bei `visibility: rudel`; keine privaten",
    "min_participants": "Mindestzahl, nur als Hinweis am Termin", "ServiceEvent.waitlist": "Warteliste, wenn voll",
    "allow_maybe": "Antwort „vielleicht“ erlaubt",
    "rsvp_deadline_min": "Anmeldeschluss in Minuten vor Beginn; `null`: wie im Verein",
    "rsvp_opens": "Zusagen erst ab: `minutes_before` oder `days_before` mit `time`",
    "minutes_before": "Minuten vor Beginn", "days_before": "Tage vor dem Termin", "time": "Uhrzeit dazu, Ortszeit",
    "allow_decline_after_deadline": "Absagen auch nach Anmeldeschluss",
    "participants_visibility": "Wer die Teilnehmerliste sieht: `all` oder `responsible`",
    "color": "Farbe `#rrggbb`", "allow_guests": "Gäste erlaubt", "max_guests": "Gäste je Person",
    "ServiceDate.capacity": "Höchstzahl nur für diesen Termin, `null`: wie in der Serie",
    "ServiceDate.local_start": "Neuer Beginn in Ortszeit, ohne Zeitzone",
    "ServiceDate.responsible_ids": "Verantwortlich nur für diesen Termin", "ServiceDate.cancelled": "Fällt aus",
    "reason": "Grund der Absage, genau bei `cancelled: true`", "occurrence_id": "Einzeltermin",
    "DateResult.result": "Was geschah", "EventResult.result": "Was geschah",
    "skipped_fields": "Von Hand geändert, deshalb nicht übernommen",
    "unknown_people": "Aus `responsible_ids`, aber nicht eingetragen",
    "OwnEvents.events": "Eigene Termine und Serien", "OwnDate.date": "Ursprünglicher Tag in der Serie",
    "OwnDate.hand": "Von Hand geänderte Felder",
    "state": "`active`, `withdrawn` (zurückgezogen) oder `removed_by_club`",
    # Anzeige-Bausteine
    "v": "Version des Schemas", "metrics": "Kennzahlen, groß dargestellt", "items": "Kurze Liste",
    "link": "Link unter dem Baustein", "button": "Knopf, siehe unten", "order": "Reihenfolge, kleinere zuerst",
    "label": "Beschriftung", "value": "Wert", "url": "Adresse, nur `https`",
    "action": "Kennung, die der Webhook `ExtensionAction` nennt",
    "UiBlock.text": "Einfache Formatierung (Markdown-light)",
}
# Eigene Abschnitte statt Wiederholung in jeder Tabelle
OBJECTS = {"Event": "Event", "News": "News", "Group": "Group", "Change": "Change", "Preview": "Preview"}


class Stale(Exception):
    pass


def esc(s: str) -> str:
    return s.replace("|", "\\|").replace("\n", " ")


def table(head: list[str], rows: list[list[str]]) -> str:
    return "\n".join(["| " + " | ".join(head) + " |", "|" + "---|" * len(head),
                      *("| " + " | ".join(esc(c) for c in r) + " |" for r in rows)])


# ---------------------------------------------------------------- Schema lesen

FORMATS = {"uuid": "UUID", "date-time": "Zeitpunkt", "date": "Datum"}
TYPES = {"string": "Text", "integer": "Zahl", "number": "Zahl", "boolean": "`true`/`false`", "object": "Objekt"}


class Schema:
    def __init__(self, root: dict, defs: dict | None = None):
        self.root, self.defs = root, defs if defs is not None else root.get("$defs", {})

    def resolve(self, p: dict) -> tuple[str | None, dict]:
        """Name des Modells und Schema; `null` als Alternative fällt weg"""
        if "anyOf" in p:
            rest = [x for x in p["anyOf"] if x.get("type") != "null"]
            return self.resolve(rest[0]) if len(rest) == 1 else (None, p)
        if "$ref" in p:
            name = p["$ref"].rsplit("/", 1)[1]
            return name, self.defs[name]
        return None, p

    def kind(self, p: dict) -> str:
        name, s = self.resolve(p)
        out = self._kind(name, s)
        return out + " oder `null`" if any(x.get("type") == "null" for x in p.get("anyOf", [])) else out

    def _kind(self, name: str | None, s: dict) -> str:
        if name in OBJECTS:
            return f"[`{name}`](#{name.lower()})"
        if "const" in s:
            return f"`{json.dumps(s['const'])}`"
        if "enum" in s:
            return ", ".join(f"`{x}`" for x in s["enum"])
        if s.get("type") == "array":
            return f"Liste: {self.kind(s['items'])}"
        return FORMATS.get(s.get("format", ""), TYPES.get(s.get("type", ""), "beliebig"))

    def note(self, model: str, field: str, p: dict) -> str:
        n = p.get("description") or NOTES.get(f"{model}.{field}") or NOTES.get(field)
        if n is None:
            raise Stale(f"api_docs.NOTES: Beschreibung für {model}.{field} fehlt")
        return n

    def fields(self, model: str, s: dict, prefix: str = "", *, inputs: bool = False) -> list[list[str]]:
        out = []
        required = s.get("required", [])
        for field, p in s.get("properties", {}).items():
            name, inner = self.resolve(p)
            listed = inner.get("type") == "array"
            if listed:
                name, inner = self.resolve(inner["items"])
            path = f"{prefix}{field}"
            row = [f"`{path}`", self.kind(p)]
            if inputs:
                row.append("ja" if field in required else "")
            note = self.note(model, field, p)
            out.append([*row, ". ".join(x for x in (note, *(self.limits(p) if inputs else ())) if x)])
            if name and name not in OBJECTS and "properties" in inner:
                out += self.fields(name, inner, f"{path}{'[]' if listed else ''}.", inputs=inputs)
        return out

    def limits(self, p: dict) -> list[str]:
        _, s = self.resolve(p)
        items = self.resolve(s["items"])[1] if s.get("type") == "array" else {}
        low, high = s.get("minimum"), s.get("maximum")
        out = []
        if low is not None and high is not None:
            out.append(f"{low:g} bis {high:g}" if max(low, high) < 1e6 else f"{low:.0f} bis {high:.0f}")
        if (n := s.get("maxLength")) is not None:
            few = s.get("minLength", 0)
            out.append(f"{few} bis {n} Zeichen" if few > 1 else f"Höchstens {n} Zeichen")
        if (n := s.get("maxItems")) is not None:
            out.append(f"Höchstens {n} Einträge")
        if pattern := s.get("pattern") or items.get("pattern"):
            out.append(f"Muster `{pattern}`")
        if p.get("default") not in (None, "", [], False):
            d = p["default"]
            out.append(f"Standard `{d if isinstance(d, str) else json.dumps(d)}`")
        return out


def outputs(model: type[BaseModel]) -> str:
    """Tabelle der Antwort; ein erweitertes Objekt nennt nur, was dazukommt"""
    name = model.__name__
    base = next((b for b in model.__mro__[1:] if b.__name__ in OBJECTS and b.__name__ != name), None)
    if name in OBJECTS:
        return f"Ein [`{name}`](#{name.lower()})."
    s = Schema(model.model_json_schema(mode="serialization"))
    rows = s.fields(name, s.root)
    if base is not None and issubclass(base, BaseModel):
        b = Schema(base.model_json_schema(mode="serialization"))
        old = {r[0] for r in b.fields(base.__name__, b.root)}
        extra = [r for r in rows if r[0] not in old]
        return f"Wie [`{base.__name__}`](#{base.__name__.lower()}), dazu:\n\n" + \
            table(["Feld", "Typ", "Bedeutung"], extra)
    return table(["Feld", "Typ", "Bedeutung"], rows)


def inputs(model: type[BaseModel]) -> str:
    s = Schema(model.model_json_schema())
    rows = s.fields(model.__name__, s.root, inputs=True)
    return table(["Eingabe", "Typ", "Pflicht", "Bedeutung"], rows) if rows else "Keine Eingaben."


# ---------------------------------------------------------------- Aufnahmen


class Recordings:
    def __init__(self, root: Path):
        self.root = root

    @cache  # noqa: B019 - lebt nur für einen Aufruf
    def file(self, name: str) -> dict[str, dict]:
        path = self.root / "api" / "aufnahmen" / f"{name}.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}

    def show(self, file: str, name: str) -> str:
        """Aufnahme als Anfrage und Antwort"""
        r = self.file(file).get(name)
        if r is None:
            raise Stale(f"Aufnahme {name} fehlt in {file}.json")
        lines = [f"{r['method']} {r['path']}", *(f"{k}: {v}" for k, v in r.get("headers", {}).items())]
        if (body := r.get("body")) is not None:
            lines += ["", body if isinstance(body, str) else json.dumps(body, ensure_ascii=False, indent=2)]
        out = ["```http", *lines, "```", ""]
        answer = [f"`{r['status']}`" + "".join(f", `{k}: {v}`" for k, v in r.get("answer_headers", {}).items())]
        if r.get("response") is not None:
            text = r["response"]
            answer += ["", "```json", json.dumps(text, ensure_ascii=False, indent=2), "```"]
        return "\n".join([*out, "Antwort " + answer[0] + (":" if len(answer) > 1 else "."), *answer[1:]])

    def titled(self, file: str, name: str) -> str:
        r = self.file(file).get(name)
        return f"**{r['title'] if r and r.get('title') else 'Beispiel'}**\n\n{self.show(file, name)}"

    def all(self, file: str, start: str) -> list[str]:
        """Aufnahme `start` und ihre Fortsetzungen `start#…`, in der aufgenommenen Reihenfolge"""
        names = [n for n in self.file(file) if n == start or n.startswith(f"{start}#")]
        if not names:
            raise Stale(f"Aufnahme {start} fehlt in {file}.json")
        return [self.titled(file, n) for n in names]


# ---------------------------------------------------------------- Persönliche API und MCP


def _module(m: str | None) -> str:
    from .club_config import MODULE_LABEL

    return f" · Modul **{MODULE_LABEL[m]}**" if m else ""


def functions(_: Recordings, __: str) -> str:
    return table(["Funktion", "Aufruf", "Recht", "Zweck"],
                 [[f"[`{o.name}`](#{o.name})", "`POST`" if o.writes else "`GET`", RIGHT_LABEL[o.right].de, o.text.de]
                  for o in OPERATIONS.values()])


def _op(name: str) -> Operation:
    return OPERATIONS[name]


def function(rec: Recordings, name: str) -> str:
    o = _op(name)
    how = " · in zwei Schritten" if o.preview else ""
    return "\n\n".join([
        o.text.de, f"`{'POST' if o.writes else 'GET'} {PERSONAL}/{name}` · Recht **{RIGHT_LABEL[o.right].de}** "
                   f"(`{o.right}`){_module(o.module)}{how}",
        inputs(o.input), "**Antwort**", outputs(o.output), *rec.all("persoenlich", name)])


def objects(_: Recordings, __: str) -> str:
    defs: dict[str, type[BaseModel]] = {}
    from .personal import operations as ops

    for name in OBJECTS:
        defs[name] = getattr(ops, name, None) or getattr(changes, name)
    out = []
    for name, m in defs.items():
        s = Schema(m.model_json_schema(mode="serialization"))
        out += [f"### {name}", table(["Feld", "Typ", "Bedeutung"], s.fields(name, s.root))]
    return "\n\n".join(out)


def rights(_: Recordings, __: str) -> str:
    return table(["Recht", "Name in der App", "Funktionen"],
                 [[f"`{r}`", RIGHT_LABEL[r].de, ", ".join(f"`{o.name}`" for o in OPERATIONS.values() if o.right == r)]
                  for r in RIGHTS])


def _yes(v: bool) -> str:
    return "ja" if v else "nein"


def tools(_: Recordings, __: str) -> str:
    return table(["Werkzeug", "Recht", "Ändert etwas", "Vorschau zuerst"],
                 [[f"[`{o.name}`](#{o.name})", RIGHT_LABEL[o.right].de, _yes(o.writes), _yes(o.preview is not None)]
                  for o in OPERATIONS.values()])


def tool(_: Recordings, name: str) -> str:
    o = _op(name)
    hints = [f"`readOnlyHint: {str(not o.writes).lower()}`", f"`destructiveHint: {str(o.destructive).lower()}`",
             f"`idempotentHint: {str(o.idempotent).lower()}`"]
    return "\n\n".join([o.text.de, f"Recht **{RIGHT_LABEL[o.right].de}** (`{o.right}`){_module(o.module)} · "
                                   + ", ".join(hints), inputs(o.input),
                        f"Ergebnis: [Felder und Beispiel](../api/persoenlich.md#{name})."])


# ---------------------------------------------------------------- Integrations-API


def endpoints() -> dict[str, APIRoute]:
    out = {}
    for r in integrations.api.routes:
        if isinstance(r, APIRoute):
            for m in r.methods:
                out[f"{m} {r.path.replace('{type_}', '{type}').replace('{id_}', '{id}')}"] = r
    return out


def only_plugins(name: str) -> bool:
    path = name.split(" ")[1]
    return path.startswith(("/plugin", "/commitments", "/attendance"))


def _summary(r: APIRoute) -> tuple[str, str]:
    m = re.fullmatch(r"(.+?) \(((?:[a-z]+:)+[a-z<>]+)\)", r.summary or "")
    return (m[1], f"`{m[2]}`") if m else (r.summary or "", "–")


def anchor(name: str) -> str:
    return re.sub(r"[^\w\- ]", "", name.lower()).replace(" ", "-")


def endpoint_table(_: Recordings, __: str) -> str:
    rows = [[f"[`{n}`](#{anchor(n)})", _summary(r)[1], _summary(r)[0]] for n, r in endpoints().items()
            if not only_plugins(n)]
    return table(["Methode und Pfad", "Recht", "Zweck"], rows)


def endpoint(rec: Recordings, name: str) -> str:
    r = endpoints()[name]
    what, scope = _summary(r)
    parts = [f"{what}. Recht: {scope}." if scope != "–" else f"{what}. Braucht kein Recht."]
    api = integrations.api.openapi()
    op = api["paths"][r.path][name.split(" ")[0].lower()]
    s = Schema({}, api["components"]["schemas"])
    query = [p for p in op.get("parameters", []) if p["in"] == "query"]
    if query:
        rows = []
        for p in query:
            note = NOTES.get(f"{name}.{p['name']}") or p.get("description") or NOTES[p["name"]]
            rows.append([f"`{p['name']}`", s.kind(p["schema"]), ". ".join([note, *s.limits(p["schema"])])])
        parts.append(table(["Eingabe in der Adresse", "Typ", "Bedeutung"], rows))
    if "requestBody" in op:
        model, body = s.resolve(op["requestBody"]["content"]["application/json"]["schema"])
        parts.append(table(["Eingabe als JSON", "Typ", "Pflicht", "Bedeutung"],
                           s.fields(model or "", body, inputs=True)))
    answer = op["responses"].get("200", {}).get("content", {}).get("application/json", {}).get("schema", {})
    if r.status_code in (None, 200):
        prefix = ""
        if "additionalProperties" in answer and isinstance(answer["additionalProperties"], dict):
            answer, prefix = answer["additionalProperties"], next(iter(rec.file("integration")[name]["response"]))
            answer = answer.get("items", answer)
        model, shape = s.resolve(answer)
        if "properties" in shape:
            parts += ["**Antwort**", table(["Feld", "Typ", "Bedeutung"],
                                           s.fields(model or "", shape, f"{prefix}[]." if prefix else ""))]
    return "\n\n".join([*parts, *rec.all("integration", name)])


# Was ein Recht genau öffnet; die Beschriftung der Verwaltung trägt Platzhalter für den Begriff des Vereins
SCOPES = {
    "events:read": "Termine an den Verein und an nicht private Gruppen lesen; Webhooks zu Terminen und Zusagen",
    "members:read": "Mitglieder lesen, nur Felder mit Freigabe „alle Mitglieder“, ohne App-gesperrte Personen; "
                    "Webhooks zu Gruppen-Mitgliedschaften und dazu, wer in der Mitgliederliste erscheint "
                    "oder verschwindet",
    "groups:read": "Namen und IDs der nicht privaten Gruppen; mit `members:read` auch, wer dazugehört",
    "news:read": "Webhook, dass eine Neuigkeit veröffentlicht wurde, ohne ihren Text",
    "news:read:text": "Veröffentlichte Neuigkeiten an den Verein und an nicht private Gruppen mit Text lesen",
    "notify:send": "Benachrichtigungen an den Verein oder an Gruppen senden",
    "events:write": "Eigene Termine in nicht privaten Gruppen anlegen und pflegen; Verantwortliche nur zusammen mit "
                    "`members:read`",
    "events:write:club": "Eigene Termine auch an den ganzen Verein richten; braucht `events:write`",
    "members:sync": "Die ganze Mitgliederliste liefern; wirkt erst, wenn das Konto als Mitgliederquelle ausgewählt ist",
}


def scopes(_: Recordings, __: str) -> str:
    if set(SCOPES) != set(integrations.FIXED_SCOPES):
        raise Stale("api_docs.SCOPES passt nicht zu integrations.FIXED_SCOPES")
    return table(["Recht", "Erlaubt"], [
        *([f"`{s}`", SCOPES[s]] for s in integrations.FIXED_SCOPES),
        ["`ext:write:<namespace>`", "Erweiterungsdaten im eigenen Namespace schreiben, lesen und löschen"]])


def ui_block(_: Recordings, name: str) -> str:
    m = integrations.UI_SCHEMAS[name]
    s = Schema(m.model_json_schema())
    return table(["Feld", "Typ", "Pflicht", "Bedeutung"], s.fields(m.__name__, s.root, inputs=True))


def ui_owners(_: Recordings, __: str) -> str:
    where = {"ui.card": "Karte unter Verein › Apps, mit Knopf oder an einer Person auch auf „Heute“",
             "ui.section": "Abschnitt im Termin (an der Serie: in jedem Einzeltermin)",
             "ui.menu": "Eintrag unter Apps, öffnet einen Link im Browser"}
    return table(["Typ", "Besitzer", "Wo"], [[f"`{t}`", ", ".join(f"`{o}`" for o in owners), where[t]]
                                             for t, owners in integrations.UI_PLACEMENT.items()])


# ---------------------------------------------------------------- Webhooks


def _event_label(e: webhooks.Entry) -> str:
    from .terms import fmt

    return fmt(e.label, settings.club.group)


def events(rec: Recordings, _: str) -> str:
    rows = []
    for t, e in webhooks.ACCOUNT_CATALOG.items():
        data = rec.file("webhooks").get(t, {}).get("body", {}).get("data")
        if data is None:
            raise Stale(f"Aufnahme {t} fehlt in webhooks.json")
        rows.append([f"`{t}`", f"`{e.scope}`" if e.scope else "– (nur das besitzende Konto)", _event_label(e),
                     ", ".join(f"`{k}`" for k in data)])
    return table(["Ereignis", "Recht", "Wann", "Felder in `data`"], rows)


def payloads(rec: Recordings, _: str) -> str:
    out = []
    for name, r in rec.file("webhooks").items():
        if name.split("#")[0] not in webhooks.ACCOUNT_CATALOG:
            raise Stale(f"Aufnahme {name} steht nicht im Katalog")
        out += [f"**{r['title']}**", "```json\n" + json.dumps(r["body"], ensure_ascii=False, indent=2) + "\n```"]
    return "\n\n".join(out)


def delivery(rec: Recordings, _: str) -> str:
    r = rec.file("webhooks")["CommitmentChanged"]
    return "\n".join(["```http", f"POST {r['path']}", *(f"{k}: {v}" for k, v in r["headers"].items()), "",
                      json.dumps(r["body"], ensure_ascii=False, separators=(",", ":")), "```"])


# ---------------------------------------------------------------- Grenzen


def _span(seconds: float) -> str:
    for size, one, many in ((86400, "Tag", "Tage"), (3600, "Stunde", "Stunden"), (60, "Minute", "Minuten")):
        if seconds >= size and seconds % size == 0:
            n = int(seconds // size)
            return f"{n} {one if n == 1 else many}"
    return f"{seconds:g} Sekunden"


def limits(_: Recordings, which: str) -> str:
    i, w = integrations, webhooks
    rows = {
        "persoenlich": [
            ["Anfragen je Key oder Verbindung", f"{principal.PER_MINUTE} je Minute", "`429 rate_limited`"],
            ["Änderungen je Person, über alle Zugänge", f"{changes.PER_HOUR} je Stunde", "`429 change_limit`"],
            ["Vorschauen je Person, über alle Zugänge", f"{changes.PREVIEWS_PER_HOUR} je Stunde",
             "`429 preview_limit`"],
            ["Bestätigungscode gilt", _span(changes.CODE_TTL.total_seconds()), "`409 confirmation_invalid`"],
            ["Keys je Person", f"{keys.MAX_KEYS}", "`409 too_many_keys`"],
            ["Verbundene Assistenten je Person", f"{oauth.MAX_CONNECTIONS}", "Hinweis auf der Anmeldeseite"],
            ["Termine je Antwort", f"{MAX_ROWS}, Zeitraum höchstens {MAX_DAYS} Tage", "`more: true`"],
            ["Treffer bei `search_members`", f"{MAX_MEMBERS}", "`more: true`"]],
        "integration": [
            ["Anfragen je Token", f"{settings.integration_rate_limit} je Minute (`CF_INTEGRATION_RATE_LIMIT`)",
             "`429 rate_limited`"],
            ["Zeitraum bei `/events`", "400 Tage", "`422 invalid_query`"],
            ["Größe von `data`", "16 KB", "`422 invalid_record`"],
            ["Einträge je Namespace und Besitzer", f"{i.MAX_PER_OWNER}", "`422 too_many_records`"],
            ["Einträge je Namespace", f"{i.NS_MAX_ROWS}, zusammen {i.NS_MAX_BYTES // 1_000_000} MB",
             "`422 namespace_full`"],
            ["Benachrichtigungen je Konto", f"{i.NOTIFY_PER_HOUR} je Stunde, davon an den ganzen Verein "
             f"{i.NOTIFY_CLUB_PER_DAY} am Tag", "`429 notify_limit`"],
            ["Änderungen an eigenen Terminen", f"{se.WRITES_PER_MINUTE} je Minute und Konto", "`429 event_limit`"],
            ["Neue Termine", f"{se.NEW_PER_DAY} am Tag, höchstens {se.MAX_UPCOMING} künftige", "`429 event_limit`"],
            ["Notbremse für Termine", f"{se.HEAVY_PER_HOUR} je Stunde", "`429 bulk_change`"],
            ["Knopfdrücke je Person und Baustein", f"{i.ACTION_PER_MINUTE} je Minute", "lehnt die App ab"],
            ["Gültigkeit eines Tokens", f"höchstens {i.MAX_TOKEN_DAYS} Tage", "–"]],
        "webhooks": [
            ["Zeit für eine Antwort", f"{_span(w.TOTAL)} insgesamt", "zählt als Fehlversuch"],
            ["Zustellungen gleichzeitig", f"{w.POOL}", "–"],
            ["Versuche", f"{w.MAX_ATTEMPTS}", "danach gescheitert"],
            ["Abstand der Wiederholungen", ", ".join(_span(b.total_seconds()) for b in w.BACKOFF), "–"],
            ["Fehlversuche in Folge", f"{w.DISABLE_AFTER}", "Abo wird abgeschaltet"]],
        "oauth": [
            ["Zugangstoken (`cfo_…`)", _span(oauth.ACCESS_TTL.total_seconds()), "erneuern"],
            ["Erneuerungstoken (`cfr_…`)", f"{_span(oauth.REFRESH_TTL.total_seconds())}, einmal", "neu verbinden"],
            ["Einmal-Code", f"{_span(oauth.CODE_TTL.total_seconds())}, einmal", "neu verbinden"],
            ["Zustimmungsseite", _span(oauth.CONSENT_TTL_S), "beim Assistenten neu starten"],
            ["Beschreibung des Clients", f"{oauth.MAX_DOCUMENT // 1024} KB, {_span(oauth.FETCH_S)} zum Abrufen",
             "Fehlerseite"]],
    }[which]
    return table(["Was", "Grenze", "Darüber"], rows)


# ---------------------------------------------------------------- Einsetzen

Block = Callable[[Recordings, str], str]
BLOCKS: dict[str, Block] = {
    "funktionen": functions, "funktion": function, "objekte": objects, "rechte-persoenlich": rights,
    "werkzeuge": tools, "werkzeug": tool, "endpunkte": endpoint_table, "endpunkt": endpoint,
    "rechte-dienstkonto": scopes, "baustein": ui_block, "baustein-orte": ui_owners, "ereignisse": events,
    "nutzdaten": payloads, "zustellung": delivery, "grenzen": limits,
}


def filled(text: str, rec: Recordings) -> str:
    """Seite mit frischen Blöcken"""
    def one(m: re.Match[str]) -> str:
        head, block, arg, end = m[1], m[2], m[3] or "", m[4]
        if block == "aufnahme":
            file, name = arg.split(" ", 1)
            body = rec.show(file, name)
        elif block == "quelltext":
            code = (rec.root / "api" / "beispiele" / arg).read_text(encoding="utf-8").rstrip()
            body = f"```{'python' if arg.endswith('.py') else 'js'}\n{code}\n```"
        else:
            body = BLOCKS[block](rec, arg)
        return f"{head}\n{body}\n\n{end}"

    return BLOCK.sub(one, text)


def pages(root: Path) -> list[Path]:
    return sorted(p for d in PAGES for p in (root / d).rglob("*.md"))


def used(root: Path) -> dict[str, set[str]]:
    """Welche Blöcke stehen auf welchen Seiten? Für den Test, dass keine Funktion fehlt"""
    out: dict[str, set[str]] = {}
    for p in pages(root):
        for m in BLOCK.finditer(p.read_text(encoding="utf-8")):
            out.setdefault(m[2], set()).add(m[3] or "")
    return out


def stale(root: Path) -> list[str]:
    rec = Recordings(root)
    return [str(p) for p in pages(root) if filled(t := p.read_text(encoding="utf-8"), rec) != t]


def main(args: list[str]) -> Any:
    root = Path(args[-1])
    if "--check" in args:
        old = stale(root)
        return f"Nicht aktuell, bitte scripts/api-docs.sh ausführen: {', '.join(old)}" if old else 0
    rec = Recordings(root)
    for p in pages(root):
        p.write_text(filled(p.read_text(encoding="utf-8"), rec), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
