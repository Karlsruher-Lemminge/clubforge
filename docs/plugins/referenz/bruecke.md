# Brücke

Über die Brücke spricht eine Plugin-Seite mit clubforge. Sie verbindet sich einmal und ruft dann Methoden auf. Jeder Aufruf handelt mit den Rechten der Person, die die Seite
geöffnet hat.

```js
import { BridgeError, connect } from './clubforge-plugin.js';

const bridge = await connect();
const context = await bridge.call('context.get', {});
document.documentElement.lang = context.locale;
```

Das SDK ist eine Datei zum Hineinkopieren: [Das SDK](../README.md#das-sdk). Methoden, Parameter und Ergebnisse gibt es auch als Daten in [`bridge.v1.json`](../sdk/bridge.v1.json).

## Verbinden

| Aufruf | Bedeutung |
|---|---|
| `connect({ timeoutMs, callTimeoutMs })` | verbindet; weitere Aufrufe liefern dieselbe Brücke. Ohne Angabe 10 Sekunden für die Verbindung und 30 je Aufruf |
| `bridge.call(methode, parameter)` | ruft eine Methode auf, Ergebnis als Promise. Parameter sind immer ein Objekt, notfalls `{}` |
| `bridge.on('context.changed', fn)` | meldet einen neuen Kontext, etwa bei Wechsel zu dunkler Darstellung. Rückgabe: Funktion zum Abmelden |
| `bridge.close()` | beendet die Brücke; danach scheitert jeder Aufruf mit `closed` |

Zeige Knöpfe erst nach `connect()`, etwa mit `hidden` im HTML: Vorher ist die Seite schon zu sehen, ein Tipp ginge aber verloren.

`connect()` funktioniert nur im Rahmen der App. Öffnest du die HTML-Datei direkt, kommt nach 10 Sekunden `timeout`.

### Ohne Testverein ausprobieren

```sh
python3 scripts/plugin.py serve mein-plugin
```

`serve` zeigt die Seiten deines Plugins unter `http://127.0.0.1:8400/` in einem nachgebauten clubforge. Es braucht nur Python, ist nur auf deinem Rechner erreichbar und vergisst beim Beenden alles. Rechts neben der Seite wählst du:

- eine von drei erfundenen Personen (Vereins-Admin, Mitglied mit allen Rollen, Mitglied ohne Rolle), ihre Rollen und ihre Zustimmung,
- dunkel oder hell, schmal oder breit, Deutsch oder Englisch,
- freiwillige Rechte, die Beschränkung auf eine Gruppe und Einstellungen, die die Seite bekommt (`page: true`) oder die eine Grenze nennt,
- einen Fehler für den nächsten Aufruf, etwa `offline`, `timeout` oder `conflict`.

Darunter steht jeder Aufruf mit seinem Ergebnis. Bei `invalid_record` nennt die Liste auch das Feld. Änderungen an Dateien und Manifest wirken nach dem Neuladen.

**Eigene Termine**, etwa für vergangene Monate, Absagen oder geteilte Serien, liest `serve` aus einer JSON-Datei; die eingebauten fallen dann weg:

```sh
python3 scripts/plugin.py serve mein-plugin --termine termine.json
```

```json
[
  { "title": "Schwimmen", "start_at": "2026-10-05T18:00", "end_at": "2026-10-05T19:30", "location": "Musterbad", "rudel_ids": ["Schwimmen"] },
  { "title": "Schwimmen", "start_at": "2026-10-12T18:00", "end_at": "2026-10-12T19:30", "cancelled_at": "2026-10-10T09:00", "cancel_reason": "Technik defekt" }
]
```

Die Felder heißen wie bei [`events.list`](#eventslist), Pflicht sind `title`, `start_at` und `end_at`. Zeiten ohne Zeitzone gelten in `Europe/Berlin`. In `rudel_ids` stehen `Laufen` oder `Schwimmen`. Gleicher Titel heißt gleiche `event_id`, wenn du keine angibst. Leg die Datei nicht in den Ordner des Plugins, sonst landet sie im Paket.

**Endgültig zählt nur der Testverein.** Kopfzeilen, Rahmen, Schemaprüfung und die Rechte an Datensätzen gleicht clubforge mit dem Server ab. Personen, Termine und Dialoge sind nachgebaut. Das fehlt oder ist anders:

| Im Nachbau | In clubforge |
|---|---|
| Wortfilter, Schreibsperre und Speichergrenzen gibt es nur als ausgelösten Fehler | gelten immer |
| Der Dienst fehlt: keine Webhooks, keine Karten. Tokens tragen keine gültige Unterschrift, dein Dienst muss sie ablehnen | echte Tokens |
| `events.list` liefert höchstens 3 Termine je Seite, damit fehlendes Blättern auffällt | höchstens 500 |
| `sync: true` verhält sich wie der Zugriff über die Brücke | Datensätze liegen auch auf den Geräten |
| Mit [`private_group`](../konzepte.md#plugin-für-eine-einzelne-gruppe) ist es immer die Gruppe Schwimmen: Ada leitet, Otto gehört dazu, Mia nicht. Verknüpfte Datensätze bekommen einen erfundenen Pfad | die gewählte Gruppe, mit echten Terminen und Zusagen |
| `documents.put` legt nichts ab: `state` ist immer `off`, `documents.read` liefert ein leeres PDF, den Aufbau von `content` prüft `serve` nur grob | echtes PDF und Ablage im gewählten Ordner |
| Bilder bleiben, wie sie sind, auch bei `preview` | als WebP, mit kleiner Fassung |
| Zahlen aus `stats.series` und `stats.commitments` sind erfunden | aus den Zu- und Absagen des Vereins |
| Freigabe für einzelne Personen, private Gruppen und Updates fehlen | siehe [Konzepte](../konzepte.md) |
| Das Manifest prüft nur `--quick` | voller Prüfer |

## Fehler behandeln

Jeder Fehler ist ein `BridgeError` mit `code`. Der Text in `message` ist für dich gedacht, nicht für Mitglieder.

```js
try {
  await bridge.call('records.put', { collection: 'antworten', owner: { type: 'member' }, data: { kommt: 'ja' } });
} catch (e) {
  if (!(e instanceof BridgeError)) throw e;
  if (e.code === 'consent_required') await bridge.call('identity.token', {}); // danach noch einmal speichern
  else if (e.code === 'offline') console.log('Später noch einmal versuchen');
  else if (e.code === 'rejected') console.log('Abgelehnt:', e.details?.problem);
  else throw e;
}
```

**Nach `offline` und `timeout` ist offen, ob gespeichert wurde.** Vielleicht ging nur die Antwort verloren. Deshalb:

- **Angelegt:** Gib beim Anlegen einen [`key`](#anlegen-ohne-doppel) mit und wiederhole mit demselben. Ohne `key` entsteht dabei ein zweiter Datensatz. (Bricht die Verbindung ab, wiederholt die App den Aufruf einmal selbst; das erzeugt nie ein Doppel.)
- **Geändert:** mit `version` wiederholen. War die Änderung schon gespeichert, kommt `conflict`; dann neu lesen und vergleichen.
- **Gelöscht:** wiederholen. `not_found` heißt, dass der Datensatz weg ist.

Alle Codes und was jeweils zu tun ist, stehen unter [Fehlercodes](fehlercodes.md#brücke). Bei jeder Methode möglich sind `invalid_params`, `offline`, `timeout`, `rate_limited`, `unavailable` (Plugin oder Modul
abgeschaltet), `closed` und `internal`. Unten stehen nur die besonderen.

## Methoden im Überblick

<!-- erzeugt: methoden -->
| Methode | Recht | Auch bei `identity: none` | Öffnet einen Dialog |
| --- | --- | --- | --- |
| [`context.get`](#contextget) | – | ja | nein |
| [`identity.token`](#identitytoken) | – | nein | ja |
| [`access.token`](#accesstoken) | – | nur dort | nein |
| [`records.list`](#recordslist) | – | nein | nein |
| [`records.get`](#recordsget) | – | nein | nein |
| [`records.put`](#recordsput) | – | nein | nein |
| [`records.delete`](#recordsdelete) | – | nein | nein |
| [`files.upload`](#filesupload) | – | nein | nein |
| [`files.read`](#filesread) | – | nein | nein |
| [`events.list`](#eventslist) | `events:read` | nein | nein |
| [`members.search`](#memberssearch) | `members:read` | nein | nein |
| [`members.check`](#memberscheck) | `members:checks` | nein | nein |
| [`notify.send`](#notifysend) | – | nein | nein |
| [`documents.put`](#documentsput) | `documents:write` | nein | nein |
| [`documents.status`](#documentsstatus) | `documents:write` | nein | nein |
| [`documents.read`](#documentsread) | `documents:write` | nein | nein |
| [`groups.list`](#groupslist) | `groups:read` | nein | nein |
| [`stats.series`](#statsseries) | `stats:read` | nein | nein |
| [`stats.commitments`](#statscommitments) | `stats:pseudonymous` | nein | nein |
| [`ui.toast`](#uitoast) | – | ja | nein |
| [`ui.share`](#uishare) | – | ja | ja |
| [`ui.resize`](#uiresize) | – | ja | nein |
| [`ui.navigate`](#uinavigate) | – | ja | nein |
| [`ui.openExternal`](#uiopenexternal) | – | ja | ja |
<!-- Ende erzeugt -->

Diese kennt das SDK schon, der Host antwortet aber mit `unavailable` (noch nicht verfügbar):

<!-- erzeugt: methoden-ohne-funktion -->
| Methode | Recht |
| --- | --- |
| `act.run` | `act:<command>` |
<!-- Ende erzeugt -->

## `context.get`

Sagt der Seite, in welcher Umgebung sie läuft: Sprache, Farben, Einstellungen. Rufe es als Erstes auf.
Bei `identity: none` kommen nur `plugin`, `locale`, `theme` und `settings`: Schon `page` oder `target` könnten verraten, wer schreibt.

<!-- erzeugt: methode context.get -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: nein.

**Parameter**: keine, übergib `{}`.

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `plugin.id` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` aus dem Manifest |
| `plugin.version` | ja | Text, höchstens 40 Zeichen | Laufende Version des Plugins |
| `locale` | ja | `de` \| `en` | Sprache der App |
| `theme.dark` | ja | `true` \| `false` | Dunkle Darstellung |
| `theme.colors.{bg, surface, text, muted, border, primary, onPrimary, danger}` | ja | Farbe | Farben des Vereins für diese Darstellung, `#rrggbb` |
| `page` | nein | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` der offenen Seite |
| `slot` | nein | Text, höchstens 40 Zeichen | Stelle; fehlt heute immer |
| `viewport` | nein | Objekt | Größe; fehlt heute immer |
| `subject` | nein | Objekt | Objekt der Stelle; fehlt heute immer |
| `group` | nein | Objekt | Gruppe des Plugins, nur mit `private_group` |
| `group.id` | ja | UUID | Für `owner: { type: 'rudel', id }` |
| `group.name` | ja | Text, höchstens 200 Zeichen | Name der Gruppe |
| `group.admin` | ja | `true` \| `false` | Die Person ist Admin der Gruppe oder des Vereins |
| `target` | nein | Text, 1 bis 100 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Wert aus `?target=` in der Adresse der Seite |
| `settings` | nein | Objekt | Einstellungen mit `page: true`, Schlüssel → Wert |
<!-- Ende erzeugt -->

```js
const { theme, settings, target } = await bridge.call('context.get', {});
document.body.style.background = theme.colors.bg;
document.body.style.color = theme.colors.text;
if (target) console.log('Gewünschter Eintrag:', target); // kommt aus einem Link, also prüfen
console.log(settings?.ansprechpartner);
```

## `identity.token`

Holt ein Plugin-Token, mit dem dein Dienst die Person erkennt. Beim ersten Mal fragt die App nach der Zustimmung. Auch ohne Dienst brauchst du die Methode: Erst nach der Zustimmung
weiß die Seite, was „meins“ ist.

Das Token gilt fünf Minuten. Hole es vor jeder Anfrage an den Dienst neu, statt es aufzuheben; nach der Zustimmung kommt es ohne Dialog.

<!-- erzeugt: methode identity.token -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: beim ersten Mal, dann wartet der Aufruf bis zu 10 Minuten, sonst 15 Sekunden; danach kommt `timeout`.

**Parameter**: keine, übergib `{}`.

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `token` | ja | Text, höchstens 4.000 Zeichen | Plugin-Token für deinen Dienst |
| `expires_at` | ja | Zeitpunkt mit Zeitzone | Ablauf |
<!-- Ende erzeugt -->

Besondere Fehler: `consent_denied` (Nein; bis zum Neuladen fragt die App nicht wieder), `busy` (ein Dialog ist schon offen), `timeout`.

```js
const { token } = await bridge.call('identity.token', {});
const answer = await fetch('https://dienst.example.org/meine-daten', { headers: { Authorization: `Bearer ${token}` } });
console.log(answer.status);
```

Inhalt und Prüfung des Tokens: [Plugin-Token prüfen](dienst.md#plugin-token-prüfen).

## `access.token`

Nur bei `identity: none`. Weist gegenüber dem Dienst nach, dass die Anfrage aus dem Verein kommt, ohne zu sagen, von wem. Das Token gilt ein bis zwei Stunden und ist in dieser Zeit für alle gleich.
Bei `identity: required` antwortet die Brücke mit `unavailable`.

<!-- erzeugt: methode access.token -->
Recht: keines. Bei `identity: none`: nur dort. Dialog der App: nein.

**Parameter**: keine, übergib `{}`.

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `token` | ja | Text, höchstens 4.000 Zeichen | Nachweis ohne Person für deinen Dienst |
| `expires_at` | ja | Zeitpunkt mit Zeitzone | Ablauf |
<!-- Ende erzeugt -->

```js
const { token } = await bridge.call('access.token', {});
await fetch('https://dienst.example.org/kummerkasten', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ text: 'Die Umkleide ist zu kalt.' }),
});
```

## `records.list`

Liest eine Sammlung, neueste zuerst. Was die Person nicht lesen darf, fehlt ohne Hinweis.

<!-- erzeugt: methode records.list -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `owner` | nein | Objekt | Nur Datensätze an diesem Besitzer; `{type: 'member'}` ohne `id` meint die Person selbst |
| `owner.type` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Art des Besitzers, wie im Manifest |
| `owner.id` | nein | UUID | ID des Objekts, bei `member` die Kennung; fehlt bei `club` |
| `mine` | nein | `true` \| `false` | `true`: nur eigene; sonst alle, die die Person lesen darf |
| `cursor` | nein | Text, 1 bis 500 Zeichen | `next_cursor` der vorigen Antwort |
| `limit` | nein | Ganzzahl, 1 bis 200 | Höchstzahl; Vorgabe 50 |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `records` | ja | Liste, höchstens 200 | Neueste zuerst |
| `records[].id` | ja | UUID | ID |
| `records[].collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `records[].owner` | ja | Objekt | Woran der Datensatz hängt |
| `records[].owner.type` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Art des Besitzers, wie im Manifest |
| `records[].owner.id` | nein | UUID oder `null` | ID des Objekts, bei `member` die Kennung; fehlt bei `club` |
| `records[].author` | ja | UUID oder `null` | Kennung der Person, die angelegt hat; `null` beim Dienst und ohne Zustimmung dieser Person |
| `records[].mine` | ja | `true` \| `false` oder `null` | Von der Person selbst angelegt; `null` ohne ihre Zustimmung |
| `records[].data` | ja | Objekt | Inhalt nach dem Schema der Sammlung |
| `records[].version` | ja | Ganzzahl, 1 bis 2^31 − 1 | Zählt bei jeder Änderung hoch |
| `records[].created_at` | ja | Zeitpunkt mit Zeitzone | Angelegt |
| `records[].updated_at` | ja | Zeitpunkt mit Zeitzone | Zuletzt geändert |
| `records[].files` | nein | Liste, höchstens 20 | Dateien, die der Datensatz nennt; nur bei Sammlungen mit `files` |
| `records[].files[].id` | ja | UUID | Steht so im Feld mit `format: file` |
| `records[].files[].name` | ja | Text, höchstens 200 Zeichen | Name beim Hochladen |
| `records[].files[].kind` | ja | `image` \| `file` | `image`: Bild, mit kleiner Fassung (`preview`). `file`: alles andere |
| `records[].files[].mime` | ja | Text, höchstens 100 Zeichen | Typ nach dem Bereinigen; Bilder immer `image/webp` |
| `records[].files[].size` | ja | Ganzzahl, höchstens 1.000.000.000 | Bytes nach dem Bereinigen |
| `records[].files[].width` | ja | Ganzzahl, höchstens 100.000 oder `null` | Breite in Pixeln, nur bei Bildern |
| `records[].files[].height` | ja | Ganzzahl, höchstens 100.000 oder `null` | Höhe in Pixeln, nur bei Bildern |
| `records[].name` | nein | Text, höchstens 200 Zeichen | Wer eingetragen ist; nur in Sammlungen mit `link.kind` = `signup` |
| `records[].event` | nein | Objekt | Termin zur Veranstaltung, sobald ihr Tag feststeht; nur mit `link.kind` = `event` |
| `records[].event.path` | ja | Text, höchstens 200 Zeichen | Für `ui.navigate` |
| `records[].event.cancelled` | ja | `true` \| `false` | Der Termin ist abgesagt |
| `next_cursor` | ja | Text, 1 bis 500 Zeichen oder `null` | Für die nächste Seite; `null` am Ende |
<!-- Ende erzeugt -->

Besondere Fehler: `consent_required` beim Filter `mine`, bei `{ type: 'member' }` ohne `id` und bei Sammlungen, die die Person nur als sie selbst liest; `not_found` (Sammlung unbekannt).

```js
let cursor;
do {
  const page = await bridge.call('records.list', { collection: 'antworten', limit: 200, ...(cursor ? { cursor } : {}) });
  for (const r of page.records) console.log(r.id, r.data);
  cursor = page.next_cursor;
} while (cursor);
```

## `records.get`

Liest einen Datensatz.

<!-- erzeugt: methode records.get -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `id` | ja | UUID | Datensatz |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | UUID | ID |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `owner` | ja | Objekt | Woran der Datensatz hängt |
| `owner.type` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Art des Besitzers, wie im Manifest |
| `owner.id` | nein | UUID oder `null` | ID des Objekts, bei `member` die Kennung; fehlt bei `club` |
| `author` | ja | UUID oder `null` | Kennung der Person, die angelegt hat; `null` beim Dienst und ohne Zustimmung dieser Person |
| `mine` | ja | `true` \| `false` oder `null` | Von der Person selbst angelegt; `null` ohne ihre Zustimmung |
| `data` | ja | Objekt | Inhalt nach dem Schema der Sammlung |
| `version` | ja | Ganzzahl, 1 bis 2^31 − 1 | Zählt bei jeder Änderung hoch |
| `created_at` | ja | Zeitpunkt mit Zeitzone | Angelegt |
| `updated_at` | ja | Zeitpunkt mit Zeitzone | Zuletzt geändert |
| `files` | nein | Liste, höchstens 20 | Dateien, die der Datensatz nennt; nur bei Sammlungen mit `files` |
| `files[].id` | ja | UUID | Steht so im Feld mit `format: file` |
| `files[].name` | ja | Text, höchstens 200 Zeichen | Name beim Hochladen |
| `files[].kind` | ja | `image` \| `file` | `image`: Bild, mit kleiner Fassung (`preview`). `file`: alles andere |
| `files[].mime` | ja | Text, höchstens 100 Zeichen | Typ nach dem Bereinigen; Bilder immer `image/webp` |
| `files[].size` | ja | Ganzzahl, höchstens 1.000.000.000 | Bytes nach dem Bereinigen |
| `files[].width` | ja | Ganzzahl, höchstens 100.000 oder `null` | Breite in Pixeln, nur bei Bildern |
| `files[].height` | ja | Ganzzahl, höchstens 100.000 oder `null` | Höhe in Pixeln, nur bei Bildern |
| `name` | nein | Text, höchstens 200 Zeichen | Wer eingetragen ist; nur in Sammlungen mit `link.kind` = `signup` |
| `event` | nein | Objekt | Termin zur Veranstaltung, sobald ihr Tag feststeht; nur mit `link.kind` = `event` |
| `event.path` | ja | Text, höchstens 200 Zeichen | Für `ui.navigate` |
| `event.cancelled` | ja | `true` \| `false` | Der Termin ist abgesagt |
<!-- Ende erzeugt -->

Besondere Fehler: `not_found` (gibt es nicht, oder die Person darf ihn nicht lesen), `consent_required` wie bei `records.list`.

```js
const r = await bridge.call('records.get', { collection: 'antworten', id: '01990000-0000-7000-8000-000000000001' });
console.log(r.version, r.data);
```

## `records.put`

Legt einen Datensatz an (ohne `id`) oder ersetzt einen vorhandenen (mit `id`). `data` ersetzt den ganzen Inhalt: Gib auch Felder mit, die sich nicht ändern.

<!-- erzeugt: methode records.put -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `owner` | ja | Objekt | Woran der Datensatz hängt |
| `owner.type` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Art des Besitzers, wie im Manifest |
| `owner.id` | nein | UUID oder `null` | ID des Objekts, bei `member` die Kennung; fehlt bei `club` |
| `data` | ja | Objekt | Inhalt nach dem Schema der Sammlung |
| `id` | nein | UUID | Vorhandener Datensatz; ohne `id` entsteht ein neuer |
| `key` | nein | Text, 1 bis 64 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Nur beim Anlegen: Mit demselben `key` entsteht kein zweiter Datensatz |
| `version` | nein | Ganzzahl, 1 bis 2^31 − 1 | Zuletzt gelesene Version; weicht sie ab, kommt `conflict` |

**Ergebnis**: der Datensatz wie bei [`records.get`](#recordsget).
<!-- Ende erzeugt -->

- **Anlegen:** `owner` nennt, woran der Datensatz hängt; die Art muss zur Sammlung passen. „An mir selbst“ ist `{ type: 'member' }` ohne `id` und braucht die Zustimmung.
- **Ändern:** Gib `owner` so zurück, wie er kam, auch mit `id: null`. Er lässt sich nicht ändern. Mit `version` überschreibst du keine fremde Änderung.
- Steht in einem Personenfeld `null`, weil die Person nicht genannt werden darf, und du schickst `null` zurück, bleibt die Person gespeichert.

### Anlegen ohne Doppel

Erzeuge `key`, wenn das Formular aufgeht, und behalte ihn, bis gespeichert ist. Für den nächsten Datensatz nimmst du einen neuen.

```js
let key = crypto.randomUUID();

async function save(data) {
  try {
    await bridge.call('records.put', { collection: 'antworten', owner: { type: 'club' }, data, key });
  } catch (e) {
    if (e.details?.problem !== 'record_id_taken') throw e; // dieser ist schon angelegt
  }
  key = crypto.randomUUID();
}
```

Schlägt `save` mit `offline` oder `timeout` fehl, darf die Person den Knopf einfach noch einmal drücken.

- Derselbe `key` meint denselben Datensatz nur für dieselbe Person und dieselbe Sammlung. Ob jemand anderes ihn benutzt hat, erfährst du nie.
- **Mit Zustimmung** gilt er auch nach dem Neuladen der Seite, und du bekommst den vorhandenen Datensatz zurück. **Ohne Zustimmung** gilt er nur, solange die Seite offen ist, und statt des Datensatzes kommt `record_id_taken`. Sonst könntest du die Person daran wiedererkennen.
- Darf die Person den Datensatz selbst nicht lesen, etwa bei `read: ["role:kasse"]`, kommt bei jeder Wiederholung `record_id_taken`, egal mit welchem Inhalt. Sonst ließe sich erraten, was andere daran geändert haben. Nur solange die Seite offen ist, meldet die App bei anderem Inhalt noch `record_key_used`. Dass sich am eigenen Datensatz etwas getan hat, kann die Seite trotzdem merken: `conflict` beim Ändern mit `version` heißt geändert, ein erneutes Anlegen, das klappt, heißt gelöscht. Was sich geändert hat, erfährt sie nicht.
- Mit anderem Inhalt kommt sonst `record_key_used`, und nichts ändert sich. Der erste Versuch kann also gespeichert sein: neu lesen und den Datensatz mit `id` ändern.
- Ist der Datensatz gelöscht, legt derselbe `key` einen neuen an. Bei Sammlungen mit `sync: true` kommt 30 Tage lang `record_key_used`.
- Die ID eines Datensatzes, der mit `key` und Zustimmung angelegt wurde, ist eine UUID der Version 8, sonst Version 7. Wer die ID sieht, erkennt daran, dass die Person beim Anlegen zugestimmt hatte, aber nicht, wer es war.
- Mit `id` zusammen kommt `invalid_params`: Beim Ändern schützt `version`.
- Eine ältere App oder ein älteres clubforge kennt `key` nicht und antwortet mit `invalid_params`. Gespeichert ist dann nichts; versuche es ohne `key`.

Besondere Fehler:

| Code | Bedeutung |
|---|---|
| `conflict` | inzwischen geändert: neu lesen, zusammenführen, noch einmal speichern |
| `consent_required` | „an mir selbst“ ohne Zustimmung, oder die Sammlung hat eine Grenze mit `author: true` |
| `forbidden` | die Person darf hier nicht schreiben |
| `quota_exceeded` | [Speichergrenze](grenzwerte.md) erreicht |
| `offline`, `timeout` | [vielleicht trotzdem gespeichert](#fehler-behandeln): mit demselben `key` wiederholen |
| `rejected`, `details.problem` = `invalid_record` | passt nicht zum Schema. Welches Feld, sagt die Brücke nicht; prüfe Eingaben selbst. Beim Entwickeln nennt es [`serve`](#ohne-testverein-ausprobieren) |
| `rejected`, `invalid_owner` | diesen Besitzer gibt es nicht, oder er ist hier nicht erlaubt |
| `rejected`, `unknown_person` | ein [Personenfeld](sammlungen.md#schema) nennt eine Kennung, die das Plugin nicht kennt |
| `rejected`, `unknown_event`, `invalid_period` | nur bei [verknüpften Sammlungen](sammlungen.md#verknüpfte-sammlungen): Veranstaltung weg, oder Tag und Uhrzeit passen nicht zusammen |
| `rejected`, `unknown_file` | eine [Datei](sammlungen.md#dateien) ist abgelaufen, hängt an einem anderen Datensatz oder jemand anders hat sie hochgeladen. Gespeichert ist nichts |
| `rejected`, `limit_reached` | eine [Grenze](sammlungen.md#wenn-nichts-mehr-frei-ist) der Sammlung ist erreicht; `details.limit` nennt sie |
| `rejected`, `record_id_taken` | bei einer Wiederholung ohne Zustimmung oder ohne Leserecht: Der Datensatz **ist** angelegt. Als Erfolg behandeln |
| `rejected`, `record_key_used` | [`key`](#anlegen-ohne-doppel) schon mit anderem Inhalt benutzt oder der Datensatz ist gelöscht |
| `rejected`, `limited_to_groups` | Plugin nur für Gruppen freigegeben und die Sammlung hat `owner: club`: [niemand darf schreiben](../konzepte.md#beschränkung-auf-gruppen). Ältere clubforge melden `forbidden` |
| `rejected`, `blocked_word`, `muted`, `rules_not_accepted` | Wortfilter, Schreibsperre oder unbestätigte Verhaltensregeln, nur wo andere Mitglieder mitlesen |

```js
const { records } = await bridge.call('records.list', { collection: 'antworten', mine: true });
const [mine] = records;
if (mine) {
  await bridge.call('records.put', { collection: 'antworten', id: mine.id, owner: mine.owner, version: mine.version, data: { ...mine.data, kommt: 'nein' } });
} else {
  await bridge.call('records.put', { collection: 'antworten', owner: { type: 'member' }, data: { kommt: 'nein' } });
}
```

## `records.delete`

Löscht einen Datensatz. Selbst Angelegtes darf die Person immer löschen, sobald sie zugestimmt hat.

<!-- erzeugt: methode records.delete -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `id` | ja | UUID | Datensatz |
| `version` | nein | Ganzzahl, 1 bis 2^31 − 1 | Zuletzt gelesene Version; weicht sie ab, kommt `conflict` |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

Besondere Fehler: `not_found`, `forbidden`, `conflict`; `rejected` mit `decline_closed` bei einer [Eintragung](sammlungen.md#eintragung) nach der Frist, `details.days` nennt ihre Tage (ab 0.9.2).

```js
await bridge.call('records.delete', { collection: 'antworten', id: '01990000-0000-7000-8000-000000000001' });
```

## `files.upload`

Lädt eine Datei hoch, für ein Feld mit [`format: file`](sammlungen.md#dateien). Sie gehört erst zu einem Datensatz, wenn `records.put` ihre `id` speichert; sonst verschwindet sie nach 24 Stunden.

<!-- erzeugt: methode files.upload -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `name` | ja | Text, 1 bis 200 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Name der Datei, wie ihn andere sehen |
| `data` | ja | `ArrayBuffer`, höchstens 20 MB | Inhalt |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | UUID | ID |
| `name` | ja | Text, höchstens 200 Zeichen | Name |
| `kind` | ja | `image` \| `file` | `image`: Bild, mit kleiner Fassung (`preview`). `file`: alles andere |
| `mime` | ja | Text, höchstens 100 Zeichen | Typ nach dem Bereinigen; Bilder immer `image/webp` |
| `size` | ja | Ganzzahl, höchstens 1.000.000.000 | Bytes nach dem Bereinigen |
| `width` | ja | Ganzzahl, höchstens 100.000 oder `null` | Breite in Pixeln, nur bei Bildern |
| `height` | ja | Ganzzahl, höchstens 100.000 oder `null` | Höhe in Pixeln, nur bei Bildern |
<!-- Ende erzeugt -->

`data` ist der Inhalt als `ArrayBuffer`, nicht als `File`, `Blob` oder Text. Der Aufruf hat fünf Minuten Zeit statt der üblichen Frist.

```js
const [file] = document.querySelector('input').files; // <input type="file">
await bridge.call('identity.token', {}); // fragt nach der Zustimmung, falls sie fehlt
const { id } = await bridge.call('files.upload', { collection: 'belege', name: file.name, data: await file.arrayBuffer() });
await bridge.call('records.put', { collection: 'belege', owner: { type: 'club' }, data: { zweck: 'Bälle', dateien: [id] } });
```

Besondere Fehler:

| Code | Bedeutung |
|---|---|
| `consent_required` | die Person hat nicht zugestimmt |
| `forbidden` | sie darf in dieser Sammlung nichts schreiben |
| `quota_exceeded` | der [Platz](grenzwerte.md#dateien-an-datensätzen) des Plugins oder der Person darin ist voll |
| `unavailable` | der Verein hat keinen Objektspeicher |
| `invalid_params` | kein `ArrayBuffer`, leer oder über 20 MB |
| `rejected`, `unsupported_type` | diese Art nimmt die Sammlung nicht an; es zählt der Inhalt, nicht die Endung |
| `rejected`, `too_large` | größer als `files.max_mb`, Bilder größer als 10 MB |
| `rejected`, `no_files` | die Sammlung hat kein `files` |
| `rejected`, `upload_quota` | die Person hat gerade zu viel hochgeladen, über alle Plugins und Chats: später noch einmal |

## `files.read`

Holt den Inhalt einer Datei, die ein Datensatz nennt.

<!-- erzeugt: methode files.read -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | Name der Sammlung |
| `record` | ja | UUID | Datensatz, der die Datei nennt |
| `id` | ja | UUID | `id` der Datei |
| `variant` | nein | `full` \| `preview` | `preview`: kleine Fassung, nur bei Bildern. Vorgabe `full` |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `data` | ja | `ArrayBuffer`, höchstens 20 MB | Inhalt |
| `mime` | ja | Text, höchstens 100 Zeichen | Typ, für `new Blob([data], { type: mime })` |
<!-- Ende erzeugt -->

```js
const { records: [record] } = await bridge.call('records.list', { collection: 'belege', limit: 1 });
const { data, mime } = await bridge.call('files.read', { collection: 'belege', record: record.id, id: record.files[0].id, variant: 'preview' });
const url = URL.createObjectURL(new Blob([data], { type: mime }));
image.src = url;
image.onload = () => URL.revokeObjectURL(url);
```

`preview` gibt es nur bei `kind: 'image'`. Ein PDF zeigst du nicht im Rahmen an, sondern bietest es zum Speichern an, siehe [Dateien herunterladen](../konzepte.md#abschottung).

Besondere Fehler: `not_found`: den Datensatz gibt es nicht, die Person darf ihn nicht lesen, oder er nennt die Datei nicht.

## `events.list`

Liest Einzeltermine in einem Zeitraum: vereinsweite und solche nicht privater Gruppen, soweit die Person sie sieht. Wer zugesagt hat, steht nicht dabei, nur die Zahlen.

**Eine Rolle im Plugin zeigt keine weiteren Termine.** Ohne `club` sieht die Person vereinsweite Termine, die ihrer eigenen Gruppen und solche, an denen sie beteiligt ist (angelegt, verantwortlich, Zu- oder Absage, Mitfahrt). Wer nicht in der Schwimmgruppe ist, bekommt deren Termine nicht, auch nicht als Kasse. Wertet deine Seite Termine mehrerer Gruppen aus, muss die Person in diesen Gruppen sein. Fehlt etwas, schreib „nicht zu sehen“ statt „gibt es nicht“.

<!-- erzeugt: methode events.list -->
Recht: `events:read`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `from` | ja | Zeitpunkt mit Zeitzone | Beginn, eingeschlossen |
| `to` | ja | Zeitpunkt mit Zeitzone | Ende, ausgeschlossen; höchstens 400 Tage nach `from` |
| `cursor` | nein | Text, 1 bis 500 Zeichen | `next_cursor` der vorigen Antwort |
| `responsibles` | nein | `true` \| `false` | `true`: auch die Verantwortlichen; braucht `members:read` und die Zustimmung der Person |
| `club` | nein | `true` \| `false` | `true`: auch Termine von Gruppen, in denen die Person nicht ist; braucht `events:read:club` |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `occurrences` | ja | Liste, höchstens 1.000 | Einzeltermine nach Beginn, höchstens 500 je Antwort |
| `occurrences[].id` | ja | UUID | ID |
| `occurrences[].event_id` | ja | UUID | Termin oder Serie, zu der er gehört |
| `occurrences[].title` | ja | Text, höchstens 200 Zeichen | Titel |
| `occurrences[].start_at` | ja | Zeitpunkt mit Zeitzone | Beginn |
| `occurrences[].end_at` | ja | Zeitpunkt mit Zeitzone | Ende |
| `occurrences[].all_day` | ja | `true` \| `false` | Ganztägig |
| `occurrences[].location` | ja | Text, höchstens 200 Zeichen oder `null` | Ort |
| `occurrences[].cancelled_at` | ja | Zeitpunkt mit Zeitzone oder `null` | Abgesagt am |
| `occurrences[].cancel_reason` | ja | Text, höchstens 1.000 Zeichen oder `null` | Grund der Absage |
| `occurrences[].rudel_ids` | ja | Liste aus UUID, höchstens 100 | Nicht private Gruppen des Termins |
| `occurrences[].capacity` | ja | Ganzzahl, höchstens 1.000.000 oder `null` | Plätze; `null` ohne Grenze |
| `occurrences[].going` | ja | Ganzzahl, höchstens 1.000.000 | Zusagen |
| `occurrences[].maybe` | ja | Ganzzahl, höchstens 1.000.000 | Antworten „vielleicht“ |
| `occurrences[].waitlist` | ja | Ganzzahl, höchstens 1.000.000 | Personen auf der Warteliste |
| `occurrences[].responsibles` | nein | Liste, höchstens 200 | Verantwortliche des Termins oder seiner Serie, nur auf Wunsch |
| `occurrences[].responsibles[].person` | ja | UUID oder `null` | Kennung; `null`, solange die gefundene Person nicht zugestimmt hat |
| `occurrences[].responsibles[].display_name` | ja | Text, höchstens 200 Zeichen | Anzeigename |
| `next_cursor` | ja | Text, 1 bis 500 Zeichen oder `null` | Für die nächste Seite; `null` am Ende |
<!-- Ende erzeugt -->

`end_at` ist immer ausgeschlossen. Ein ganztägiger Termin (`all_day`), der um 0 Uhr beginnt, endet um 0 Uhr des Folgetags. Der letzte Tag ist deshalb der Tag eine Sekunde vor `end_at`, gerechnet in der Zeitzone des Vereins (`Europe/Berlin`):

```js
const day = (time) => new Date(time).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });
const firstDay = (o) => day(o.start_at);
const lastDay = (o) => day(Math.max(Date.parse(o.start_at), Date.parse(o.end_at) - 1000));
```

**Welche Termine da sind:** Vergangene und abgesagte bleiben ohne Frist erhalten, `cancelled_at` und `cancel_reason` nennen die Absage. Gelöschte fehlen ganz, einzeln oder mit ihrer Serie. Serien rechnet clubforge 18 Monate voraus.

**Woran du eine Serie erkennst:** an `event_id`, nicht am Titel; er darf sich ändern. Ändert jemand eine Serie mit „ab hier alle“, teilt clubforge sie: Die Termine ab dort behalten ihre `id`, bekommen aber eine neue `event_id`. Speicherst du eine Serie, lass mehrere `event_id` zu und weise auf neue Serien mit gleichem Titel hin, statt sie still zu übergehen.

Verlass dich nicht auf Mitternacht: clubforge erzwingt sie bei ganztägigen Terminen nicht. Zeige dort nur Tage an, keine Uhrzeiten.

**Verantwortliche** kommen nur mit `responsibles: true`. Dann gilt dasselbe wie bei [`members.search`](#memberssearch): Das Plugin braucht `members:read`, und die Person, die die Seite benutzt, muss zugestimmt haben. Der Name steht immer da, die Kennung nur bei Verantwortlichen, die selbst zugestimmt haben.

**Termine des ganzen Vereins** kommen mit `club: true`, etwa wenn die Kasse eine Rechnung gegen die Termine aller Gruppen prüft. Dafür braucht das Plugin `events:read:club`, und der Vereins-Admin muss es auf eine Auswahl beschränken, zum Beispiel auf eine Vereinsrolle. Ist es für alle freigegeben, kommt `rejected` mit `open_to_everyone`: Sonst sähe jedes Mitglied darüber Termine fremder Gruppen. Termine nur an private Gruppen fehlen immer. Gibt es seit 0.8.3; setz `min_clubforge` entsprechend, ältere Fassungen melden `invalid_params`.

Besondere Fehler: `missing_scope`; `consent_required` nur mit `responsibles`; `rejected` mit `open_to_everyone` nur mit `club`; `rejected` mit `invalid_query` bei einem Zeitraum über 400 Tage.

```js
const from = new Date();
const to = new Date(from.getTime() + 30 * 86_400_000);
let cursor;
do {
  const page = await bridge.call('events.list', { from: from.toISOString(), to: to.toISOString(), ...(cursor ? { cursor } : {}) });
  for (const o of page.occurrences) if (!o.cancelled_at) console.log(o.start_at, o.title, o.going);
  cursor = page.next_cursor;
} while (cursor);
```

## `members.search`

Sucht Mitglieder nach Namen, etwa um jemanden in ein Feld einzutragen. Die suchende Person muss zugestimmt haben.

<!-- erzeugt: methode members.search -->
Recht: `members:read`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `query` | ja | Text, 2 bis 100 Zeichen | Teil des Namens |
| `limit` | nein | Ganzzahl, 1 bis 50 | Höchstzahl; Vorgabe 20 |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `members` | ja | Liste, höchstens 50 | Treffer |
| `members[].person` | ja | UUID oder `null` | Kennung; `null`, solange die gefundene Person nicht zugestimmt hat |
| `members[].display_name` | ja | Text, höchstens 200 Zeichen | Anzeigename |
<!-- Ende erzeugt -->

Der Name steht immer da, die Kennung nur bei Personen, die dem Plugin zugestimmt haben. Ohne Kennung lässt sich niemand in einem Datensatz speichern.

Besondere Fehler: `missing_scope`, `consent_required`.

```js
const { members } = await bridge.call('members.search', { query: 'Mia', limit: 10 });
const usable = members.filter((m) => m.person !== null);
console.log(usable.map((m) => m.display_name));
```

## `members.check`

Beantwortet je Person, ob sie eine Bedingung zu Alter oder Geschlecht erfüllt, etwa für eine Frauen- oder Mastersliga. Die Bedingungen stehen fest im Manifest unter
[`checks`](manifest.md#check). Geburtsdatum und Geschlecht selbst bekommt das Plugin nicht.

<!-- erzeugt: methode members.check -->
Recht: `members:checks`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `people` | ja | Liste aus UUID, höchstens 200 | Kennungen, etwa `author` aus Datensätzen |
| `year` | ja | Ganzzahl, 2.000 bis 2.200 | Laufendes oder nächstes Jahr; danach richtet sich das Alter |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `people` | ja | Liste, höchstens 200 | Je Kennung ein Eintrag, in der gefragten Reihenfolge |
| `people[].person` | ja | UUID | Die gefragte Kennung |
| `people[].fits` | ja | Liste aus Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$`, höchstens 5 | `id` der erfüllten Bedingungen |
| `people[].fails` | ja | Liste aus Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$`, höchstens 5 | `id` der nicht erfüllten; was in keiner Liste steht, ist unbekannt |
<!-- Ende erzeugt -->

**Unbekannt** heißt: Die Bedingung steht weder in `fits` noch in `fails`. Dann fehlt die Angabe im Verein, die Person hat nicht zugestimmt, oder die Kennung gehört niemandem in diesem Plugin.
Welcher Grund es ist, erfährt die Seite nicht. Behandle es nicht wie ein Nein, sondern lass die Auswahl offen.

- Das Alter ist das Jahr minus das Geburtsjahr, also das Alter am 31. Dezember.
- Gefragt werden darf nur nach dem laufenden und dem nächsten Jahr.
- Die Angaben kommen aus der Mitgliederquelle, sobald der Verein dort „Jahrgang und Geschlecht übernehmen“ einschaltet. Vorher ist alles unbekannt.
- Bei „divers“ bleibt eine Bedingung zum Geschlecht unbekannt.
- Zustimmen müssen die Personen, nach denen gefragt wird, nicht die fragende.

Besondere Fehler: `missing_scope`, `rejected` mit `invalid_query` bei einem anderen Jahr. Eine ältere clubforge-Version meldet `unknown_method`.

```js
const { records } = await bridge.call('records.list', { collection: 'meldungen' });
const people = [...new Set(records.flatMap((r) => (r.author ? [r.author] : [])))].slice(0, 200);
const answer = await bridge.call('members.check', { people, year: new Date().getFullYear() });
const notAllowed = answer.people.filter((p) => p.fails.includes('frauen')).map((p) => p.person);
console.log(notAllowed);
```

## `groups.list`

Liest Namen und IDs der nicht privaten Gruppen.

<!-- erzeugt: methode groups.list -->
Recht: `groups:read`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**: keine, übergib `{}`.

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `groups` | ja | Liste, höchstens 1.000 | Nicht private Gruppen |
| `groups[].id` | ja | UUID | ID |
| `groups[].name` | ja | Text, höchstens 200 Zeichen | Name |
<!-- Ende erzeugt -->

Besondere Fehler: `missing_scope`.

```js
const { groups } = await bridge.call('groups.list', {});
console.log(groups.map((g) => g.name));
```

## `stats.series`

Zählt Zu- und Absagen je Terminserie und Zeitraum, ab clubforge 0.8.7. Nur für Rollen aus [`stats.visible_to`](manifest.md#stats).

<!-- erzeugt: methode stats.series -->
Recht: `stats:read`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `period` | ja | `month` \| `quarter` \| `year` | Länge der Zeiträume |
| `from` | ja | Text, 4 bis 7 Zeichen, Muster `^\d{4}(-(0[1-9]\|1[0-2])\|-Q[1-4])?$` | Erster Zeitraum: `2026-10`, `2026-Q4` oder `2026`, passend zu `period` |
| `to` | ja | Text, 4 bis 7 Zeichen, Muster `^\d{4}(-(0[1-9]\|1[0-2])\|-Q[1-4])?$` | Letzter Zeitraum, eingeschlossen; muss vorbei sein |
| `rudel_id` | nein | UUID | Nur Serien dieser nicht privaten Gruppe |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `members` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Heutige Zahl der Mitglieder im Verein oder in `rudel_id` |
| `attendance` | ja | `true` \| `false` | Der Verein hakt Anwesenheit ab (Modul „Anwesenheit“) |
| `rows` | ja | Liste, höchstens 5.000 | Eine Zeile je Serie und Zeitraum |
| `rows[].event_id` | ja | UUID | Termin oder Serie, zu der er gehört |
| `rows[].title` | ja | Text, höchstens 200 Zeichen | Titel |
| `rows[].rudel_ids` | ja | Liste aus UUID, höchstens 100 | Nicht private Gruppen des Termins |
| `rows[].period` | ja | Text, 4 bis 7 Zeichen, Muster `^\d{4}(-(0[1-9]\|1[0-2])\|-Q[1-4])?$` | Zeitraum, in der Form von `from` |
| `rows[].occurrences` | ja | Ganzzahl, höchstens 1.000.000 | Termine, die stattfanden |
| `rows[].cancelled` | ja | Ganzzahl, höchstens 1.000.000 | Abgesagte Termine |
| `rows[].going` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Zusagen |
| `rows[].people` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Verschiedene Personen mit Zusage, auf Fünfer abgerundet |
| `rows[].declined_late` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Zusagen, die in den letzten 24 Stunden vor Beginn zurückgenommen wurden |
| `rows[].attended` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Als anwesend abgehakt |
| `rows[].occupancy` | ja | Ganzzahl, höchstens 100 oder `null` | Zusagen je Platz in Prozent, nur über Termine mit Platzgrenze, ohne Gäste |
| `rows[].decline_rate` | ja | Ganzzahl, höchstens 100 oder `null` | Absagen an allen Zu- und Absagen, in Prozent |
| `rows[].attendance_rate` | ja | Ganzzahl, höchstens 100 oder `null` | Anwesende an allen abgehakten, in Prozent |
| `rows[].lead_going` | ja | Ganzzahl, höchstens 3.650 oder `null` | Median der ganzen Tage zwischen Zusage und Beginn |
| `rows[].lead_declined` | ja | Ganzzahl, höchstens 3.650 oder `null` | Median der ganzen Tage zwischen Absage und Beginn |
| `totals` | ja | Liste, höchstens 500 | Alle Serien eines Zeitraums zusammen |
| `totals[].period` | ja | Text, 4 bis 7 Zeichen, Muster `^\d{4}(-(0[1-9]\|1[0-2])\|-Q[1-4])?$` | Zeitraum, in der Form von `from` |
| `totals[].occurrences` | ja | Ganzzahl, höchstens 1.000.000 | Termine, die stattfanden |
| `totals[].cancelled` | ja | Ganzzahl, höchstens 1.000.000 | Abgesagte Termine |
| `totals[].going` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Zusagen |
| `totals[].people` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Verschiedene Personen mit Zusage, auf Fünfer abgerundet |
| `totals[].declined_late` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Zusagen, die in den letzten 24 Stunden vor Beginn zurückgenommen wurden |
| `totals[].attended` | ja | Ganzzahl, höchstens 100.000.000 oder `null` | Als anwesend abgehakt |
| `totals[].occupancy` | ja | Ganzzahl, höchstens 100 oder `null` | Zusagen je Platz in Prozent, nur über Termine mit Platzgrenze, ohne Gäste |
| `totals[].decline_rate` | ja | Ganzzahl, höchstens 100 oder `null` | Absagen an allen Zu- und Absagen, in Prozent |
| `totals[].attendance_rate` | ja | Ganzzahl, höchstens 100 oder `null` | Anwesende an allen abgehakten, in Prozent |
| `totals[].lead_going` | ja | Ganzzahl, höchstens 3.650 oder `null` | Median der ganzen Tage zwischen Zusage und Beginn |
| `totals[].lead_declined` | ja | Ganzzahl, höchstens 3.650 oder `null` | Median der ganzen Tage zwischen Absage und Beginn |
| `totals[].omitted` | ja | Ganzzahl, höchstens 1.000.000 | Termine, deren Zahlen wegen der Fünf-Personen-Grenze fehlen |
<!-- Ende erzeugt -->

Aus den Zahlen lässt sich niemand ablesen, auch nicht durch Vergleichen zweier Abfragen:

- **Nur abgeschlossene Zeiträume** in der Zeitzone des Vereins, höchstens 36 Monate je Aufruf. Der laufende Monat fehlt; sag das auf deiner Seite.
- **`null` heißt „zu wenige Personen“, nicht 0.** Ein Wert erscheint, wenn in einem Monat mindestens fünf verschiedene Personen einer Serie dahinter
  stehen. Quartale, Jahre und `totals` enthalten nur die Monate, die auch einzeln zu sehen sind, und können deshalb zu klein sein.
- **Gerundet:** `people` auf Fünfer nach unten, Quoten auf Zehner. `people` lässt sich nicht addieren, nimm dafür `totals`.
- Quoten fehlen auch, wenn auf der Gegenseite weniger als fünf Personen stehen, etwa bei drei Absagen.
- Termine, die nur an private Gruppen gehen, kommen nirgends vor. Zusagen gibt es 24 Monate lang, den Verlauf (`lead_…`, `declined_late`)
  13 Monate; davor bleiben die Zahlen `null`.

Besondere Fehler: `missing_scope`; `forbidden` ohne passende Rolle; `rejected` mit
`period_open`, solange der Zeitraum läuft; `rejected` mit `invalid_query` bei einem zu langen oder falsch geschriebenen.

```js
const { rows, attendance } = await bridge.call('stats.series', { period: 'month', from: '2026-09', to: '2026-10' });
for (const r of rows) console.log(r.title, r.period, r.going ?? 'zu wenige Personen');
```

## `stats.commitments`

Liest den Verlauf der einzelnen Zu- und Absagen ohne Namen, ab clubforge 0.8.7. Nur für Rollen aus [`stats.visible_to`](manifest.md#stats).

<!-- erzeugt: methode stats.commitments -->
Recht: `stats:pseudonymous`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `from` | ja | Zeitpunkt mit Zeitzone | Beginn der Termine, eingeschlossen |
| `to` | ja | Zeitpunkt mit Zeitzone | Beginn der Termine, ausgeschlossen; höchstens 400 Tage nach `from` |
| `cursor` | nein | Text, 1 bis 500 Zeichen | `next_cursor` der vorigen Antwort |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `rows` | ja | Liste, höchstens 5.000 | Älteste Antwort zuerst |
| `rows[].person` | ja | UUID | Kennung nur für die Statistik, nie die aus dem Token |
| `rows[].occurrence_id` | ja | UUID | Einzeltermin |
| `rows[].event_id` | ja | UUID | Termin oder Serie, zu der er gehört |
| `rows[].status` | ja | `going` \| `maybe` \| `declined` \| `waitlist` \| `removed` | Neuer Stand; `removed`: Antwort entfernt, etwa beim Austritt |
| `rows[].previous` | ja | Text, höchstens 20 Zeichen oder `null` | Stand davor; `null` bei der ersten Antwort |
| `rows[].at` | ja | Zeitpunkt mit Zeitzone | Zeitpunkt der Antwort |
| `rows[].name` | nein | Text, höchstens 200 Zeichen | Vorgesehen; fehlt heute immer |
| `next_cursor` | ja | Text, 1 bis 500 Zeichen oder `null` | Für die nächste Seite; `null` am Ende |
| `restricted` | ja | Ganzzahl, höchstens 1.000.000 | Termine im Zeitraum, die fehlen, weil nur Verantwortliche ihre Teilnehmerliste sehen |
<!-- Ende erzeugt -->

Die Kennung in `person` bleibt bei jedem Aufruf gleich, gilt aber nur hier: Mit `identity.token` oder einem Datensatz lässt sie sich nicht verbinden.
Darum gibt es dieses Recht nie zusammen mit `commitments:read`. Wer den Verein kennt, erkennt an Uhrzeit und Termin trotzdem manche Person;
nimm `stats.series`, wenn Zahlen reichen. Anonymisierte Personen fehlen, der Verlauf reicht 13 Monate zurück.

Besondere Fehler: `missing_scope`; `forbidden` ohne passende Rolle.

```js
let cursor;
do {
  const page = await bridge.call('stats.commitments', { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z', ...(cursor ? { cursor } : {}) });
  console.log(page.rows.length, 'Antworten,', page.restricted, 'Termine ohne Verlauf');
  cursor = page.next_cursor;
} while (cursor);
```

## `notify.send`

Verschickt eine Benachrichtigung, deren Text im Manifest steht. Glocke und Push nennen dein Plugin als Absender.

<!-- erzeugt: methode notify.send -->
Recht: keines. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `notice` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` einer Vorlage aus `notices` |
| `target` | nein | Text, 1 bis 100 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Landet als `?target=` in der Adresse der Seite; nur, wenn die Vorlage `page` hat |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

```json
"scopes": ["notify:roles"],
"roles": [{ "id": "kasse", "label": { "de": "Kasse" } }],
"pages": [{ "id": "pruefen", "title": { "de": "Belege prüfen" }, "kind": "app", "path": "index.html" }],
"notices": [
  { "id": "eingereicht", "to": "role:kasse", "title": { "de": "Neuer Beleg" }, "page": "pruefen" }
]
```

```js
const beleg = '0199a4f0-0000-7000-8000-000000000001'; // die `id` des Datensatzes, um den es geht
await bridge.call('notify.send', { notice: 'eingereicht', target: beleg });
```

- **Eigenen Text kann die Seite nicht mitgeben.** Sonst könnte jedes Mitglied über dein Plugin beliebige Nachrichten verschicken. Was wechselt, gehört auf die Seite, die sich öffnet: `target` kommt dort als [`context.target`](#contextget) an.
- **Recht:** `notify:member` für Vorlagen an `self`, `notify:roles` für Vorlagen an eine Rolle. Eine Zustimmung der Person ist nicht nötig.
- **Wer etwas bekommt, erfährt die Seite nicht.** Bei einer Rolle bekommt die Person, die die Seite benutzt, selbst nichts, auch wenn sie die Rolle hat.
- **Wiederholen ist gefahrlos:** Dieselbe Vorlage mit demselben `target` geht binnen einer Stunde nur einmal hinaus, die Antwort ist trotzdem `{}`.
- Ältere clubforge kennen die Methode nicht (`unknown_method`) und lehnen ein Manifest mit `notices` ab. Setze `min_clubforge` auf `0.8.3`.
- Schreib nichts Vertrauliches in `title` und `body`: Eine Push-Nachricht steht auch auf dem Sperrbildschirm.

Besondere Fehler: `not_found`, wenn es die Vorlage nicht gibt; `missing_scope`; `rate_limited` über den [Grenzen](grenzwerte.md#benachrichtigungen-von-einer-seite); `rejected` mit `empty_role`, wenn niemand die Rolle hat, und mit `invalid_target`, wenn die Vorlage kein `page` hat.

## `documents.put`

Übergibt einen Plan oder eine Liste als Daten. clubforge baut daraus ein PDF und legt es in den Ordner, den ein Vereins-Admin gewählt hat.

<!-- erzeugt: methode documents.put -->
Recht: `documents:write`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `kind` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` aus `documents` im Manifest |
| `key` | ja | Text, 1 bis 60 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Bestimmt die Datei: gleicher Schlüssel, gleiche Datei |
| `title` | ja | Text, 1 bis 120 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Überschrift und Dateiname |
| `content` | ja | Objekt | Abschnitte mit Text, Aufzählung oder Tabelle: [Plan als PDF](../rezepte/plan-als-pdf.md) |
| `year` | nein | Ganzzahl, 2.000 bis 2.200 | Jahr für den Platzhalter `{Jahr}` im Ordner; ohne Angabe das laufende |
| `final` | nein | `true` \| `false` | Sofort ablegen, dazu eine unveränderliche Fassung mit Datum |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `state` | ja | `off` \| `none` \| `waiting` \| `stored` \| `failed` | `off`: wird nicht abgelegt, `none`: noch nichts übergeben, `waiting`: Ablage steht aus, `stored`: abgelegt, `failed`: gescheitert, clubforge versucht es weiter |
| `changed_at` | ja | Zeitpunkt mit Zeitzone oder `null` | Letzte Änderung |
| `stored_at` | ja | Zeitpunkt mit Zeitzone oder `null` | Zuletzt abgelegt |
| `url` | ja | Text, höchstens 500 Zeichen oder `null` | Link zur Datei im Speicher des Vereins |
| `folder` | ja | Text, höchstens 300 Zeichen oder `null` | Name des Ordners |
| `access` | ja | Objekt oder `null` | Wer den Ordner öffnen kann; `null`: unbekannt |
| `access.anyone` | ja | `true` \| `false` | Alle mit dem Link |
| `access.domains` | ja | Liste aus Text, höchstens 300 Zeichen, höchstens 500 | Ganze Organisationen |
| `access.groups` | ja | Liste aus Text, höchstens 300 Zeichen, höchstens 500 | Gruppen beim Speicherdienst, nicht die der App |
| `access.people` | ja | Ganzzahl, höchstens 1.000 | Zahl der einzeln eingetragenen Personen |
<!-- Ende erzeugt -->

```js
const { state, url } = await bridge.call('documents.put', {
  kind: 'plan', key: 'plan-2027', title: 'Jahresplan 2027', year: 2027,
  content: { sections: [{ heading: 'Mai', table: { head: ['Tag', 'Was'], rows: [['01.05.2027', 'Mailauf']] } }] },
});
```

- **Schick immer das Ganze,** nach jeder Änderung und beim Öffnen der Seite. Unverändert geschieht nichts.
- **Abgelegt wird zehn Minuten nach der letzten Änderung,** spätestens nach einer Stunde, mit `final: true` sofort. Scheitert es, versucht clubforge es nach fünf Minuten wieder, danach in wachsenden Abständen bis zu sechs Stunden.
- **`off` heißt:** Das Modul Google Drive ist aus, oder der Admin hat kein Konto verbunden oder keinen Ordner gewählt. `url`, `folder` und `access` sind dann `null`. [`documents.read`](#documentsread) geht trotzdem.
- **Den Ordner bestimmt nie das Plugin.** Es erfährt seinen Namen, den Link und wer ihn öffnen kann, aber keine Adressen.
- Mitglieder nennst du als `{ person }` mit der Kennung aus deinem Plugin, den Namen setzt clubforge ein. Aufbau und Grenzen: [Plan als PDF ablegen](../rezepte/plan-als-pdf.md).
- Ältere clubforge kennen die Methode nicht (`unknown_method`) und lehnen ein Manifest mit `documents` ab. Setze `min_clubforge` auf `0.9.2`.

Besondere Fehler: `not_found`, wenn die Art nicht unter `documents` steht; `forbidden`, wenn die Person sie nicht schreiben darf; `rejected` mit `document_too_large` (über 300.000 Bytes als JSON) und `too_many_documents` (über 200 je Plugin).

## `documents.status`

Sagt, ob und wo ein Dokument abgelegt ist.

<!-- erzeugt: methode documents.status -->
Recht: `documents:write`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `kind` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` aus `documents` im Manifest |
| `key` | ja | Text, 1 bis 60 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Schlüssel wie bei `documents.put` |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `state` | ja | `off` \| `none` \| `waiting` \| `stored` \| `failed` | `off`: wird nicht abgelegt, `none`: noch nichts übergeben, `waiting`: Ablage steht aus, `stored`: abgelegt, `failed`: gescheitert, clubforge versucht es weiter |
| `changed_at` | ja | Zeitpunkt mit Zeitzone oder `null` | Letzte Änderung |
| `stored_at` | ja | Zeitpunkt mit Zeitzone oder `null` | Zuletzt abgelegt |
| `url` | ja | Text, höchstens 500 Zeichen oder `null` | Link zur Datei im Speicher des Vereins |
| `folder` | ja | Text, höchstens 300 Zeichen oder `null` | Name des Ordners |
| `access` | ja | Objekt oder `null` | Wer den Ordner öffnen kann; `null`: unbekannt |
| `access.anyone` | ja | `true` \| `false` | Alle mit dem Link |
| `access.domains` | ja | Liste aus Text, höchstens 300 Zeichen, höchstens 500 | Ganze Organisationen |
| `access.groups` | ja | Liste aus Text, höchstens 300 Zeichen, höchstens 500 | Gruppen beim Speicherdienst, nicht die der App |
| `access.people` | ja | Ganzzahl, höchstens 1.000 | Zahl der einzeln eingetragenen Personen |
<!-- Ende erzeugt -->

```js
const { state, folder } = await bridge.call('documents.status', { kind: 'plan', key: 'plan-2027' });
```

Lesen darf es, wer unter `read` oder `write` steht, sonst kommt `forbidden`. `failed` ist kein Grund für eine Meldung an alle: clubforge versucht es weiter, und Vereins-Admins sehen den Grund in der Verwaltung.

## `documents.read`

Holt das PDF, frisch gebaut aus dem letzten Stand. Das geht auch, wenn der Verein nichts ablegt.

<!-- erzeugt: methode documents.read -->
Recht: `documents:write`. Bei `identity: none`: nein. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `kind` | ja | Text, 1 bis 40 Zeichen, Muster `^[a-z][a-z0-9_-]*$` | `id` aus `documents` im Manifest |
| `key` | ja | Text, 1 bis 60 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Schlüssel wie bei `documents.put` |

**Ergebnis**:

| Feld | Immer da | Wert | Bedeutung |
| --- | --- | --- | --- |
| `data` | ja | `ArrayBuffer`, höchstens 20 MB | PDF |
| `mime` | ja | Text, höchstens 100 Zeichen | `application/pdf` |
<!-- Ende erzeugt -->

```js
const { data, mime } = await bridge.call('documents.read', { kind: 'plan', key: 'plan-2027' });
const address = URL.createObjectURL(new Blob([data], { type: mime }));
```

Besondere Fehler: `not_found`, solange noch nichts übergeben wurde; `forbidden` wie bei `documents.status`.

## `ui.toast`

Zeigt kurz einen Hinweis der App, etwa nach dem Speichern. Er verschwindet nach sechs Sekunden.

<!-- erzeugt: methode ui.toast -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `text` | ja | Text, 1 bis 200 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Text in einer Zeile |
| `kind` | nein | `info` \| `success` \| `error` | Art; Vorgabe `info` |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

```js
await bridge.call('ui.toast', { text: 'Gespeichert', kind: 'success' });
```

## `ui.navigate`

Öffnet eine Seite der App, auch eine andere Seite deines Plugins. Deine Seite wird dabei geschlossen.

<!-- erzeugt: methode ui.navigate -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `path` | ja | Text, 1 bis 200 Zeichen, Pfad | Pfad in der App, etwa `/calendar`; nicht unter `/plugins`, `/api` und `/join` |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

Diese Adressen gibt es:

| Adresse | Seite |
|---|---|
| `/` | Startseite |
| `/calendar`, `/events/<id>` | Kalender; ein Einzeltermin, `id` aus `events.list` |
| `/news`, `/news/<id>` | Neuigkeiten |
| `/groups`, `/groups/<id>` | Gruppen, `id` aus `groups.list` |
| `/chats`, `/chats/<id>` | Unterhaltungen |
| `/members`, `/members/<id>` | Mitglieder. `id` ist die Mitglieds-ID, nicht die Kennung |
| `/club`, `/info/<id>` | Verein und seine Info-Seiten |
| `/notifications`, `/search` | Mitteilungen, Suche |
| `/profile`, `/profile/plugins` | eigenes Profil; dort widerruft die Person ihre Zustimmung |
| `/plugin/<plugin>/<seite>` | Seite eines Plugins, mit `?target=…` für etwas Bestimmtes |

Ob die Person dort etwas sehen darf und das Modul eingeschaltet ist, erfährt deine Seite nicht. Läuft sie im [Browser des Geräts](../README.md#am-handy), öffnen sich nur Seiten deines Plugins; bei allen anderen sagt ein Hinweis, dass es das nur in der App gibt. Die Antwort ist auch dann `{}`.

```js
await bridge.call('ui.navigate', { path: '/plugin/beispiel/auswertung?target=mai' });
```

## `ui.openExternal`

Öffnet eine Adresse im Browser. Die App zeigt das vollständige Ziel und fragt nach.

<!-- erzeugt: methode ui.openExternal -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: ja, der Aufruf wartet ohne Frist.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `url` | ja | Text, 10 bis 500 Zeichen, Adresse mit `https` | Vollständige Adresse mit `https` |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

Besondere Fehler: `cancelled` (Nein; gilt bis zum Neuladen für alle Links des Plugins), `busy`, `invalid_params` bei der Adresse des Vereins selbst. Dafür gibt es `ui.navigate`.

```js
await bridge.call('ui.openExternal', { url: 'https://halle.example.org/plan' });
```

## `ui.share`

Öffnet den Dialog „App teilen“. Die Person wählt einen Chat, dort liegt dein Text mit dem Link auf die Seite als Entwurf. Sie kann ihn ändern und
sendet ihn selbst; ein Plugin sendet damit nie etwas. Im Chat erscheint statt der Adresse eine Karte. Wer die App nicht öffnen darf, sieht dort
weder ihren Namen noch ihren Inhalt.

<!-- erzeugt: methode ui.share -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: ja, der Aufruf wartet ohne Frist.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `text` | nein | Text, 1 bis 500 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Vorschlag für die Nachricht in einer Zeile; der Link kommt darunter |
| `target` | nein | Text, 1 bis 100 Zeichen, Muster `^[A-Za-z0-9_-]+$` | Landet als `?target=` im Link auf die Seite |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

Besondere Fehler: `cancelled` (Dialog geschlossen; die Person kann es gleich wieder versuchen), `busy`, `unavailable`, wenn die Seite im Browser
außerhalb der App läuft, und `unknown_method` bei einem älteren clubforge. Rufe die Methode nur auf einen Knopfdruck auf. Bei den letzten beiden
Fehlern verweist du auf das Teilen-Symbol oben rechts neben dem Namen der App.

```js
await bridge.call('ui.share', { text: 'Bitte tragt bis Sonntag ein, wann ihr könnt.', target: 'mai' });
```

## `ui.resize`

Meldet die gewünschte Höhe. Auf einer eigenen Seite hat das heute keine Wirkung: Sie füllt den Platz und scrollt selbst.

<!-- erzeugt: methode ui.resize -->
Recht: keines. Bei `identity: none`: ja. Dialog der App: nein.

**Parameter**:

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `height` | ja | Ganzzahl, höchstens 20.000 | Höhe in Pixeln |

**Ergebnis**: `{}`.
<!-- Ende erzeugt -->

```js
await bridge.call('ui.resize', { height: 400 });
```

## Ohne SDK

Das Protokoll ist offen, kann sich aber mit einer neuen Version von clubforge ändern. Übergehe Ereignisse und Felder, die du nicht kennst. Wer das SDK nicht verwenden will, findet den Ablauf
in [`clubforge-plugin.js`](../sdk/clubforge-plugin.js).
