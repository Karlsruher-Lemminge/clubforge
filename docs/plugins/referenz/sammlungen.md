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
| `limits` | nein | Liste aus [Limit](sammlungen.md#grenzen), höchstens 10 | Obergrenzen, die der Server einhält |
| `files` | nein | [Files](sammlungen.md#dateien) | genau dann, wenn ein Feld `format: file` hat; nur online |
| `link` | nein | [EventLink](sammlungen.md#veranstaltung) oder [SignupLink](sammlungen.md#eintragung) | Verknüpfung mit Terminen der Gruppe; nur mit `private_group` |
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
| `editors` | wer den Besitzer bearbeiten darf: Admins der Gruppe und des Vereins; beim Termin auch, wer ihn angelegt hat oder verantwortlich ist, solange die Person ihn sieht. Nur bei `rudel`, `event`, `occurrence` |
| `role:<id>` | Personen mit dieser Rolle des Plugins, unabhängig vom Besitzer |
| `role:club_admin` | Vereins-Admins |
| `plugin` | der Dienst des Plugins |

- **Anlegen mit `author` in `write`:** alle, die den Besitzer sehen; bei `member` also jede Person nur an sich selbst.
- **`viewers` in `write`** erlaubt allen, die den Besitzer sehen, auch fremde Einträge zu ändern.
- **Wer liest, kann Einträge verknüpfen:** `author` enthält die Kennung, sobald die Person zugestimmt hat. Alle Lesenden sehen also, welche Einträge von derselben Person stammen, und erkennt sie jemand an einem, kennt er alle. Nur bei `sync: true` erfahren andere sie nicht.
- **Vereins-Admins** lesen nicht von selbst mit. Sollen sie es, schreibe `role:club_admin` hinein.
- **Eigenes löschen** geht auch ohne Schreibrecht, über eine Seite aber erst nach der Zustimmung. Ausnahme: eine [Eintragung](#eintragung) nach der Frist.
- **Private Gruppen** und Termine nur für sie nehmen keine Datensätze an, außer bei einem Plugin mit [`private_group`](../konzepte.md#plugin-für-eine-einzelne-gruppe) in seiner Gruppe. An archivierten Gruppen entsteht nichts Neues.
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

## Grenzen

Mit `limits` hält der Server eine Obergrenze ein: zehn Plätze je Schicht, ein Boot nur einmal je Tag, eine Stimme je Person. Das gilt auch, wenn mehrere im selben Moment speichern, und braucht keinen eigenen Dienst.

```json
"collections": {
  "schichten": {
    "schema": {
      "type": "object",
      "required": ["name", "plaetze"],
      "properties": {
        "name": { "type": "string", "maxLength": 80 },
        "plaetze": { "type": "integer", "minimum": 0, "maximum": 100 }
      }
    },
    "owner": "club",
    "read": ["viewers"],
    "write": ["role:leitung"]
  },
  "helfer": {
    "schema": {
      "type": "object",
      "required": ["schicht"],
      "properties": { "schicht": { "type": "string", "format": "uuid" } }
    },
    "owner": "club",
    "read": ["author", "role:leitung"],
    "write": ["author"],
    "limits": [
      {
        "id": "einmal",
        "within": "collection",
        "by": ["schicht"],
        "author": true,
        "max": 1
      },
      {
        "id": "schicht-voll",
        "within": "collection",
        "by": ["schicht"],
        "max": { "collection": "schichten", "id": "schicht", "field": "plaetze" }
      }
    ]
  }
}
```

Jede Person trägt sich höchstens einmal je Schicht ein, und jede Schicht nimmt nur so viele auf, wie in ihrem Datensatz unter `plaetze` steht.

<!-- erzeugt: manifest Limit -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `id` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Name der Regel; die Seite bekommt ihn mit `limit_reached` |
| `within` | ja | `owner` \| `collection` | `owner`: je Besitzer, etwa je Termin. `collection`: über die ganze Sammlung |
| `by` | nein | Liste aus Text, 1 bis 60 Zeichen, höchstens 5 | Je gleichem Wert dieser Pflichtfelder wird für sich gezählt |
| `author` | nein, sonst `false` | `true` \| `false` | `true`: zusätzlich je Person, die den Datensatz angelegt hat |
| `overlap` | nein | [Overlap](sammlungen.md#zeiträume) | Nur zählen, was sich zeitlich überschneidet |
| `max` | ja | Ganzzahl, 1 bis 50.000 oder [LimitSetting](sammlungen.md#einstellung-als-grenze) oder [LimitRecord](sammlungen.md#zahl-aus-einem-datensatz) | So viele Datensätze sind erlaubt: Zahl, Einstellung oder Feld eines anderen Datensatzes |
<!-- Ende erzeugt -->

Eine Sammlung hat höchstens zehn Regeln. Sie gelten alle; die Antwort nennt die erste verletzte in der Reihenfolge des Manifests.

| Du willst | Regel |
|---|---|
| jedes Boot nur einmal je Tag | `"within": "collection", "by": ["boot", "tag"], "max": 1` |
| eine Stimme je Person | `"within": "collection", "author": true, "max": 1` |
| eine Anmeldung je Person und Termin | `"within": "owner", "author": true, "max": 1` mit `owner: "occurrence"` |
| höchstens 20 Anmeldungen je Termin | `"within": "owner", "max": 20` mit `owner: "occurrence"` |
| ein Platz nie doppelt zur selben Zeit | `"within": "collection", "by": ["platz"], "overlap": { "from": "von", "to": "bis" }, "max": 1` |

### Einstellung als Grenze

So legt der Admin die Zahl fest, etwa `"max": { "setting": "anzahl", "default": 1 }`. Nachkommastellen fallen weg.

<!-- erzeugt: manifest LimitSetting -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `setting` | ja | Text, Muster `^[a-z][a-z0-9_]{0,39}$` | Einstellung vom Typ `number` |
| `default` | ja | Ganzzahl, höchstens 50.000 | Gilt, solange der Admin nichts eingetragen hat |
<!-- Ende erzeugt -->

### Zahl aus einem Datensatz

So hat jede Schicht ihre eigene Zahl. Gibt es den Datensatz nicht oder nicht mehr, ist dort kein Platz.

<!-- erzeugt: manifest LimitRecord -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung, in der die Zahl steht |
| `id` | ja | Text, 1 bis 60 Zeichen | Feld aus `by` mit der ID jenes Datensatzes, Format `uuid` |
| `field` | ja | Text, 1 bis 60 Zeichen | Pflichtfeld jenes Datensatzes mit einer ganzen Zahl |
<!-- Ende erzeugt -->

Wer die andere Sammlung schreiben darf, legt die Grenze fest. Gib das Recht also nur denen, die es dürfen sollen.

### Zeiträume

Mit `overlap` zählt, wie viele Einträge höchstens **gleichzeitig** laufen.

<!-- erzeugt: manifest Overlap -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `from` | ja | Text, 1 bis 60 Zeichen | Pflichtfeld mit dem Beginn, `date` oder `date-time` |
| `to` | ja | Text, 1 bis 60 Zeichen | Pflichtfeld mit dem Ende, gleiches Format; bei `date` zählt der Endtag mit |
<!-- Ende erzeugt -->

- Mit `date` gehört der Endtag dazu: 1. bis 3. Mai und 3. bis 5. Mai überschneiden sich.
- Mit `date-time` gehört das Ende nicht dazu: Auf 10 bis 11 Uhr darf 11 bis 12 Uhr folgen. Verlangt ist die Form `2027-05-01T18:00:00Z`, auch mit `+02:00` statt `Z`.
- Liegt das Ende vor dem Beginn, kommt `invalid_record`, bei `date-time` auch, wenn beide gleich sind.

### Wenn nichts mehr frei ist

Die Brücke meldet `rejected`, der Dienst bekommt `409`, beide mit `limit_reached` und der `id` der Regel:

```js
/** `schicht` ist die `id` der Schicht; das Ergebnis ist ein Satz für die Person */
async function helfen(schicht) {
  try {
    await bridge.call('records.put', { collection: 'helfer', owner: { type: 'club' }, data: { schicht } });
    return 'Du bist eingetragen.';
  } catch (e) {
    if (e.details?.problem !== 'limit_reached') throw e;
    return e.details.limit === 'einmal' ? 'Du bist schon eingetragen.' : 'Diese Schicht ist voll.';
  }
}
```

Wer den Platz hat, steht nicht in der Antwort. **Dass** er vergeben ist, erfährt aber jede Person, die schreiben darf, auch ohne Leserecht. Enthält `by` ein Feld, das jemanden nennt, lässt sich so abfragen, ob es zu dieser Person einen Eintrag gibt.

### Was du wissen musst

- **Gezählt wird alles** in der Sammlung, auch was die Person nicht lesen darf und was der Dienst anlegt. Gelöschtes zählt nicht.
- **Regeln gelten für alle**, auch für Rollen und den Dienst. Nur `author: true` betrifft den Dienst nicht, denn er ist keine Person.
- **`author: true` braucht die Zustimmung** der Person. Ohne sie meldet Anlegen und Ändern immer `consent_required`; rufe vorher `identity.token` auf.
- **Felder in `by`** und `overlap` müssen in `required` stehen und genau einen Wert haben, nie `null`. Texte vergleicht clubforge Zeichen für Zeichen: „Vierer“ und „vierer“ sind zwei Boote. Nimm ein `enum` oder eine ID.
- **Ändern** prüft eine Regel nur, wenn sich ihre Felder ändern. `version` wirkt wie sonst.
- **Neue oder strengere Regel:** Vorhandene Einträge bleiben, auch wenn sie sie schon verletzen. Neue kommen erst dazu, wenn wieder Platz ist.
- **Wiederholen** mit demselben [`key`](bruecke.md#anlegen-ohne-doppel) meldet nie `limit_reached`, solange es den Eintrag gibt: Er kommt zurück, ohne Leserecht `record_id_taken`.
- **Mit `sync: true`** gelten Grenzen auch, aber erst, wenn der Eintrag beim Server ankommt. Wer offline speichert, erfährt also später, dass nichts mehr frei war. Für knappe Plätze nimm `sync: false`.
- **Ältere clubforge** kennen `limits` nicht und lehnen das Manifest ab. Setze `min_clubforge` auf `0.8.3`.

## Dateien

Fotos, PDFs und Office-Dateien gehören zu einem Datensatz: ein Beleg zur Abrechnung, ein Bild zum Gerät. Zwei Angaben im Manifest genügen, ein Feld mit `"format": "file"` und `files` an der Sammlung:

```json
"collections": {
  "belege": {
    "schema": {
      "type": "object",
      "required": ["zweck", "dateien"],
      "properties": {
        "zweck": { "type": "string", "maxLength": 200 },
        "dateien": {
          "type": "array",
          "minItems": 1,
          "maxItems": 5,
          "items": { "type": "string", "format": "file" }
        }
      }
    },
    "owner": "club",
    "read": ["author", "role:kasse"],
    "write": ["author"],
    "files": { "types": ["image", "pdf"], "max_mb": 10 }
  }
}
```

<!-- erzeugt: manifest Files -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `max_mb` | nein, sonst `10` | Ganzzahl, 1 bis 20 | Größte Datei in MB; Bilder höchstens 10 |
| `types` | nein, sonst `["image", "pdf"]` | Liste aus `image` \| `pdf` \| `office`, 1 bis 3 | Was die Sammlung annimmt, erkannt am Inhalt der Datei |
<!-- Ende erzeugt -->

`files: {}` nimmt die Vorgaben. In der Seite sind es drei Schritte, vollständig im Rezept [Belege mit Foto](../rezepte/belege-mit-foto.md):

1. [`files.upload`](bruecke.md#filesupload) lädt die Datei hoch und liefert ihre `id`.
2. [`records.put`](bruecke.md#recordsput) speichert die `id` im Feld. Erst damit hängt die Datei am Datensatz.
3. [`files.read`](bruecke.md#filesread) holt den Inhalt. Name, Typ und Größe stehen schon in `files` am Datensatz.

**Wer sie sieht:** genau, wer den Datensatz liest. Eigene Rechte haben Dateien nicht, und es gibt keinen Link, den man weitergeben könnte.

**Was mit ihnen passiert:**

- Bilder speichert clubforge neu als WebP, höchstens 2048 Pixel, ohne Aufnahmeort und Kameradaten. Das Original bleibt nicht erhalten; für `max_mb` zählt die neue Fassung. PDFs und Office-Dateien bleiben, wie sie sind, **mit** ihren Angaben zu Autor und Programm.
- Eine Datei, die kein Datensatz nennt, verschwindet 24 Stunden nach dem Hochladen.
- Streichst du ihre `id` beim Ändern aus `data` oder löschst den Datensatz, ist die Datei weg.
- Anhängen kann eine Datei nur, wer sie hochgeladen hat, und nur an einen Datensatz. Wer einen fremden Datensatz ändern darf, lässt vorhandene `id`s stehen oder streicht sie.

**Was du wissen musst:**

- Hochladen braucht die Zustimmung der Person; rufe vorher `identity.token` auf. Bei `identity: none` gibt es keine Dateien.
- Der [Dienst](dienst.md#dateien) liest Dateien, hochladen kann er keine.
- Nur mit `sync: false`. Blöcke (`ui.form`, `ui.table`) zeigen Dateien nicht.
- Der Verein braucht einen [Objektspeicher](../../betrieb/anhaenge.md). Ohne ihn kommt `unavailable`; sag das der Person, statt den Knopf still scheitern zu lassen.
- Anhänge in Chat und Terminen kann man melden, Dateien an Datensätzen nicht. Lesen viele mit, sorge selbst dafür, dass eine Rolle Einträge löschen kann.
- Beim [Export](../betrieb.md#daten-sichern-und-einlesen) stehen nur die `id`s in der Datei. Einlesen lassen sich Datensätze mit Dateien nur, solange diese noch daran hängen.
- Videos, GPX-Strecken und ZIP-Archive nimmt clubforge hier nicht an. Weitere [Grenzen](grenzwerte.md#dateien-an-datensätzen).
- Ältere clubforge kennen `files` nicht und lehnen das Manifest ab. Setze `min_clubforge` auf `0.8.6`.

## Verknüpfte Sammlungen

Eine Gruppe plant ihre Veranstaltungen, und wer hilft, trägt sich ein. Mit `link` hält clubforge dazu selbst einen Termin in der Gruppe aktuell, ohne [Dienst](dienst.md). Das geht nur in Plugins mit [`private_group`](../konzepte.md#plugin-für-eine-einzelne-gruppe) und nur online.

```json
"private_group": true,
"collections": {
  "veranstaltungen": {
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["titel", "helfer"],
      "properties": {
        "titel": { "type": "string", "minLength": 1, "maxLength": 100 },
        "tag": { "type": "string", "format": "date" },
        "beginn": { "type": "string", "maxLength": 5 },
        "helfer": { "type": "integer", "minimum": 1, "maximum": 99 }
      }
    },
    "owner": "rudel",
    "read": ["viewers"],
    "write": ["editors"],
    "link": {
      "kind": "event",
      "title": "titel",
      "start_date": "tag",
      "start_time": "beginn",
      "minimum": "helfer",
      "decline_until_days": 14,
      "remind_days": [42, 14]
    }
  },
  "eintragungen": {
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": ["veranstaltung"],
      "properties": { "veranstaltung": { "type": "string", "format": "uuid" } }
    },
    "owner": "rudel",
    "read": ["viewers"],
    "write": ["author", "editors"],
    "link": { "kind": "signup", "collection": "veranstaltungen", "record": "veranstaltung" }
  }
}
```

### Veranstaltung

<!-- erzeugt: manifest EventLink -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `kind` | ja | `"event"` | `event`: Die Sammlung enthält Veranstaltungen |
| `title` | ja | Text, 1 bis 60 Zeichen | Feld mit dem Titel des Termins |
| `place` | nein | Text, 1 bis 60 Zeichen | Feld mit dem Ort |
| `start_date` | ja | Text, 1 bis 60 Zeichen | `format: date`; fehlt der Wert, ist der Tag noch offen |
| `start_time` | nein | Text, 1 bis 60 Zeichen | `HH:MM`; ohne Wert ganztägig |
| `end_date` | nein | Text, 1 bis 60 Zeichen | `format: date`; ohne Wert endet es am selben Tag |
| `end_time` | nein | Text, 1 bis 60 Zeichen | `HH:MM` |
| `minimum` | nein | Text, 1 bis 60 Zeichen | ganze Zahl: so viele werden gebraucht |
| `decline_until_days` | nein | Ganzzahl, höchstens 365 | so viele Tage vorher trägt sich zuletzt jemand selbst aus |
| `remind_days` | nein | Liste aus Ganzzahl, 1 bis 365, höchstens 5 | so viele Tage vorher erinnert clubforge die ganze Gruppe, wenn noch jemand fehlt |
<!-- Ende erzeugt -->

- **Felder:** `title` ist ein Pflichtfeld mit Text, `start_date` und `end_date` haben `format: date`, `place`, `start_time` und `end_time` sind Texte, `minimum` ist eine Ganzzahl. Datum und Uhrzeit dürfen nicht Pflicht sein.
- **Tag offen:** Ohne Wert in `start_date` gibt es noch keinen Termin. Kommt der Tag dazu, entsteht er, und wer schon eingetragen ist, hat zugesagt.
- **Uhrzeiten** haben die Form `09:30` und meinen die Ortszeit. Ohne Beginn ist der Termin ganztägig, ohne Ende dauert er zwei Stunden. Passt etwas nicht zusammen, kommt `invalid_period`.
- **Änderungen gehen in beide Richtungen:** Wer den Termin in der App verschiebt oder umbenennt, ändert auch den Datensatz.
- **Tag wieder offen** oder Datensatz gelöscht: Der Termin wird abgesagt. Löscht jemand den Termin selbst, kommt er nicht von allein zurück.
- Der Datensatz trägt `event` mit `path` für [`ui.navigate`](bruecke.md#uinavigate) und `cancelled`.

### Eintragung

<!-- erzeugt: manifest SignupLink -->
| Feld | Pflicht | Wert | Bedeutung |
| --- | --- | --- | --- |
| `kind` | ja | `"signup"` | `signup`: Die Sammlung enthält Eintragungen |
| `collection` | ja | Text, Muster `^[a-z][a-z0-9_-]{0,39}$` | Sammlung mit `link.kind: event` |
| `record` | ja | Text, 1 bis 60 Zeichen | Feld mit der `id` der Veranstaltung |
| `role` | nein | Text, 1 bis 60 Zeichen | Feld mit der Aufgabe (`enum`) |
| `default_role` | nein | Text, höchstens 40 Zeichen | Aufgabe nach einer Zusage in der App |
| `max_by_role` | nein | Objekt: Name → Text, 1 bis 60 Zeichen, höchstens 10 | Aufgabe und das Zahlenfeld der Veranstaltung, das nennt, wie viele sie höchstens haben |
<!-- Ende erzeugt -->

- **Felder:** `collection` hat selbst `link` mit `kind: event`. `record` ist ein Pflichtfeld mit `format: uuid`, `role` ein Pflichtfeld mit `enum`. `default_role` steht genau dann da, wenn `role` da ist, und nennt einen Wert daraus. `max_by_role` ordnet einer Aufgabe ein Ganzzahlfeld der Veranstaltung zu. Weitere Pflichtfelder gehen nicht, denn eine Zusage in der App füllt sie nicht aus.
- **Eintragung und Zusage sind dasselbe:** Wer sich auf der Seite einträgt, sagt im Termin zu, und umgekehrt. Austragen sagt ab.
- Jede Person trägt sich je Veranstaltung **einmal** ein. Sonst, und wenn eine Aufgabe aus `max_by_role` besetzt ist, kommt `limit_reached`, mit `details.limit` = `signup` oder `role`.
- Gibt es die Veranstaltung nicht mehr oder soll eine Eintragung zu einer anderen wechseln, kommt `unknown_event`.
- Nach der Frist aus `decline_until_days` kommt `decline_closed`, auf der Seite und beim Absagen in der App. Admins der Gruppe und Vereins-Admins können jemanden weiter austragen.
- Wer die Gruppe verlässt, verliert seine Eintragungen zu künftigen Veranstaltungen.
- Der Datensatz trägt den Namen in `name`, auch ohne Zustimmung: Dieselben Leute sehen ihn am Termin. Welche Eintragung die eigene ist (`mine`), erfährt die Seite erst mit Zustimmung.

Ältere clubforge kennen `link` nicht und lehnen das Manifest ab. Setze `min_clubforge` auf `0.8.19`.

## Was Sammlungen nicht können

- **Mehrere Datensätze auf einmal schreiben:** Jeder Aufruf betrifft einen. Startdaten liest ein Vereins-Admin als [Datei](../betrieb.md#daten-sichern-und-einlesen) ein. Bricht deine Seite nach dem ersten ab, fehlt der zweite. Was zusammengehört, gehört in einen Datensatz.
- **Zählen und rechnen:** Summen, Filter nach Feldern und Sortierung macht die Seite, nachdem sie alle Seiten der Liste gelesen hat. Sie zählt dabei nur, was die Person lesen darf.

`version` schützt nur davor, eine fremde Änderung am selben Datensatz zu überschreiben. Obergrenzen und Einmaligkeit hält clubforge mit [`limits`](#grenzen) ein. Muss eine andere Regel sicher gelten, etwa eine Frist oder eine Warteliste, braucht es einen [Dienst](dienst.md), der als Einziger schreibt.

## Schema

Eine Teilmenge von JSON-Schema. Die oberste Ebene ist ein Objekt.

<!-- erzeugt: schemawoerter -->
| `type` | Erlaubte Schlüsselwörter |
| --- | --- |
| `object` | `additionalProperties`, `description`, `properties`, `required`, `title` |
| `array` | `description`, `items`, `maxItems`, `minItems`, `title` |
| `string` | `description`, `enum`, `format`, `maxLength`, `minLength`, `title` |
| `number` | `description`, `enum`, `maximum`, `minimum`, `title` |
| `integer` | `description`, `enum`, `maximum`, `minimum`, `title` |
| `boolean` | `description`, `title` |
<!-- Ende erzeugt -->

- `type` darf eine Liste aus einem Typ und `"null"` sein, etwa `["string", "null"]`. `enum` gibt es nur für Texte und Zahlen; ohne `type` meint es Texte.
- Felder, die nicht in `properties` stehen, sind immer verboten, auch ohne `additionalProperties`. Erlaubt ist dort nur `false`.
- Texte und Listen haben auch ohne `maxLength` und `maxItems` eine [Obergrenze](grenzwerte.md#schema-einer-sammlung).
- `format` kennt `date` (`2026-10-15`), `date-time` (mit Zeitzone), `uuid`, `uri` (nur `https`) und `file` ([Datei](#dateien)).
- `$ref`, `pattern`, `anyOf`, `oneOf`, `allOf`, `default` und alles Übrige lehnt der Prüfer ab.
- Feldnamen haben 1 bis 60 Zeichen und enthalten kein `/`.

**Personen speichern:** Damit clubforge eine Kennung als Person erkennt, muss das Feld auf oberster Ebene liegen, `"type": "string", "format": "uuid"` haben und in einem Block `ui.form` der Sammlung mit `"kind": "member"` stehen. Du musst den Block
nirgends anzeigen; er sagt clubforge schon so, welches Feld Personen nennt. Er muss auch alle Pflichtfelder der Sammlung enthalten. Nur mit ihm prüft clubforge, ob es die Person gibt, und zeigt sie nach einem Widerruf nicht mehr. Ohne ihn bleibt die
Kennung ein gewöhnlicher Text.

**Ändern:** Ein neues Schema gilt ab dem nächsten Schreiben; vorhandene Datensätze bleiben, wie sie sind. Siehe [Sammlungsschema ändern](../rezepte/schema-aendern.md).

## `sync`

Mit `sync: true` liegen die Datensätze auf den Geräten aller, die den Besitzer sehen. [Formulare und Tabellen](stellen-und-bloecke.md#blöcke-im-manifest) gehen damit auch ohne Netz. Eigene Seiten lesen über die Brücke immer vom Server, für sie lohnt es sich nicht. Beachte außerdem:

- `read` muss genau `["viewers"]` sein, denn die Datensätze gehen an alle, die den Besitzer sehen, und an niemanden sonst. `plugin` darf dort nicht stehen: Der Dienst liest solche Sammlungen nie, eigene Datensätze kann er ersetzen und löschen. Soll er lesen, nimm `sync: false` und schreibe `plugin` in `read`.
- Wer einen Datensatz angelegt hat, erfahren andere Mitglieder nicht (`author` ist `null`).
- Ein Zurück auf `false` gibt es nicht.
- Die [Grenzen](grenzwerte.md) sind enger.

## Wortfilter und Schreibsperre

Lesen andere Mitglieder mit (`viewers` in `read`, Besitzer keine Person), gelten die Regeln des Vereins wie im Chat: Wortfilter (`blocked_word`), Schreibsperre (`muted`) und bestätigte Verhaltensregeln (`rules_not_accepted`). Vertrauliche Sammlungen betrifft das nicht. Geprüft wird beim Anlegen und Ändern. Löschen darf auch, wer eine Schreibsperre hat. Was der Dienst schreibt, prüft clubforge nie; dafür bist du verantwortlich.
