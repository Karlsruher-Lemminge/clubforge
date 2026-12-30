#!/usr/bin/env python3
"""Setzt in docs/plugins/ ein, was aus dem Code kommt, und baut llms.txt und llms-full.txt. Aufruf über
scripts/plugin-docs.sh, weil die Daten dafür vorher entstehen; mit --check nur prüfen.

Zwischen `<!-- erzeugt: <Block> -->` und `<!-- Ende erzeugt -->` steht der Stand aus docs/plugins/schema/ und
docs/plugins/sdk/bridge.v1.json, der Rest der Seite bleibt. Was die Schemas nicht sagen, steht in NOTES; fehlt dort ein
neues Feld, bricht das Erzeugen ab. Geprüft werden außerdem alle Links samt Überschriften.
Nur Standardbibliothek, denn die CI führt es ohne Image aus."""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

DOCS = Path(__file__).resolve().parents[1] / "docs" / "plugins"
MARK = re.compile(r"(<!-- erzeugt: ([^>]+?) -->\n).*?(<!-- Ende erzeugt -->)", re.S)
FENCE = re.compile(r"^(```|~~~).*?^\1[ \t]*$", re.S | re.M)
LINK = re.compile(r"(?<!!)(\[[^\]]*\]\()([^)\s]+)(\))")
NO = "noch nicht verfügbar"

# Manifest: Modell.Feld, sonst das Feld allein. Eine Beschreibung aus dem Schema geht vor, außer sie steht hier
MANIFEST = {
    "Manifest.manifest": "Version des Formats, immer `1`",
    "Manifest.id": "Name des Plugins in Adressen und Namespace seiner Daten; ändert sich nie",
    "Manifest.version": "Version des Plugins, bei jedem geänderten Paket höher",
    "Manifest.min_clubforge": "Älteste clubforge-Version, auf der das Plugin läuft",
    "Manifest.name": "Name in der App und in der Verwaltung",
    "Manifest.description": "Was das Plugin tut, in ein bis zwei Sätzen",
    "Manifest.publisher": "Wer das Plugin herausgibt",
    "Manifest.identity": "`required`: Das Plugin erkennt Personen nach ihrer Zustimmung an einer Kennung. `none`: nie",
    "Manifest.scopes": "Rechte, ohne die das Plugin nicht läuft: [Rechte](rechte.md)",
    "Manifest.optional_scopes": "Rechte, die der Admin auch ablehnen darf; das Plugin muss ohne sie auskommen",
    "Manifest.settings": "Einstellungen für die Verwaltung",
    "Manifest.roles": "Eigene Rollen des Plugins",
    "Manifest.collections": "Name der Sammlung → ihr Aufbau: [Sammlungen](sammlungen.md)",
    "Manifest.blocks": "Formulare, Tabellen und feste Karten ohne eigenes HTML",
    "Manifest.pages": "Seiten des Plugins",
    "Manifest.slots": "Wo Seiten und feste Karten in der App erscheinen: "
    "[Stellen und Blöcke](stellen-und-bloecke.md)",
    "Manifest.notices": "Benachrichtigungen, die eine Seite mit [`notify.send`](bruecke.md#notifysend) auslösen darf",
    "Manifest.documents": "Pläne und Listen, die eine Seite mit [`documents.put`](bruecke.md#documentsput) als PDF ablegt",
    "Manifest.checks": "Bedingungen zu Alter und Geschlecht, die [`members.check`](bruecke.md#memberscheck) beantwortet; "
    "braucht das Recht `members:checks`",
    "Check.id": "Name der Bedingung in der Antwort",
    "Check.label": "Name für den Admin, etwa „Frauenliga“",
    "Manifest.stats": "Pflicht, wenn ein Web-Paket ein Recht `stats:…` nennt",
    "Manifest.connect_hosts": "Fremde Hosts, die das Web-Paket mit `fetch` erreichen darf; der Admin bestätigt jeden",
    "Manifest.service": "Eigener Dienst: [Dienst](dienst.md)",
    "Manifest.webhooks": "Ereignisse, die der Dienst bekommt: [Webhooks](webhooks.md)",
    "Publisher.name": "Verein, Firma oder Person",
    "Publisher.url": "Webseite, nur `https`",
    "Text.de": "Deutsch, Pflicht",
    "Text.en": "Englisch; ohne Angabe zeigt die App den deutschen Text",
    "Setting.key": "Name, unter dem Seite und Dienst den Wert lesen",
    "Setting.type": "Art; `secret` sieht nur der Dienst",
    "Setting.help": "Hinweis unter dem Feld",
    "Setting.required": "Fehlt der Wert, mahnt die Verwaltung „Pflichtangaben fehlen“; das Plugin läuft trotzdem",
    "Setting.label": "Beschriftung",
    "NoticeTemplate.to": "`self`: die Person, die die Seite benutzt; `role:<id>`: alle mit dieser Rolle des Plugins",
    "NoticeTemplate.title": "Überschrift; davor setzt clubforge den Namen des Plugins",
    "NoticeTemplate.body": "Text darunter",
    "NoticeTemplate.page": "Seite des Plugins mit `kind: app`, die sich beim Antippen öffnet",
    "Role.id": "Name der Rolle, im Manifest als `role:<id>`",
    "Role.label": "Beschriftung für den Admin",
    "Collection.owner": "Woran jeder Datensatz hängt",
    "Collection.read": "Wer liest",
    "Collection.write": "Wer anlegt, ändert und löscht",
    "EventLink.kind": "`event`: Die Sammlung enthält Veranstaltungen",
    "EventLink.title": "Feld mit dem Titel des Termins",
    "EventLink.place": "Feld mit dem Ort",
    "SignupLink.kind": "`signup`: Die Sammlung enthält Eintragungen",
    "Files.max_mb": "Größte Datei in MB; Bilder höchstens 10",
    "Files.types": "Was die Sammlung annimmt, erkannt am Inhalt der Datei",
    "Limit.id": "Name der Regel; die Seite bekommt ihn mit `limit_reached`",
    "Limit.within": "`owner`: je Besitzer, etwa je Termin. `collection`: über die ganze Sammlung",
    "Limit.by": "Je gleichem Wert dieser Pflichtfelder wird für sich gezählt",
    "Limit.author": "`true`: zusätzlich je Person, die den Datensatz angelegt hat",
    "Limit.overlap": "Nur zählen, was sich zeitlich überschneidet",
    "Limit.max": "So viele Datensätze sind erlaubt: Zahl, Einstellung oder Feld eines anderen Datensatzes",
    "LimitSetting.setting": "Einstellung vom Typ `number`",
    "LimitSetting.default": "Gilt, solange der Admin nichts eingetragen hat",
    "LimitRecord.collection": "Sammlung, in der die Zahl steht",
    "LimitRecord.id": "Feld aus `by` mit der ID jenes Datensatzes, Format `uuid`",
    "LimitRecord.field": "Pflichtfeld jenes Datensatzes mit einer ganzen Zahl",
    "Overlap.from": "Pflichtfeld mit dem Beginn, `date` oder `date-time`",
    "Overlap.to": "Pflichtfeld mit dem Ende, gleiches Format; bei `date` zählt der Endtag mit",
    "id": "Eindeutiger Name im Manifest",
    "title": "Überschrift",
    "type": "Art des Blocks",
    "text": "Text unter der Überschrift",
    "collection": "Sammlung aus `collections`",
    "FormBlock.fields": "Felder in der Reihenfolge der Anzeige",
    "FormBlock.submit": "Beschriftung des Knopfs",
    "PublicForm.id": "Name des Formulars, steht im Link",
    "PublicForm.collection": "Sammlung aus `collections` mit `owner: \"club\"`",
    "PublicForm.fields": "Felder in der Reihenfolge der Anzeige, ohne `kind: member` und ohne Dateien",
    "PublicForm.submit": "Beschriftung des Knopfs",
    "PublicForm.done": "Text nach dem Absenden",
    "PublicForm.review": "Rollen, die Einsendungen prüfen; jede steht auch unter `write` der Sammlung",
    "PublicForm.keep_days": "Tage, nach denen eine ungeprüfte Einsendung verfällt",
    "Manifest.public_forms": "Formulare für Leute ohne Konto: [Öffentliche Formulare](oeffentlich.md)",
    "TableBlock.columns": "Spalten",
    "field": "Feld der Sammlung auf oberster Ebene",
    "label": "Beschriftung",
    "FormField.kind": "Art der Eingabe, passend zum Typ des Felds",
    "FormField.help": "Hinweis unter dem Feld",
    "Option.value": "Gespeicherter Wert",
    "CardBlock.link": "Ein Link unter der Karte",
    "CardLink.page": "Seite des Plugins, statt `url`",
    "CardLink.url": "Adresse mit `https`, statt `page`",
    "kind": "Art der Seite",
    "AppPage.path": "HTML-Datei im ZIP",
    "BlocksPage.blocks": "Blöcke aus `blocks`, von oben nach unten",
    "ExternalPage.url": "Adresse mit `https`",
    "Slot.slot": "Stelle in der App",
    "Slot.page": "Seite aus `pages`, statt `block`",
    "Slot.block": "Block aus `blocks`, statt `page`",
    "Slot.icon": "Symbol am Menüeintrag, siehe [Symbole](stellen-und-bloecke.md#symbole); andere Namen zeigen das allgemeine",
    "Slot.visible_to": "Nur für diese Rollen zeigen",
    "Stats.visible_to": "Rollen, die Statistik im Web-Paket sehen",
    "Service.mode": "`external`: eigener Server. `proxied`: [Container neben clubforge](../betrieb.md#dienst-neben-clubforge)",
    "Service.url": "Vorschlag für die Adresse; der Admin darf eine andere eintragen",
}

# Brücke: Methode:Pfad, sonst der Pfad, sonst der letzte Teil davon
BRIDGE = {
    "context.get=plugin.id": "`id` aus dem Manifest",
    "context.get=plugin.version": "Laufende Version des Plugins",
    "locale": "Sprache der App",
    "theme.dark": "Dunkle Darstellung",
    "colors": "Farben des Vereins für diese Darstellung, `#rrggbb`",
    "page": "`id` der offenen Seite",
    "slot": "Stelle; fehlt heute immer",
    "viewport": "Größe; fehlt heute immer",
    "subject": "Objekt der Stelle; fehlt heute immer",
    "target": "Wert aus `?target=` in der Adresse der Seite",
    "group": "Gruppe des Plugins, nur mit `private_group`",
    "group.id": "Für `owner: { type: 'rudel', id }`",
    "group.name": "Name der Gruppe",
    "group.admin": "Die Person ist Admin der Gruppe oder des Vereins",
    "records.name": "Wer eingetragen ist; nur in Sammlungen mit `link.kind` = `signup`",
    "records.get=name": "Wer eingetragen ist; nur in Sammlungen mit `link.kind` = `signup`",
    "event": "Termin zur Veranstaltung, sobald ihr Tag feststeht; nur mit `link.kind` = `event`",
    "event.path": "Für `ui.navigate`",
    "event.cancelled": "Der Termin ist abgesagt",
    "settings": "Einstellungen mit `page: true`, Schlüssel → Wert",
    "identity.token=token": "Plugin-Token für deinen Dienst",
    "access.token=token": "Nachweis ohne Person für deinen Dienst",
    "expires_at": "Ablauf",
    "collection": "Name der Sammlung",
    "owner": "Woran der Datensatz hängt",
    "records.list:owner": "Nur Datensätze an diesem Besitzer; `{type: 'member'}` ohne `id` meint die Person selbst",
    "owner.type": "Art des Besitzers, wie im Manifest",
    "owner.id": "ID des Objekts, bei `member` die Kennung; fehlt bei `club`",
    "records.list:mine": "`true`: nur eigene; sonst alle, die die Person lesen darf",
    "cursor": "`next_cursor` der vorigen Antwort",
    "limit": "Höchstzahl; Vorgabe 50",
    "members.check:people": "Kennungen, etwa `author` aus Datensätzen",
    "members.check:year": "Laufendes oder nächstes Jahr; danach richtet sich das Alter",
    "people.person": "Die gefragte Kennung",
    "members.check=people": "Je Kennung ein Eintrag, in der gefragten Reihenfolge",
    "fits": "`id` der erfüllten Bedingungen",
    "fails": "`id` der nicht erfüllten; was in keiner Liste steht, ist unbekannt",
    "members.search:limit": "Höchstzahl; Vorgabe 20",
    "records": "Neueste zuerst",
    "next_cursor": "Für die nächste Seite; `null` am Ende",
    "author": "Kennung der Person, die angelegt hat; `null` beim Dienst und ohne Zustimmung dieser Person",
    "mine": "Von der Person selbst angelegt; `null` ohne ihre Zustimmung",
    "data": "Inhalt nach dem Schema der Sammlung",
    "version": "Zählt bei jeder Änderung hoch",
    "created_at": "Angelegt",
    "updated_at": "Zuletzt geändert",
    "files": "Dateien, die der Datensatz nennt; nur bei Sammlungen mit `files`",
    "files.id": "Steht so im Feld mit `format: file`",
    "files.name": "Name beim Hochladen",
    "kind": "`image`: Bild, mit kleiner Fassung (`preview`). `file`: alles andere",
    "mime": "Typ nach dem Bereinigen; Bilder immer `image/webp`",
    "size": "Bytes nach dem Bereinigen",
    "width": "Breite in Pixeln, nur bei Bildern",
    "height": "Höhe in Pixeln, nur bei Bildern",
    "files.upload:name": "Name der Datei, wie ihn andere sehen",
    "files.upload:data": "Inhalt",
    "files.read:record": "Datensatz, der die Datei nennt",
    "files.read:id": "`id` der Datei",
    "files.read:variant": "`preview`: kleine Fassung, nur bei Bildern. Vorgabe `full`",
    "files.read=data": "Inhalt",
    "files.read=mime": "Typ, für `new Blob([data], { type: mime })`",
    "records.get:id": "Datensatz",
    "records.delete:id": "Datensatz",
    "records.put:id": "Vorhandener Datensatz; ohne `id` entsteht ein neuer",
    "id": "ID",
    "records.put:key": "Nur beim Anlegen: Mit demselben `key` entsteht kein zweiter Datensatz",
    "records.put:version": "Zuletzt gelesene Version; weicht sie ab, kommt `conflict`",
    "records.delete:version": "Zuletzt gelesene Version; weicht sie ab, kommt `conflict`",
    "events.list:from": "Beginn, eingeschlossen",
    "events.list:to": "Ende, ausgeschlossen; höchstens 400 Tage nach `from`",
    "events.list:club": "`true`: auch Termine von Gruppen, in denen die Person nicht ist; braucht `events:read:club`",
    "events.list:responsibles": "`true`: auch die Verantwortlichen; braucht `members:read` und die Zustimmung der Person",
    "responsibles": "Verantwortliche des Termins oder seiner Serie, nur auf Wunsch",
    "stats.series:period": "Länge der Zeiträume",
    "stats.series:from": "Erster Zeitraum: `2026-10`, `2026-Q4` oder `2026`, passend zu `period`",
    "stats.series:to": "Letzter Zeitraum, eingeschlossen; muss vorbei sein",
    "stats.series:rudel_id": "Nur Serien dieser nicht privaten Gruppe",
    "stats.series=members": "Heutige Zahl der Mitglieder im Verein oder in `rudel_id`",
    "stats.series=attendance": "Der Verein hakt Anwesenheit ab (Modul „Anwesenheit“)",
    "stats.series=rows": "Eine Zeile je Serie und Zeitraum",
    "stats.series=totals": "Alle Serien eines Zeitraums zusammen",
    "rows.occurrences": "Termine, die stattfanden",
    "totals.occurrences": "Termine, die stattfanden",
    "rows.cancelled": "Abgesagte Termine",
    "totals.cancelled": "Abgesagte Termine",
    "rows.period": "Zeitraum, in der Form von `from`",
    "totals.period": "Zeitraum, in der Form von `from`",
    "omitted": "Termine, deren Zahlen wegen der Fünf-Personen-Grenze fehlen",
    "people": "Verschiedene Personen mit Zusage, auf Fünfer abgerundet",
    "declined_late": "Zusagen, die in den letzten 24 Stunden vor Beginn zurückgenommen wurden",
    "attended": "Als anwesend abgehakt",
    "occupancy": "Zusagen je Platz in Prozent, nur über Termine mit Platzgrenze, ohne Gäste",
    "decline_rate": "Absagen an allen Zu- und Absagen, in Prozent",
    "attendance_rate": "Anwesende an allen abgehakten, in Prozent",
    "lead_going": "Median der ganzen Tage zwischen Zusage und Beginn",
    "lead_declined": "Median der ganzen Tage zwischen Absage und Beginn",
    "stats.commitments:from": "Beginn der Termine, eingeschlossen",
    "stats.commitments:to": "Beginn der Termine, ausgeschlossen; höchstens 400 Tage nach `from`",
    "stats.commitments=rows": "Älteste Antwort zuerst",
    "rows.person": "Kennung nur für die Statistik, nie die aus dem Token",
    "occurrence_id": "Einzeltermin",
    "status": "Neuer Stand; `removed`: Antwort entfernt, etwa beim Austritt",
    "previous": "Stand davor; `null` bei der ersten Antwort",
    "at": "Zeitpunkt der Antwort",
    "restricted": "Termine im Zeitraum, die fehlen, weil nur Verantwortliche ihre Teilnehmerliste sehen",
    "rows.name": "Vorgesehen; fehlt heute immer",
    "documents.put:kind": "`id` aus `documents` im Manifest",
    "documents.status:kind": "`id` aus `documents` im Manifest",
    "documents.read:kind": "`id` aus `documents` im Manifest",
    "documents.put:key": "Bestimmt die Datei: gleicher Schlüssel, gleiche Datei",
    "documents.status:key": "Schlüssel wie bei `documents.put`",
    "documents.read:key": "Schlüssel wie bei `documents.put`",
    "documents.put:title": "Überschrift und Dateiname",
    "documents.put:content": "Abschnitte mit Text, Aufzählung oder Tabelle: [Plan als PDF](../rezepte/plan-als-pdf.md)",
    "documents.put:year": "Jahr für den Platzhalter `{Jahr}` im Ordner; ohne Angabe das laufende",
    "documents.put:final": "Sofort ablegen, dazu eine unveränderliche Fassung mit Datum",
    "documents.read=data": "PDF",
    "documents.read=mime": "`application/pdf`",
    "state": "`off`: wird nicht abgelegt, `none`: noch nichts übergeben, `waiting`: Ablage steht aus, `stored`: abgelegt, "
    "`failed`: gescheitert, clubforge versucht es weiter",
    "changed_at": "Letzte Änderung",
    "stored_at": "Zuletzt abgelegt",
    "documents.put=url": "Link zur Datei im Speicher des Vereins",
    "documents.status=url": "Link zur Datei im Speicher des Vereins",
    "folder": "Name des Ordners",
    "access": "Wer den Ordner öffnen kann; `null`: unbekannt",
    "anyone": "Alle mit dem Link",
    "domains": "Ganze Organisationen",
    "access.groups": "Gruppen beim Speicherdienst, nicht die der App",
    "access.people": "Zahl der einzeln eingetragenen Personen",
    "notify.send:notice": "`id` einer Vorlage aus `notices`",
    "notify.send:target": "Landet als `?target=` in der Adresse der Seite; nur, wenn die Vorlage `page` hat",
    "occurrences": "Einzeltermine nach Beginn, höchstens 500 je Antwort",
    "event_id": "Termin oder Serie, zu der er gehört",
    "title": "Titel",
    "start_at": "Beginn",
    "end_at": "Ende",
    "all_day": "Ganztägig",
    "location": "Ort",
    "cancelled_at": "Abgesagt am",
    "cancel_reason": "Grund der Absage",
    "rudel_ids": "Nicht private Gruppen des Termins",
    "capacity": "Plätze; `null` ohne Grenze",
    "going": "Zusagen",
    "maybe": "Antworten „vielleicht“",
    "waitlist": "Personen auf der Warteliste",
    "query": "Teil des Namens",
    "members": "Treffer",
    "person": "Kennung; `null`, solange die gefundene Person nicht zugestimmt hat",
    "display_name": "Anzeigename",
    "groups": "Nicht private Gruppen",
    "name": "Name",
    "ui.toast:text": "Text in einer Zeile",
    "ui.toast:kind": "Art; Vorgabe `info`",
    "ui.share:text": "Vorschlag für die Nachricht in einer Zeile; der Link kommt darunter",
    "ui.share:target": "Landet als `?target=` im Link auf die Seite",
    "ui.resize:height": "Höhe in Pixeln",
    "path": "Pfad in der App, etwa `/calendar`; nicht unter `/plugins`, `/api` und `/join`",
    "url": "Vollständige Adresse mit `https`",
}

UI = {
    "v": "Version des Bausteins, immer `1`",
    "title": "Überschrift",
    "text": "Text mit einfacher Formatierung",
    "metrics": "Kennzahlen",
    "items": "Liste",
    "link": "Link nach außen, `url` nur mit `https`",
    "button": "Knopf; löst `ExtensionAction` aus",
    "order": "Reihenfolge, kleine Zahlen zuerst",
    "url": "Adresse mit `https`",
    "label": "Beschriftung",
    "value": "Wert",
    "action": "Name, den der Webhook nennt",
}


# Statt der Texte des Servers, wo sie zu viele sind
ANLASS = {
    "quota_exceeded": "[Grenze](grenzwerte.md) des Plugins, der Person, des Besitzers oder der Seiten ohne Zustimmung",
}


def load(name: str) -> dict:
    return json.loads((DOCS / name).read_text(encoding="utf-8"))


def table(head: list[str], rows: list[list[str]]) -> str:
    out = [head, ["---"] * len(head), *rows]
    return "".join("| " + " | ".join(re.sub(r"(?<!\\)\|", r"\\|", c) for c in r) + " |\n" for r in out)


def number(n: int) -> str:
    return "2^31 − 1" if n == 2**31 - 1 else f"{n:,}".replace(",", ".")


def between(s: dict, low: str, high: str, unit: str = "") -> str:
    a, b = s.get(low), s.get(high)
    if a is not None and a == b:
        return f"genau {number(a)}{unit}"
    if a and b is not None:  # „ab 0“ sagt nichts
        return f"{number(a)} bis {number(b)}{unit}"
    if b is not None:
        return f"höchstens {number(b)}{unit}"
    return f"mindestens {number(a)}{unit}" if a is not None else ""


# Wo ein Modell beschrieben ist, von beiden Seiten aus gleich geschrieben; ohne Eintrag: manifest.md unter seinem Namen
BLOCKS = "stellen-und-bloecke.md#"
AT = {
    "FormBlock": BLOCKS + "formular-uiform",
    "TableBlock": BLOCKS + "tabelle-uitable",
    "CardBlock": BLOCKS + "feste-karte-uicard-und-uisection",
    "FormField": BLOCKS + "formfield",
    "Column": BLOCKS + "column",
    "CardLink": BLOCKS + "cardlink",
    "Files": "sammlungen.md#dateien",
    "Limit": "sammlungen.md#grenzen",
    "LimitSetting": "sammlungen.md#einstellung-als-grenze",
    "LimitRecord": "sammlungen.md#zahl-aus-einem-datensatz",
    "Overlap": "sammlungen.md#zeiträume",
    "EventLink": "sammlungen.md#veranstaltung",
    "SignupLink": "sammlungen.md#eintragung",
}
PATTERNS = {  # Anfang des Musters → wie es heißt
    "^[0-9a-f]{8}(": "UUID",
    "^\\d{4}-\\d\\d-\\d\\dT": "Zeitpunkt mit Zeitzone",
    "^#[0-9a-f": "Farbe `#rrggbb`",
    "^(0|[1-9][0-9]{0,5})\\.": "drei Zahlen, `1.2.3`",
    "^[^": "ohne Umbrüche und unsichtbare Zeichen",
    "^https://": "Adresse mit `https`",
    "^/(?!": "Pfad",
    "^([a-z0-9](": "Hostname",
    "^(author|": "`author`, `viewers`, `editors`, `plugin` oder `role:<id>`",
}


def kind(s: dict, defs: dict) -> str:
    """Typ und Grenzen in Worten"""
    if s.get("type") == "binary":
        return f"`ArrayBuffer`, höchstens {s['maxBytes'] >> 20} MB"
    if "$ref" in s:
        name = s["$ref"].rsplit("/", 1)[1]
        if name in ("Text", "LongText", "Name"):
            most = number(defs[name]["properties"]["de"]["maxLength"])
            return f"[Text](manifest.md#text), höchstens {most} Zeichen"
        return f"[{name}]({AT.get(name, f'manifest.md#{slug(name)}')})"
    if "anyOf" in s or "oneOf" in s:
        parts = [p for p in s.get("anyOf") or s["oneOf"] if p.get("type") != "null"]
        return " oder ".join(kind(p, defs) for p in parts)
    if "const" in s:
        return f"`{json.dumps(s['const'])}`"
    if "enum" in s:
        return " \\| ".join(f"`{v}`" for v in s["enum"])
    t = s.get("type")
    if t == "array":
        return ", ".join(x for x in ("Liste aus " + kind(s["items"], defs), between(s, "minItems", "maxItems")) if x)
    if t == "object":
        extra = s.get("additionalProperties")
        return "Objekt aus " + kind(extra, defs) if isinstance(extra, dict) else "Objekt"
    if t == "boolean":
        return "`true` \\| `false`"
    if t in ("integer", "number"):
        return ", ".join(x for x in ("Ganzzahl" if t == "integer" else "Zahl", between(s, "minimum", "maximum")) if x)
    p = s.get("pattern", "")
    named = next((n for start, n in PATTERNS.items() if p.startswith(start)), None)
    if (
        named in ("UUID", "Zeitpunkt mit Zeitzone", "Farbe `#rrggbb`", "Hostname")
        or named
        and named.startswith(("`", "drei"))
    ):
        return named
    return ", ".join(
        x
        for x in ("Text", between(s, "minLength", "maxLength", " Zeichen"), named or (f"Muster `{p}`" if p else ""))
        if x
    )


def quoted(texts: list[str]) -> str:
    return ", ".join(f"„{t}“" for t in texts) or "–"


def note(notes: dict, *keys: str) -> str:
    for k in keys:
        if k in notes:
            return notes[k]
    raise SystemExit(f"scripts/plugin-docs.py: Beschreibung für {keys[0]} fehlt")


def slug(heading: str) -> str:
    """Anker, wie GitHub ihn aus einer Überschrift bildet"""
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading).replace("`", "").strip().lower()
    return re.sub(r"[^\w\- ]", "", text).replace(" ", "-")


# ---------------------------------------------------------------- Blöcke


class Blocks:
    def __init__(self) -> None:
        self.manifest, self.scopes = load("schema/manifest.v1.json"), load("schema/scopes.v1.json")
        self.facts, self.bridge = load("schema/referenz.v1.json"), load("sdk/bridge.v1.json")

    def render(self, name: str) -> str:
        block, _, arg = name.partition(" ")
        f = getattr(self, "b_" + block.replace("-", "_"), None)
        if f is None:
            raise SystemExit(f"scripts/plugin-docs.py: unbekannter Block {name!r}")
        return f(arg) if arg else f()

    def b_manifest(self, model: str = "Manifest") -> str:
        s = self.manifest if model == "Manifest" else self.manifest["$defs"][model]
        rows = []
        for f, p in s["properties"].items():
            if f == "$schema":
                text = "Für die Hilfe im Editor, ohne Wirkung"
            else:
                key = f"{model}.{f}"
                text = MANIFEST.get(key) or p.get("description") or note(MANIFEST, key, f)
            must = "ja" if f in s.get("required", []) else "nein"
            if must == "nein" and p.get("default") not in (None, [], {}):
                must = f"nein, sonst `{json.dumps(p['default'])}`"
            rows.append([f"`{f}`", must, self._kind(p), text])
        return table(["Feld", "Pflicht", "Wert", "Bedeutung"], rows)

    def _kind(self, p: dict) -> str:
        named = p.get("additionalProperties") or next(iter(p.get("patternProperties", {}).values()), None)
        if isinstance(named, dict):
            most = f", höchstens {p['maxProperties']}" if "maxProperties" in p else ""
            return f"Objekt: Name → {kind(named, self.manifest['$defs'])}{most}"
        d = p.get("discriminator")
        if d or "discriminator" in p.get("items", {}):
            refs = p.get("oneOf") or p["items"]["oneOf"]
            names = " oder ".join(kind(r, self.manifest["$defs"]) for r in refs)
            return ", ".join(x for x in ("Liste aus " + names, between(p, "minItems", "maxItems")) if x)
        return kind(p, self.manifest["$defs"])

    def _scopes(self) -> list[dict]:
        out = []
        for s in (x for x in self.scopes["scopes"] if x["in_manifest"]):
            t = {k: s[k]["de"].replace("{other}", "Gruppen") for k in ("label", "allows")}
            if "{" in "".join(t.values()):
                raise SystemExit(f"scripts/plugin-docs.py: unbekannter Platzhalter bei {s['key']}")
            out.append({**s, **t, "wired": s["key"] not in self.facts["unwired_scopes"]})
        return out

    def b_rechte(self) -> str:
        rows = []
        for s in self._scopes():
            if not s["wired"]:
                continue
            needs = [f"`{r}`" for r in s["requires"]]
            needs += ["Dienst"] * s["service"] + ["`identity: required`"] * s["identity"]
            needs += [f"Modul `{s['module']}`"] if s["module"] else []
            rows.append([f"`{s['key']}`", s["label"], s["allows"], ", ".join(needs) or "–"])
        return table(["Recht", "Bezeichnung in der App", "Was es erlaubt", "Braucht"], rows)

    def b_rechte_ohne_funktion(self) -> str:
        return table(
            ["Recht", "Vorgesehen für"], [[f"`{s['key']}`", s["label"]] for s in self._scopes() if not s["wired"]]
        )

    def b_stellen(self) -> str:
        return table(
            ["Stelle", "Nimmt auf", "Sammlung im Block hängt an"],
            [
                [
                    f"`{k}`",
                    "eine Seite" if v is None else "ein Formular (`ui.form`)" if k == "event.form" else "einen Block",
                    "–" if v is None else ", ".join(f"`{x}`" for x in v),
                ]
                for k, v in self.facts["slots"].items()
            ],
        )

    def b_baustein(self, name: str) -> str:
        ui = self.facts["ui"][name]
        rows: list[list[str]] = []

        def walk(s: dict, path: str) -> None:
            for f, p in s["properties"].items():
                inner = next((x for x in p.get("anyOf", [p]) if x.get("type") != "null"), p)
                ref = inner.get("$ref") or inner.get("items", {}).get("$ref")
                shape = (
                    kind({**inner, "items": {"type": "object"}}, {}).replace("Liste aus Objekt", "Liste")
                    if "items" in inner
                    else "Objekt"
                    if ref
                    else kind(inner, {})
                )
                rows.append([f"`{path}{f}`", "ja" if f in s.get("required", []) else "nein", shape, note(UI, f)])
                if ref:
                    walk(ui["schema"]["$defs"][ref.rsplit("/", 1)[1]], f"{path}{f}{'[]' if 'items' in inner else ''}.")

        walk(ui["schema"], "")
        return f"Besitzer: {', '.join(f'`{o}`' for o in ui['owners'])}\n\n" + table(
            ["Feld", "Pflicht", "Wert", "Bedeutung"], rows
        )

    def _method(self, name: str) -> dict:
        return next(m for m in self.bridge["methods"] if m["name"] == name)

    @staticmethod
    def _nameless(m: dict) -> str:
        """Gibt es die Methode ohne Identität?"""
        return "nein" if "none" not in m["identities"] else "ja" if "required" in m["identities"] else "nur dort"

    def b_methoden(self) -> str:
        return table(
            ["Methode", "Recht", "Auch bei `identity: none`", "Öffnet einen Dialog"],
            [
                [
                    f"[`{m['name']}`](#{slug(m['name'])})",
                    f"`{m['scope']}`" if m["scope"] else "–",
                    self._nameless(m),
                    "ja" if m["interactive"] else "nein",
                ]
                for m in self.bridge["methods"]
                if m["identities"]
            ],
        )

    def b_methoden_ohne_funktion(self) -> str:
        return table(
            ["Methode", "Recht"],
            [[f"`{m['name']}`", f"`{m['scope']}`"] for m in self.bridge["methods"] if not m["identities"]],
        )

    def b_methode(self, name: str) -> str:
        m = self._method(name)
        if not m["identities"]:
            raise SystemExit(f"scripts/plugin-docs.py: {name} beantwortet der Host nicht")

        def rows(s: dict, mark: str, path: str = "") -> list[list[str]]:
            out = []
            for f, p in s.get("properties", {}).items():
                here = f"{path}{f}"
                bare = here.replace("[]", "")
                if here.endswith("theme.colors"):
                    out.append([f"`{here}.{{{', '.join(p['properties'])}}}`", "ja", "Farbe", BRIDGE["colors"]])
                    continue
                inner = p["items"] if p.get("type") == "array" else p
                deep = inner.get("properties")
                if not (deep and p.get("type") != "array" and f in ("plugin", "theme")):
                    parts = bare.split(".")
                    text = note(BRIDGE, f"{name}{mark}{bare}", bare, ".".join(parts[-2:]), f)
                    if p.get("type") == "array" and deep:
                        shape = f"Liste, {between(p, 'minItems', 'maxItems')}"
                    else:
                        shape = kind(p, {})
                    out.append(
                        [
                            f"`{here}`",
                            "ja" if f in s.get("required", []) else "nein",
                            shape + (" oder `null`" if p.get("nullable") else ""),
                            text,
                        ]
                    )
                if deep and f not in ("viewport", "subject"):
                    out += rows(inner, mark, here + ("[]." if p.get("type") == "array" else "."))
            return out

        p, r = rows(m["params"], ":"), rows(m["result"], "=")
        same = name != "records.get" and m["result"] == self._method("records.get")["result"]
        out = f"Recht: {'`' + m['scope'] + '`' if m['scope'] else 'keines'}. Bei `identity: none`: "
        dialog = "ja, der Aufruf wartet ohne Frist" if m["interactive"] else "nein"
        if name == "identity.token":  # nur hier setzt der Host eine Frist (host.ts, `limit`)
            n = self.bridge["limits"]
            dialog = (
                f"beim ersten Mal, dann wartet der Aufruf bis zu {n['CONSENT_TIMEOUT_MS'] // 60000} Minuten, "
                f"sonst {n['TOKEN_TIMEOUT_MS'] // 1000} Sekunden; danach kommt `timeout`"
            )
        out += f"{self._nameless(m)}. Dialog der App: {dialog}.\n"
        out += "\n**Parameter**" + (
            ":\n\n" + table(["Feld", "Pflicht", "Wert", "Bedeutung"], p) if p else ": keine, übergib `{}`.\n"
        )
        if same:
            return out + "\n**Ergebnis**: der Datensatz wie bei [`records.get`](#recordsget).\n"
        return (
            out
            + "\n**Ergebnis**"
            + (":\n\n" + table(["Feld", "Immer da", "Wert", "Bedeutung"], r) if r else ": `{}`.\n")
        )

    def b_brueckenfehler(self) -> str:
        return table(["Code", "Bedeutung"], [[f"`{c}`", t] for c, t in self.bridge["errors"].items()])

    def b_serverfehler(self) -> str:
        text = {(e["status"], e["code"]): e["texts"] for e in self.facts["errors"]["seite"]}
        return table(
            ["Code des Servers", "Status", "Bei der Seite kommt an", "Anlass"],
            [
                [
                    f"`{p['problem']}`",
                    str(p["status"]),
                    f"`{p['code']}`" + (" mit `details.problem`" if p["code"] == "rejected" else ""),
                    ANLASS.get(p["problem"]) or quoted(text[p["status"], p["problem"]]),
                ]
                for p in self.bridge["problems"]
            ],
        )

    def b_fehler(self, surface: str) -> str:
        return table(
            ["Status", "Code", "Text"],
            [[str(e["status"]), f"`{e['code']}`", quoted(e["texts"])] for e in self.facts["errors"][surface]],
        )

    def b_webhooks(self) -> str:
        rows = []
        for w in self.facts["webhooks"]:
            if not w["sent"]:
                continue
            data = ", ".join(f"`{d}`" for d in w["data"]) or "leer"
            rows.append(
                [
                    f"`{w['type']}`",
                    w["label"],
                    f"`{w['scope']}`" if w["scope"] else "–",
                    "ja" if w["always"] else "nein",
                    data,
                ]
            )
        return table(["Ereignis", "Wann", "Recht", "Kommt ohne Eintrag", "`data`"], rows)

    def b_endpunkte(self) -> str:
        return table(
            ["Methode", "Pfad", "Zweck", "Abfrage"],
            [
                [
                    e["method"],
                    f"`{e['path']}`",
                    re.sub(r"\(([a-z]+:[a-z]+(?::(?:<\w+>|[a-z]+))?)\)", r"(`\1`)", e["summary"]),
                    ", ".join(f"`{q['name']}`" for q in e["query"]) or "–",
                ]
                for e in self.facts["endpoints"]
            ],
        )

    def b_schemawoerter(self) -> str:
        return table(
            ["`type`", "Erlaubte Schlüsselwörter"],
            [
                # `enum` steht im Code bei jedem Typ, gilt aber nur für Texte und Zahlen (record_schema._check)
                [
                    f"`{t}`",
                    ", ".join(
                        f"`{k}`"
                        for k in words
                        if k != "type" and (k != "enum" or t in ("string", "number", "integer"))
                    ),
                ]
                for t, words in self.facts["keywords"].items()
            ],
        )

    def b_grenzen(self) -> str:
        n = self.bridge["limits"]
        groups = {
            **self.facts["limits"],
            "Brücke": [
                ["Aufrufe zugleich", str(n["MAX_IN_FLIGHT"])],
                ["Aufrufe", f"{n['MAX_CALLS']} in {n['CALL_WINDOW_MS'] // 1000} Sekunden"],
                ["Größe einer Nachricht", f"{number(n['MAX_CHARS'])} Zeichen"],
                ["Verschachtelung einer Nachricht", f"{n['MAX_DEPTH']} Ebenen"],
                ["Werte in einer Nachricht", number(n["MAX_NODES"])],
                ["Wartezeit auf ein Token", f"{n['TOKEN_TIMEOUT_MS'] // 1000} Sekunden"],
                ["Wartezeit auf eine Antwort im Dialog", f"{n['CONSENT_TIMEOUT_MS'] // 60000} Minuten"],
            ],
        }
        return "\n".join(f"### {g}\n\n" + table(["Was", "Grenze"], rows) for g, rows in groups.items())

    def b_dateitypen(self) -> str:
        return ", ".join(f"`.{e}`" for e in self.facts["mime"]) + "\n"

    def b_reserviert(self) -> str:
        f = self.facts
        return (
            f"- Plugin-`id`: {', '.join(f'`{x}`' for x in f['reserved_ids'])}\n"
            f"- Rollen-`id`: {', '.join(f'`{x}`' for x in f['reserved_roles'])}\n"
        )


# ---------------------------------------------------------------- Seiten, llms.txt, Links

FIRST = (
    "README.md",
    "konzepte.md",
    "AGENTS.md",
    "schnellstart/",
    "rezepte/",
    "referenz/",
    "betrieb.md",
    "datenschutz.md",
    "fehlersuche.md",
)
OTHER = (
    "- [Schnittstellen im Überblick](../api/README.md): persönliche API, Integrations-API, Webhooks\n",
    "- [MCP-Server](../mcp/README.md): clubforge für Assistenten\n",
)
SECTIONS = {"schnellstart": "Schnellstart", "rezepte": "Rezepte", "referenz": "Referenz", ".": "Überblick"}


def pages() -> list[Path]:
    def order(p: Path) -> tuple:
        rel = p.relative_to(DOCS).as_posix()
        at = next((i for i, f in enumerate(FIRST) if rel == f or f.endswith("/") and rel.startswith(f)), len(FIRST))
        return at, p.name != "README.md", rel

    return sorted(DOCS.rglob("*.md"), key=order)


def outside_code(text: str, change) -> str:
    """`change` auf alles außerhalb der Codeblöcke"""
    out, at = [], 0
    for m in FENCE.finditer(text):
        out += [change(text[at : m.start()]), m[0]]
        at = m.end()
    return "".join([*out, change(text[at:])])


def summary(text: str) -> tuple[str, str]:
    """Titel und erster Satz einer Seite"""
    body = text.split("\n", 1)
    para = next((p for p in body[1].split("\n\n") if p.strip() and not re.match(r"[#<|-]|```", p.strip())), "")
    para = LINK.sub(lambda m: m[1][1:-2], " ".join(para.split())).replace("**", "").removeprefix("Ergebnis: ")
    first = re.match(r".*?(?<!z\.)(?<!B\.)[.?](?= |$)", para)
    return body[0].lstrip("# ").strip(), (first[0] if first else para).rstrip(":")


def llms(texts: dict[Path, str]) -> dict[str, str]:
    intro = (
        "# clubforge-Plugins\n\n> Plugins erweitern die Vereins-App clubforge um eigene Seiten, Daten und Dienste: "
        "ein Manifest, auf Wunsch ein Web-Paket und ein eigener Server.\n"
    )
    index, full, last = (
        [
            intro
            + "\nAlles in einer Datei: [llms-full.txt](llms-full.txt). "
            "Regeln für Coding-Agenten: [AGENTS.md](AGENTS.md).\n"
        ],
        [intro],
        "",
    )
    for p, text in texts.items():
        rel = p.relative_to(DOCS)
        section = SECTIONS.get(rel.parts[0] if len(rel.parts) > 1 else ".", "Weiteres")
        if section != last and f"\n## {section}\n" not in "".join(index):
            index.append(f"\n## {section}\n\n")
        title, about = summary(text)
        line = f"- [{title}]({rel.as_posix()})" + (f": {about}" if about else "") + "\n"
        at = max(i for i, x in enumerate(index) if x == f"\n## {section}\n\n")
        end = next((i for i in range(at + 1, len(index)) if index[i].startswith("\n## ")), len(index))
        index.insert(end, line)
        last = section

        def rebase(part: str, folder: Path = rel.parent) -> str:  # Links gelten jetzt ab docs/plugins/
            return LINK.sub(
                lambda m: (
                    m[0]
                    if re.match(r"[a-z]+:|#", m[2])
                    else m[1] + Path(os.path.normpath(folder / m[2])).as_posix() + m[3]
                ),
                part,
            )

        clean = re.sub(r"<!-- (?:erzeugt: [^>]+|Ende erzeugt) -->\n?", "", outside_code(text, rebase))
        full.append(f"\n---\n\nDatei: docs/plugins/{rel.as_posix()}\n\n{clean.strip()}\n")
    more = [
        "\n## Maschinenlesbar\n\n",
        "- [Manifest als JSON-Schema](schema/manifest.v1.json)\n",
        "- [Rechte und Ereignisse](schema/scopes.v1.json)\n",
        "- [Grenzen, Fehlercodes, Endpunkte](schema/referenz.v1.json)\n",
        "- [Methoden der Brücke](sdk/bridge.v1.json)\n",
        "- [SDK als eine Datei](sdk/clubforge-plugin.js), [Typen dazu](sdk/clubforge-plugin.d.ts)\n",
        "\n## Andere Schnittstellen\n\n",
        *OTHER,
    ]
    # gerundet, damit nicht jede kleine Änderung auch diese Zeile ändert
    size = round(sum(map(len, full)), -4) // 1000
    full[0] += (
        f"\nDiese Datei enthält alle Seiten, rund {size}.000 Zeichen. Suchst du nur etwas Bestimmtes, genügt "
        "[llms.txt](llms.txt): das Verzeichnis mit einem Satz je Seite. Die JSON-Schemas stehen nicht hier, sondern "
        "sind am Ende verlinkt.\n"
    )
    return {"llms.txt": "".join(index + more), "llms-full.txt": "".join(full + ["\n---\n", *more])}


def headings(text: str) -> set[str]:
    seen: dict[str, int] = {}
    out = set()
    for h in re.findall(r"^#{1,6} (.+)$", FENCE.sub("", text), re.M):
        s = slug(h)
        out.add(s if s not in seen else f"{s}-{seen[s]}")
        seen[s] = seen.get(s, 0) + 1
    return out


def broken(texts: dict[Path, str]) -> list[str]:
    out = []
    for p, text in texts.items():
        for m in LINK.finditer(FENCE.sub("", text)):
            if re.match(r"[a-z]+:", m[2]):
                continue
            path, _, anchor = m[2].partition("#")
            target = (p.parent / path).resolve() if path else p
            if not target.exists():
                out.append(f"{p.relative_to(DOCS)}: {m[2]} gibt es nicht")
            elif anchor and target.suffix == ".md":
                if anchor not in headings(texts.get(target) or target.read_text(encoding="utf-8")):
                    out.append(f"{p.relative_to(DOCS)}: Überschrift {m[2]} gibt es nicht")
    return out


def main() -> int:
    check, blocks = "--check" in sys.argv[1:], Blocks()
    texts = {}
    for p in pages():
        text = p.read_text(encoding="utf-8")
        texts[p] = MARK.sub(lambda m: m[1] + blocks.render(m[2]) + m[3], text)
    wanted = {**texts, **{DOCS / n: t for n, t in llms(texts).items()}}
    stale = [p for p, t in wanted.items() if not p.exists() or p.read_text(encoding="utf-8") != t]
    for p in stale:
        if check:
            print(f"veraltet: {p}, bitte scripts/plugin-docs.sh ausführen", file=sys.stderr)
        else:
            p.write_text(wanted[p], encoding="utf-8")
    wrong = broken(texts)
    for w in wrong:
        print(f"Link: {w}", file=sys.stderr)
    return 1 if wrong or check and stale else 0


if __name__ == "__main__":
    sys.exit(main())
