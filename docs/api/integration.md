# Integrations-API

Für Werkzeuge des Vereins, die niemandem persönlich gehören: Hallenbelegung, Kassenbuch, Anzeige im Vereinsheim. Sie lesen Termine
und Mitglieder, pflegen eigene Termine, zeigen eigene Karten in der App und benachrichtigen Mitglieder, ohne dass jemand die App ändert.

Ein Werkzeug arbeitet mit einem **Dienstkonto**. Geht es dagegen um deine eigenen Termine, nimm die
[persönliche API](persoenlich.md). Brauchst du eigene Seiten und Formulare in der App, bau ein [Plugin](../plugins/README.md).

## In drei Minuten

1. Vereins-Admins schalten **Verwaltung › Module › Integrationen** ein.
2. Unter **Verwaltung › Integrationen** legen sie ein Dienstkonto mit den nötigen Rechten an und erzeugen ein Token.
3. Das Werkzeug fragt, wer es ist:

```bash
export CLUBFORGE_TOKEN=cfi_…
curl -H "Authorization: Bearer $CLUBFORGE_TOKEN" https://verein.example.org/api/v1/integration/me
```

Schaltet der Verein das Modul wieder aus, antwortet die API mit `404`, Webhooks gehen nicht mehr hinaus, und die App blendet Karten,
Abschnitte und Menüeinträge aus. Konten und Daten bleiben gespeichert.

Rechte, die Beschränkung auf eine Gruppe und was mit privaten Gruppen ist, steht unter
[Dienstkonto und Token](anmeldung.md#dienstkonto-und-token).

## Alle Endpunkte

Basis ist `https://verein.example.org/api/v1/integration`. Die Beschreibung als OpenAPI liegt unter
`/api/v1/integration/openapi.json`. Lade diese Datei herunter und öffne sie in einem Programm, das OpenAPI kennt: Die Seite
`/api/v1/integration/docs` bleibt im Browser leer.

<!-- erzeugt: endpunkte -->

| Methode und Pfad | Recht | Zweck |
|---|---|---|
| [`GET /me`](#get-me) | – | Eigenes Dienstkonto |
| [`GET /events`](#get-events) | `events:read` | Termine in einem Zeitraum |
| [`GET /members`](#get-members) | `members:read` | Mitglieder mit den Feldern für alle Mitglieder |
| [`PUT /ext/{namespace}/{type}/{key}`](#put-extnamespacetypekey) | `ext:write:<namespace>` | Erweiterungsdaten anlegen oder ersetzen |
| [`DELETE /ext/{namespace}/{type}/{key}`](#delete-extnamespacetypekey) | `ext:write:<namespace>` | Erweiterungsdaten löschen |
| [`GET /ext/{namespace}`](#get-extnamespace) | `ext:write:<namespace>` | Eigene Erweiterungsdaten eines Namespace |
| [`POST /notify`](#post-notify) | `notify:send` | Benachrichtigung an Mitglieder |

<!-- Ende erzeugt -->

In der OpenAPI stehen außerdem `GET /groups` und alles unter `/plugin`. Das ist für den Dienst eines
[Plugins](../plugins/README.md); ein einfaches Dienstkonto kann das Recht `groups:read` nicht bekommen und erhält dort `403`.
Die IDs von Gruppen findest du in `rudel_ids` der Termine.

## Lesen

### GET /me

<!-- erzeugt: endpunkt GET /me -->

Eigenes Dienstkonto. Braucht kein Recht.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | UUID | Dienstkonto |
| `name` | Text | Name, wie ihn die Verwaltung zeigt |
| `scopes` | Liste: Text | Rechte |
| `rudel_id` | UUID oder `null` | Gruppe, auf die das Konto beschränkt ist, sonst `null` |

**Beispiel**

```http
GET /api/v1/integration/me
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "id": "01a2ad03-fb03-785f-b52a-7367f061192f",
  "name": "Hallenplan",
  "scopes": [
    "events:read",
    "ext:write:hallenplan",
    "members:read",
    "news:read",
    "notify:send"
  ],
  "rudel_id": null
}
```

**Fehler: Token widerrufen, abgelaufen oder erfunden**

```http
GET /api/v1/integration/me
Authorization: Bearer cfi_…
```

Antwort `401`:

```json
{
  "type": "about:blank#invalid_token",
  "title": "invalid_token",
  "status": 401,
  "code": "invalid_token",
  "detail": "Unbekanntes Token"
}
```

<!-- Ende erzeugt -->

### GET /events

<!-- erzeugt: endpunkt GET /events -->

Termine in einem Zeitraum. Recht: `events:read`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `from` | Zeitpunkt oder `null` | Beginn des Zeitraums, mit Zeitzone; sonst jetzt |
| `to` | Zeitpunkt oder `null` | Ende des Zeitraums, ausschließlich; sonst 30 Tage nach `from` |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `occurrences[].id` | UUID | Einzeltermin |
| `occurrences[].event_id` | UUID | Termin oder Serie, zu der er gehört |
| `occurrences[].title` | Text | Titel |
| `occurrences[].start_at` | Zeitpunkt | Beginn |
| `occurrences[].end_at` | Zeitpunkt | Ende |
| `occurrences[].all_day` | `true`/`false` | Ganztägig |
| `occurrences[].location` | Text oder `null` | Ort |
| `occurrences[].cancelled_at` | Zeitpunkt oder `null` | Abgesagt am, sonst `null` |
| `occurrences[].rudel_ids` | Liste: UUID | Nicht private Gruppen, an die er geht |
| `occurrences[].capacity` | Zahl oder `null` | Höchstzahl der Personen, `null` ohne Grenze |
| `occurrences[].going` | Zahl | Zahl der Zusagen |
| `occurrences[].maybe` | Zahl | Zahl der Antworten „vielleicht“ |
| `occurrences[].waitlist` | Zahl | Personen auf der Warteliste |
| `occurrences[].updated_at` | Zeitpunkt | Zuletzt geändert |
| `occurrences[].cancel_reason` | Text oder `null` | Grund der Absage |
| `occurrences[].responsibles` | Liste: Objekt oder `null` | Verantwortliche des Termins und seiner Reihe; `null` ohne das Recht `members:read` |
| `occurrences[].responsibles[].id` | UUID | Mitglieds-ID |
| `occurrences[].responsibles[].display_name` | Text | Anzeigename |
| `occurrences[].responsibles[].person` | UUID oder `null` | Kennung beim Plugin, nur mit Zustimmung |

**Beispiel, gekürzt**

```http
GET /api/v1/integration/events?from=2027-01-03T16%3A59%3A00%2B00%3A00&to=2027-01-03T17%3A01%3A00%2B00%3A00
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "occurrences": [
    {
      "id": "9edfc953-dc39-5416-912c-511b47bcd656",
      "event_id": "01a2ad03-fb49-7628-912b-09b65d09f4b0",
      "title": "Tempotraining",
      "start_at": "2027-01-03T17:00:00Z",
      "end_at": "2027-01-03T18:00:00Z",
      "all_day": false,
      "location": "Seerundweg, Parkplatz Nord",
      "cancelled_at": null,
      "rudel_ids": [
        "01a2ad03-f61e-7e60-be1d-3c82dde8d744"
      ],
      "capacity": null,
      "going": 0,
      "maybe": 0,
      "waitlist": 0,
      "updated_at": "2026-12-25T11:44:09.090439Z",
      "cancel_reason": null,
      "responsibles": []
    }
  ]
}
```

**Fehler: Zeitzone fehlt**

```http
GET /api/v1/integration/events?from=2027-03-01T00:00:00
Authorization: Bearer cfi_…
```

Antwort `422`:

```json
{
  "type": "about:blank#invalid_query",
  "title": "invalid_query",
  "status": 422,
  "code": "invalid_query",
  "detail": "from und to brauchen eine Zeitzone"
}
```

<!-- Ende erzeugt -->

Die Liste enthält auch abgesagte Einzeltermine. `from` zählt mit, `to` nicht; entscheidend ist der Beginn. Private Termine fehlen.

### GET /members

<!-- erzeugt: endpunkt GET /members -->

Mitglieder mit den Feldern für alle Mitglieder. Recht: `members:read`.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `members[].id` | UUID | Mitglieds-ID |
| `members[].display_name` | Text | Anzeigename |
| `members[].first_name` | Text oder `null` | Vorname |
| `members[].last_name` | Text oder `null` | Nachname |
| `members[].joined_year` | Zahl oder `null` | Eintrittsjahr |
| `members[].fields` | Objekt | Profilfelder mit Freigabe „alle Mitglieder“ |

**Beispiel, gekürzt**

```http
GET /api/v1/integration/members
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "members": [
    {
      "id": "01a2ad03-f5f9-7ff9-a708-1906fb10859f",
      "display_name": "Otto Beispiel",
      "first_name": "Otto",
      "last_name": "Beispiel",
      "joined_year": 2019,
      "fields": {}
    },
    {
      "id": "d7425994-9bec-5394-89a9-f569d1a120c7",
      "display_name": "Ada",
      "first_name": "Ada",
      "last_name": "Admin",
      "joined_year": 2009,
      "fields": {
        "birthday": {
          "day": 1,
          "year": 1980,
          "month": 7,
          "day_month_only": false
        },
        "contact_email": "vorstand@example.org"
      }
    }
  ]
}
```

**Fehler: Dem Konto fehlt das Recht**

```http
GET /api/v1/integration/members
Authorization: Bearer cfi_…
```

Antwort `403`:

```json
{
  "type": "about:blank#missing_scope",
  "title": "missing_scope",
  "status": 403,
  "code": "missing_scope",
  "detail": "Dem Dienstkonto fehlt das Recht members:read",
  "scope": "members:read"
}
```

<!-- Ende erzeugt -->

`fields` enthält nur Profilfelder, die die Person für alle Mitglieder freigegeben hat. Dazu kann wie im
Beispiel eine Kontaktadresse gehören. Die Adresse, mit der sich jemand anmeldet, steht dort nie. Wer für die App gesperrt oder ausgetreten ist, fehlt.

## Eigene Termine pflegen

Ein Werkzeug kann Termine anlegen und aktuell halten: die Wettkämpfe eines Verbands, den Belegungsplan, die Trainingsplanung.
Du schickst unter einem **eigenen Schlüssel** jedes Mal den ganzen Stand. clubforge vergleicht und ändert nur, was anders ist.

- **Gleicher Stand, keine Wirkung.** Du darfst jede Nacht alles schicken. `unchanged` löst keine Mitteilung aus.
- **Nur Eigenes.** Termine, die ein Mitglied oder ein anderes Konto angelegt hat, änderst du nicht.
- **In der App** steht am Termin „über ‹Name des Kontos›“. Zusagen, Warteliste und Erinnerungen laufen wie sonst.
- **Ziel** sind nicht private Gruppen (`visibility: rudel` mit `rudel_ids`), bei einem beschränkten Konto nur seine. Für Termine
  an den ganzen Verein braucht das Konto zusätzlich `events:write:club`.
- **Zeiten** sind Ortszeit des Vereins ohne Zeitzone, etwa `2027-03-03T19:00:00`. Eine Serie bleibt über die Zeitumstellung bei ihrer
  Uhrzeit. Sie braucht ein Ende: `until_local` oder `COUNT` in der Regel.
- **`?dry_run=true`** rechnet alles durch und schreibt nichts.

Der Schlüssel hat bis zu 100 Zeichen und steht in der Adresse, also kodiere ihn. Nimm die Kennung aus deinem System und nichts, was
eine Person verrät.

### Der Verein hat das letzte Wort

Ändert jemand im Verein einen deiner Termine, gilt das **je Feld** und bleibt. Dein nächstes `PUT` ändert die übrigen Felder und nennt
die ausgelassenen in `skipped_fields`. Das ist kein Fehler: Versuche nicht, sie durchzusetzen. Beginn, Wiederholung und Ende einer
Serie gehören dabei zusammen.

- Einen **einzelnen Termin**, den jemand verlegt, abgesagt oder gelöscht hat, lässt du ebenso stehen.
- Hat der Verein den **ganzen Termin** gelöscht oder in einen privaten Bereich verlegt, antwortet jedes `PUT` mit
  `409 removed_by_club`. Schick ihn dann nicht unter einem neuen Schlüssel.
- **Teilt** jemand die Serie („dieser und folgende“), behalten beide Teile deinen Schlüssel. `GET /events/own` zeigt sie einzeln, den zweiten mit
  `from_date`.
- Im Verein kann, wer den Termin bearbeiten darf, unter „Bearbeiten“ wählen, dass wieder du ihn pflegst. Du bekommst dann `EventUpdated`
  ohne `by_self`; schick den Stand noch einmal.

### Wen eine Änderung erreicht

Verlegst du einen Termin oder sagst ihn ab, erfahren es alle Betroffenen, wie bei einer Änderung von Hand. Das lässt sich nicht abschalten.
Nur beim **Anlegen** unterdrückt `quiet: true` die Mitteilungen über neue Termine; nimm das für den ersten Import. In der
Zusammenfassung per Mail stehen sie trotzdem.

### Verantwortliche eintragen

`responsible_ids` nennt Personen aus der Zielgruppe. **Sie dürfen den Termin bearbeiten und sehen, wer teilnimmt.** Ein Dienstkonto
braucht dafür `members:read` und nimmt die IDs aus `GET /members`, der Dienst eines Plugins nimmt seine eigenen Kennungen. Wer nicht (mehr) in
Frage kommt, steht in `unknown_people`, der Termin wird trotzdem geschrieben. Eingetragene erfahren es gesammelt: eine Mitteilung,
sobald zehn Minuten nichts mehr dazukam.

### Notbremse

Ein Fehler in deiner Quelle soll nicht die Saison absagen. Ein Aufruf, der künftige Termine absagt, verlegt oder löscht, zählt deshalb
einmal, bei Terminen mit Antworten je Termin (`heavy` in der Antwort). Ab 30 in einer Stunde lehnt clubforge ihn mit `429 bulk_change` ab und
sperrt das Schreiben, bis ein Vereins-Admin es freigibt; die Freigabe gilt eine Stunde. Alle Vereins-Admins bekommen eine
Mitteilung. Brich dann ab und melde es, statt es weiter zu versuchen. Prüfe größere Änderungen vorher mit `dry_run`.

### PUT /events/{key}

<!-- erzeugt: endpunkt PUT /events/{key} -->

<!-- Ende erzeugt -->

Was du weglässt, bekommt seinen Standard, nicht den bisherigen Wert.

### PUT /events/{key}/dates/{day}

<!-- erzeugt: endpunkt PUT /events/{key}/dates/{day} -->

<!-- Ende erzeugt -->

`day` ist der Tag aus der Regel der Serie, auch wenn der Termin auf einen anderen verlegt ist. Auch hier gilt der ganze Stand: `{}`
heißt „folgt der Serie“ und nimmt deine eigene Absage zurück, nie die des Vereins.

### DELETE /events/{key}

<!-- erzeugt: endpunkt DELETE /events/{key} -->

<!-- Ende erzeugt -->

Hat niemand geantwortet und noch nichts begonnen, verschwindet der Termin. Sonst sagt clubforge die künftigen ab, Vergangenes bleibt stehen.
Eine Serie endet damit. Ein späteres `PUT` mit demselben Schlüssel nimmt das zurück oder legt neu an.

### GET /events/own

<!-- erzeugt: endpunkt GET /events/own -->

<!-- Ende erzeugt -->

Wird das Konto gelöscht, entscheiden die Vereins-Admins: Die Termine bleiben mit dem Namen des Kontos stehen und gehören dann dem Verein,
oder die künftigen entfallen.

### Vollständiges Beispiel: Wettkampf-Abgleich

<!-- erzeugt: quelltext wettkampf_abgleich.py -->

<!-- Ende erzeugt -->

### Vollständiges Beispiel: Trainingsplan übertragen

<!-- erzeugt: quelltext trainingsplan_uebertragen.py -->

<!-- Ende erzeugt -->

## Erweiterungsdaten

Ein Werkzeug kann eigene Daten an den Verein, eine Gruppe, einen Termin oder eine Person hängen. Ein Eintrag ist eindeutig durch
**Namespace**, **Typ** und **Schlüssel**; ein zweites `PUT` ersetzt ihn. Typen, die mit `ui.` beginnen, zeigt die App als
[Baustein](#anzeige-bausteine). Alle anderen speichert clubforge nur.

Wer den Besitzer sieht, sieht den Eintrag, auch offline auf dem Gerät:

| `owner_type` | `owner_id` | Sichtbar für |
|---|---|---|
| `club` | – | alle Mitglieder |
| `rudel` | ID der Gruppe | Mitglieder der Gruppe |
| `event` | ID des Termins | wer den Termin sieht; nicht an private Termine |
| `occurrence` | ID des Einzeltermins | wer den Einzeltermin sieht |
| `member` | ID des Mitglieds | nur diese Person |

Leg deshalb nichts Vertrauliches in eigene Typen: Auch was die App nicht anzeigt, liegt auf den Geräten.

- Namespace: `^[a-z][a-z0-9-]{1,39}$`, Typ: `^[a-z][a-z0-9_.-]{0,39}$`, Schlüssel: bis 100 Zeichen.
- Gelöschtes verschwindet beim nächsten Abgleich von den Geräten und nach 30 Tagen endgültig. Verschwindet der Termin, gehen seine
  Einträge mit.
- Vereins-Admins können alle Einträge eines Namespace löschen.
- Unter Karten und Abschnitten steht als Herkunft der Name des Dienstkontos.

### PUT /ext/{namespace}/{type}/{key}

<!-- erzeugt: endpunkt PUT /ext/{namespace}/{type}/{key} -->

Erweiterungsdaten anlegen oder ersetzen. Recht: `ext:write:<namespace>`.

| Eingabe als JSON | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `owner_type` | `club`, `rudel`, `event`, `occurrence`, `member` | ja | Woran der Eintrag hängt |
| `owner_id` | UUID oder `null` |  | ID dazu; bei `club` weglassen |
| `data` | Objekt | ja | Inhalt, höchstens 16 KB; bei `ui.*` nach festem Schema |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | UUID | Eintrag; folgt aus Namespace, Typ und Schlüssel |
| `namespace` | Text | Namespace |
| `type` | Text | Typ |
| `key` | Text | Schlüssel |
| `owner_type` | Text | Woran der Eintrag hängt |
| `owner_id` | UUID oder `null` | ID dazu, bei `club` `null` |
| `data` | Objekt | Inhalt |
| `updated_at` | Zeitpunkt | Zuletzt geändert |

**Karte für alle Mitglieder**

```http
PUT /api/v1/integration/ext/hallenplan/ui.card/heute
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "club",
  "data": {
    "v": 1,
    "title": "Hallenplan heute",
    "text": "**Halle 1** ist ab 18 Uhr frei.",
    "metrics": [
      {
        "label": "Frei",
        "value": "2"
      }
    ],
    "items": [
      {
        "label": "Halle 2",
        "value": "belegt bis 20:00"
      }
    ],
    "link": {
      "label": "Ganzer Plan",
      "url": "https://halle.example.org/plan"
    },
    "button": {
      "label": "Ich komme heute",
      "action": "kommt"
    },
    "order": 10
  }
}
```

Antwort `200`:

```json
{
  "id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
  "namespace": "hallenplan",
  "type": "ui.card",
  "key": "heute",
  "owner_type": "club",
  "owner_id": null,
  "data": {
    "v": 1,
    "link": {
      "url": "https://halle.example.org/plan",
      "label": "Ganzer Plan"
    },
    "text": "**Halle 1** ist ab 18 Uhr frei.",
    "items": [
      {
        "label": "Halle 2",
        "value": "belegt bis 20:00"
      }
    ],
    "order": 10,
    "title": "Hallenplan heute",
    "button": {
      "label": "Ich komme heute",
      "action": "kommt"
    },
    "metrics": [
      {
        "label": "Frei",
        "value": "2"
      }
    ]
  },
  "updated_at": "2026-12-25T11:44:09.298835Z"
}
```

**Eigene Daten an einem Einzeltermin**

```http
PUT /api/v1/integration/ext/hallenplan/belegung/9edfc953-dc39-5416-912c-511b47bcd656
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "occurrence",
  "owner_id": "9edfc953-dc39-5416-912c-511b47bcd656",
  "data": {
    "halle": 1,
    "schluessel": "Kasten"
  }
}
```

Antwort `200`:

```json
{
  "id": "80418638-4a23-5c4f-8389-e308ac1eabc7",
  "namespace": "hallenplan",
  "type": "belegung",
  "key": "9edfc953-dc39-5416-912c-511b47bcd656",
  "owner_type": "occurrence",
  "owner_id": "9edfc953-dc39-5416-912c-511b47bcd656",
  "data": {
    "halle": 1,
    "schluessel": "Kasten"
  },
  "updated_at": "2026-12-25T11:44:09.338592Z"
}
```

**Fehler: Der Baustein passt nicht zu seinem Schema**

```http
PUT /api/v1/integration/ext/hallenplan/ui.card/heute
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "club",
  "data": {
    "v": 1
  }
}
```

Antwort `422`:

```json
{
  "type": "about:blank#invalid_record",
  "title": "invalid_record",
  "status": 422,
  "code": "invalid_record",
  "detail": "Der Baustein passt nicht zu seinem Schema",
  "issues": [
    {
      "path": "/title",
      "message": "Dieses Feld ist Pflicht"
    }
  ]
}
```

**Fehler: Die Anfrage selbst ist falsch aufgebaut, hier fehlt `data`**

```http
PUT /api/v1/integration/ext/hallenplan/ui.card/heute
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "club"
}
```

Antwort `422`:

```json
{
  "type": "about:blank#invalid_input",
  "title": "invalid_input",
  "status": 422,
  "code": "invalid_input",
  "detail": "Eine Angabe fehlt oder passt nicht. Bitte prüfe die Eingaben.",
  "issues": [
    {
      "path": "/data",
      "message": "Dieses Feld ist Pflicht"
    }
  ]
}
```

<!-- Ende erzeugt -->

### GET /ext/{namespace}

<!-- erzeugt: endpunkt GET /ext/{namespace} -->

Eigene Erweiterungsdaten eines Namespace. Recht: `ext:write:<namespace>`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `type` | Text oder `null` | Nur dieser Typ |
| `cursor` | Text oder `null` | `next_cursor` der vorigen Antwort, für die nächste Seite. Höchstens 1000 Zeichen. Muster `^[A-Za-z0-9_-]+$` |
| `limit` | Zahl | Höchstens so viele. 1 bis 5000. Standard `500` |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `records` | Liste: Objekt | Einträge, nach Typ und Schlüssel geordnet |
| `records[].id` | UUID | Eintrag; folgt aus Namespace, Typ und Schlüssel |
| `records[].namespace` | Text | Namespace |
| `records[].type` | Text | Typ |
| `records[].key` | Text | Schlüssel |
| `records[].owner_type` | Text | Woran der Eintrag hängt |
| `records[].owner_id` | UUID oder `null` | ID dazu, bei `club` `null` |
| `records[].data` | Objekt | Inhalt |
| `records[].updated_at` | Zeitpunkt | Zuletzt geändert |
| `next_cursor` | Text oder `null` | Es fehlen Einträge: damit als `cursor` weiterblättern; sonst `null` |

**Beispiel**

```http
GET /api/v1/integration/ext/hallenplan?type=belegung
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "records": [
    {
      "id": "80418638-4a23-5c4f-8389-e308ac1eabc7",
      "namespace": "hallenplan",
      "type": "belegung",
      "key": "9edfc953-dc39-5416-912c-511b47bcd656",
      "owner_type": "occurrence",
      "owner_id": "9edfc953-dc39-5416-912c-511b47bcd656",
      "data": {
        "halle": 1,
        "schluessel": "Kasten"
      },
      "updated_at": "2026-12-25T11:44:09.338592Z"
    }
  ],
  "next_cursor": null
}
```

<!-- Ende erzeugt -->

Du bekommst nur die Einträge deines eigenen Kontos.

Steht in `next_cursor` etwas, fehlen Einträge. Frage mit demselben `type` und `limit` und diesem Wert als `cursor` weiter, bis `next_cursor`
`null` ist. Baue den Wert nicht selbst; sein Aufbau kann sich ändern.

### DELETE /ext/{namespace}/{type}/{key}

<!-- erzeugt: endpunkt DELETE /ext/{namespace}/{type}/{key} -->

Erweiterungsdaten löschen. Recht: `ext:write:<namespace>`.

**Beispiel**

```http
DELETE /api/v1/integration/ext/hallenplan/belegung/9edfc953-dc39-5416-912c-511b47bcd656
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "id": "80418638-4a23-5c4f-8389-e308ac1eabc7",
  "deleted": true
}
```

<!-- Ende erzeugt -->

Gibt es den Eintrag nicht, ist das kein Fehler: `deleted` ist dann `false`.

## Anzeige-Bausteine

Bausteine haben ein festes Schema, Version 1. Unbekannte Felder, Typen und Versionen lehnt der Server ab. Es gibt keine Ausdrücke,
kein HTML und kein Skript. Ältere Apps blenden Bausteine einer neueren Version aus.

<!-- erzeugt: baustein-orte -->

| Typ | Besitzer | Wo |
|---|---|---|
| `ui.card` | `club`, `rudel`, `member` | Karte auf der Startseite |
| `ui.section` | `event`, `occurrence` | Abschnitt im Termin (an der Serie: in jedem Einzeltermin) |
| `ui.menu` | `club`, `rudel`, `member` | Eintrag im Profil, öffnet einen Link im Browser |

<!-- Ende erzeugt -->

Auf der Startseite stehen höchstens drei Karten, alle übrigen unter **Verein › Apps**.

### ui.card und ui.section

<!-- erzeugt: baustein ui.card -->

| Feld | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `v` | `1` | ja | Version des Schemas |
| `title` | Text | ja | Titel. Höchstens 80 Zeichen |
| `text` | Text oder `null` |  | Einfache Formatierung (Markdown-light). Höchstens 2000 Zeichen |
| `metrics` | Liste: Objekt |  | Kennzahlen, groß dargestellt. Höchstens 4 Einträge |
| `metrics[].label` | Text | ja | Beschriftung. Höchstens 40 Zeichen |
| `metrics[].value` | Text | ja | Wert. Höchstens 20 Zeichen |
| `items` | Liste: Objekt |  | Kurze Liste. Höchstens 10 Einträge |
| `items[].label` | Text | ja | Beschriftung. Höchstens 80 Zeichen |
| `items[].value` | Text oder `null` |  | Wert. Höchstens 40 Zeichen |
| `link` | Objekt oder `null` |  | Link unter dem Baustein |
| `link.label` | Text | ja | Beschriftung. Höchstens 40 Zeichen |
| `link.url` | Text | ja | Adresse, nur `https` |
| `button` | Objekt oder `null` |  | Knopf, siehe unten |
| `button.label` | Text | ja | Beschriftung. Höchstens 40 Zeichen |
| `button.action` | Text | ja | Kennung, die der Webhook `ExtensionAction` nennt. Muster `^[a-z0-9_-]{1,40}$` |
| `order` | Zahl |  | Reihenfolge, kleinere zuerst. 0 bis 1000. Standard `100` |

<!-- Ende erzeugt -->

`text` kennt `*fett*` (auch `**fett**`), `_kursiv_`, `~durchgestrichen~`, `` `Code` ``, Listen (`- ` und `1. `), Zitate (`> `),
Überschriften (`# `) und Links `[Text](https://…)`. Klickbar sind nur Links mit `https`; die App zeigt daneben, wohin sie führen.

### Knopf

Mit `button` bekommt der Baustein einen Knopf. Drückt ihn ein Mitglied, bekommt das Konto den Webhook
[`ExtensionAction`](webhooks.md#katalog), wenn es ihn abonniert hat. Das geht auch offline, dann kommt der Knopfdruck später. Ein
Druck, den die App mehrfach sendet, zählt einmal.

### ui.menu

<!-- erzeugt: baustein ui.menu -->

| Feld | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `v` | `1` | ja | Version des Schemas |
| `title` | Text | ja | Titel. Höchstens 40 Zeichen |
| `url` | Text | ja | Adresse, nur `https` |
| `order` | Zahl |  | Reihenfolge, kleinere zuerst. 0 bis 1000. Standard `100` |

<!-- Ende erzeugt -->

## Benachrichtigen

### POST /notify

<!-- erzeugt: endpunkt POST /notify -->

Benachrichtigung an Mitglieder. Recht: `notify:send`.

| Eingabe als JSON | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `title` | Text | ja | Überschrift. Höchstens 80 Zeichen |
| `body` | Text oder `null` |  | Text. Höchstens 300 Zeichen |
| `url` | Text oder `null` |  | Pfad in der App, der sich öffnet. Höchstens 200 Zeichen. Muster `^/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*/?)?(?:\?[A-Za-z0-9_=&.-]*)?$` |
| `audience` | `club`, `rudel` oder `null` |  | Ganzer Verein oder Gruppen; genau eins von `audience` und `to` |
| `rudel_ids` | Liste: UUID |  | Gruppen, genau bei `audience: rudel`. Höchstens 20 Einträge |
| `to` | Objekt oder `null` |  | Nur für Plugins: [Personen oder eine Rolle](../plugins/referenz/dienst.md#an-personen-oder-eine-rolle) |
| `to.persons` | Liste: UUID oder `null` |  | Kennungen, nur mit Zustimmung. Höchstens 20 Einträge |
| `to.role` | Text oder `null` |  | Rolle des Plugins. Muster `^[a-z][a-z0-9_-]{0,39}$` |

**Beispiel**

```http
POST /api/v1/integration/notify
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Halle 1 gesperrt",
  "body": "Wasserschaden, Training in Halle 2",
  "audience": "rudel",
  "rudel_ids": [
    "01a2ad03-f61e-7e60-be1d-3c82dde8d744"
  ],
  "url": "/rudel"
}
```

Antwort `202`:

```json
{
  "id": "01a2ad03-fccc-7a23-93af-4d2dbdad9fd4"
}
```

**Dieselbe Nachricht noch einmal binnen einer Stunde**

```http
POST /api/v1/integration/notify
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Halle 1 gesperrt",
  "body": "Wasserschaden, Training in Halle 2",
  "audience": "rudel",
  "rudel_ids": [
    "01a2ad03-f61e-7e60-be1d-3c82dde8d744"
  ],
  "url": "/rudel"
}
```

Antwort `200`:

```json
{
  "id": "01a2ad03-fccc-7a23-93af-4d2dbdad9fd4",
  "duplicate": true
}
```

<!-- Ende erzeugt -->

In der Glocke steht „Integration ‹Name›: ‹Titel›“. Push gibt es je nach Einstellung der Person. `202` heißt angenommen; bei einer
Dublette kommt `200` mit der ID der ersten Nachricht. An den ganzen Verein (`audience: club`) darf nur ein Konto ohne Beschränkung.

## Fehler

| Status | `code` | Bedeutung |
|---|---|---|
| 401 | `unauthenticated` | Kopfzeile fehlt oder passt nicht |
| 401 | `invalid_token`, `token_expired`, `token_revoked` | Token unbekannt, abgelaufen, widerrufen, oder das Konto ist abgeschaltet |
| 403 | `missing_scope` | Dem Konto fehlt das Recht; `detail` nennt es |
| 403 | `namespace_taken` | Der Namespace gehört einem anderen Konto |
| 403 | `forbidden` | Ein beschränktes Konto wollte nicht nur seine Gruppe benachrichtigen |
| 404 | `not_found` | Das Modul **Integrationen** ist aus, oder unter diesem Schlüssel gibt es keinen Termin |
| 409 | `removed_by_club` | Der Verein hat deinen Termin gelöscht oder übernommen; lass es dabei |
| 409, 422 | `event_past` | Der Termin ist vorbei oder soll in der Vergangenheit beginnen |
| 422 | `invalid_input` | Ein Feld fehlt, ist unbekannt oder hat den falschen Typ; `issues` nennt die Stellen |
| 422 | `invalid_cursor` | `cursor` stammt nicht aus `next_cursor` |
| 422 | `invalid_query` | `from` oder `to` ohne Zeitzone, verdreht oder zu weit auseinander |
| 422 | `invalid_record`, `invalid_owner` | Daten passen nicht zum Schema oder sind zu groß; der Besitzer passt nicht oder ist nicht erreichbar |
| 422 | `too_many_records`, `namespace_full` | Zu viele Einträge am Besitzer oder im Namespace |
| 422 | `invalid_rudel` | Unbekannte oder private Gruppe |
| 422 | `no_occurrences`, `single_event` | Die Regel ergibt keinen künftigen Termin; Einzelheiten eines Termins ohne Serie gehören an den Termin selbst |
| 429 | `rate_limited`, `notify_limit`, `event_limit` | Zu viele Anfragen, Benachrichtigungen oder Änderungen; `Retry-After` abwarten |
| 429 | `bulk_change` | [Notbremse](#notbremse); nicht wiederholen, ein Vereins-Admin muss freigeben |

Passt der Aufbau der Anfrage oder eines Bausteins nicht, nennt `issues` jede Stelle, höchstens 20:

<!-- erzeugt: aufnahme integration PUT /ext/{namespace}/{type}/{key}#form -->

```http
PUT /api/v1/integration/ext/hallenplan/ui.card/heute
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "club"
}
```

Antwort `422`:

```json
{
  "type": "about:blank#invalid_input",
  "title": "invalid_input",
  "status": 422,
  "code": "invalid_input",
  "detail": "Eine Angabe fehlt oder passt nicht. Bitte prüfe die Eingaben.",
  "issues": [
    {
      "path": "/data",
      "message": "Dieses Feld ist Pflicht"
    }
  ]
}
```

<!-- Ende erzeugt -->

`path` ist die Stelle in der Eingabe, bei `invalid_record` innerhalb von `data`; leer heißt: das Ganze. `message` ist wie `detail` für
Menschen und folgt der Sprache. Prüfe im Programm nur `code` und `path`.

## Grenzen

<!-- erzeugt: grenzen integration -->

| Was | Grenze | Darüber |
|---|---|---|
| Anfragen je Token | 120 je Minute (`CF_INTEGRATION_RATE_LIMIT`) | `429 rate_limited` |
| Zeitraum bei `/events` | 400 Tage | `422 invalid_query` |
| Größe von `data` | 16 KB | `422 invalid_record` |
| Einträge je Namespace und Besitzer | 50 | `422 too_many_records` |
| Einträge je Namespace | 5000, zusammen 2 MB | `422 namespace_full` |
| Benachrichtigungen je Konto | 6 je Stunde, davon an den ganzen Verein 2 am Tag | `429 notify_limit` |
| Knopfdrücke je Person und Baustein | 10 je Minute | lehnt die App ab |
| Gültigkeit eines Tokens | höchstens 730 Tage | – |

<!-- Ende erzeugt -->

## Beispiel: Hallenbelegung

[`hallenbelegung.py`](../beispiele/hallenbelegung.py) schreibt eine Karte mit Knopf auf die Startseite und nimmt Knopfdrücke als
Webhook an. Es ist ein guter Anfang für ein eigenes Werkzeug.
