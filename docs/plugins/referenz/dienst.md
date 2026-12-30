# Dienst

Ein Dienst ist ein eigener Server, der zum Plugin gehört. Du brauchst ihn für Karten, Benachrichtigungen, Webhooks, Geheimnisse und alles, was ohne offene Seite laufen soll. Im Manifest steht:

```json
"service": { "mode": "external", "url": "https://dienst.example.org" }
```

Die Adresse ist ein Vorschlag, der Admin darf eine andere eintragen. Mit `"mode": "proxied"` läuft der Dienst stattdessen als [Container neben clubforge](../betrieb.md#dienst-neben-clubforge), ohne eigene Adresse. Bei der Freigabe erscheinen **einmalig** ein Token (`cfi_…`) und ein Geheimnis für Webhooks (`whsec_…`). Beide gehören in die Umgebung des Dienstes, nie ins Paket.

Den Weg bis zum laufenden Dienst zeigt der [Schnellstart](../schnellstart/dienst.md). Diese Seite beschreibt, was für Plugins gilt; Anfragen, Antworten und Grenzen der gemeinsamen Schnittstelle stehen in der
[Integrations-API](../../api/integration.md).

## Aufruf

```sh
curl -H "Authorization: Bearer $CLUBFORGE_TOKEN" https://verein.example.org/api/v1/integration/plugin
```

Alle Pfade liegen unter `/api/v1/integration`. Inhalt ist JSON, Fehler haben das Format `application/problem+json` mit `code` und `detail`.

<!-- erzeugt: endpunkte -->
| Methode | Pfad | Zweck | Abfrage |
| --- | --- | --- | --- |
| GET | `/attendance` | Anwesenheit von Personen, die zugestimmt haben (`attendance:read`) | `from`, `to`, `occurrence_id`, `cursor` |
| GET | `/changes` | Was seit dem letzten Abruf geschehen ist, das älteste zuerst | `limit`, `cursor` |
| GET | `/commitments` | Zu- und Absagen von Personen, die zugestimmt haben (`commitments:read`) | `from`, `to`, `occurrence_id`, `cursor` |
| GET | `/events` | Termine in einem Zeitraum (`events:read`) | `from`, `to` |
| GET | `/events/own` | Eigene Termine mit Schlüssel und Änderungen von Hand (`events:write`) | `cursor`, `limit` |
| PUT | `/events/{key}` | Eigenen Termin oder eigene Serie anlegen oder auf diesen Stand bringen (`events:write`) | `dry_run` |
| DELETE | `/events/{key}` | Eigenen Termin zurückziehen (`events:write`) | `dry_run` |
| PUT | `/events/{key}/dates/{day}` | Einen Termin der eigenen Serie ändern oder absagen (`events:write`) | `dry_run` |
| GET | `/ext/{namespace}` | Eigene Erweiterungsdaten eines Namespace (`ext:write:<namespace>`) | `type`, `cursor`, `limit` |
| PUT | `/ext/{namespace}/{type}/{key}` | Erweiterungsdaten anlegen oder ersetzen (`ext:write:<namespace>`) | – |
| DELETE | `/ext/{namespace}/{type}/{key}` | Erweiterungsdaten löschen (`ext:write:<namespace>`) | – |
| GET | `/groups` | Nicht private Gruppen (`groups:read`) | – |
| GET | `/groups/{rudel_id}/members` | Mitglieder einer nicht privaten Gruppe, dazu groups:read (`members:read`) | – |
| GET | `/me` | Eigenes Dienstkonto | – |
| PUT | `/member-source` | Ganze Mitgliederliste liefern (`members:sync`) | – |
| GET | `/member-source/{run_id}` | Stand einer eigenen Lieferung (`members:sync`) | – |
| GET | `/members` | Mitglieder mit den Feldern für alle Mitglieder (`members:read`) | – |
| GET | `/news` | Veröffentlichte Neuigkeiten mit Text, die neueste zuerst (`news:read:text`) | `limit`, `cursor` |
| POST | `/notify` | Benachrichtigung an Mitglieder (`notify:send`) | – |
| GET | `/occurrences/{occurrence_id}` | Ein einzelner Termin (`events:read`) | – |
| GET | `/plugin` | Eigenes Plugin: Rollen, Einstellungen, freigegebene Gruppen | – |
| GET | `/plugin/channels` | Kanäle, in denen das Plugin schreiben darf (`chat:write`) | – |
| POST | `/plugin/messages` | Nachricht in einen Kanal schreiben (`chat:write`) | – |
| GET | `/plugin/messages/{message_id}` | Nachricht, die das Plugin anspricht (`chat:mentions`) | – |
| DELETE | `/plugin/messages/{message_id}` | Eigene Nachricht löschen (`chat:write`) | – |
| GET | `/plugin/records/{collection}` | Datensätze einer Sammlung, neueste zuerst (`plugin` in `read`) | `owner_type`, `owner_id`, `cursor`, `limit` |
| GET | `/plugin/records/{collection}/{id}` | Ein Datensatz (`plugin` in `read`) | – |
| PUT | `/plugin/records/{collection}/{id}` | Datensatz anlegen (`id`: UUIDv7) oder ersetzen (`plugin` in `write`) | – |
| DELETE | `/plugin/records/{collection}/{id}` | Datensatz löschen (`plugin` in `write`) | `version` |
| GET | `/plugin/records/{collection}/{id}/files/{file_id}` | Datei an einem Datensatz (`plugin` in `read`) | `variant` |
<!-- Ende erzeugt -->

In Klammern steht das nötige Recht. Für Plugins gilt außerdem:

- **Personen sind Kennungen.** Wer nicht zugestimmt hat, steht als `null` da. Ausnahme ist `GET /members` mit `members:read`: Dort stehen Mitglieds-IDs und Namen.
- **Private Gruppen** kommen nirgends vor. `GET /groups` antwortet mit `{ "groups": [{ "id": "…", "name": "Laufen" }] }`.
- **`GET /events` nennt auch Termine einzelner Gruppen.** Sie stehen in `rudel_ids`; ist es leer, ist der Termin für alle. Was der ganze Verein liest, darf nur Termine
  mit leerem `rudel_ids` nennen ([warum](../datenschutz.md#nicht-mehr-zeigen-als-die-app)).
- **`GET /changes` ist für Dienstkonten ohne Plugin.** Ein Plugin bekommt dort `403 plugin_account`; nimm [Webhooks](webhooks.md).
- Ist das Plugin abgeschaltet, antwortet jeder Aufruf mit `token_revoked`. Ist das Modul **Integrationen** aus, kommt `404 not_found`.

## Eigenes Plugin

`GET /plugin` liefert, was der Admin eingestellt hat. Rufe es beim Start auf und nach jedem Webhook [`PluginSettingsChanged`](webhooks.md#pluginsettingschanged).

```json
{
  "slug": "beispiel",
  "version": "1.0.0",
  "identity": "required",
  "scopes": ["events:read", "ext:write:beispiel"],
  "roles": [
    { "role": "club_admin", "occupied": true, "unnamed": null, "persons": [] },
    { "role": "kasse", "occupied": true, "unnamed": 0, "persons": ["01990000-0000-7000-8000-00000000000a"] }
  ],
  "settings": { "ansprechpartner": "Mia Beispiel", "api_key": "…" },
  "groups": null,
  "token_expires_at": "2027-10-15T09:00:00.123456+00:00"
}
```

| Feld | Bedeutung |
|---|---|
| `roles[].occupied` | Hat jemand diese Rolle? |
| `roles[].persons` | Kennungen der Personen mit Zustimmung; fehlt bei `identity: none` |
| `roles[].unnamed` | wie viele weitere es gibt; `null`, wenn es ein bis vier sind |
| `settings` | alle Einstellungen, Geheimnisse im Klartext; `null`, solange nicht gesetzt |
| `groups` | `null`: nicht beschränkt. Liste mit `id` und `name`: nur dort darf das Plugin anlegen. Leere Liste: nirgends |
| `token_expires_at` | Ende des Tokens. Erinnere rechtzeitig daran |

## Karten und eigene Daten

`PUT /ext/{namespace}/{type}/{key}` legt an oder ersetzt. `namespace` ist die `id` des Plugins, `key` ein eigener Name mit 1 bis 100 Zeichen. Das Recht dazu hat jedes Plugin mit Dienst.

```sh
curl -X PUT -H "Authorization: Bearer $CLUBFORGE_TOKEN" -H "Content-Type: application/json" \
  -d '{"owner_type":"club","data":{"v":1,"title":"Hallen heute","text":"Halle 1 ist frei."}}' \
  https://verein.example.org/api/v1/integration/ext/beispiel/ui.card/heute
```

- `type` ist einer der [Anzeige-Bausteine](stellen-und-bloecke.md#anzeige-bausteine-des-dienstes) oder ein eigener Name für Daten, die nur du auswertest. Andere Namen mit `ui.` am Anfang lehnt der Server ab. Beides liegt auf den Geräten aller, die den Besitzer sehen: nichts Vertrauliches hineinschreiben.
- `owner_id` fehlt genau bei `club`. Bei `member` ist es die Kennung.
- Hat der Admin das Plugin auf Gruppen beschränkt, geht `club` nicht (`invalid_owner`).
- Der Name einer Sammlung ist als `type` gesperrt (`use_records`).
- `GET /ext/{namespace}` listet, was du geschrieben hast, auf Wunsch nur einen `type`. Steht in der Antwort ein `next_cursor`, geht es mit `cursor=<next_cursor>` weiter.

## Datensätze einer Sammlung

Zum Lesen muss `plugin` in `read` stehen, zum Schreiben in `write`.

| Aufruf | Zweck |
|---|---|
| `GET /plugin/records/antworten?limit=200` | neueste zuerst; mit `cursor=<next_cursor>` weiter |
| `GET /plugin/records/antworten?owner_type=occurrence&owner_id=…` | nur an einem Besitzer |
| `GET /plugin/records/antworten/{id}` | einer |
| `GET /plugin/records/antworten/{id}/files/{file_id}` | Inhalt einer [Datei](#dateien) |
| `PUT /plugin/records/antworten/{id}` | anlegen oder ersetzen |
| `DELETE /plugin/records/antworten/{id}?version=3` | löschen; `version` ist freiwillig |

Die Datensätze sehen aus wie in der [Brücke](bruecke.md#recordsget). `mine` heißt hier: vom Dienst angelegt.

Zum **Anlegen** erzeugst du die `id` selbst als UUIDv7 und gibst `owner` mit. Wiederholst du dieselbe Anfrage, entsteht kein zweiter Datensatz. Zum **Ersetzen** genügen `data` und auf Wunsch `version`:

```json
{ "owner": { "type": "club" }, "data": { "stand": 12 } }
```

```json
{ "data": { "stand": 13 }, "version": 1 }
```

**Grenzen:** Hat die Sammlung [`limits`](sammlungen.md#grenzen), gelten sie auch für den Dienst, außer Regeln mit `author: true`. Ist nichts mehr frei, kommt `409 limit_reached` mit der `id` der Regel in `limit`. Wiederholen hilft erst, wenn etwas gelöscht wurde.

**Personen in Datensätzen:** Statt einer Person ohne Zustimmung steht `null`. Schickst du dieses `null` in einem [Personenfeld](sammlungen.md#schema) zurück, bleibt die Person gespeichert; leer wird das Feld, wenn du es weglässt.
Eine Kennung nimmt clubforge nur an, solange der Dienst die Person kennen darf: weil sie zugestimmt oder ihm über einen Knopf oder ein Formular der App selbst etwas geschickt hat. Sonst kommt `422`, wie bei einer erfundenen Kennung.

Sammlungen mit `sync: true` liest der Dienst absichtlich nicht: Sie sind [nur für die Mitglieder](sammlungen.md#sync), die den Besitzer sehen. Eigene Datensätze darin kann er ersetzen und löschen. Soll er lesen, nimm `sync: false`. Was der Dienst schreibt, löst keinen Webhook aus.

### Dateien

Nimmt die Sammlung [Dateien](sammlungen.md#dateien) an, nennt jeder Datensatz sie in `files` mit `id`, Name, Typ und Größe. Den Inhalt liefert `GET /plugin/records/belege/{id}/files/{file_id}` als rohe Bytes, bei Bildern mit `?variant=preview` auch klein.

Hochladen kann der Dienst nichts, denn jede Datei gehört der Person, die sie hochgeladen hat. Beim Ersetzen eines Datensatzes lässt du die `id`s in `data` stehen; fehlt eine, löscht clubforge die Datei. Eine neue `id` ergibt `422 unknown_file`.

## Eigene Termine

Mit `events:write` legt der Dienst Termine und Serien an und hält sie aktuell: `PUT /events/{key}` mit dem ganzen Stand, `DELETE /events/{key}` zum
Zurückziehen, `PUT /events/{key}/dates/{JJJJ-MM-TT}` für einen Tag einer Serie, `GET /events/own` für die eigenen Schlüssel. Alles dazu steht unter
[Eigene Termine pflegen](../../api/integration.md#eigene-termine-pflegen), auch zwei vollständige Beispiele.

Für Plugins gilt außerdem:

- **Ziel:** nur Gruppen, für die das Plugin freigegeben ist. Termine an den ganzen Verein brauchen zusätzlich `events:write:club`.
- **Verantwortliche** nennst du mit der Kennung, die das Plugin von der Person kennt. Wer nicht zugestimmt hat, steht in `unknown_people`. Eine Verantwortung
  gibt Rechte: Die Person darf den Termin bearbeiten und sieht, wer teilnimmt. Sag ihr das, bevor du sie einträgst.
- **Neu installiert?** Bis ein Vereins-Admin die Termine der früheren Installation übernimmt, kennt der Dienst sie nicht. Ist `GET /events/own` leer, obwohl du
  schon Termine angelegt hattest, warte mit dem ersten Abgleich, sonst stehen sie doppelt.

## Benachrichtigung senden

`POST /notify` mit dem Recht `notify:send` schickt Glocke und Push unter dem Namen des Plugins.

```json
{
  "title": "Halle 1 gesperrt",
  "body": "Das Training heute ist in Halle 2.",
  "url": "/plugin/beispiel/start?target=heute",
  "audience": "rudel",
  "rudel_ids": ["01990000-0000-7000-8000-00000000000b"]
}
```

| Feld | Pflicht | Wert |
|---|---|---|
| `title` | ja | höchstens 80 Zeichen |
| `body` | nein | höchstens 300 Zeichen |
| `url` | nein | Pfad in der App, höchstens 200 Zeichen, beginnt mit `/`; nicht unter `/plugins`, `/api` und `/join` |
| `audience` | statt `to` | `club` oder `rudel` |
| `rudel_ids` | genau bei `rudel` | 1 bis 20 nicht private Gruppen |

Antwort `202` mit `id`; `200` mit `duplicate: true`, wenn derselbe Text in der letzten Stunde schon hinausging. Ist das [Kontingent](grenzwerte.md#dienst) verbraucht, kommt `429 notify_limit` mit `Retry-After`.

Nur Personen, die das Plugin nutzen dürfen, bekommen sie. Die Beschränkung auf Gruppen gilt hier **nicht**: Mit `notify:send` erreicht das Plugin alle nicht privaten Gruppen.

### An Personen oder eine Rolle

Statt `audience` nennst du `to`, mit genau einer der beiden Angaben:

```json
{ "title": "Beleg erstattet", "url": "/plugin/beispiel/start?target=b-17", "to": { "persons": ["01990000-0000-7000-8000-00000000000c"] } }
```

```json
{ "title": "Drei Belege warten", "url": "/plugin/beispiel/pruefen", "to": { "role": "kasse" } }
```

| `to` | Recht | Wer |
|---|---|---|
| `persons` | `notify:member` | 1 bis 20 Kennungen. Jede Person muss zugestimmt haben und das Plugin nutzen dürfen. Trifft das auf eine nicht zu, kommt `422 unknown_person`, und niemand bekommt etwas |
| `role` | `notify:roles` | Alle mit dieser Rolle des Plugins. Du erfährst nicht, wer und wie viele; hat sie niemand, kommt `422 empty_role` |

- Eine Kennung aus einem Formular oder Knopf ohne Zustimmung reicht hier nicht.
- `202` heißt angenommen, nicht zugestellt: Wer das Plugin [stummgeschaltet](../datenschutz.md) hat, bekommt nichts. Das erfährst du nicht.
- Die [Grenzen](grenzwerte.md#dienst) zählen getrennt von `notify:send`.
- clubforge prüft deinen Text nicht. Schreib nichts Vertrauliches hinein: Eine Push-Nachricht steht auch auf dem Sperrbildschirm.

## Im Kanal einer Gruppe schreiben

Mit `chat:write` schreibt dein Plugin in den Kanal der Gruppen, die der Admin freigibt. Die Nachricht trägt den Namen des Plugins und das Zeichen „Plugin“. Direktnachrichten,
Themen und Termin-Chats gibt es für Plugins nicht.

`GET /plugin/channels` nennt die Kanäle, `POST /plugin/messages` schreibt:

```json
{
  "conversation_id": "01990000-0000-7000-8000-000000000001",
  "text": "Halle 2 ist am Dienstag **frei**.",
  "key": "halle-2-2026-10-20"
}
```

- `key` ist dein eigener Schlüssel. Dieselbe Anfrage noch einmal schreibt nichts Neues und antwortet mit `200` und `"duplicate": true`. Nimm für jede neue Nachricht einen neuen Schlüssel, auch nach Tagen.
- `text` hat höchstens 4000 Zeichen und kennt dieselbe Auszeichnung wie der Chat. Der Wortfilter des Vereins gilt auch hier (`blocked_word`).
- Höchstens 30 Nachrichten je Kanal und Stunde und 300 am Tag, danach `429 chat_limit` mit `Retry-After`.
- `DELETE /plugin/messages/{id}` löscht eine eigene Nachricht. Melden und entfernen können Mitglieder und Admins sie wie jede andere.

### Auf Fragen antworten

Mit `chat:mentions` erfährt der Dienst, wenn ihn jemand im Kanal anspricht: mit `@Name` oder als Antwort auf eine seiner Nachrichten. Den übrigen Verlauf bekommt er nie zu sehen.

1. Der Webhook `BotMentioned` nennt `message_id`, `conversation_id`, `rudel_id` und `person`, aber nicht den Text.
2. `GET /plugin/messages/{message_id}` liefert den Text, solange die Nachricht noch dasteht. Gelöscht, gemeldet oder abgelaufen: `404`.
3. Antworte mit `POST /plugin/messages` und `reply_to_id`. Wer gefragt hat, bekommt eine Mitteilung.

```python
frage = api.get(f"/plugin/messages/{data['message_id']}").json()
api.post("/plugin/messages", json={
    "conversation_id": frage["conversation_id"],
    "reply_to_id": frage["id"],
    "text": antwort(frage["text"]),
    "key": f"antwort-{frage['id']}",
})
```

Nimm die ID der Frage in den Schlüssel: Kommt der Webhook zweimal, steht die Antwort trotzdem nur einmal da. Personen, für die das Plugin nicht freigegeben ist, können es nicht
ansprechen. Nachrichten von Plugins lösen nie `BotMentioned` aus, damit sich zwei nicht endlos antworten. Wird das Plugin erst beim Bearbeiten genannt, erfährt es davon nichts.

## Zusagen lesen

`GET /commitments` mit dem Recht `commitments:read` (dazu `events:read`) nennt, wer zu einem Termin geantwortet hat, als Kennung und ohne Namen.

```json
{
  "commitments": [
    { "occurrence_id": "01990000-0000-7000-8000-00000000000d", "event_id": "01990000-0000-7000-8000-00000000000e", "person": "01990000-0000-7000-8000-00000000000c", "status": "going", "updated_at": "2026-12-22T18:00:00Z" }
  ],
  "restricted": [],
  "next_cursor": null
}
```

- `status` ist `going`, `maybe`, `declined` oder `waitlist`. Notiz und Gäste stehen nicht dabei.
- **Es fehlen Personen, ohne dass es dasteht.** Dabei ist nur, wer in einer freigegebenen Gruppe ist, das Plugin nutzen darf und den Zu- und Absagen eigens zugestimmt hat, beim ersten Öffnen oder unter „Ich › Plugins“. Für Summen nimm die Zahlen aus `GET /events`.
- **Ersetze bei dir immer den ganzen Zeitraum.** Wer widerruft oder die Gruppe verlässt, fehlt beim nächsten Abruf; lösche dann, was du gespeichert hast.
- `restricted` nennt Termine, zu denen du keine Antworten bekommst: Ihre Teilnehmerliste sehen nur Verantwortliche, oder sie gehen auch an eine private Gruppe. Welcher Grund es ist, steht nicht dabei.
- Höchstens 62 Tage je Anfrage, ohne Angabe die nächsten 30. Eine Antwort enthält bis zu 500 Zusagen; mit `cursor=<next_cursor>` geht es weiter. Mit `occurrence_id` fragst du nur einen Termin ab.
- Einmal je Stunde steht der Abruf im Protokoll des Vereins.

Der Webhook [`CommitmentChanged`](webhooks.md#commitmentchanged) nennt auch mit diesem Recht keine Person. Er sagt dir, wann sich ein Abruf lohnt.

## Anwesenheit lesen

`GET /attendance` mit dem Recht `attendance:read` (dazu `events:read`) nennt, wer beim Termin war, etwa für eine Aufwandsentschädigung oder ein Abzeichen. Der Verein muss
das Modul Anwesenheit nutzen, sonst kommt `403 module_disabled`.

```json
{
  "attendance": [
    { "occurrence_id": "01990000-0000-7000-8000-00000000000d", "event_id": "01990000-0000-7000-8000-00000000000e", "person": "01990000-0000-7000-8000-00000000000c", "present": true, "updated_at": "2026-12-22T20:05:00Z" }
  ],
  "next_cursor": null
}
```

- Es gelten dieselben Regeln wie bei den [Zusagen](#zusagen-lesen): eigene Zustimmung, freigegebene Gruppe, nie bei eingeschränkter Teilnehmerliste, höchstens 62 Tage je Anfrage und 500 Einträge je Antwort.
- Ohne Angabe bekommst du die letzten 30 Tage.
- **Wer fehlt, war nicht unbedingt abwesend.** Die Person kann auch nicht eingetragen sein oder nicht zugestimmt haben. Die Antwort unterscheidet das nicht.
- In der App sehen die Anwesenheit nur die Person selbst, Verantwortliche und Vereins-Admins. Zeig sie auch bei dir nicht mehr Leuten.

## Verantwortliche eines Termins

`GET /events` nennt sie unter `responsibles`, aber nur mit `members:read`; sonst ist das Feld `null`. `id` ist die Mitglieds-ID wie in `GET /members`, `person` die Kennung für dein Plugin und `null`, solange die Person nicht zugestimmt hat. App-gesperrte Personen fehlen.

## Mitgliederliste liefern

Mit dem Recht `members:sync` liefert der Dienst die Mitglieder aus einem anderen Verwaltungsprogramm. `PUT /member-source` nimmt
immer die **ganze** Liste: Wer fehlt, gilt als ausgetreten.

```json
{
  "members": [
    { "external_id": "1001", "first_name": "Ada", "last_name": "Beispiel", "active": true, "joined_year": 2019, "emails": ["ada@example.org"], "groups": ["Laufen"] }
  ]
}
```

- `external_id` darf sich nie ändern. Daran erkennt clubforge die Person wieder.
- `emails` sind die Adressen für die Anmeldung, die wichtigste zuerst. Gehört eine Adresse mehreren Personen, kann sich niemand damit anmelden.
- `groups` ordnet ein Admin den Abteilungen in clubforge zu.
- Die Antwort ist `202` mit `id` und `dry_run`. Den Stand liefert `GET /member-source/{id}`, mit Zahlen und ohne Namen.
- **Es wirkt erst nach der Freigabe.** Ein Admin wählt den Dienst unter Verwaltung › Mitgliederquelle aus (vorher `409 source_not_chosen`), prüft die Vorschau und schaltet ein. Bis dahin ist jede Lieferung ein Probelauf.
- Würden mehr als 5 % austreten, endet der Lauf mit `aborted`, und ein Admin entscheidet. Schick dieselbe Liste dann nicht in einer Schleife noch einmal.
- Läuft noch ein Abgleich, kommt `409 run_pending`.
- Scheitert das Lesen aus deinem Programm, liefere nichts. Eine halbe Liste ist schlimmer als eine von gestern.

Fertiges Skript: [Rezept Mitglieder liefern](../rezepte/mitglieder-liefern.md).

## Plugin-Token prüfen

Die Seite holt mit [`identity.token`](bruecke.md#identitytoken) ein Token und schickt es deinem Dienst. Es ist ein JWT, unterschrieben mit EdDSA (Ed25519). Prüfe bei **jeder** Anfrage:

1. Verfahren ist `EdDSA`, nie das, was das Token selbst vorschlägt.
2. Unterschrift passt zum Schlüssel mit derselben `kid` aus `https://verein.example.org/api/v1/auth/jwks.json`.
3. `aud` ist `plugin:<id>`, `iss` die Adresse des Vereins, `exp` liegt in der Zukunft.

| Angabe | Inhalt | Nur mit |
|---|---|---|
| `sub` | Kennung der Person | – |
| `ver` | Version des Plugins | – |
| `iat` | Ausgestellt, Unix-Zeit mit Millisekunden, z. B. `1792054800.123` | – |
| `exp` | Gültig bis, Unix-Zeit in ganzen Sekunden, fünf Minuten nach `iat` | – |
| `name` | Anzeigename | `identity:name` |
| `roles` | Rollen im Plugin, auch `club_admin` | `identity:roles` |
| `groups` | IDs ihrer Gruppen, ohne private, archivierte und „Alle Mitglieder“ | `identity:roles` |
| `member_id` | Mitglieds-ID | `members:read` |
| `external_id` | Kennung aus der Mitgliederverwaltung oder `null` | `members:external_id` |

Mit PyJWT:

```python
import jwt

CLUB = "https://verein.example.org"
KEYS = jwt.PyJWKClient(f"{CLUB}/api/v1/auth/jwks.json")


def person(token: str) -> dict:
    key = KEYS.get_signing_key_from_jwt(token).key
    return jwt.decode(token, key, algorithms=["EdDSA"], audience="plugin:beispiel", issuer=CLUB, leeway=10)
```

`leeway` gleicht ungenaue Uhren aus: PyJWT lehnt sonst ein Token ab, dessen `iat` nach der Uhr deines Dienstes in der Zukunft liegt. Bei `jose` für JavaScript heißt es `clockTolerance` und ist nötig, wenn du `maxTokenAge` verwendest.

Ohne fremde Pakete geht es mit [`clubforge_api.py`](../../../plugins/vorlagen/dienst/clubforge_api.py) aus der Vorlage.

**Zugang ohne Person:** Das Token aus [`access.token`](bruecke.md#accesstoken) prüfst du genauso, aber mit `aud` = `plugin-anonym:<id>`. Es enthält nur `aud` und `exp`, also kein `iss`, kein `sub` und kein `iat`. Weil alle dasselbe
bekommen, kannst du damit niemanden zählen oder sperren.

Der Dienst muss Anfragen aus dem Rahmen erlauben: auf `OPTIONS` antworten und `Access-Control-Allow-Origin: *` sowie `Access-Control-Allow-Headers: Authorization, Content-Type` setzen.

## Zugang wechseln

- Unter **Verwaltung › Plugins** erzeugt der Admin ein neues Token. Das alte gilt noch 24 Stunden, auf Wunsch endet es sofort.
- **Neues Webhook-Geheimnis** wechselt nur das Geheimnis. Das alte gilt sofort nicht mehr; trag das neue also gleich beim Dienst ein.
- Zieht der Dienst auf einen anderen Host um, entstehen neues Token und neues Geheimnis; die alten enden sofort.
- 30 Tage vor dem Ablauf erinnert clubforge die Vereins-Admins.

## Daten löschen

Der Dienst speichert Daten über Mitglieder des Vereins und muss sie wieder löschen, wenn es Zeit ist. Dafür bekommt er immer, auch ohne Eintrag unter `webhooks`: `MemberDeactivated`, `MemberAnonymized`, `ConsentRevoked`, `ExtensionDeleted`
und `PluginUninstalled`. Was wann zu löschen ist, steht unter [Webhooks](webhooks.md#löschhinweise) und im Rezept [Daten löschen](../rezepte/daten-loeschen.md).
