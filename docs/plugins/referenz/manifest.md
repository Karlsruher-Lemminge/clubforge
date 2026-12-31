# Manifest

`clubforge-plugin.json` beschreibt das Plugin: UTF-8, höchstens 256 KiB. Unbekannte Felder sind ein Fehler, doppelte Schlüssel auch. Der Prüfer
nennt bis zu 50 Fehler auf einmal, jeweils mit dem Pfad zum Feld:

```sh
python3 scripts/plugin.py check mein-plugin
```

Das kleinste gültige Manifest:

```json
{
  "manifest": 1,
  "id": "beispiel",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Beispiel" },
  "description": { "de": "Tut noch nichts." },
  "publisher": { "name": "Beispielverein" }
}
```

Für Hilfe im Editor verweist `"$schema"` auf eine Kopie von [`manifest.v1.json`](../schema/manifest.v1.json).

## Oberste Ebene

<!-- erzeugt: manifest -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `$schema` | nein | Text, höchstens 300 Zeichen | Für die Hilfe im Editor, ohne Wirkung |
| `manifest` | ja | `1` | Version des Formats, immer `1` |
| `id` | ja | Text, Muster `^[a-z][a-z0-9-]{1,39}$` | Name des Plugins in Adressen und Namespace seiner Daten; ändert sich nie |
| `version` | ja | drei Zahlen, `1.2.3` | Version des Plugins, bei jedem geänderten Paket höher |
| `min_clubforge` | ja | drei Zahlen, `1.2.3` | Älteste clubforge-Version, auf der das Plugin läuft |
| `name` | ja | [Text](manifest.md#text), höchstens 60 Zeichen | Name in der App und in der Verwaltung |
| `description` | ja | [Text](manifest.md#text), höchstens 1.000 Zeichen | Was das Plugin tut, in ein bis zwei Sätzen |
| `publisher` | ja | [Publisher](manifest.md#publisher) | Wer das Plugin herausgibt |
| `identity` | nein, sonst `"required"` | `required` \| `none` | `required`: Das Plugin erkennt Personen nach ihrer Zustimmung an einer Kennung. `none`: nie |
| `private_group` | nein, sonst `false` | `true` \| `false` | Das Plugin gehört zu genau einer Gruppe, auch einer privaten. Ein Vereins-Admin wählt sie; nur ihre Mitglieder können es nutzen, und alle Sammlungen hängen an ihr |
| `scopes` | nein | Liste aus Text, höchstens 80 Zeichen, höchstens 40 | Rechte, ohne die das Plugin nicht läuft: [Rechte](rechte.md) |
| `optional_scopes` | nein | Liste aus Text, höchstens 80 Zeichen, höchstens 40 | Rechte, die der Admin auch ablehnen darf; das Plugin muss ohne sie auskommen |
| `settings` | nein | Liste aus [Setting](manifest.md#setting), höchstens 40 | Einstellungen für die Verwaltung |
| `roles` | nein | Liste aus [Role](manifest.md#role), höchstens 20 | Eigene Rollen des Plugins |
| `collections` | nein | Objekt: Name → [Collection](manifest.md#collection), höchstens 20 | Name der Sammlung → ihr Aufbau: [Sammlungen](sammlungen.md) |
| `blocks` | nein | Liste aus [FormBlock](stellen-und-bloecke.md#formular-uiform) oder [TableBlock](stellen-und-bloecke.md#tabelle-uitable) oder [CardBlock](stellen-und-bloecke.md#feste-karte-uicard-und-uisection), höchstens 40 | Formulare, Tabellen und feste Karten ohne eigenes HTML |
| `pages` | nein | Liste aus [AppPage](manifest.md#apppage) oder [BlocksPage](manifest.md#blockspage) oder [ExternalPage](manifest.md#externalpage), höchstens 20 | Seiten des Plugins |
| `slots` | nein | Liste aus [Slot](manifest.md#slot), höchstens 40 | Wo Seiten und feste Karten in der App erscheinen: [Stellen und Blöcke](stellen-und-bloecke.md) |
| `public_forms` | nein | Liste aus [PublicForm](manifest.md#publicform), höchstens 10 | Formulare für Leute ohne Konto: [Öffentliche Formulare](oeffentlich.md) |
| `notices` | nein | Liste aus [NoticeTemplate](manifest.md#noticetemplate), höchstens 20 | Benachrichtigungen, die eine Seite mit [`notify.send`](bruecke.md#notifysend) auslösen darf |
| `documents` | nein | Liste aus [DocumentKind](manifest.md#documentkind), höchstens 10 | Pläne und Listen, die eine Seite mit [`documents.put`](bruecke.md#documentsput) als PDF ablegt |
| `checks` | nein | Liste aus [Check](manifest.md#check), höchstens 5 | Bedingungen zu Alter und Geschlecht, die [`members.check`](bruecke.md#memberscheck) beantwortet; braucht das Recht `members:checks` |
| `stats` | nein | [Stats](manifest.md#stats) | Pflicht, wenn ein Web-Paket ein Recht `stats:…` nennt |
| `connect_hosts` | nein | Liste aus Hostname, höchstens 10 | Fremde Hosts, die das Web-Paket mit `fetch` erreichen darf; der Admin bestätigt jeden |
| `service` | nein | [Service](manifest.md#service) | Eigener Dienst: [Dienst](dienst.md) |
| `webhooks` | nein | Liste aus Text, höchstens 60 Zeichen, höchstens 40 | Ereignisse, die der Dienst bekommt: [Webhooks](webhooks.md) |
| `tools` | nein | Liste aus [AssistantTool](manifest.md#assistanttool), höchstens 10 | Sammlungen, die ein Assistent (MCP) lesen darf, sobald der Admin es einschaltet |
| `update_url` | nein | Text, höchstens 500 Zeichen | JSON-Datei mit der neuesten Fassung; clubforge sucht dort nur, wenn der Admin will |
| `schedule` | nein | Liste aus [Schedule](manifest.md#schedule), höchstens 10 | feste Zeiten, zu denen clubforge den Dienst weckt |
<!-- Ende erzeugt -->

## `min_clubforge`

Nimm die höchste Version aus dieser Tabelle, die du brauchst. Ältere Server lehnen das Manifest ab, oder sie nehmen es an und das Neue tut nichts.

| Ab | Was dazukam |
|---|---|
| `0.8.2` | `key` bei `records.put` und alles, was unten nicht steht |
| `0.8.3` | Menüeinträge und feste Karten, `limits`, `notices` und `notify.send`, `notify:member`, `notify:roles`, `commitments:read`, `events:read:club`, Verantwortliche |
| `0.8.4` | `events:write`, `events:write:club` |
| `0.8.5` | `schedule`, `tools`, `update_url`, `attendance:read`, `news:read:text`, `GET /groups/{id}/members` |
| `0.8.6` | Dateien (`files`), `public_forms` |
| `0.8.7` | Formulare und Tabellen in der App, `stats:read`, `stats:pseudonymous`, `chat:write`, `mode: proxied` |
| `0.8.9` | `members:sync`; `chat:mentions`, denn vorher kam `BotMentioned` nie an |
| `0.8.19` | `private_group` und `link` |
| `0.9.0` | `checks` mit `members:checks` und `members.check`, `ui.share` |
| `0.9.2` | `documents`, `documents:write` und die Methoden dazu |
| `0.9.3` | `hint` am Menüeintrag; `headline` und `look` in Dokumenten |

## Text

Texte für Menschen stehen immer als Objekt mit Sprachen da, auch `name` und `description`. Sie haben eine Zeile und keine Formatierung. Die 80 Zeichen unten sind die Vorgabe. Nennt das Feld selbst eine andere
Länge, gilt diese, etwa bei `name` und `description` in der Tabelle oben.

<!-- erzeugt: manifest Text -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `de` | ja | Text, 1 bis 80 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Deutsch, Pflicht |
| `en` | nein | Text, 1 bis 80 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Englisch; ohne Angabe zeigt die App den deutschen Text |
<!-- Ende erzeugt -->

## Publisher

<!-- erzeugt: manifest Publisher -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `name` | ja | Text, 1 bis 80 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Verein, Firma oder Person |
| `url` | nein | Text, höchstens 500 Zeichen | Webseite, nur `https` |
<!-- Ende erzeugt -->

## Role

<!-- erzeugt: manifest Role -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Name der Rolle, im Manifest als `role:<id>` |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung für den Admin |
<!-- Ende erzeugt -->

## Setting

Der Admin füllt die Felder in der Verwaltung. Die Seite liest Werte mit `page: true` aus [`context.get`](bruecke.md#contextget), der Dienst alle
über [`GET /plugin`](dienst.md#eigenes-plugin).

<!-- erzeugt: manifest Setting -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `key` | ja | Text, Muster `^[a-z][a-z0-9_]{0,39}$` | Name, unter dem Seite und Dienst den Wert lesen |
| `type` | ja | `text` \| `number` \| `boolean` \| `select` \| `secret` | Art; `secret` sieht nur der Dienst |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung |
| `help` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Hinweis unter dem Feld |
| `required` | nein, sonst `false` | `true` \| `false` | Fehlt der Wert, mahnt die Verwaltung „Pflichtangaben fehlen“; das Plugin läuft trotzdem |
| `options` | nein | Liste aus [Option](manifest.md#option), 1 bis 50 | nur bei `select` |
| `page` | nein, sonst `false` | `true` \| `false` | auch das Web-Paket bekommt den Wert, also jeder, der es öffnet |
<!-- Ende erzeugt -->

```json
"settings": [
  { "key": "ansprechpartner", "type": "text", "label": { "de": "Ansprechpartner" }, "page": true },
  { "key": "api_key", "type": "secret", "label": { "de": "Schlüssel des Buchungssystems" }, "required": true }
]
```

## Collection

Schlüssel ist der Name der Sammlung, nach demselben Muster wie `id`. Mehr dazu unter [Sammlungen](sammlungen.md).

<!-- erzeugt: manifest Collection -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `schema` | ja | Objekt | Teilmenge von JSON-Schema, oberste Ebene ein Objekt |
| `owner` | ja | `club` \| `rudel` \| `event` \| `occurrence` \| `member` | Woran jeder Datensatz hängt |
| `read` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | Wer liest |
| `write` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | Wer anlegt, ändert und löscht |
| `sync` | nein, sonst `false` | `true` \| `false` | offline verfügbar; nur mit `read: ["viewers"]`. Von true auf false geht es nicht mehr, dafür eine neue Sammlung anlegen |
| `limits` | nein | Liste aus [Limit](sammlungen.md#grenzen), höchstens 10 | Obergrenzen, die der Server einhält |
| `files` | nein | [Files](sammlungen.md#dateien) | genau dann, wenn ein Feld `format: file` hat; nur online |
| `link` | nein | [EventLink](sammlungen.md#veranstaltung) oder [SignupLink](sammlungen.md#eintragung) | Verknüpfung mit Terminen der Gruppe; nur mit `private_group` |
<!-- Ende erzeugt -->

## Seiten

Eine Seite ist über `/plugin/<id des Plugins>/<id der Seite>` erreichbar.

### AppPage

Eine HTML-Datei aus dem ZIP. Sie läuft in der Web-App. Die Apps für iOS, Android und Desktop öffnen sie im [Browser des Geräts](../README.md#am-handy).

<!-- erzeugt: manifest AppPage -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `kind` | ja | `"app"` | Art der Seite |
| `path` | ja | Text, höchstens 200 Zeichen, Muster `^[A-Za-z0-9._/-]+\.html$` | HTML-Datei im ZIP |
<!-- Ende erzeugt -->

### ExternalPage

`kind: link` öffnet die Adresse im Browser: aus dem Menü sofort, unter der eigenen Adresse der Seite über einen Knopf. `kind: external_app` ist noch nicht verfügbar.

<!-- erzeugt: manifest ExternalPage -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `kind` | ja | `external_app` \| `link` | Art der Seite |
| `url` | ja | Text, höchstens 500 Zeichen | Adresse mit `https` |
<!-- Ende erzeugt -->

### BlocksPage

Formulare, Tabellen und feste Karten untereinander, in allen Apps und auch offline. Eine Tabelle zeigt hier alles, was die Person lesen darf, mit `?target=<ID>` nur die Einträge an diesem Objekt. Ein Formular, dessen Sammlung an einer Gruppe oder einem Termin hängt, erscheint nur mit [`?target=<ID>`](bruecke.md).

<!-- erzeugt: manifest BlocksPage -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `kind` | ja | `"blocks"` | Art der Seite |
| `blocks` | ja | Liste aus Text, Muster `^[a-z][a-z0-9_-]{0,39}$`, 1 bis 20 | Blöcke aus `blocks`, von oben nach unten |
<!-- Ende erzeugt -->

## Slot

Genau eines von `page` und `block`. Welche Stelle wo erscheint und was `visible_to` sperrt: [Was Stellen heute bewirken](stellen-und-bloecke.md#was-stellen-heute-bewirken).

<!-- erzeugt: manifest Slot -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `slot` | ja | `home.card` \| `event.section` \| `event.aside` \| `event.form` \| `group.section` \| `profile.section` \| `nav.sidebar` \| `nav.more` \| `admin.page` | Stelle in der App |
| `page` | nein | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Seite aus `pages`, statt `block` |
| `block` | nein | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Block aus `blocks`, statt `page` |
| `icon` | nein | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Symbol am Menüeintrag, siehe [Symbole](stellen-und-bloecke.md#symbole); andere Namen zeigen das allgemeine |
| `hint` | nein | [Text](manifest.md#text), höchstens 80 Zeichen | Untertitel am Menüeintrag, ein kurzer Satz, was die Seite tut; nur mit `page` |
| `visible_to` | nein | Liste aus Text, Muster `^[a-z][a-z0-9_-]{0,39}$`, 1 bis 20 | Nur für diese Rollen zeigen |
<!-- Ende erzeugt -->

## Blöcke

Den Aufbau von `ui.form`, `ui.table`, `ui.card` und `ui.section` beschreibt [Stellen und Blöcke](stellen-und-bloecke.md#blöcke-im-manifest).

## Option

Für `settings` und Formularfelder mit Auswahl.

<!-- erzeugt: manifest Option -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `value` | ja | Text, 1 bis 60 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Gespeicherter Wert |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung |
<!-- Ende erzeugt -->

## Service

<!-- erzeugt: manifest Service -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `mode` | ja | `external` \| `proxied` | `external`: eigener Server. `proxied`: [Container neben clubforge](../betrieb.md#dienst-neben-clubforge) |
| `url` | nein | Text, höchstens 500 Zeichen | Vorschlag für die Adresse; der Admin darf eine andere eintragen |
| `egress_hosts` | nein | Liste aus Hostname, höchstens 10 | nur bei `proxied`: Hosts, die der Container per https erreichen möchte; der Betrieb gibt sie frei |
<!-- Ende erzeugt -->

Adressen brauchen `https` und Port 443, ohne Zugangsdaten. Namen auf `.local`, `.internal` oder `.localhost` und private IP-Adressen lehnt der Prüfer bei `url` und `update_url` ab, bei `egress_hosts` und `connect_hosts` jede IP-Adresse. Bei der Freigabe darf die `url` außerdem kein `?` enthalten (`invalid_url`) und nicht die Adresse von clubforge selbst sein (`own_host`).

## AssistantTool

Mitglieder, die einen Assistenten [mit clubforge verbunden haben](../../mcp/README.md), können damit eine Sammlung deines Plugins abfragen. Das Werkzeug liest nur, und dein Dienst erfährt nichts davon.

<!-- erzeugt: manifest AssistantTool -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_]{0,19}$` | Eindeutiger Name |
| `description` | ja | [ToolText](manifest.md#tooltext) | wozu es dient und was ein Eintrag bedeutet; der Assistent liest sie |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung aus `collections` |
| `fields` | nein | Liste aus Text, 1 bis 60 Zeichen, 1 bis 50 | nur diese Felder; ohne Angabe alle |
<!-- Ende erzeugt -->

```json
"collections": { "geraete": {
  "owner": "club", "read": ["viewers"], "write": ["role:club_admin"],
  "schema": { "type": "object", "required": ["name"], "properties": { "name": { "type": "string" }, "ort": { "type": "string" } } }
} },
"tools": [{ "id": "geraete", "collection": "geraete", "fields": ["name", "ort"],
  "description": { "de": "Geräte des Vereins und wo sie liegen", "en": "The club's equipment and where it is kept" } }]
```

- Der Admin schaltet die Werkzeuge ein (**Assistenten dürfen lesen**), vorher gibt es sie nicht. Ein neues Werkzeug und jede Änderung daran brauchen beim Update seine Freigabe.
- Steht `viewers` in `read` und hängt die Sammlung nicht an Personen, liest der Assistent, was die Person sieht. Sonst nur, was sie **selbst angelegt** hat, auch wenn sie über eine Rolle mehr lesen darf.
- Personen erscheinen nur als Kennung oder `null`. Nenne unter `fields` nur, was ein Assistent braucht.
- Beschreibe nüchtern, was ein Eintrag bedeutet. Anweisungen an den Assistenten gehören nicht hinein; der Admin liest den Text vor der Freigabe.

### ToolText

Die Beschreibung eines Werkzeugs, eine Zeile je Sprache.

<!-- erzeugt: manifest ToolText -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `de` | ja | Text, 1 bis 300 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Deutsch, Pflicht |
| `en` | nein | Text, 1 bis 300 Zeichen, ohne Umbrüche und unsichtbare Zeichen | Englisch; ohne Angabe liest der Assistent den deutschen Text |
<!-- Ende erzeugt -->

## Neue Fassungen melden

`update_url` nennt eine JSON-Datei mit der neuesten Fassung. Vereins-Admins finden Updates dann in der Verwaltung und holen sie auf Knopfdruck.

```text
{
  "version": "1.1.0",
  "url": "https://dateien.example.org/mein-plugin-1.1.0.zip",
  "sha256": "<Prüfsumme der Datei, 64 Zeichen, klein>",
  "min_clubforge": "0.8.5",
  "notes": { "de": "Neu: Auswertung nach Monat", "en": "New: monthly report" }
}
```

- `version`, `url` und `sha256` sind Pflicht. Die Prüfsumme berechnet `shasum -a 256 datei.zip`.
- Beide Adressen brauchen `https` und einen öffentlichen Namen. Bis zu drei Weiterleitungen sind erlaubt, Dateien einer GitHub-Veröffentlichung gehen also.
- Lade zuerst das Paket hoch und ändere danach die JSON-Datei. Sonst passt die Prüfsumme nicht, und clubforge bricht ab.
- Die Prüfsumme schützt vor beschädigten und vertauschten Dateien. Wer beide Adressen in der Hand hat, kann auch beide ändern. Darf die neue Fassung mehr als die alte, fragt clubforge den Admin deshalb immer.

## Schedule

Feste Zeiten in der Ortszeit des Vereins. Der Dienst bekommt dann den Webhook [`PluginScheduled`](webhooks.md#pluginscheduled).

<!-- erzeugt: manifest Schedule -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `every` | ja | `hour` \| `day` \| `week` \| `month` | stündlich, täglich, wöchentlich oder monatlich |
| `at` | ja | Text, Muster `^([01][0-9]\|2[0-3]):[0-5][0-9]$` | Uhrzeit `HH:MM`; bei `hour` zählen nur die Minuten |
| `weekday` | nein | Ganzzahl, 1 bis 7 | genau bei `week`: 1 ist Montag, 7 ist Sonntag |
| `day` | nein | Ganzzahl, 1 bis 28 | genau bei `month`: Tag des Monats, höchstens 28, damit es ihn immer gibt |
<!-- Ende erzeugt -->

## PublicForm

Formular für Leute ohne Konto. Weg, Regeln und Grenzen: [Öffentliche Formulare](oeffentlich.md).

<!-- erzeugt: manifest PublicForm -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Name des Formulars, steht im Link |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `text` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Text unter der Überschrift |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung aus `collections` mit `owner: "club"` |
| `fields` | ja | Liste aus [FormField](stellen-und-bloecke.md#formfield), 1 bis 30 | Felder in der Reihenfolge der Anzeige, ohne `kind: member` und ohne Dateien |
| `submit` | nein | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung des Knopfs |
| `done` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Text nach dem Absenden |
| `review` | ja | Liste aus Text, Muster `^[a-z][a-z0-9_-]{0,39}$`, 1 bis 10 | Rollen, die Einsendungen prüfen; jede steht auch unter `write` der Sammlung |
| `keep_days` | nein, sonst `30` | Ganzzahl, 1 bis 90 | Tage, nach denen eine ungeprüfte Einsendung verfällt |
<!-- Ende erzeugt -->

## NoticeTemplate

Eine Vorlage für [`notify.send`](bruecke.md#notifysend).

<!-- erzeugt: manifest NoticeTemplate -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `to` | ja | Text, Muster `^(self\|role:[a-z][a-z0-9_-]{0,39})$` | `self`: die Person, die die Seite benutzt; `role:<id>`: alle mit dieser Rolle des Plugins |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift; davor setzt clubforge den Namen des Plugins |
| `body` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Text darunter |
| `page` | nein | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Seite des Plugins mit `kind: app`, die sich beim Antippen öffnet |
<!-- Ende erzeugt -->

## DocumentKind

Eine Art von Dokument für [`documents.put`](bruecke.md#documentsput).

<!-- erzeugt: manifest DocumentKind -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Name in der Verwaltung, etwa „Jahresplan“ |
| `write` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | wer es übergibt: `viewers` (alle, die das Plugin nutzen dürfen) oder `role:<rolle>` |
| `read` | ja | Liste aus `author`, `viewers`, `editors`, `plugin` oder `role:<id>`, 1 bis 20 | wer das PDF in clubforge öffnet; wer schreiben darf, darf es immer |
<!-- Ende erzeugt -->

## Check

Eine feste Bedingung zu Alter und Geschlecht für [`members.check`](bruecke.md#memberscheck).

<!-- erzeugt: manifest Check -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Name der Bedingung in der Antwort |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Name für den Admin, etwa „Frauenliga“ |
| `gender` | nein | `m` \| `w` | nur dieses Geschlecht |
| `min_age` | nein | Ganzzahl, 1 bis 120 | Mindestalter, das die Person im gefragten Jahr erreicht (Jahr minus Geburtsjahr) |
| `max_age` | nein | Ganzzahl, 1 bis 120 | Höchstalter, ebenso gerechnet |
<!-- Ende erzeugt -->

```json
"checks": [
  { "id": "frauen", "label": { "de": "Frauenliga" }, "gender": "w" },
  { "id": "masters", "label": { "de": "Mastersliga" }, "min_age": 40 }
]
```

Jede Bedingung braucht `gender`, `min_age` oder `max_age`; nennt sie mehrere, müssen alle zutreffen. Ändert eine neue Fassung eine Bedingung, muss der Admin sie erneut freigeben.

## Stats

Wer [`stats.series`](bruecke.md#statsseries) und [`stats.commitments`](bruecke.md#statscommitments) aufrufen darf. Die Zahlen gehören keiner Person,
deren Rechte sonst gälten; deshalb nennt das Manifest die Rollen. Auch Vereins-Admins sehen sie nur mit einer davon, etwa `club_admin`.

<!-- erzeugt: manifest Stats -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `visible_to` | ja | Liste aus Text, Muster `^[a-z][a-z0-9_-]{0,39}$`, 1 bis 20 | Rollen, die Statistik im Web-Paket sehen |
<!-- Ende erzeugt -->

## Regeln zwischen Feldern

**Namen**

- `id`, Namen und Herausgeber dürfen nicht nach clubforge selbst klingen, auch nicht mit ähnlich aussehenden Zeichen.
- Jede `id` ist in ihrer Liste eindeutig, ebenso jeder `key` einer Einstellung.
- Vergeben und nicht erlaubt:

<!-- erzeugt: reserviert -->
- Plugin-`id`: `admin`, `api`, `clubforge`, `open`, `return`, `ui`
- Rollen-`id`: `author`, `club_admin`, `editors`, `plugin`, `viewers`
<!-- Ende erzeugt -->

**Rechte**

- Jedes Recht muss es geben, und es steht entweder in `scopes` oder in `optional_scopes`.
- Setzt ein Recht ein anderes voraus, stehen beide im Manifest.
- Rechte, die eine Kennung oder einen Dienst brauchen, verlangen `identity: required` beziehungsweise `service`. Welche das sind, steht unter [Rechte](rechte.md).
- `ext:write:<id>` für den eigenen Namespace gehört automatisch dazu. Trage kein `ext:write:…` ein.
- `notify:member` und `notify:roles` brauchen einen Dienst oder eine Vorlage unter `notices`.
- `stats:pseudonymous` geht nicht zusammen mit `commitments:read`, `attendance:read` oder `act:commitment.set`.
- Ein Recht `stats:…` in einem Plugin mit Web-Paket braucht `stats`.

**Benachrichtigungen**

- `notices` braucht ein Web-Paket und `identity: required`.
- Eine Vorlage an `self` verlangt das Recht `notify:member`, eine an `role:<id>` das Recht `notify:roles`. Die Rolle steht in `roles`; `role:club_admin` geht nicht.

**Dokumente**

- `documents` und das Recht `documents:write` gehören zusammen und brauchen ein Web-Paket und `identity: required`.
- Unter `read` und `write` stehen nur `viewers`, Rollen aus `roles` und `role:club_admin`.

**Bedingungen zu Alter und Geschlecht**

- `checks` und das Recht `members:checks` gehören zusammen.
- `min_age` liegt nicht über `max_age`.

**`private_group`**

- Nicht zusammen mit `identity: none`, `service`, `public_forms`, `tools` und `stats`.
- Als Rechte gehen nur `identity:name`, `members:checks` und `documents:write`.
- Jede Sammlung hat `owner: "rudel"` und kein `sync: true`.

**`identity: none`**

- Nicht zusammen mit `collections`, `notices`, `stats` und `tools`, mit Rechten auf Personen oder Statistik und mit den Ereignissen `ExtensionAction`, `ExtensionSubmitted` und `ExtensionDeleted`.

**Einstellungen**

- `options` steht genau bei `type: select`.
- `type: secret` braucht einen Dienst und verträgt kein `page: true`.

**Sammlungen**

- `role:<id>` nennt eine Rolle aus `roles` oder `role:club_admin`.
- `editors` gibt es nur bei `owner` `rudel`, `event` und `occurrence`.
- `plugin` in `read` oder `write` braucht einen Dienst.
- `sync: true` geht nur mit genau `"read": ["viewers"]` und ohne Dateien.
- `files` steht genau dann da, wenn das Schema ein Feld mit `format: file` hat.
- Felder in `limits` sind Pflichtfelder mit einem einzelnen Wert: [Grenzen](sammlungen.md#grenzen).
- `link` geht nur mit `private_group`. Welche Felder es verlangt, steht unter [Verknüpfte Sammlungen](sammlungen.md#verknüpfte-sammlungen).

**Werkzeuge**

- `collection` steht unter `collections`, und jedes Feld aus `fields` steht in deren Schema.

**Öffentliche Formulare**

- `collection` hat `owner: "club"`, und das Formular nennt alle Pflichtfelder. `kind: member` und Felder mit `format: file` gehen nicht.
- Jede Rolle aus `review` steht in `roles` (oder ist `club_admin`) und als `role:<id>` unter `write` der Sammlung.

**Dienst und Hosts**

- `webhooks` braucht einen Dienst und das Recht zum Ereignis, `schedule` braucht einen Dienst.
- Im Zeitplan steht `weekday` genau bei `every: week` und `day` genau bei `every: month`.
- `connect_hosts` braucht ein Web-Paket, also eine Seite mit `kind: app`.
- `url` gibt es nur bei `mode: external`, `egress_hosts` nur bei `proxied`.

**Blöcke und Stellen**

- Ein Formular nennt alle Pflichtfelder der Sammlung, und jede Art passt zum Typ: `date` zu `format: date`, `member` zu `format: uuid`, `select` nur mit Werten, die das Schema erlaubt.
- Eine Tabelle hat keine Spalten mit Dateien.
- `nav.sidebar`, `nav.more` und `admin.page` nehmen eine Seite auf (`page`), alle anderen Stellen einen Block (`block`), `event.form` nur ein Formular.
- Der Link einer Karte nennt genau eines von `page` und `url`.
- Hängt ein Block an einer Stelle, muss `owner` seiner Sammlung zu dieser [Stelle](stellen-und-bloecke.md#stellen) passen.

## Aufbau des ZIP

- `clubforge-plugin.json` liegt ganz oben, nicht in einem Unterordner.
- Namen bestehen aus Buchstaben ohne Umlaute, Ziffern, `.`, `_`, `-` und `/`. Kein Teil beginnt mit einem Punkt.
- Verschlüsselte Archive, Verknüpfungen, ZIP64 und Kommentare lehnt der Server ab.
- Jede `path` einer Seite muss es im ZIP geben.
- Größen stehen unter [Grenzwerte](grenzwerte.md#paket-und-manifest).

Diese Endungen liefert der Server mit passendem Typ aus, alle anderen als `application/octet-stream`. Skripte und Stylesheets lädt der Browser dann nicht:

<!-- erzeugt: dateitypen -->
`.html`, `.js`, `.mjs`, `.css`, `.json`, `.map`, `.txt`, `.csv`, `.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.ico`, `.woff`, `.woff2`, `.ttf`, `.otf`, `.mp3`, `.mp4`, `.webm`, `.wasm`, `.pdf`
<!-- Ende erzeugt -->

`python3 scripts/plugin.py pack <ordner>` schreibt `<id>-<version>.zip` in den Ordner, in dem du gerade bist; einen anderen Ort nennst du mit `-o <datei.zip>`. Es hält das alles ein und lässt versteckte Dateien, `node_modules` und `__MACOSX` weg. Alles andere im Ordner landet im Paket und ist
danach öffentlich lesbar. `pack` listet diese Dateien auf; sieh die Liste vor dem Hochladen durch. Findet es ein Token (`cfi_…`, `cfk_…`), ein
Webhook-Geheimnis (`whsec_…`) oder einen privaten Schlüssel, bricht es ab, ebenso `check`. Andere Passwörter erkennt es nicht.

Ein Plugin ohne Seite mit `kind: app` lädst du auch als einzelne JSON-Datei hoch.
