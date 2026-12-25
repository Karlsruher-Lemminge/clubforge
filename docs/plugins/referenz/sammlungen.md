# Sammlungen

Eine Sammlung speichert gleichartige Datensätze deines Plugins bei clubforge: Antworten einer Umfrage, Einträge einer Liste, Buchungen. Du beschreibst sie im Manifest; Prüfung,
Rechte und Löschung übernimmt clubforge.

```json
"collections": {
  "antworten": {
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["kommt"],
      "properties": {
        "kommt": { "type": "string", "enum": ["ja", "nein"] },
        "personen": { "type": "integer", "minimum": 1, "maximum": 10 }
      }
    },
    "owner": "occurrence",
    "read": ["author", "editors"],
    "write": ["author"]
  }
}
```

Hier antwortet jede Person zu einem Einzeltermin. Die Antworten lesen sie selbst und wer den Termin bearbeiten darf.

Seiten greifen über die [Brücke](bruecke.md#recordslist) zu, der Dienst über die [REST-API](dienst.md#datensätze-einer-sammlung).

## Felder

<!-- erzeugt: manifest Collection -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `schema` | ja | Objekt | Teilmenge von JSON-Schema, oberste Ebene ein Objekt |
| `owner` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Woran jeder Datensatz hängt |
| `read` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | Wer liest |
| `write` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | Wer anlegt, ändert und löscht |
| `sync` | nein, sonst `false` | `true` \| `false` | offline verfügbar; nur mit `read: ["viewers"]`. Von true auf false geht es nicht mehr, dafür eine neue Sammlung anlegen |
<!-- Ende erzeugt -->

## Besitzer

Jeder Datensatz hängt an genau einem Objekt, dem Besitzer. Er bestimmt, wen `viewers` und `editors` meinen, und lässt sich später nicht ändern. Wird ein
Termin gelöscht oder eine Person anonymisiert, verschwinden die Datensätze daran.

| `owner` | Der Datensatz hängt an | `owner` beim Schreiben |
|---|---|---|
| `club` | dem Verein | `{ "type": "club" }` |
| `rudel` | einer Gruppe | `{ "type": "rudel", "id": "…" }` |
| `event` | einem Termin mit allen Wiederholungen | `{ "type": "event", "id": "…" }` |
| `occurrence` | einem Einzeltermin | `{ "type": "occurrence", "id": "…" }` |
| `member` | einer Person | `{ "type": "member" }` für sich selbst, sonst mit Kennung als `id` |

`rudel` ist der technische Name für Gruppe. `event_id` und die ID des Einzeltermins liefern `events.list` und `GET /events`.

## Wer liest und schreibt

`read` und `write` nennen Kreise. Es genügt, zu einem davon zu gehören.

| Kreis | Wer das ist |
|---|---|
| `author` | wer den Datensatz angelegt hat |
| `viewers` | wer den Besitzer sieht: beim Verein alle, bei einer Gruppe ihre Mitglieder, beim Termin seine Zielgruppe, bei einer Person nur sie selbst |
| `editors` | wer den Besitzer bearbeiten darf: Admins der Gruppe und des Vereins; beim Termin auch, wer ihn angelegt hat oder verantwortlich ist. Nur bei `rudel`, `event`, `occurrence` |
| `role:<id>` | Personen mit dieser Rolle des Plugins, unabhängig vom Besitzer |
| `role:club_admin` | Vereins-Admins |
| `plugin` | der Dienst des Plugins |

- **Anlegen mit `author` in `write`:** alle, die den Besitzer sehen; bei `member` also jede Person nur an sich selbst.
- **`viewers` in `write`** erlaubt allen, die den Besitzer sehen, auch fremde Einträge zu ändern.
- **Wer liest, kann Einträge verknüpfen:** `author` enthält die Kennung, sobald die Person zugestimmt hat. Alle Lesenden sehen also, welche Einträge von derselben Person stammen, und erkennt sie jemand an einem, kennt er alle. Nur bei `sync: true` erfahren andere sie nicht.
- **Vereins-Admins** lesen nicht von selbst mit. Sollen sie es, schreibe `role:club_admin` hinein.
- **Eigenes löschen** geht immer, auch ohne Schreibrecht.
- **Private Gruppen** und Termine nur für sie nehmen nie Datensätze an. An archivierten Gruppen entsteht nichts Neues.
- **`author` zusammen mit einer Rolle** in `read`, etwa `["author", "role:auswertung"]`: Wer die Rolle hat, liest alles, auch ohne Zustimmung. Alle anderen lesen nach ihrer Zustimmung nur Eigenes; vorher kommt `consent_required` statt einer leeren Liste.
- Eine [Beschränkung auf Gruppen](../konzepte.md#beschränkung-auf-gruppen) durch den Admin engt Anlegen und Ändern weiter ein.

### Häufige Muster

| Zweck | `owner` | `read` | `write` |
|---|---|---|---|
| Umfrage, Auswertung nur für eine Rolle | `member` | `["author", "role:auswertung"]` | `["author"]` |
| Gemeinsame Liste, jede Person pflegt ihre Einträge | `club` | `["viewers"]` | `["author"]` |
| Gemeinsame Liste, Pflege durch eine Rolle | `club` | `["viewers"]` | `["role:pflege"]` |
| Abfrage zu einem Termin | `occurrence` | `["author", "editors"]` | `["author"]` |
| Vom Dienst berechnete Werte für alle | `club` | `["viewers", "plugin"]` | `["plugin"]` |

Ausgearbeitet: [Nur für bestimmte Vereinsrollen](../rezepte/nur-fuer-rollen.md), [Buchen mit Belegung](../rezepte/buchen-mit-belegung.md), [Namen anzeigen](../rezepte/namen-anzeigen.md).

## Was Sammlungen nicht können

- **Mehrere Datensätze auf einmal schreiben:** Jeder Aufruf betrifft einen. Bricht deine Seite nach dem ersten ab, fehlt der zweite. Was zusammengehört, gehört in einen Datensatz.
- **Doppeltes verhindern:** clubforge kennt keine eindeutigen Felder. „Eine Antwort je Person“ muss die Seite selbst einhalten: erst mit `mine: true` lesen, dann ändern statt anlegen.
- **Plätze begrenzen:** Eine Obergrenze wie „höchstens 20 Anmeldungen“ gibt es nicht. Zwei Personen können gleichzeitig den letzten Platz nehmen. Wie du damit umgehst: [Buchen mit Belegung](../rezepte/buchen-mit-belegung.md).
- **Zählen und rechnen:** Summen, Filter nach Feldern und Sortierung macht die Seite, nachdem sie alle Seiten der Liste gelesen hat. Sie zählt dabei nur, was die Person lesen darf.

`version` schützt nur davor, eine fremde Änderung am selben Datensatz zu überschreiben. Muss eine Regel sicher gelten, braucht es einen [Dienst](dienst.md), der als Einziger schreibt.

## Schema

Eine Teilmenge von JSON-Schema. Die oberste Ebene ist ein Objekt.

<!-- erzeugt: schemawoerter -->
| `type` | Erlaubte Schlüsselwörter |
| --- | --- |
| `object` | `additionalProperties`, `description`, `enum`, `properties`, `required`, `title` |
| `array` | `description`, `enum`, `items`, `maxItems`, `minItems`, `title` |
| `string` | `description`, `enum`, `format`, `maxLength`, `minLength`, `title` |
| `number` | `description`, `enum`, `maximum`, `minimum`, `title` |
| `integer` | `description`, `enum`, `maximum`, `minimum`, `title` |
| `boolean` | `description`, `enum`, `title` |
<!-- Ende erzeugt -->

- `type` darf eine Liste aus einem Typ und `"null"` sein, etwa `["string", "null"]`. Ein `enum` ohne `type` meint Texte.
- Felder, die nicht in `properties` stehen, sind immer verboten, auch ohne `additionalProperties`. Erlaubt ist dort nur `false`.
- Texte und Listen haben auch ohne `maxLength` und `maxItems` eine [Obergrenze](grenzwerte.md#schema-einer-sammlung).
- `format` kennt `date` (`2026-10-15`), `date-time` (mit Zeitzone), `uuid` und `uri` (nur `https`).
- `$ref`, `pattern`, `anyOf`, `oneOf`, `allOf`, `default` und alles Übrige lehnt der Prüfer ab.
- Feldnamen haben 1 bis 60 Zeichen und enthalten kein `/`.

**Personen speichern:** Damit clubforge eine Kennung als Person erkennt, muss das Feld auf oberster Ebene liegen, `"type": "string", "format": "uuid"` haben und in einem Block `ui.form` der Sammlung mit `"kind": "member"` stehen. Der Block wird noch nicht
angezeigt, sagt clubforge aber, welches Feld Personen nennt. Er muss auch alle Pflichtfelder der Sammlung enthalten. Nur mit ihm prüft clubforge, ob es die Person gibt, und zeigt sie nach einem Widerruf nicht mehr. Ohne ihn bleibt die
Kennung ein gewöhnlicher Text.

**Ändern:** Ein neues Schema gilt ab dem nächsten Schreiben; vorhandene Datensätze bleiben, wie sie sind. Siehe [Sammlungsschema ändern](../rezepte/schema-aendern.md).

## `sync`

Mit `sync: true` liegen die Datensätze auf den Geräten aller, die den Besitzer sehen. Noch zeigt sie dort kein Baustein an, deshalb lohnt es sich heute nicht. Beachte außerdem:

- `read` muss genau `["viewers"]` sein, denn die Datensätze gehen an alle, die den Besitzer sehen, und an niemanden sonst. `plugin` darf dort nicht stehen: Der Dienst liest solche Sammlungen nie, eigene Datensätze kann er ersetzen und löschen. Soll er lesen, nimm `sync: false` und schreibe `plugin` in `read`.
- Wer einen Datensatz angelegt hat, erfahren andere Mitglieder nicht (`author` ist `null`).
- Ein Zurück auf `false` gibt es nicht.
- Die [Grenzen](grenzwerte.md) sind enger.

## Wortfilter und Schreibsperre

Lesen andere Mitglieder mit (`viewers` in `read`, Besitzer keine Person), gelten die Regeln des Vereins wie im Chat: Wortfilter (`blocked_word`), Schreibsperre (`muted`) und bestätigte Verhaltensregeln (`rules_not_accepted`). Vertrauliche Sammlungen betrifft das nicht. Geprüft wird beim Anlegen und Ändern. Löschen darf auch, wer eine Schreibsperre hat. Was der Dienst schreibt, prüft clubforge nie; dafür bist du verantwortlich.
