# Gemeinsame Regeln

Was für alle Schnittstellen gilt, und wo sie sich unterscheiden. Vorausgesetzt ist nur, dass du einen
[Zugang](anmeldung.md) hast.

## Anfragen

- Nur `https`. Eingaben und Antworten sind JSON in UTF-8.
- **Persönliche API:** Lesen ist `GET` mit den Eingaben in der Adresse, Ändern ist `POST` mit JSON. Unbekannte Eingaben lehnt
  der Server ab, damit ein Tippfehler nicht unbemerkt bleibt.
- **Integrations-API:** `GET`, `PUT`, `POST` und `DELETE` wie bei jedem Endpunkt beschrieben.
- Eine Anfrage darf höchstens 5 MB groß sein, an `/mcp` höchstens 1 MB.
- **Sprache:** Mit `Accept-Language: en` kommen die Texte in `detail` auf Englisch, sonst auf Deutsch. Codes und Feldnamen sind
  immer gleich.
- Aus dem Browser einer anderen Webseite gehen diese Anfragen nicht. Rufe die Schnittstellen von einem Programm oder Server
  aus auf; ein Key oder Token hat in einer Webseite ohnehin nichts verloren.

## Fehler

Fehler kommen als `application/problem+json`, angelehnt an RFC 9457:

<!-- erzeugt: aufnahme persoenlich get_event#fehler -->

```http
GET /api/v1/personal/get_event?id=01890000-0000-7000-8000-000000000000
Authorization: Bearer cfk_…
```

Antwort `404`:

```json
{
  "type": "about:blank#not_found",
  "title": "not_found",
  "status": 404,
  "code": "not_found",
  "detail": "Diesen Termin gibt es hier nicht. Private Termine stehen nur in der App."
}
```

<!-- Ende erzeugt -->

- **`code`** ist für Programme und in jeder Sprache gleich. Prüfe ihn, nicht den Satz.
- **`detail`** ist für Menschen. Zeige ihn an, werte ihn nicht aus. Er kann sich jederzeit ändern.
- Manche Fehler tragen weitere Felder, `missing_right` etwa `right`.
- Die Integrations-API nennt bei falsch aufgebauten Anfragen in `issues` jede Stelle, siehe
  [dort](integration.md#fehler).

### Codes der persönlichen API und des MCP-Servers

| Status | `code` | Bedeutung | Was tun |
|---|---|---|---|
| 401 | `unauthenticated` | Kopfzeile fehlt oder passt nicht | `Authorization: Bearer cfk_…` schicken |
| 401 | `invalid_key`, `key_expired`, `key_revoked` | Key unbekannt, abgelaufen oder widerrufen | neuen Key anlegen |
| 401 | `invalid_token`, `token_expired`, `token_revoked` | Zugang eines Assistenten (nur `/mcp`) oder einer [App](../apps/README.md) unbekannt, abgelaufen oder beendet; bei Apps auch, wenn das Modul **Apps** aus ist | erneuern, sonst neu verbinden oder anmelden |
| 403 | `module_disabled` | Das Modul ist aus, oder das der Funktion (Neuigkeiten, Verzeichnis) | Vereins-Admins fragen |
| 403 | `missing_right` | Der Zugang hat das Recht nicht, oder der Verein gibt es der Person nicht frei | Key mit diesem Recht anlegen oder Vereins-Admins fragen |
| 403 | `not_granted`, `mcp_off` | nur `/mcp`: keines der Rechte ist mehr frei, oder Assistenten sind ausgeschaltet | Vereins-Admins fragen |
| 403 | `assistant_not_allowed` | nur `/mcp`: Der Verein lässt diesen Assistenten nicht zu | Vereins-Admins fragen |
| 403 | `origin_not_allowed` | nur `/mcp`: Die Anfrage kommt aus einer fremden Webseite | von einem Programm aus aufrufen |
| 403 | `forbidden` | Die Person darf das im Verein nicht, etwa Termine anlegen | – |
| 403 | `participants_hidden` | Die Teilnehmerliste sehen nur Verantwortliche des Termins | – |
| 403 | `important_in_app` | „Wichtig“ gibt es nur in der App | in der App veröffentlichen |
| 404 | `not_found` | Unbekannt, nicht sichtbar oder privat; die Antwort unterscheidet das absichtlich nicht | ID neu holen |
| 409 | `confirmation_invalid` | Der Code passt nicht zur Eingabe, ist abgelaufen, oder der Stand hat sich geändert | neue Vorschau holen |
| 409 | `confirmation_used` | Der Code ist schon benutzt | prüfen, ob die Änderung angekommen ist |
| 409 | `idempotency_conflict` | Dieselbe `request_id` mit anderer Eingabe | neue `request_id` |
| 409 | `occurrence_cancelled`, `already_published` | Schon abgesagt oder veröffentlicht | – |
| 422 | `invalid_input`, `invalid_command` | Eine Eingabe fehlt, ist unbekannt oder ungültig | Eingaben prüfen |
| 422 | `single_value`, `series_time`, `series_count` | Das geht bei diesem Termin oder dieser Serie nur in der App | – |
| 429 | `rate_limited` | Zu viele Anfragen in dieser Minute | `Retry-After` abwarten |
| 429 | `change_limit`, `preview_limit` | Zu viele Änderungen oder Vorschauen in dieser Stunde | `Retry-After` abwarten |

Einzelne Funktionen haben weitere Codes; sie stehen [dort](persoenlich.md). Die der Integrations-API stehen
[auf ihrer Seite](integration.md#fehler).

Während einer Wartung oder eines Neustarts antwortet der Webserver für alle Wege mit `503`, `code: maintenance` und
`Retry-After: 60`.

## Zeiten

| Schnittstelle | So kommt eine Zeit | Beispiel |
|---|---|---|
| Persönliche API und MCP | mit dem Abstand von Europe/Berlin | `2027-07-10T18:30:00+02:00` |
| Integrations-API | in Weltzeit | `2027-07-10T16:30:00Z` |
| Integrations-API, [eigene Termine](integration.md#eigene-termine-pflegen) (`local_start`, `until_local`) | Ortszeit des Vereins ohne Zeitzone | `2027-07-10T18:30:00` |
| Webhooks | in Weltzeit, mit Bruchteilen der Sekunde (`occurred_at` drei Stellen, `created_at` bis zu sechs) | `2027-07-10T16:30:00.123+00:00` |

Lies Zeiten mit einer Bibliothek für ISO 8601, die beide Schreibweisen (`Z` und `+00:00`) kennt.

- **Eingaben der persönlichen API** dürfen ohne Zeitzone kommen, dann gilt Europe/Berlin. Mit Abstand rechnet der Server um.
- **`from` und `to` der Integrations-API** brauchen eine Zeitzone. Das `+` in einer Adresse musst du als `%2B` schreiben, sonst
  wird daraus ein Leerzeichen. Mit `Z` passiert das nicht.
- Tage (`start`, `end`, `until`) sind Kalendertage in Europe/Berlin.

## IDs

IDs sind UUIDs in Kleinbuchstaben. Behandle sie als Zeichenkette ohne Bedeutung.

Bei Terminen gibt es zwei. Der **Termin** (`event_id`) ist die Vorlage, bei einer Serie einmal für alle Wochen. Der
**Einzeltermin** (`occurrence_id`, in Listen `id`) ist das eine Mal, zu dem jemand kommt. Zusagen, Absagen und „nur dieses eine
Mal ändern“ brauchen den Einzeltermin.

In der Integrations-API und in Webhooks heißen Gruppen `rudel` (`rudel_id`, `rudel_ids`). In der persönlichen API heißen sie
`group`. Gemeint ist dasselbe.

## Blättern

Die Listen der persönlichen API haben keinen Zeiger zum Weiterblättern. Sie sind begrenzt und sagen mit `more: true`, dass es
weitere Treffer gibt:

- `list_events`: Zeitraum verkürzen oder weiterrücken, auf Wunsch mit `group_id`.
- `list_news`: `limit` erhöhen, höchstens 50. Ältere Neuigkeiten stehen nur in der App.
- `search_members`: genauer suchen.

`/events` und `/members` der Integrations-API liefern alles auf einmal. Bei `/events` steuerst du die Menge über den Zeitraum.
`GET /ext/{namespace}` liefert ohne Angabe 500 Einträge, mit `limit` bis zu 5000. Fehlen welche, steht in `next_cursor` der Wert, mit
dem du als `cursor` weiterblätterst. Ebenso blättern `/news` (ohne Angabe 20, höchstens 100) und `/events/own` (100, höchstens 500).
`/changes` (100, höchstens 500) nennt immer einen `next_cursor` für den nächsten Abruf; ob gleich noch mehr da ist, sagt `more`.

## Wiederholen, ohne doppelt zu ändern

Bricht die Verbindung ab, weißt du nicht, ob die Änderung angekommen ist. So wiederholst du gefahrlos:

| Aufruf | Wiederholen |
|---|---|
| Alles Lesende | jederzeit |
| `respond_to_event`, `create_news_draft` | mit derselben `request_id` (frei gewählt, 8 bis 64 Zeichen) und derselben Eingabe: 30 Tage lang nur eine Änderung |
| Funktionen mit Vorschau | Der Code gilt einmal. `confirmation_used` heißt, der erste Versuch kam an; prüfe das Ergebnis |
| `PUT` und `DELETE /ext/…` | jederzeit: derselbe Schlüssel, derselbe Eintrag |
| `PUT` und `DELETE /events/…` | jederzeit: Gleicher Stand heißt `unchanged` und ändert nichts |
| `PUT /member-source` | jederzeit mit der ganzen Liste; läuft der vorige Abgleich noch, kommt `409 run_pending` |
| `POST /notify` | binnen einer Stunde: Gleicher Titel und Text gelten als Dublette, auch an eine andere Zielgruppe; es geht nichts zweimal hinaus |

Bei `429` und `503` warte so lange, wie `Retry-After` in Sekunden sagt. Ausnahme ist `429 bulk_change` ohne diese Angabe: nicht
wiederholen, ein Vereins-Admin muss [freigeben](integration.md#notbremse). Bei anderen `5xx` und Netzfehlern warte erst kurz, dann
jedes Mal doppelt so lange. Bei übrigen `4xx` ändert Wiederholen nichts.

## Grenzen

Persönliche API und MCP:

<!-- erzeugt: grenzen persoenlich -->

| Was | Grenze | Darüber |
|---|---|---|
| Anfragen je Key oder Verbindung | 60 je Minute | `429 rate_limited` |
| Änderungen je Person, über alle Zugänge | 30 je Stunde | `429 change_limit` |
| Vorschauen je Person, über alle Zugänge | 60 je Stunde | `429 preview_limit` |
| Bestätigungscode gilt | 5 Minuten | `409 confirmation_invalid` |
| Keys je Person | 10 | `409 too_many_keys` |
| Verbundene Assistenten je Person | 10 | Hinweis auf der Anmeldeseite |
| Termine je Antwort | 200, Zeitraum höchstens 92 Tage | `more: true` |
| Treffer bei `search_members` | 50 | `more: true` |

<!-- Ende erzeugt -->

Beide Zahlen je Stunde gelten für alle Keys und Assistenten einer Person zusammen. Eine Wiederholung mit derselben `request_id`
zählt nicht.

Integrations-API:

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

Die Grenzen der Webhooks stehen [dort](webhooks.md#wiederholung).

## Was sich ändern darf

- **Alle Schnittstellen auf diesen Seiten** können sich mit einer neuen Version von clubforge ändern. Was sich ändert, steht im
  [Changelog](../../CHANGELOG.md); lies ihn vor einem Update ([Versionen](../versionen.md)).
- **Interne API der App:** jederzeit.

Damit dein Programm Ergänzungen übersteht:

- Übergehe Felder in Antworten, die du nicht kennst.
- Rechne bei Werten wie `status` oder `type` mit neuen.
- Verlass dich weder auf die Reihenfolge der Felder noch auf den Wortlaut von `detail`.

`GET /api/v1/version` nennt ohne Anmeldung die Version des Servers.
