# Werkzeuge des MCP-Servers

Ein Assistent ruft Werkzeuge auf. Es sind dieselben Funktionen wie in der [persönlichen API](../api/persoenlich.md), mit denselben Rechten
und Grenzen.

**Angeboten werden nur Werkzeuge, die gerade erlaubt sind.** Fehlt eines, hat der Zugang das Recht nicht, der Verein gibt es der Person nicht
frei, oder das Modul (Neuigkeiten, Verzeichnis) ist aus.

## Überblick

<!-- erzeugt: werkzeuge -->

| Werkzeug | Recht | Ändert etwas | Vorschau zuerst |
|---|---|---|---|
| [`my_agenda`](#my_agenda) | Lesen | nein | nein |
| [`list_events`](#list_events) | Lesen | nein | nein |
| [`get_event`](#get_event) | Lesen | nein | nein |
| [`list_groups`](#list_groups) | Lesen | nein | nein |
| [`list_news`](#list_news) | Lesen | nein | nein |
| [`get_news`](#get_news) | Lesen | nein | nein |
| [`list_participants`](#list_participants) | Mitglieder und Teilnehmende | nein | nein |
| [`search_members`](#search_members) | Mitglieder und Teilnehmende | nein | nein |
| [`respond_to_event`](#respond_to_event) | Schreiben | ja | nein |
| [`create_event`](#create_event) | Schreiben | ja | ja |
| [`update_event`](#update_event) | Schreiben | ja | ja |
| [`cancel_occurrence`](#cancel_occurrence) | Schreiben | ja | ja |
| [`create_news_draft`](#create_news_draft) | Schreiben | ja | nein |
| [`publish_news`](#publish_news) | Neuigkeiten veröffentlichen | ja | ja |

<!-- Ende erzeugt -->

## Vorschau und Bestätigen

Werkzeuge mit „Vorschau zuerst“ brauchen zwei Aufrufe:

1. Der erste ändert nichts. Das Ergebnis enthält `done: false`, unter `preview` einen Satz, was passieren würde und wen es betrifft, und
   einen Code (`confirm`).
2. **Der Assistent zeigt die Vorschau und fragt.** Nach einem Ja ruft er das Werkzeug mit derselben Eingabe und dem Code noch einmal auf.

So sieht die Vorschau einer Absage aus:

<!-- erzeugt: aufnahme mcp vorschau -->

```http
POST /mcp
Authorization: Bearer cfk_…
Accept: application/json, text/event-stream
Content-Type: application/json
MCP-Protocol-Version: 2025-11-25

{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "cancel_occurrence",
    "arguments": {
      "id": "115f1fcb-96c4-50c6-a1b3-333f72d2fb12",
      "reason": "Gewitter"
    }
  },
  "id": 7
}
```

Antwort `200`:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "content": [
      {
        "text": "{\"done\": false, \"preview\": {\"summary\": \"Sagt den Termin am 07.01.2027, 18:00 für 1 Person ab\", \"events\": 1, \"people\": 1, \"changes\": [], \"removes\": [], \"content\": {\"title\": \"Hügelläufe\", \"text\": null}}, \"confirm\": \"eK6TmJvbmuSQmy2F\", \"confirm_until\": \"2026-12-26T07:38:56.013726+01:00\", \"id\": null, \"event_id\": null}",
        "type": "text"
      }
    ],
    "isError": false,
    "structuredContent": {
      "done": false,
      "preview": {
        "summary": "Sagt den Termin am 07.01.2027, 18:00 für 1 Person ab",
        "events": 1,
        "people": 1,
        "changes": [],
        "removes": [],
        "content": {
          "title": "Hügelläufe",
          "text": null
        }
      },
      "confirm": "eK6TmJvbmuSQmy2F",
      "confirm_until": "2026-12-26T07:38:56.013726+01:00",
      "id": null,
      "event_id": null
    }
  }
}
```

<!-- Ende erzeugt -->

Der Code gilt 5 Minuten, einmal, nur für diesen Zugang und diese Eingabe, und nur, solange niemand den Termin oder Entwurf inzwischen
geändert hat.

**Das schützt vor Versehen, nicht vor einem Assistenten, der sich nicht daran hält.** Ob er wirklich gefragt hat, kann clubforge nicht
prüfen. Stelle deshalb auch im Assistenten ein, dass er vor Änderungen fragt; dafür tragen die Werkzeuge die Hinweise unten.

## Hinweise an den Assistenten

Jedes Werkzeug trägt Angaben, an denen ein Assistent erkennt, wann er nachfragen sollte:

- `readOnlyHint`: Das Werkzeug liest nur.
- `destructiveHint`: Es überschreibt etwas oder lässt sich nicht zurücknehmen, statt nur etwas anzulegen.
- `idempotentHint`: Derselbe Aufruf ein zweites Mal ändert nichts weiter.

## Werkzeuge aus Plugins

Auch [Plugins](../plugins/README.md) können Werkzeuge anbieten. Sie heißen `p_<plugin>_<name>`, etwa `p_materialausleihe_geraete`, brauchen das Recht **Lesen** und erscheinen erst, wenn ein
Vereins-Admin beim Plugin **Assistenten dürfen lesen** einschaltet. Außerdem muss das Modul **Integrationen** an sein und die Person das
Plugin nutzen dürfen.

- Sie lesen nur Daten, die das Plugin in clubforge gespeichert hat. Der Anbieter des Plugins erfährt nichts davon.
- Was nur einzelne Rollen oder die verfassende Person lesen dürfen, nennen sie nur, wenn die Person es selbst angelegt hat.
- Eingaben: `limit` (1 bis 50, ohne Angabe 20), `cursor` für die nächste Seite und `owner_id` für Einträge an einer Gruppe oder einem Termin.
- Die Einträge stehen in `entries`, ihre Felder in `content`. Welche es gibt, legt das Plugin fest.

## Alle Werkzeuge

### my_agenda

<!-- erzeugt: werkzeug my_agenda -->

Eigene Termine der nächsten Tage mit eigener Antwort, dazu Termine, bei denen noch eine Antwort fehlt. Private stehen nicht darin; `hidden_private` nennt ihre Zahl.

Recht **Lesen** (`read`) · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `days` | Zahl |  | So viele Tage ab heute. 1 bis 60. Standard `14` |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#my_agenda).

<!-- Ende erzeugt -->

Typische Fragen: „Welche Termine habe ich diese Woche?“ „Wo fehlt noch meine Antwort?“

### list_events

<!-- erzeugt: werkzeug list_events -->

Termine in einem Zeitraum mit den Zahlen der Zusagen, ohne private.

Recht **Lesen** (`read`) · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `start` | Datum oder `null` |  | Erster Tag, sonst heute |
| `end` | Datum oder `null` |  | Letzter Tag, sonst 30 Tage später; höchstens 92 Tage |
| `group_id` | UUID oder `null` |  | Nur Termine dieser Gruppe |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#list_events).

<!-- Ende erzeugt -->

Typische Fragen: „Was ist im März im Verein los?“ „Welche Termine hat der Lauftreff in den nächsten zwei Wochen?“

### get_event

<!-- erzeugt: werkzeug get_event -->

Ein Termin mit Beschreibung.

Recht **Lesen** (`read`) · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin, bei `get_news` die Neuigkeit |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#get_event).

<!-- Ende erzeugt -->

Typische Fragen: „Was steht in der Beschreibung vom Training am Dienstag?“

### list_groups

<!-- erzeugt: werkzeug list_groups -->

Alle nicht privaten Gruppen, ohne archivierte.

Recht **Lesen** (`read`) · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

Keine Eingaben.

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#list_groups).

<!-- Ende erzeugt -->

Typische Fragen: „Welche Gruppen gibt es, und wo kann ich einfach beitreten?“

### list_news

<!-- erzeugt: werkzeug list_news -->

Die neuesten veröffentlichten Neuigkeiten mit Anfang des Textes.

Recht **Lesen** (`read`) · Modul **Neuigkeiten** · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `limit` | Zahl |  | Höchstens so viele. 1 bis 50. Standard `20` |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#list_news).

<!-- Ende erzeugt -->

Typische Fragen: „Was gibt es Neues im Verein?“

### get_news

<!-- erzeugt: werkzeug get_news -->

Eine veröffentlichte Neuigkeit mit ganzem Text.

Recht **Lesen** (`read`) · Modul **Neuigkeiten** · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin, bei `get_news` die Neuigkeit |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#get_news).

<!-- Ende erzeugt -->

Typische Fragen: „Lies mir die Neuigkeit zur neuen Startzeit vor.“

### list_participants

<!-- erzeugt: werkzeug list_participants -->

Namen der Personen, die bei einem Termin zugesagt haben, wenn die Person die Teilnehmerliste sehen darf.

Recht **Mitglieder und Teilnehmende** (`people`) · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin, bei `get_news` die Neuigkeit |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#list_participants).

<!-- Ende erzeugt -->

Typische Fragen: „Wer kommt am Dienstag?“

### search_members

<!-- erzeugt: werkzeug search_members -->

Mitglieder nach Namen suchen: Anzeigename und nicht private Gruppen, keine Kontaktdaten.

Recht **Mitglieder und Teilnehmende** (`people`) · Modul **Verzeichnis** · `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `query` | Text | ja | Teil des Anzeigenamens, mindestens 2 Zeichen. 2 bis 80 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#search_members).

<!-- Ende erzeugt -->

Typische Fragen: „In welchen Gruppen ist Otto?“

### respond_to_event

<!-- erzeugt: werkzeug respond_to_event -->

Für sich selbst zu- oder absagen. Kommentar und Gäste bleiben, wie sie sind.

Recht **Schreiben** (`write`) · `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin |
| `answer` | `going`, `maybe`, `declined` | ja | Zusage, vielleicht oder Absage |
| `request_id` | Text oder `null` |  | Frei gewählter Schlüssel: Derselbe Wert mit derselben Eingabe ändert 30 Tage lang nur einmal. 8 bis 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#respond_to_event).

<!-- Ende erzeugt -->

Typische Fragen: „Sag für Dienstag zu.“ „Ich kann am Samstag doch nicht.“

### create_event

<!-- erzeugt: werkzeug create_event -->

Termin oder Serie für den Verein oder Gruppen anlegen. Erst Vorschau, dann mit `confirm`.

Recht **Schreiben** (`write`) · `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `group_ids` | Liste: UUID |  | Gruppen, an die es geht; ohne Angabe der ganze Verein. Höchstens 20 Einträge |
| `title` | Text | ja | Titel. Höchstens 120 Zeichen |
| `start_at` | Zeitpunkt | ja | Beginn; ohne Angabe der Zeitzone gilt Europe/Berlin |
| `duration_min` | Zahl | ja | Dauer in Minuten. 1 bis 20160 |
| `all_day` | `true`/`false` |  | Ganztägig |
| `location` | Text oder `null` |  | Ort. Höchstens 200 Zeichen |
| `description` | Text oder `null` |  | Beschreibung. Höchstens 10000 Zeichen |
| `capacity` | Zahl oder `null` |  | Höchstzahl der Personen. 1 bis 10000 |
| `rrule` | Text oder `null` |  | Wiederholung nach RFC 5545, etwa FREQ=WEEKLY;BYDAY=TU. Höchstens 200 Zeichen |
| `until` | Datum oder `null` |  | Letzter Tag der Serie |
| `confirm` | Text oder `null` |  | Code aus der Vorschau. Ohne ihn ändert der Aufruf nichts, sondern zeigt, was passieren würde. Ein Assistent zeigt der Person die Vorschau und schickt den Code erst nach ihrem Ja. Höchstens 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#create_event).

<!-- Ende erzeugt -->

Typische Fragen: „Leg für den Lauftreff jeden Dienstag um 18:30 Uhr ein Training bis Ende März an.“

### update_event

<!-- erzeugt: werkzeug update_event -->

Termin ändern; nicht genannte Angaben bleiben. Erst Vorschau, dann mit `confirm`.

Recht **Schreiben** (`write`) · `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin |
| `scope` | `one`, `following`, `all` |  | Bei einer Serie: nur dieser Termin, dieser und alle folgenden oder alle künftigen. Standard `one` |
| `title` | Text oder `null` |  | Titel. Höchstens 120 Zeichen |
| `start_at` | Zeitpunkt oder `null` |  | Neuer Beginn; bei einer Serie nur mit scope=one |
| `duration_min` | Zahl oder `null` |  | Dauer in Minuten. 1 bis 20160 |
| `location` | Text oder `null` |  | null entfernt den Ort. Höchstens 200 Zeichen |
| `description` | Text oder `null` |  | null entfernt die Beschreibung. Höchstens 10000 Zeichen |
| `capacity` | Zahl oder `null` |  | null hebt die Grenze auf. 1 bis 10000 |
| `confirm` | Text oder `null` |  | Code aus der Vorschau. Ohne ihn ändert der Aufruf nichts, sondern zeigt, was passieren würde. Ein Assistent zeigt der Person die Vorschau und schickt den Code erst nach ihrem Ja. Höchstens 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#update_event).

<!-- Ende erzeugt -->

Typische Fragen: „Verlege das Training am Dienstag auf den Parkplatz Süd.“

### cancel_occurrence

<!-- erzeugt: werkzeug cancel_occurrence -->

Einen Einzeltermin mit Grund absagen. Erst Vorschau, dann mit `confirm`.

Recht **Schreiben** (`write`) · `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Einzeltermin |
| `reason` | Text | ja | Grund, den alle lesen. Höchstens 200 Zeichen |
| `confirm` | Text oder `null` |  | Code aus der Vorschau. Ohne ihn ändert der Aufruf nichts, sondern zeigt, was passieren würde. Ein Assistent zeigt der Person die Vorschau und schickt den Code erst nach ihrem Ja. Höchstens 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#cancel_occurrence).

<!-- Ende erzeugt -->

Typische Fragen: „Sag das Training am Dienstag ab, der Weg ist gesperrt.“

### create_news_draft

<!-- erzeugt: werkzeug create_news_draft -->

Neuigkeit als Entwurf anlegen, sichtbar nur für die Person selbst.

Recht **Schreiben** (`write`) · Modul **Neuigkeiten** · `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `group_ids` | Liste: UUID |  | Gruppen, an die es geht; ohne Angabe der ganze Verein. Höchstens 20 Einträge |
| `title` | Text | ja | Titel. Höchstens 120 Zeichen |
| `body` | Text |  | Text, einfache Formatierung wie in der App. Höchstens 10000 Zeichen |
| `request_id` | Text oder `null` |  | Frei gewählter Schlüssel: Derselbe Wert mit derselben Eingabe ändert 30 Tage lang nur einmal. 8 bis 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#create_news_draft).

<!-- Ende erzeugt -->

Typische Fragen: „Entwirf eine Neuigkeit zur neuen Startzeit.“

### publish_news

<!-- erzeugt: werkzeug publish_news -->

Eigenen Entwurf veröffentlichen, nie als „Wichtig“. Erst Vorschau, dann mit `confirm`.

Recht **Neuigkeiten veröffentlichen** (`publish`) · Modul **Neuigkeiten** · `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`

| Eingabe | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `id` | UUID | ja | Eigener Entwurf |
| `confirm` | Text oder `null` |  | Code aus der Vorschau. Ohne ihn ändert der Aufruf nichts, sondern zeigt, was passieren würde. Ein Assistent zeigt der Person die Vorschau und schickt den Code erst nach ihrem Ja. Höchstens 64 Zeichen |

Ergebnis: [Felder und Beispiel](../api/persoenlich.md#publish_news).

<!-- Ende erzeugt -->

Typische Fragen: „Veröffentliche den Entwurf.“

## Wenn ein Aufruf nicht klappt

Der Assistent bekommt einen Satz in Klartext und kann ihn weitergeben oder die Eingabe berichtigen:

<!-- erzeugt: aufnahme mcp fehler -->

```http
POST /mcp
Authorization: Bearer cfk_…
Accept: application/json, text/event-stream
Content-Type: application/json
MCP-Protocol-Version: 2025-11-25

{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "get_event",
    "arguments": {
      "id": "01890000-0000-7000-8000-000000000000"
    }
  },
  "id": 7
}
```

Antwort `200`:

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "result": {
    "content": [
      {
        "text": "Diesen Termin gibt es hier nicht. Private Termine stehen nur in der App.",
        "type": "text"
      }
    ],
    "isError": true
  }
}
```

<!-- Ende erzeugt -->

Welche Ursachen es gibt, steht unter [Fehlersuche](fehlersuche.md).
