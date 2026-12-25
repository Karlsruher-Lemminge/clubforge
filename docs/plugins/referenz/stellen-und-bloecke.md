# Stellen und Blöcke

Es gibt zwei Arten von Bausteinen, die leicht zu verwechseln sind:

| | Beschrieben in | Inhalt | Heute sichtbar |
|---|---|---|---|
| [Anzeige-Bausteine](#anzeige-bausteine-des-dienstes) | Daten, die der Dienst schreibt | veränderlich | ja, in allen Apps |
| [Blöcke im Manifest](#blöcke-im-manifest) | `blocks` und `slots` | fest oder aus einer Sammlung | **noch nicht** |

## Anzeige-Bausteine des Dienstes

Der Dienst schreibt sie mit [`PUT /ext/<id>/<Baustein>/<Schlüssel>`](dienst.md#karten-und-eigene-daten). Sie liegen auf den Geräten und sind auch offline da. Unbekannte Felder lehnt der Server ab.

| Baustein | Erscheint |
|---|---|
| `ui.card` | auf der Startseite, höchstens drei; alle unter **Verein › Apps** |
| `ui.section` | im Termin |
| `ui.menu` | als Menüeintrag unter **Verein › Apps**, der einen Link im Browser öffnet |

Eine Karte liegt auf den Geräten aller, die ihren Besitzer sehen. Wer das Plugin nicht nutzen darf, sieht sie nicht: Die App blendet sie aus, ebenso bei allen, wenn das Plugin abgeschaltet ist. Das schützt nichts Vertrauliches. Hängt sie an einer Person (`member`), sieht nur diese sie.

### `ui.card`

<!-- erzeugt: baustein ui.card -->
Besitzer: `club`, `rudel`, `member`

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `v` | ja | `1` | Version des Bausteins, immer `1` |
| `title` | ja | Text, 1 bis 80 Zeichen | Überschrift |
| `text` | nein | Text, höchstens 2.000 Zeichen | Text mit einfacher Formatierung |
| `metrics` | nein | Liste, höchstens 4 | Kennzahlen |
| `metrics[].label` | ja | Text, 1 bis 40 Zeichen | Beschriftung |
| `metrics[].value` | ja | Text, 1 bis 20 Zeichen | Wert |
| `items` | nein | Liste, höchstens 10 | Liste |
| `items[].label` | ja | Text, 1 bis 80 Zeichen | Beschriftung |
| `items[].value` | nein | Text, höchstens 40 Zeichen | Wert |
| `link` | nein | Objekt | Link nach außen, `url` nur mit `https` |
| `link.label` | ja | Text, 1 bis 40 Zeichen | Beschriftung |
| `link.url` | ja | Text | Adresse mit `https` |
| `button` | nein | Objekt | Knopf; löst `ExtensionAction` aus |
| `button.label` | ja | Text, 1 bis 40 Zeichen | Beschriftung |
| `button.action` | ja | Text, Muster `^[a-z0-9_-]{1,40}$` | Name, den der Webhook nennt |
| `order` | nein | Ganzzahl, höchstens 1.000 | Reihenfolge, kleine Zahlen zuerst |
<!-- Ende erzeugt -->

```json
{
  "owner_type": "club",
  "data": {
    "v": 1,
    "title": "Hallen heute",
    "items": [{ "label": "Halle 1", "value": "frei ab 18 Uhr" }],
    "button": { "label": "Problem melden", "action": "melden" }
  }
}
```

Der Knopf löst den Webhook [`ExtensionAction`](webhooks.md#extensionaction) aus. Drückt jemand, bevor das Gerät von einer Sperre weiß, lehnt der Server ab, und es kommt kein Webhook.

### `ui.section`

Dieselben Felder wie `ui.card`, aber an `event` (ganze Serie) oder `occurrence` (einzelner Termin).

### `ui.menu`

<!-- erzeugt: baustein ui.menu -->
Besitzer: `club`, `rudel`, `member`

| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `v` | ja | `1` | Version des Bausteins, immer `1` |
| `title` | ja | Text, 1 bis 40 Zeichen | Überschrift |
| `url` | ja | Text | Adresse mit `https` |
| `order` | nein | Ganzzahl, höchstens 1.000 | Reihenfolge, kleine Zahlen zuerst |
<!-- Ende erzeugt -->

## Stellen

`slots` im Manifest ordnet Seiten und Blöcke den Stellen der App zu.

<!-- erzeugt: stellen -->
| Stelle | Nimmt auf | Sammlung im Block hängt an |
| --- | --- | --- |
| `home.card` | einen Block | `club`, `member` |
| `event.section` | einen Block | `event`, `occurrence` |
| `event.aside` | einen Block | `event`, `occurrence` |
| `event.form` | ein Formular (`ui.form`) | `event`, `occurrence` |
| `group.section` | einen Block | `rudel` |
| `profile.section` | einen Block | `member` |
| `nav.sidebar` | eine Seite | – |
| `nav.more` | eine Seite | – |
| `admin.page` | eine Seite | – |
<!-- Ende erzeugt -->

### Was Stellen heute bewirken

**Die App zeigt noch keine dieser Stellen an.** Eine Wirkung haben sie trotzdem: Steht eine Seite nur an Stellen mit `visible_to`, öffnen sie allein Personen mit einer der genannten Rollen. So sperrst du
eine Auswertung für alle anderen:

```json
"slots": [
  { "slot": "nav.more", "page": "auswertung", "visible_to": ["kasse"] }
]
```

Die Dateien der Seite bleiben öffentlich. Die Daten schützt `read` der Sammlung.

## Blöcke im Manifest

Noch nicht verfügbar. Der Prüfer kontrolliert sie bereits, die App zeigt sie nicht. Baue Formulare und Tabellen im Web-Paket; die [Vorlage `formular`](../../../plugins/vorlagen/formular) ist ein guter Anfang.

### Formular: `ui.form`

Legt einen Datensatz in einer Sammlung an.

<!-- erzeugt: manifest FormBlock -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `type` | ja | `"ui.form"` | Art des Blocks |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `text` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Text unter der Überschrift |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung aus `collections` |
| `fields` | ja | Liste aus [FormField](stellen-und-bloecke.md#formfield), 1 bis 30 | Felder in der Reihenfolge der Anzeige |
| `submit` | nein | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung des Knopfs |
<!-- Ende erzeugt -->

#### FormField

<!-- erzeugt: manifest FormField -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `field` | ja | Text, 1 bis 60 Zeichen | Feld der Sammlung auf oberster Ebene |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung |
| `kind` | ja | `text` \| `multiline` \| `number` \| `date` \| `select` \| `boolean` \| `member` | Art der Eingabe, passend zum Typ des Felds |
| `help` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Hinweis unter dem Feld |
| `options` | nein | Liste aus [Option](manifest.md#option), 1 bis 200 | nur bei `select` |
<!-- Ende erzeugt -->

### Tabelle: `ui.table`

Zeigt Datensätze einer Sammlung, soweit die Person sie lesen darf.

<!-- erzeugt: manifest TableBlock -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `type` | ja | `"ui.table"` | Art des Blocks |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung aus `collections` |
| `columns` | ja | Liste aus [Column](stellen-und-bloecke.md#column), 1 bis 8 | Spalten |
<!-- Ende erzeugt -->

#### Column

<!-- erzeugt: manifest Column -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `field` | ja | Text, 1 bis 60 Zeichen | Feld der Sammlung auf oberster Ebene |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung |
<!-- Ende erzeugt -->

### Feste Karte: `ui.card` und `ui.section`

Fester Text aus dem Manifest. Nicht zu verwechseln mit den gleichnamigen Bausteinen des Dienstes.

<!-- erzeugt: manifest CardBlock -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Eindeutiger Name im Manifest |
| `type` | ja | `ui.card` \| `ui.section` | Art des Blocks |
| `title` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Überschrift |
| `text` | nein | [Text](manifest.md#text), höchstens 1.000 Zeichen | Text unter der Überschrift |
| `link` | nein | [CardLink](stellen-und-bloecke.md#cardlink) | Ein Link unter der Karte |
<!-- Ende erzeugt -->

#### CardLink

Genau eines von `page` und `url`.

<!-- erzeugt: manifest CardLink -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `label` | ja | [Text](manifest.md#text), höchstens 80 Zeichen | Beschriftung |
| `page` | nein | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Seite des Plugins, statt `url` |
| `url` | nein | Text, höchstens 500 Zeichen | Adresse mit `https`, statt `page` |
<!-- Ende erzeugt -->
