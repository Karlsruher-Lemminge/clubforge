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
| [`GET /occurrences/{occurrence_id}`](#get-occurrencesoccurrence_id) | `events:read` | Ein einzelner Termin |
| [`GET /members`](#get-members) | `members:read` | Mitglieder mit den Feldern für alle Mitglieder |
| [`PUT /member-source`](#put-member-source) | `members:sync` | Ganze Mitgliederliste liefern |
| [`GET /member-source/{run_id}`](#get-member-sourcerun_id) | `members:sync` | Stand einer eigenen Lieferung |
| [`PUT /ext/{namespace}/{type}/{key}`](#put-extnamespacetypekey) | `ext:write:<namespace>` | Erweiterungsdaten anlegen oder ersetzen |
| [`DELETE /ext/{namespace}/{type}/{key}`](#delete-extnamespacetypekey) | `ext:write:<namespace>` | Erweiterungsdaten löschen |
| [`GET /ext/{namespace}`](#get-extnamespace) | `ext:write:<namespace>` | Eigene Erweiterungsdaten eines Namespace |
| [`GET /groups`](#get-groups) | `groups:read` | Nicht private Gruppen |
| [`GET /groups/{rudel_id}/members`](#get-groupsrudel_idmembers) | `members:read` | Mitglieder einer nicht privaten Gruppe, dazu groups:read |
| [`GET /news`](#get-news) | `news:read:text` | Veröffentlichte Neuigkeiten mit Text, die neueste zuerst |
| [`GET /changes`](#get-changes) | – | Was seit dem letzten Abruf geschehen ist, das älteste zuerst |
| [`POST /notify`](#post-notify) | `notify:send` | Benachrichtigung an Mitglieder |
| [`GET /events/own`](#get-eventsown) | `events:write` | Eigene Termine mit Schlüssel und Änderungen von Hand |
| [`PUT /events/{key}`](#put-eventskey) | `events:write` | Eigenen Termin oder eigene Serie anlegen oder auf diesen Stand bringen |
| [`DELETE /events/{key}`](#delete-eventskey) | `events:write` | Eigenen Termin zurückziehen |
| [`PUT /events/{key}/dates/{day}`](#put-eventskeydatesday) | `events:write` | Einen Termin der eigenen Serie ändern oder absagen |

<!-- Ende erzeugt -->

In der OpenAPI stehen außerdem `GET /commitments`, `GET /attendance` und alles unter `/plugin`. Das ist für den Dienst eines
[Plugins](../plugins/README.md); ein einfaches Dienstkonto bekommt die Rechte dafür nicht.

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
  "id": "01a2b10e-4273-7d3e-9a5a-38e31fb17389",
  "name": "Hallenplan",
  "scopes": [
    "events:read",
    "ext:write:hallenplan",
    "groups:read",
    "members:read",
    "news:read",
    "news:read:text",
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
GET /api/v1/integration/events?from=2027-01-04T16%3A59%3A00%2B00%3A00&to=2027-01-04T17%3A01%3A00%2B00%3A00
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "occurrences": [
    {
      "id": "33313882-7bc4-5174-9aa2-87784c729b47",
      "event_id": "01a2b10e-442f-7ddc-9dce-0155451d0af0",
      "title": "Tempotraining",
      "start_at": "2027-01-04T17:00:00Z",
      "end_at": "2027-01-04T18:00:00Z",
      "all_day": false,
      "location": "Seerundweg, Parkplatz Nord",
      "cancelled_at": null,
      "rudel_ids": [
        "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
      ],
      "capacity": null,
      "going": 0,
      "maybe": 0,
      "waitlist": 0,
      "updated_at": "2026-12-26T06:33:52.196557Z",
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

### GET /occurrences/{occurrence_id}

Nach einem Webhook nachlesen, was jetzt gilt, ohne den Zeitraum zu kennen. Ein Termin, den das Konto nicht sehen darf, antwortet
wie ein unbekannter mit `404`.

<!-- erzeugt: endpunkt GET /occurrences/{occurrence_id} -->

Ein einzelner Termin. Recht: `events:read`.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | UUID | Einzeltermin |
| `event_id` | UUID | Termin oder Serie, zu der er gehört |
| `title` | Text | Titel |
| `start_at` | Zeitpunkt | Beginn |
| `end_at` | Zeitpunkt | Ende |
| `all_day` | `true`/`false` | Ganztägig |
| `location` | Text oder `null` | Ort |
| `cancelled_at` | Zeitpunkt oder `null` | Abgesagt am, sonst `null` |
| `rudel_ids` | Liste: UUID | Nicht private Gruppen, an die er geht |
| `capacity` | Zahl oder `null` | Höchstzahl der Personen, `null` ohne Grenze |
| `going` | Zahl | Zahl der Zusagen |
| `maybe` | Zahl | Zahl der Antworten „vielleicht“ |
| `waitlist` | Zahl | Personen auf der Warteliste |
| `updated_at` | Zeitpunkt | Zuletzt geändert |
| `cancel_reason` | Text oder `null` | Grund der Absage |
| `responsibles` | Liste: Objekt oder `null` | Verantwortliche des Termins und seiner Reihe; `null` ohne das Recht `members:read` |
| `responsibles[].id` | UUID | Mitglieds-ID |
| `responsibles[].display_name` | Text | Anzeigename |
| `responsibles[].person` | UUID oder `null` | Kennung beim Plugin, nur mit Zustimmung |

**Beispiel**

```http
GET /api/v1/integration/occurrences/33313882-7bc4-5174-9aa2-87784c729b47
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "id": "33313882-7bc4-5174-9aa2-87784c729b47",
  "event_id": "01a2b10e-442f-7ddc-9dce-0155451d0af0",
  "title": "Tempotraining",
  "start_at": "2027-01-04T17:00:00Z",
  "end_at": "2027-01-04T18:00:00Z",
  "all_day": false,
  "location": "Seerundweg, Parkplatz Nord",
  "cancelled_at": null,
  "rudel_ids": [
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ],
  "capacity": null,
  "going": 0,
  "maybe": 0,
  "waitlist": 0,
  "updated_at": "2026-12-26T06:33:52.196557Z",
  "cancel_reason": null,
  "responsibles": []
}
```

<!-- Ende erzeugt -->

### GET /groups

<!-- erzeugt: endpunkt GET /groups -->

Nicht private Gruppen. Recht: `groups:read`.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `groups` | Liste: Objekt | Nach Namen geordnet |
| `groups[].id` | UUID | ID der Gruppe |
| `groups[].name` | Text | Name |

**Beispiel, gekürzt**

```http
GET /api/v1/integration/groups
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "groups": [
    {
      "id": "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82",
      "name": "Lauftreff am See"
    }
  ]
}
```

<!-- Ende erzeugt -->

### GET /groups/{rudel_id}/members

Braucht zusätzlich `groups:read`. Namen und Felder zu den IDs stehen in `GET /members`.

<!-- erzeugt: endpunkt GET /groups/{rudel_id}/members -->

Mitglieder einer nicht privaten Gruppe, dazu groups:read. Recht: `members:read`.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `member_ids` | Liste: UUID | Mitglieds-IDs wie in `GET /members` |

**Beispiel, gekürzt**

```http
GET /api/v1/integration/groups/01a2b10e-2b52-73a4-9cdf-f7b8973d7d82/members
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "member_ids": [
    "01a2b10e-29a9-7cab-bd50-a1d3df5b6bbc",
    "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d"
  ]
}
```

<!-- Ende erzeugt -->

### GET /news

Ist das Modul Neuigkeiten aus, antwortet die API mit `403 module_disabled`. Wird eine Neuigkeit gelöscht oder zurückgezogen, fehlt
sie beim nächsten Abruf: Wer sie woanders anzeigt, sollte den Abruf wiederholen und Fehlendes entfernen.

<!-- erzeugt: endpunkt GET /news -->

Veröffentlichte Neuigkeiten mit Text, die neueste zuerst. Recht: `news:read:text`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `limit` | Zahl | Höchstens so viele. 1 bis 100. Standard `20` |
| `cursor` | Text oder `null` | `next_cursor` der vorigen Antwort, für die nächste Seite. Höchstens 500 Zeichen |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `news` | Liste: Objekt | Neuigkeiten, die neueste zuerst |
| `news[].id` | UUID | ID der Neuigkeit |
| `news[].title` | Text | Überschrift |
| `news[].body` | Text | Text mit einfacher Formatierung (Markdown-light) |
| `news[].audience` | `club`, `rudel` | `club`: ganzer Verein, `rudel`: Gruppen |
| `news[].rudel_ids` | Liste: UUID | Nicht private Gruppen, an die sie geht |
| `news[].important` | `true`/`false` | Als „Wichtig“ markiert |
| `news[].published_at` | Zeitpunkt | Veröffentlicht |
| `news[].edited_at` | Zeitpunkt oder `null` | Zuletzt bearbeitet |
| `next_cursor` | Text oder `null` | Es fehlen Einträge: damit als `cursor` weiterblättern; sonst `null` |

**Beispiel**

```http
GET /api/v1/integration/news?limit=1
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "news": [
    {
      "id": "01a2b10e-3e7c-709e-a702-b2f3af1a3070",
      "title": "Neue Startzeit",
      "body": "Ab **März** starten wir um 18:30 Uhr.",
      "audience": "rudel",
      "rudel_ids": [
        "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
      ],
      "important": false,
      "published_at": "2026-12-26T06:33:50.988860Z",
      "edited_at": null
    }
  ],
  "next_cursor": "WyIyMDI2…"
}
```

<!-- Ende erzeugt -->

### GET /changes

Was seit dem letzten Abruf geschehen ist, für Programme ohne öffentliche Adresse. Es sind dieselben Meldungen wie bei den
[Webhooks](webhooks.md#katalog), und auch hier entscheiden die Rechte des Kontos, welche du bekommst.

1. Rufe `/changes` einmal **ohne** `cursor` auf und merke dir `next_cursor`. Die Antwort ist leer, ab jetzt schreibt clubforge mit.
2. Lies danach den Bestand, zum Beispiel mit `/events` und `/members`.
3. Rufe `/changes` regelmäßig mit dem letzten `cursor` auf. Speichere den neuen erst, wenn du alles verarbeitet hast. Bei
   `more: true` geht es gleich weiter.

Eine Meldung nennt nur IDs und Zustände; den aktuellen Stand holst du dir dazu. Beim ersten Mal kann etwas kommen, das du schon
gelesen hast.

Änderungen bleiben 30 Tage. Wer länger nicht abruft, wessen Konto auf eine andere Gruppe umgestellt wird oder wessen Verein die
Integrationen zwischendurch ausschaltet, bekommt `410 cursor_expired`: dann wieder bei Schritt 1 beginnen. Der Dienst eines Plugins nutzt
Webhooks und erhält hier `403 plugin_account`.

<!-- erzeugt: endpunkt GET /changes -->

Was seit dem letzten Abruf geschehen ist, das älteste zuerst. Braucht kein Recht.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `limit` | Zahl | Höchstens so viele. 1 bis 500. Standard `100` |
| `cursor` | Text oder `null` | `next_cursor` des vorigen Abrufs; ohne beginnt die Liste jetzt. Höchstens 40 Zeichen. Muster `^c[0-9]{1,18}$` |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `changes` | Liste: Objekt | Meldungen, die älteste zuerst; leer beim ersten Abruf |
| `changes[].id` | UUID | ID des Ereignisses, dieselbe wie im Webhook |
| `changes[].type` | Text | Art, siehe [Katalog](webhooks.md#katalog) |
| `changes[].data` | Objekt | IDs und Zustände, je nach Art |
| `changes[].occurred_at` | Zeitpunkt | Wann es geschehen ist |
| `next_cursor` | Text | Beim nächsten Abruf als `cursor` mitgeben, auch wenn nichts dabei war |
| `more` | `true`/`false` | `true`: gleich weiterlesen |

**Beispiel**

```http
GET /api/v1/integration/changes
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "changes": [],
  "next_cursor": "c0",
  "more": false
}
```

**Nach einer Zusage**

```http
GET /api/v1/integration/changes?cursor=c0
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "changes": [
    {
      "id": "01a2b10e-481f-7b69-8f76-b58452b4862e",
      "type": "CommitmentChanged",
      "data": {
        "guests": 0,
        "status": "going",
        "event_id": "01a2b10e-442f-7ddc-9dce-0155451d0af0",
        "previous": null,
        "member_id": "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d",
        "occurrence_id": "33313882-7bc4-5174-9aa2-87784c729b47"
      },
      "occurred_at": "2026-12-26T06:33:52.891000Z"
    }
  ],
  "next_cursor": "c1",
  "more": false
}
```

<!-- Ende erzeugt -->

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
      "id": "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d",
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

`fields` enthält nur Profilfelder, die die Person für alle Mitglieder freigegeben hat. Eigene Felder des Vereins heißen `own.<id>`, ihr
Wert ist Text, ein Datum `YYYY-MM-DD`. Dazu kann wie im
Beispiel eine Mailadresse für den Kontakt gehören. Die Adresse, mit der sich jemand anmeldet, steht dort nie, die Postanschrift auch
dann nicht, wenn sie für alle Mitglieder freigegeben ist. Wer für die App gesperrt oder ausgetreten ist, fehlt. Zeigt der Verein
Mitglieder erst nach ihrer ersten Anmeldung, fehlen bis dahin auch diese.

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
- Im Verein kann, wer den Termin bearbeiten darf, ihn unter „Bearbeiten“ mit „Wieder von ‹Name› pflegen lassen“ an dich
  zurückgeben. Du bekommst dann `EventUpdated`
  ohne `by_self`; schick den Stand noch einmal.

### Wen eine Änderung erreicht

Verlegst du einen Termin oder sagst ihn ab, erfahren es alle Betroffenen, wie bei einer Änderung von Hand. Das lässt sich nicht abschalten.
Nur beim **Anlegen** unterdrückt `quiet: true` die Mitteilungen über neue Termine, auch die an Verantwortliche; nimm das für den ersten
Import. In der
Zusammenfassung per Mail stehen sie trotzdem.

### Verantwortliche eintragen

`responsible_ids` nennt Personen aus der Zielgruppe. **Sie dürfen den Termin bearbeiten und sehen, wer teilnimmt.** Ein Dienstkonto
braucht dafür `members:read` und nimmt die IDs aus `GET /members`, der Dienst eines Plugins nimmt seine eigenen Kennungen. Wer nicht (mehr) in
Frage kommt, steht in `unknown_people`, der Termin wird trotzdem geschrieben. Eingetragene erfahren es gesammelt: eine Mitteilung,
sobald zehn Minuten nichts mehr dazukam, spätestens nach einer halben Stunde.

### Notbremse

Ein Fehler in deiner Quelle soll nicht die Saison absagen. Ein Aufruf, der künftige Termine absagt, verlegt oder löscht, zählt deshalb
einmal, bei Terminen mit Antworten je Termin (`heavy` in der Antwort). Ab 30 in einer Stunde lehnt clubforge ihn mit `429 bulk_change` ab und
sperrt das Schreiben, bis ein Vereins-Admin es freigibt; die Freigabe gilt eine Stunde. Alle Vereins-Admins bekommen eine
Mitteilung. Brich dann ab und melde es, statt es weiter zu versuchen. Prüfe größere Änderungen vorher mit `dry_run`.

### PUT /events/{key}

<!-- erzeugt: endpunkt PUT /events/{key} -->

Eigenen Termin oder eigene Serie anlegen oder auf diesen Stand bringen. Recht: `events:write`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `dry_run` | `true`/`false` | Nichts schreiben, nur die Antwort |

| Eingabe als JSON | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `title` | Text | ja | Titel. Höchstens 120 Zeichen |
| `description` | Text oder `null` |  | Beschreibung. Höchstens 10000 Zeichen |
| `location` | Text oder `null` |  | Ort. Höchstens 200 Zeichen |
| `all_day` | `true`/`false` |  | Ganztägig |
| `local_start` | Zeitpunkt | ja | Beginn in Ortszeit (Europe/Berlin), ohne Zeitzone |
| `duration_min` | Zahl | ja | Dauer in Minuten. 1 bis 20160 |
| `rrule` | Text oder `null` |  | Wiederholung nach RFC 5545; ohne: ein Termin. Höchstens 200 Zeichen |
| `until_local` | Datum oder `null` |  | Letzter Tag der Serie; Pflicht, wenn `rrule` kein `COUNT` hat |
| `visibility` | `club`, `rudel` | ja | `club`: ganzer Verein (`events:write:club`), `rudel`: die Gruppen in `rudel_ids` |
| `rudel_ids` | Liste: UUID |  | Gruppen, genau bei `visibility: rudel`; keine privaten. Höchstens 20 Einträge |
| `responsible_ids` | Liste: UUID |  | Dienstkonto: Mitglieds-IDs (members:read), Plugin: Kennungen. Höchstens 20 Einträge |
| `capacity` | Zahl oder `null` |  | Höchstzahl der Personen, `null` ohne Grenze. 1 bis 10000 |
| `min_participants` | Zahl oder `null` |  | Mindestzahl, nur als Hinweis am Termin. 1 bis 10000 |
| `waitlist` | `true`/`false` |  | Warteliste, wenn voll. Standard `true` |
| `allow_maybe` | `true`/`false` |  | Antwort „vielleicht“ erlaubt. Standard `true` |
| `rsvp_deadline_min` | Zahl oder `null` |  | Anmeldeschluss in Minuten vor Beginn; `null`: wie im Verein. 0 bis 86400 |
| `rsvp_opens` | Objekt oder `null` |  | Zusagen erst ab: `minutes_before` oder `days_before` mit `time` |
| `rsvp_opens.minutes_before` | Zahl oder `null` |  | Minuten vor Beginn. 1 bis 129600 |
| `rsvp_opens.days_before` | Zahl oder `null` |  | Tage vor dem Termin. 0 bis 90 |
| `rsvp_opens.time` | Text oder `null` |  | Uhrzeit dazu, Ortszeit. Muster `^([01][0-9]\|2[0-3]):[0-5][0-9]$` |
| `allow_decline_after_deadline` | `true`/`false` |  | Absagen auch nach Anmeldeschluss. Standard `true` |
| `participants_visibility` | `all`, `responsible` |  | Wer die Teilnehmerliste sieht: `all` oder `responsible`. Standard `all` |
| `color` | Text oder `null` |  | Farbe `#rrggbb`. Muster `^#[0-9a-fA-F]{6}$` |
| `allow_guests` | `true`/`false` |  | Gäste erlaubt |
| `max_guests` | Zahl |  | Gäste je Person. 1 bis 10. Standard `1` |
| `quiet` | `true`/`false` |  | Nur beim Anlegen: keine Mitteilungen, für den ersten Import |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `event_id` | UUID | Termin oder Serie, zu der er gehört |
| `result` | `created`, `updated`, `unchanged`, `cancelled`, `deleted` | Was geschah |
| `skipped_fields` | Liste: Text | Von Hand geändert, deshalb nicht übernommen |
| `unknown_people` | Liste: UUID | Aus `responsible_ids`, aber nicht eingetragen |
| `occurrences` | Zahl | Künftige, nicht abgesagte Termine |
| `changes` | Objekt | Künftige Termine: new, moved, removed, cancelled, restored |
| `heavy` | Zahl | Zählt so viel für die Notbremse |

**Neuer Termin**

```http
PUT /api/v1/integration/events/verband-4711
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Seelauf Musterstadt",
  "location": "Seepark",
  "local_start": "2027-01-26T18:30:00",
  "duration_min": 240,
  "visibility": "rudel",
  "rudel_ids": [
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ]
}
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4939-7488-9476-6863435346d7",
  "result": "created",
  "skipped_fields": [],
  "unknown_people": [],
  "occurrences": 1,
  "changes": {
    "new": 1,
    "moved": 0,
    "removed": 0,
    "cancelled": 0,
    "restored": 0
  },
  "heavy": 0
}
```

**Derselbe Stand noch einmal**

```http
PUT /api/v1/integration/events/verband-4711
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Seelauf Musterstadt",
  "location": "Seepark",
  "local_start": "2027-01-26T18:30:00",
  "duration_min": 240,
  "visibility": "rudel",
  "rudel_ids": [
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ]
}
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4939-7488-9476-6863435346d7",
  "result": "unchanged",
  "skipped_fields": [],
  "unknown_people": [],
  "occurrences": 1,
  "changes": {
    "new": 0,
    "moved": 0,
    "removed": 0,
    "cancelled": 0,
    "restored": 0
  },
  "heavy": 0
}
```

**Serie mit Verantwortlichen**

```http
PUT /api/v1/integration/events/training-dienstag
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Schwimmtraining",
  "location": "Seepark",
  "local_start": "2027-01-26T18:30:00",
  "duration_min": 90,
  "visibility": "rudel",
  "rudel_ids": [
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ],
  "rrule": "FREQ=WEEKLY;BYDAY=TU",
  "until_local": "2027-03-02",
  "responsible_ids": [
    "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d"
  ]
}
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4980-7d62-8ab2-b0e4b495a119",
  "result": "created",
  "skipped_fields": [],
  "unknown_people": [],
  "occurrences": 6,
  "changes": {
    "new": 6,
    "moved": 0,
    "removed": 0,
    "cancelled": 0,
    "restored": 0
  },
  "heavy": 0
}
```

<!-- Ende erzeugt -->

Was du weglässt, bekommt seinen Standard, nicht den bisherigen Wert.

### PUT /events/{key}/dates/{day}

<!-- erzeugt: endpunkt PUT /events/{key}/dates/{day} -->

Einen Termin der eigenen Serie ändern oder absagen. Recht: `events:write`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `dry_run` | `true`/`false` | Nichts schreiben, nur die Antwort |

| Eingabe als JSON | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `title` | Text oder `null` |  | Titel. Höchstens 120 Zeichen |
| `location` | Text oder `null` |  | Ort. Höchstens 200 Zeichen |
| `description` | Text oder `null` |  | Beschreibung. Höchstens 10000 Zeichen |
| `capacity` | Zahl oder `null` |  | Höchstzahl nur für diesen Termin, `null`: wie in der Serie. 1 bis 10000 |
| `local_start` | Zeitpunkt oder `null` |  | Neuer Beginn in Ortszeit, ohne Zeitzone |
| `duration_min` | Zahl oder `null` |  | Dauer in Minuten. 1 bis 20160 |
| `responsible_ids` | Liste: UUID |  | Verantwortlich nur für diesen Termin. Höchstens 20 Einträge |
| `cancelled` | `true`/`false` |  | Fällt aus |
| `reason` | Text oder `null` |  | Grund der Absage, genau bei `cancelled: true`. Höchstens 200 Zeichen |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `event_id` | UUID | Termin oder Serie, zu der er gehört |
| `occurrence_id` | UUID | Einzeltermin |
| `result` | `updated`, `unchanged` | Was geschah |
| `skipped_fields` | Liste: Text | Von Hand geändert, deshalb nicht übernommen |
| `unknown_people` | Liste: UUID | Aus `responsible_ids`, aber nicht eingetragen |

**Ein Tag mit eigenem Beginn**

```http
PUT /api/v1/integration/events/training-dienstag/dates/2027-02-02
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "title": "Schwimmtraining: Technik",
  "local_start": "2027-02-02T18:30:00",
  "duration_min": 60
}
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4980-7d62-8ab2-b0e4b495a119",
  "occurrence_id": "63e44593-c01e-5fa2-8942-fd31a992ab7a",
  "result": "updated",
  "skipped_fields": [],
  "unknown_people": []
}
```

**Ein Tag fällt aus**

```http
PUT /api/v1/integration/events/training-dienstag/dates/2027-02-09
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "cancelled": true,
  "reason": "Bad geschlossen"
}
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4980-7d62-8ab2-b0e4b495a119",
  "occurrence_id": "c0de0c29-199d-58d9-9559-183e034ccd80",
  "result": "updated",
  "skipped_fields": [],
  "unknown_people": []
}
```

<!-- Ende erzeugt -->

`day` ist der Tag aus der Regel der Serie, auch wenn der Termin auf einen anderen verlegt ist. Auch hier gilt der ganze Stand: `{}`
heißt „folgt der Serie“ und nimmt deine eigene Absage zurück, nie die des Vereins.

### DELETE /events/{key}

<!-- erzeugt: endpunkt DELETE /events/{key} -->

Eigenen Termin zurückziehen. Recht: `events:write`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `dry_run` | `true`/`false` | Nichts schreiben, nur die Antwort |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `event_id` | UUID | Termin oder Serie, zu der er gehört |
| `result` | `created`, `updated`, `unchanged`, `cancelled`, `deleted` | Was geschah |
| `skipped_fields` | Liste: Text | Von Hand geändert, deshalb nicht übernommen |
| `unknown_people` | Liste: UUID | Aus `responsible_ids`, aber nicht eingetragen |
| `occurrences` | Zahl | Künftige, nicht abgesagte Termine |
| `changes` | Objekt | Künftige Termine: new, moved, removed, cancelled, restored |
| `heavy` | Zahl | Zählt so viel für die Notbremse |

**Beispiel**

```http
DELETE /api/v1/integration/events/verband-4711
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "event_id": "01a2b10e-4939-7488-9476-6863435346d7",
  "result": "deleted",
  "skipped_fields": [],
  "unknown_people": [],
  "occurrences": 1,
  "changes": {
    "new": 0,
    "moved": 0,
    "removed": 1,
    "cancelled": 0,
    "restored": 0
  },
  "heavy": 1
}
```

**Fehler: Unbekannter Schlüssel**

```http
DELETE /api/v1/integration/events/verband-9999
Authorization: Bearer cfi_…
```

Antwort `404`:

```json
{
  "type": "about:blank#not_found",
  "title": "not_found",
  "status": 404,
  "code": "not_found",
  "detail": "Termin nicht gefunden"
}
```

<!-- Ende erzeugt -->

Hat niemand geantwortet und noch nichts begonnen, verschwindet der Termin. Sonst sagt clubforge die künftigen ab, Vergangenes bleibt stehen.
Eine Serie endet damit. Ein späteres `PUT` mit demselben Schlüssel nimmt das zurück oder legt neu an.

### GET /events/own

<!-- erzeugt: endpunkt GET /events/own -->

Eigene Termine mit Schlüssel und Änderungen von Hand. Recht: `events:write`.

| Eingabe in der Adresse | Typ | Bedeutung |
|---|---|---|
| `cursor` | UUID oder `null` | `next_cursor` der vorigen Antwort, für die nächste Seite |
| `limit` | Zahl | Höchstens so viele. 1 bis 500. Standard `100` |

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `events` | Liste: Objekt | Eigene Termine und Serien |
| `events[].key` | Text | Schlüssel |
| `events[].event_id` | UUID | Termin oder Serie, zu der er gehört |
| `events[].from_date` | Datum oder `null` | Teil einer geteilten Serie ab diesem Tag |
| `events[].title` | Text | Titel |
| `events[].state` | `active`, `withdrawn`, `removed_by_club` | `active`, `withdrawn` (zurückgezogen) oder `removed_by_club` |
| `events[].hand` | Liste: Text | Von Hand geänderte Felder |
| `events[].dates` | Liste: Objekt | Einzelne Termine mit von Hand geänderten Feldern |
| `events[].dates[].date` | Datum | Ursprünglicher Tag in der Serie |
| `events[].dates[].occurrence_id` | UUID | Einzeltermin |
| `events[].dates[].hand` | Liste: Text | Von Hand geänderte Felder |
| `events[].removed_dates` | Liste: Datum | Einzeln gelöscht |
| `next_cursor` | UUID oder `null` | Es fehlen Einträge: damit als `cursor` weiterblättern; sonst `null` |

**Beispiel**

```http
GET /api/v1/integration/events/own
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "events": [
    {
      "key": "verband-4711",
      "event_id": "01a2b10e-4939-7488-9476-6863435346d7",
      "from_date": null,
      "title": "Seelauf Musterstadt",
      "state": "active",
      "hand": [],
      "dates": [],
      "removed_dates": []
    },
    {
      "key": "training-dienstag",
      "event_id": "01a2b10e-4980-7d62-8ab2-b0e4b495a119",
      "from_date": null,
      "title": "Schwimmtraining",
      "state": "active",
      "hand": [],
      "dates": [],
      "removed_dates": []
    }
  ],
  "next_cursor": null
}
```

<!-- Ende erzeugt -->

Wird das Konto gelöscht, entscheiden die Vereins-Admins: Die Termine bleiben mit dem Namen des Kontos stehen und gehören dann dem Verein,
oder die künftigen entfallen.

### Vollständiges Beispiel: Wettkampf-Abgleich

<!-- erzeugt: quelltext wettkampf_abgleich.py -->

```python
#!/usr/bin/env python3
"""Beispiel „Wettkampf-Abgleich“: Wettkämpfe eines Verbands als Termine im Verein. Erfundene Daten,
nur Standardbibliothek.

Vorbereitung unter Verwaltung › Integrationen: Dienstkonto „Wettkampfkalender“ mit dem Recht `events:write`, Token.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_TOKEN=cfi_... GRUPPE=<ID der Gruppe>
    python3 wettkampf_abgleich.py --vorschau   # zeigt nur, was geschähe
    python3 wettkampf_abgleich.py              # täglich per cron

Jeder Lauf schickt den ganzen Stand. Was sich nicht geändert hat, löst im Verein nichts aus.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from urllib.parse import quote

PREFIX = "wettkampf-"  # eigene Schlüssel erkennen, falls dasselbe Konto noch anderes anlegt


def wettkaempfe() -> list[dict]:
    """In echt käme das aus dem Kalender des Verbands. Ändert sich dort eine `id`, entsteht ein neuer Termin."""
    tag = date.today() + timedelta(days=30)
    return [{"id": "4711", "titel": "Seelauf Musterstadt", "tag": tag, "ort": "Seepark"},
            {"id": "4712", "titel": "Stadtlauf Beispielheim", "tag": tag + timedelta(days=14), "ort": "Marktplatz"}]


def api(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/integration{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_TOKEN']}", "Content-Type": "application/json"})
    while True:
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            problem = json.loads(e.read() or b"{}")
            if problem.get("code") in ("event_limit", "rate_limited") and int(e.headers.get("Retry-After", 0)) <= 60:
                time.sleep(int(e.headers.get("Retry-After", 60)))
                continue
            if problem.get("code") == "removed_by_club":  # der Verein will ihn nicht: dabei bleibt es
                return {"result": "removed_by_club"}
            # auch bulk_change: Wer dann weiter probiert, hält nur die Sperre am Leben
            sys.exit(f"{method} {path}: {e.code} {problem.get('code')} {problem.get('detail')}")


def eigene() -> dict[str, dict]:
    found, cursor = {}, ""
    while True:
        page = api("GET", f"/events/own?limit=500{cursor}")
        found |= {e["key"]: e for e in page["events"] if e["key"].startswith(PREFIX) and e["state"] == "active"}
        if page["next_cursor"] is None:
            return found
        cursor = f"&cursor={page['next_cursor']}"


def main() -> None:
    dry = "?dry_run=true" if "--vorschau" in sys.argv else ""
    vorher = eigene()
    # beim allerersten Import ohne Mitteilungen, sonst meldet sich die Glocke für jeden Wettkampf der Saison
    leise = not vorher
    neu = {PREFIX + w["id"]: w for w in wettkaempfe()}
    if not neu:
        sys.exit("Keine Wettkämpfe bekommen. Abbruch, damit ein Fehler der Quelle nicht alles absagt.")
    for key, w in neu.items():
        r = api("PUT", f"/events/{quote(key, safe='')}{dry}", {
            "title": w["titel"], "location": w["ort"], "local_start": f"{w['tag']}T09:00:00", "duration_min": 240,
            "visibility": "rudel", "rudel_ids": [os.environ["GRUPPE"]], "quiet": leise})
        print(f"{w['titel']}: {r['result']}", *(["bleibt, wie der Verein es geändert hat:", *r["skipped_fields"]]
                                                 if r.get("skipped_fields") else []))
    for key in vorher.keys() - neu.keys():
        r = api("DELETE", f"/events/{quote(key, safe='')}{dry}")
        print(f"{vorher[key]['title']}: {r['result']}")


if __name__ == "__main__":
    main()
```

<!-- Ende erzeugt -->

### Vollständiges Beispiel: Trainingsplan übertragen

<!-- erzeugt: quelltext trainingsplan_uebertragen.py -->

```python
#!/usr/bin/env python3
"""Beispiel „Trainingsplan übertragen“: Eine Trainingszeit als Serie, einzelne Tage mit eigenem Inhalt und Trainer:in.
Erfundene Daten, nur Standardbibliothek.

Vorbereitung unter Verwaltung › Integrationen: Dienstkonto „Trainingsplan“ mit den Rechten `events:write` und
`members:read`, Token.

    export CLUBFORGE_URL=https://verein.example.org CLUBFORGE_TOKEN=cfi_... GRUPPE=<ID der Gruppe>
    python3 trainingsplan_uebertragen.py

Wer als Verantwortliche:r eingetragen wird, darf den Termin bearbeiten und sieht, wer teilnimmt.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta

KEY = "training-mittwoch"
WOCHEN = 12


def plan(start: date) -> dict[date, dict]:
    """In echt käme das aus der Trainingsplanung. Nur Tage mit Besonderheit; alle übrigen folgen der Serie."""
    return {start + timedelta(weeks=1): {"title": "Training: Technik", "trainer": "Tom"},
            start + timedelta(weeks=2): {"title": "Training: Ausdauer", "beginn": "18:00", "dauer": 120},
            start + timedelta(weeks=3): {"faellt_aus": "Halle gesperrt"}}


def api(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/integration{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_TOKEN']}", "Content-Type": "application/json"})
    while True:
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            problem = json.loads(e.read() or b"{}")
            if problem.get("code") in ("event_limit", "rate_limited") and int(e.headers.get("Retry-After", 0)) <= 60:
                time.sleep(int(e.headers.get("Retry-After", 60)))
                continue
            if problem.get("code") == "removed_by_club":  # diesen Tag hat der Verein gelöscht
                return {"result": "removed_by_club"}
            sys.exit(f"{method} {path}: {e.code} {problem.get('code')} {problem.get('detail')}")


def main() -> None:
    heute = date.today()
    # fester Beginn: Rückte er mit jedem Lauf weiter, wäre es jede Woche eine andere Serie
    start = date.fromisoformat(os.environ.get("BEGINN") or str(heute + timedelta(days=(2 - heute.weekday()) % 7 or 7)))
    ende = start + timedelta(weeks=WOCHEN - 1)
    r = api("PUT", f"/events/{KEY}", {
        "title": "Training", "location": "Halle 1", "local_start": f"{start}T19:00:00", "duration_min": 90,
        "rrule": "FREQ=WEEKLY;BYDAY=WE", "until_local": str(ende), "visibility": "rudel",
        "rudel_ids": [os.environ["GRUPPE"]], "rsvp_opens": {"days_before": 6, "time": "20:00"},
        "rsvp_deadline_min": 60})
    print("Serie:", r["result"], f"({r['occurrences']} Termine)")
    namen = {m["display_name"]: m["id"] for m in api("GET", "/members")["members"]}
    besonders = plan(start)
    for woche in range(WOCHEN):
        tag = start + timedelta(weeks=woche)
        if tag <= heute:  # Vergangenes ändert clubforge nicht mehr
            continue
        p = besonders.get(tag, {})
        stand: dict = {}  # leer heißt: folgt der Serie, auch wenn der Tag gestern noch besonders war
        if "title" in p:
            stand["title"] = p["title"]
        if "beginn" in p:
            stand |= {"local_start": f"{tag}T{p['beginn']}:00", "duration_min": p["dauer"]}
        if p.get("trainer") in namen:
            stand["responsible_ids"] = [namen[p["trainer"]]]
        if "faellt_aus" in p:
            stand |= {"cancelled": True, "reason": p["faellt_aus"]}
        r = api("PUT", f"/events/{KEY}/dates/{tag}", stand)
        if r["result"] != "unchanged" or r.get("skipped_fields"):
            print(tag, r["result"], *r.get("skipped_fields", []))


if __name__ == "__main__":
    main()
```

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
  "updated_at": "2026-12-26T06:33:53.623923Z"
}
```

**Eigene Daten an einem Einzeltermin**

```http
PUT /api/v1/integration/ext/hallenplan/belegung/33313882-7bc4-5174-9aa2-87784c729b47
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "owner_type": "occurrence",
  "owner_id": "33313882-7bc4-5174-9aa2-87784c729b47",
  "data": {
    "halle": 1,
    "schluessel": "Kasten"
  }
}
```

Antwort `200`:

```json
{
  "id": "dbbac17d-43ab-5e6c-93ea-a90eb77b84da",
  "namespace": "hallenplan",
  "type": "belegung",
  "key": "33313882-7bc4-5174-9aa2-87784c729b47",
  "owner_type": "occurrence",
  "owner_id": "33313882-7bc4-5174-9aa2-87784c729b47",
  "data": {
    "halle": 1,
    "schluessel": "Kasten"
  },
  "updated_at": "2026-12-26T06:33:53.645104Z"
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
      "id": "dbbac17d-43ab-5e6c-93ea-a90eb77b84da",
      "namespace": "hallenplan",
      "type": "belegung",
      "key": "33313882-7bc4-5174-9aa2-87784c729b47",
      "owner_type": "occurrence",
      "owner_id": "33313882-7bc4-5174-9aa2-87784c729b47",
      "data": {
        "halle": 1,
        "schluessel": "Kasten"
      },
      "updated_at": "2026-12-26T06:33:53.645104Z"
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
DELETE /api/v1/integration/ext/hallenplan/belegung/33313882-7bc4-5174-9aa2-87784c729b47
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "id": "dbbac17d-43ab-5e6c-93ea-a90eb77b84da",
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
| `ui.card` | `club`, `rudel`, `member` | Karte unter Verein › Apps, mit Knopf oder an einer Person auch auf „Heute“ |
| `ui.section` | `event`, `occurrence` | Abschnitt im Termin (an der Serie: in jedem Einzeltermin) |
| `ui.menu` | `club`, `rudel`, `member` | Eintrag unter Apps, öffnet einen Link im Browser |

<!-- Ende erzeugt -->

Unter **Verein › Apps** stehen alle Karten. Auf **Heute** kommen nur solche mit Knopf oder an eine einzelne Person (`owner_type: member`),
höchstens drei.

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
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ],
  "url": "/groups"
}
```

Antwort `202`:

```json
{
  "id": "01a2b10e-4b17-7395-be21-d11dea793087"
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
    "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
  ],
  "url": "/groups"
}
```

Antwort `200`:

```json
{
  "id": "01a2b10e-4b17-7395-be21-d11dea793087",
  "duplicate": true
}
```

<!-- Ende erzeugt -->

In der Glocke steht „Integration ‹Name›: ‹Titel›“. Push gibt es je nach Einstellung der Person. `202` heißt angenommen; bei einer
Dublette kommt `200` mit der ID der ersten Nachricht. An den ganzen Verein (`audience: club`) darf nur ein Konto ohne Beschränkung.

## Mitgliederliste liefern

Für Vereine, die ihre Mitglieder in einem anderen Programm führen. Ein Admin wählt das Konto unter Verwaltung › Mitgliederquelle
aus und schaltet es nach der Vorschau ein. Vorher ist jede Lieferung ein Probelauf (`dry_run: true`). Fertiges Skript:
[Rezept Mitglieder liefern](../plugins/rezepte/mitglieder-liefern.md).

### PUT /member-source

<!-- erzeugt: endpunkt PUT /member-source -->

Ganze Mitgliederliste liefern. Recht: `members:sync`.

| Eingabe als JSON | Typ | Pflicht | Bedeutung |
|---|---|---|---|
| `members` | Liste: Objekt | ja | Immer die ganze Liste: Wer fehlt, gilt als ausgetreten. Höchstens 20000 Einträge |
| `members[].external_id` | Text | ja | Unveränderliche Kennung in der Quelle. Höchstens 100 Zeichen |
| `members[].first_name` | Text | ja | Vorname. Höchstens 100 Zeichen |
| `members[].last_name` | Text | ja | Nachname. Höchstens 100 Zeichen |
| `members[].active` | `true`/`false` |  | `false` = ausgetreten. Standard `true` |
| `members[].joined_year` | Zahl oder `null` |  | Eintrittsjahr. 1850 bis 2100 |
| `members[].emails` | Liste: Text |  | Adressen für die Anmeldung, die wichtigste zuerst. Höchstens 10 Einträge |
| `members[].groups` | Liste: Text |  | Gruppen der Quelle; ein Admin ordnet sie Abteilungen zu. Höchstens 50 Einträge |

**Vor der Freigabe: nur ein Probelauf**

```http
PUT /api/v1/integration/member-source
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "members": [
    {
      "external_id": "1001",
      "first_name": "Ada",
      "last_name": "Beispiel",
      "joined_year": 2019,
      "emails": [
        "ada@example.org"
      ],
      "groups": [
        "Laufen"
      ]
    },
    {
      "external_id": "1002",
      "first_name": "Otto",
      "last_name": "Beispiel",
      "active": false
    }
  ]
}
```

Antwort `202`:

```json
{
  "id": "01a2b29c-82e5-7aed-b113-1883b4c224ac",
  "dry_run": true
}
```

**Fehler: Kein Admin hat das Konto ausgewählt**

```http
PUT /api/v1/integration/member-source
Authorization: Bearer cfi_…
Content-Type: application/json

{
  "members": [
    {
      "external_id": "1001",
      "first_name": "Ada",
      "last_name": "Beispiel",
      "joined_year": 2019,
      "emails": [
        "ada@example.org"
      ],
      "groups": [
        "Laufen"
      ]
    },
    {
      "external_id": "1002",
      "first_name": "Otto",
      "last_name": "Beispiel",
      "active": false
    }
  ]
}
```

Antwort `409`:

```json
{
  "type": "about:blank#source_not_chosen",
  "title": "source_not_chosen",
  "status": 409,
  "code": "source_not_chosen",
  "detail": "Dieses Konto ist nicht als Mitgliederquelle ausgewählt"
}
```

<!-- Ende erzeugt -->

Schick immer die ganze Liste. Wer fehlt, gilt als ausgetreten. Würden mehr als 5 % austreten, hält clubforge an (`aborted`) und
fragt einen Admin.

### GET /member-source/{run_id}

<!-- erzeugt: endpunkt GET /member-source/{run_id} -->

Stand einer eigenen Lieferung. Recht: `members:sync`.

**Antwort**

| Feld | Typ | Bedeutung |
|---|---|---|
| `id` | UUID | Kennung des Laufs, für die Abfrage des Stands |
| `dry_run` | `true`/`false` | `true`: nur gerechnet, der Verein hat die Quelle noch nicht eingeschaltet |
| `status` | `queued`, `running`, `ok`, `aborted`, `failed` | `aborted`: Es würden zu viele austreten, ein Admin entscheidet |
| `stats` | Objekt | Zahlen des Laufs, sobald er fertig ist |
| `error` | Text oder `null` | Warum der Lauf abbrach oder scheiterte |
| `created_at` | Zeitpunkt | Eingang der Lieferung |
| `finished_at` | Zeitpunkt oder `null` | Ende des Laufs, `null` solange er wartet oder läuft |

**Beispiel**

```http
GET /api/v1/integration/member-source/01a2b29c-82e5-7aed-b113-1883b4c224ac
Authorization: Bearer cfi_…
```

Antwort `200`:

```json
{
  "id": "01a2b29c-82e5-7aed-b113-1883b4c224ac",
  "dry_run": true,
  "status": "ok",
  "stats": {
    "records": 2,
    "new": 1,
    "updated": 0,
    "deactivated": 397,
    "reactivated": 0,
    "unchanged": 0,
    "conflicts": 1,
    "deactivate_limit": 19
  },
  "error": null,
  "created_at": "2026-12-26T13:48:51.301288Z",
  "finished_at": "2026-12-26T13:48:55.352906Z"
}
```

<!-- Ende erzeugt -->

## Fehler

| Status | `code` | Bedeutung |
|---|---|---|
| 401 | `unauthenticated` | Kopfzeile fehlt oder passt nicht |
| 401 | `invalid_token`, `token_expired`, `token_revoked` | Token unbekannt, abgelaufen, widerrufen, oder das Konto ist abgeschaltet |
| 403 | `missing_scope` | Dem Konto fehlt das Recht; `scope` und `detail` nennen es |
| 403 | `module_disabled` | `GET /news`: Das Modul **Neuigkeiten** ist aus |
| 403 | `namespace_taken` | Der Namespace gehört einem anderen Konto oder Plugin |
| 403 | `forbidden` | Ein beschränktes Konto wollte nicht nur seine Gruppe benachrichtigen oder einen Termin an den ganzen Verein richten |
| 403 | `plugin_account` | `GET /changes` ist nichts für den Dienst eines Plugins; er nutzt Webhooks |
| 404 | `not_found` | Das Modul **Integrationen** ist aus, oder Termin, Gruppe, Schlüssel oder Lauf ist unbekannt oder nicht sichtbar |
| 409 | `removed_by_club` | Der Verein hat deinen Termin gelöscht oder übernommen; lass es dabei |
| 409, 422 | `event_past` | Der Termin ist vorbei oder soll in der Vergangenheit beginnen |
| 409 | `source_not_chosen`, `run_pending` | Mitgliederliste: Das Konto ist nicht als Quelle ausgewählt; es läuft schon ein Abgleich |
| 410 | `cursor_expired` | [Änderungsliste](#get-changes): seit diesem Stand fehlt etwas; neu einlesen |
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
| Änderungen an eigenen Terminen | 60 je Minute und Konto | `429 event_limit` |
| Neue Termine | 200 am Tag, höchstens 500 künftige | `429 event_limit` |
| Notbremse für Termine | 30 je Stunde | `429 bulk_change` |
| Knopfdrücke je Person und Baustein | 10 je Minute | lehnt die App ab |
| Gültigkeit eines Tokens | höchstens 730 Tage | – |

<!-- Ende erzeugt -->

## Beispiel: Hallenbelegung

[`hallenbelegung.py`](../beispiele/hallenbelegung.py) schreibt eine Karte mit Knopf auf „Heute“ und nimmt Knopfdrücke als
Webhook an. Es ist ein guter Anfang für ein eigenes Werkzeug.
