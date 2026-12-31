# Stellen und Blöcke

Es gibt zwei Arten von Bausteinen, die leicht zu verwechseln sind:

| | Beschrieben in | Inhalt | Heute sichtbar |
|---|---|---|---|
| [Anzeige-Bausteine](#anzeige-bausteine-des-dienstes) | Daten, die der Dienst schreibt | veränderlich | ja, in allen Apps |
| [Feste Karten](#feste-karte-uicard-und-uisection) und Menüeinträge im Manifest | `blocks` und `slots` | fest | ja, in allen Apps |
| [Formulare und Tabellen im Manifest](#blöcke-im-manifest) | `blocks` und `slots` | aus einer Sammlung | ja, in allen Apps ab 0.8.7 |

## Anzeige-Bausteine des Dienstes

Der Dienst schreibt sie mit [`PUT /ext/<id>/<Baustein>/<Schlüssel>`](dienst.md#karten-und-eigene-daten). Sie liegen auf den Geräten und sind auch offline da. Unbekannte Felder lehnt der Server ab.

| Baustein | Erscheint |
|---|---|
| `ui.card` | unter **Verein › Apps**. Auf „Heute“ nur mit Knopf oder wenn die Karte einer Person gehört, höchstens drei |
| `ui.section` | im Termin |
| `ui.menu` | als Menüeintrag unter **Apps** wie eine [Seite im Menü](#was-stellen-heute-bewirken); er öffnet einen Link im Browser |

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

| Stelle | Erscheint |
|---|---|
| `nav.sidebar`, `nav.more`, `admin.page` | als Eintrag unter **Apps**: am großen Bildschirm in der Seitenleiste, sonst unter **Verein** und im Profil. Eine Seite steht dort nur einmal, auch wenn mehrere Stellen sie nennen |
| `home.card` | unter **Verein › Apps**. Auf „Heute“ stehen nur Karten von Diensten, die etwas zu tun geben oder an die Person selbst gehen |
| `event.section`, `event.aside`, `event.form` | in jedem Termin, für den das Plugin freigegeben ist, nie in einem privaten. Alle drei stehen an derselben Stelle |
| `group.section` | in jeder freigegebenen Gruppe unter „Info“, nie in einer privaten |
| `profile.section` | im eigenen Profil, nie in dem anderer |

Vor 0.8.7 zeigte die App an `home.card` und `event.section` nur [feste Karten](#feste-karte-uicard-und-uisection), an den übrigen Stellen nichts.

- Führt der Link einer Karte am Termin oder in einer Gruppe auf eine eigene Seite, bekommt diese deren ID als `target`. Bei `identity: none` nicht: Sie
  könnte verraten, wer schreibt.
- Einträge sieht nur, wer das Plugin nutzen und die Seite öffnen darf. Wird das entzogen, öffnet sich die Seite sofort nicht mehr; der Eintrag
  verschwindet, sobald die App das nächste Mal nachfragt, bei offener App spätestens nach einer Minute beim nächsten Seitenwechsel.
- Vereins-Admins können Menüeinträge und Karten eines Plugins [ausblenden](../betrieb.md#mitgliedern-den-weg-zeigen).
- Ohne Netz zeigt die App die Einträge vom letzten Mal.

Steht eine Seite nur an Stellen mit `visible_to`, sehen und öffnen sie allein Personen mit einer der genannten Rollen, egal an welcher Stelle. So sperrst du
eine Auswertung für alle anderen:

```json
"slots": [
  { "slot": "nav.more", "page": "auswertung", "visible_to": ["kasse"] }
]
```

Die Dateien der Seite bleiben öffentlich. Die Daten schützt `read` der Sammlung.

### Symbole

`icon` ist einer dieser Namen: `calendar`, `chart`, `clipboard`, `clock`, `file`, `flag`, `image`, `info`, `key`, `list`, `mail`, `map`, `message`,
`receipt`, `settings`, `shield`, `users`, `wrench`. Ohne `icon` oder mit einem anderen Namen steht dort das allgemeine Symbol für Plugins.

## Blöcke im Manifest

Ein vollständiges Beispiel: [Formular und Liste ohne Programmieren](../rezepte/formular-ohne-code.md).

- **Woran der Eintrag hängt,** sagt die Stelle: am Termin an diesem (oder an der Serie, je nach `owner` der Sammlung), in der Gruppe an ihr, im Profil an der Person selbst.
- **Mit `sync: true`** gehen Formular und Tabelle auch ohne Netz. **Mit `sync: false`** nur mit Verbindung; die App legt dann nichts auf dem Gerät ab.
- Ein Formular sieht nur, wer dort schreiben darf, und eine Tabelle nur, wer die Sammlung lesen darf. Eigene Einträge lassen sich in der Tabelle löschen, ändern nicht.
- Wer abschickt, nennt sich damit deinem Dienst. Plugins mit `identity: none` haben deshalb keine Formulare und Tabellen.
- Braucht ein Formular eine Feldart, die eine ältere App nicht kennt, zeigt diese den ganzen Block nicht statt eines halben.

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

Zeigt Datensätze einer Sammlung, soweit die Person sie lesen darf. Mit `sync: false` lädt die App höchstens die neuesten 1.000 und sagt, wenn es mehr gibt.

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

Fester Text aus dem Manifest, ohne Formatierung (kein Markdown). Der Link öffnet eine Seite des Plugins oder eine Adresse im Browser; auf eine Seite, die die Person nicht öffnen darf, erscheint er nicht. Nicht zu verwechseln mit den gleichnamigen Bausteinen des Dienstes.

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
