# Fehlercodes

Werte im Programm immer `code` aus, nie den Text. Rechne mit neuen Codes. Ursachen und Abhilfe zu häufigen Fällen beschreibt die [Fehlersuche](../fehlersuche.md).

## Brücke

Eine Seite bekommt einen `BridgeError` mit einem dieser Codes:

<!-- erzeugt: brueckenfehler -->
| Code | Bedeutung |
| --- | --- |
| `version_unsupported` | Host und Plugin haben keine gemeinsame Version der Brücke |
| `invalid_message` | Nachricht hat nicht die Form einer Anfrage oder ist zu groß |
| `invalid_params` | Parameter passen nicht zum Schema der Methode |
| `unknown_method` | Diese Methode kennt der Host nicht (älteres clubforge) |
| `missing_scope` | Dem Plugin fehlt das nötige Recht |
| `identity_none` | Das Plugin ist ohne Identität installiert; diese Methode gibt es dann nicht |
| `consent_required` | Dafür fehlt die Zustimmung der Person, und sie wurde noch nicht gefragt; `identity.token` fragt sie |
| `consent_denied` | Die Person hat der Weitergabe oder dem Handeln in ihrem Namen nicht zugestimmt; bis zum Neuladen fragt die App nicht wieder |
| `cancelled` | Die Person hat den Dialog abgebrochen; für Links gilt das bis zum Neuladen |
| `forbidden` | Die Person darf das nicht |
| `not_found` | Nicht vorhanden oder für Plugin oder Person nicht sichtbar |
| `conflict` | Der Datensatz wurde inzwischen geändert |
| `rejected` | Der Server hat die Eingabe fachlich abgelehnt; `details.problem` nennt dessen Code |
| `quota_exceeded` | Speichergrenze des Plugins erreicht |
| `rate_limited` | Zu viele Anfragen; später erneut versuchen |
| `busy` | Es ist schon ein Dialog der App offen |
| `offline` | Keine Verbindung zum Server |
| `unavailable` | Funktion oder Modul ist hier nicht eingeschaltet |
| `timeout` | Keine Antwort in der vorgesehenen Zeit |
| `closed` | Die Brücke ist geschlossen |
| `internal` | Unerwarteter Fehler |
<!-- Ende erzeugt -->

Was deine Seite tun soll:

| Code | Reaktion |
|---|---|
| `consent_required` | `identity.token` aufrufen, am besten nach einem Klick, und wiederholen |
| `consent_denied`, `cancelled` | nicht wieder fragen; sagen, was ohne Zustimmung nicht geht |
| `offline`, `timeout` | Eingabe behalten. Es kann schon gespeichert sein: beim Anlegen [mit demselben `key` wiederholen](bruecke.md#anlegen-ohne-doppel), sonst siehe [Fehler behandeln](bruecke.md#fehler-behandeln) |
| `quota_exceeded` | sagen, dass kein Platz mehr ist, und Löschen anbieten: [Grenzwerte](grenzwerte.md) |
| `conflict` | neu lesen und die Änderung noch einmal anwenden |
| `busy` | warten, bis der andere Dialog zu ist |
| `rate_limited` | seltener aufrufen, etwa Seiten mit `limit: 200` statt einzelner Datensätze |
| `missing_scope`, `unavailable`, `unknown_method` | Funktion ausblenden |
| `rejected` | `details.problem` auswerten. Bei `limit_reached` nennt `details.limit` die erreichte [Grenze](sammlungen.md#wenn-nichts-mehr-frei-ist) |
| `invalid_params`, `invalid_message`, `internal` | Fehler im Programm |

### Fehler des Servers in der Brücke

Lehnt der Server ab, übersetzt die App dessen Code. Nur bei `rejected` erfährt die Seite ihn in `details.problem`, bei `limit_reached` dazu die `id` der Regel in `details.limit`. Nach einem Nein der Person wird aus `consent_required` ein `consent_denied`.

<!-- erzeugt: serverfehler -->
| Code des Servers | Status | Bei der Seite kommt an | Anlass |
| --- | --- | --- | --- |
| `consent_required` | 403 | `consent_required` | „Dafür fehlt noch deine Zustimmung“ |
| `forbidden` | 403 | `forbidden` | „In diese Sammlung darfst du hier nicht schreiben“, „Du darfst diesen Termin nicht bearbeiten“, „Du darfst diesen Termin nicht absagen“, „Das darfst du hier nicht“ |
| `limited_to_groups` | 403 | `rejected` mit `details.problem` | „Dieses Plugin ist nur für einzelne Gruppen freigegeben. Für den ganzen Verein kann hier deshalb niemand etwas speichern“ |
| `missing_scope` | 403 | `missing_scope` | „Dem Plugin fehlt das Recht …“ |
| `muted` | 403 | `rejected` mit `details.problem` | „In dieser Gruppe hast du bis … eine Schreibsperre oder Im Verein hast du bis … eine Schreibsperre“ |
| `open_to_everyone` | 403 | `rejected` mit `details.problem` | „Dieses Plugin ist für alle freigegeben. Termine des ganzen Vereins zeigt es nur, wenn die Freigabe auf eine Auswahl beschränkt ist“ |
| `plugin_forbidden` | 403 | `forbidden` | „Dieses Plugin ist für dich nicht freigegeben“ |
| `rules_not_accepted` | 403 | `rejected` mit `details.problem` | „Bitte bestätige zuerst die Verhaltensregeln“ |
| `stats_forbidden` | 403 | `forbidden` | „Diese Statistik sehen nur bestimmte Rollen des Plugins“ |
| `collection_not_found` | 404 | `not_found` | „Diese Sammlung gibt es im Plugin nicht“ |
| `document_not_found` | 404 | `not_found` | „Diese Art von Dokument gibt es im Plugin nicht“, „Dieses Dokument gibt es noch nicht“ |
| `not_found` | 404 | `not_found` | „Datensatz nicht gefunden“, „Datei nicht gefunden“ |
| `notice_not_found` | 404 | `not_found` | „Diese Vorlage gibt es im Plugin nicht“ |
| `page_not_found` | 404 | `unavailable` | „Diese Seite gibt es im Plugin nicht“ |
| `plugin_not_found` | 404 | `unavailable` | „Dieses Plugin gibt es nicht oder es ist abgeschaltet“ |
| `decline_closed` | 409 | `rejected` mit `details.problem` | „Weniger als … Tage vorher trägt dich nur noch ein Admin aus“ |
| `identity_none` | 409 | `identity_none` | „Dieses Plugin läuft ohne Identität und erfährt nie, wer es benutzt“ |
| `identity_required` | 409 | `unavailable` | „Dieses Plugin arbeitet mit deiner Anmeldung“ |
| `limit_reached` | 409 | `rejected` mit `details.problem` | „Hier ist nichts mehr frei oder es gibt den Eintrag schon“, „Du bist hier schon eingetragen“, „Mehr als … gehen für diese Aufgabe nicht“ |
| `no_subject` | 409 | `conflict` | „Für diese Person gibt es bei diesem Plugin keine Kennung“ |
| `record_id_taken` | 409 | `rejected` mit `details.problem` | „Unter dieser Kennung gibt es schon einen anderen Datensatz“ |
| `record_key_used` | 409 | `rejected` mit `details.problem` | „Diesen Schlüssel hast du schon für einen Eintrag mit anderem Inhalt oder einen gelöschten benutzt“ |
| `too_many_documents` | 409 | `rejected` mit `details.problem` | „Ein Plugin hat höchstens … Dokumente“ |
| `version_conflict` | 409 | `conflict` | „Der Datensatz wurde inzwischen geändert“ |
| `code_expired` | 410 | `rejected` mit `details.problem` | „Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte öffne die Seite noch einmal aus der App“ |
| `document_too_large` | 413 | `rejected` mit `details.problem` | „Das Dokument ist zu groß“ |
| `too_large` | 413 | `rejected` mit `details.problem` | „Hier sind Dateien bis … MB erlaubt“, „Bilder dürfen höchstens 10 MB groß sein“, „Dateien dürfen höchstens 20 MB groß sein“ |
| `unsupported_type` | 415 | `rejected` mit `details.problem` | „Hier gehen nur: …“, „HEIC-Bilder werden nicht angenommen, bitte als JPEG hochladen“, „Erlaubt sind Bilder, PDF, Office-Dateien, ZIP und GPX“ |
| `blocked_word` | 422 | `rejected` mit `details.problem` | „Der Text enthält ein Wort, das hier nicht erlaubt ist“ |
| `empty_role` | 422 | `rejected` mit `details.problem` | „Diese Rolle hat gerade niemand“ |
| `invalid_cursor` | 422 | `rejected` mit `details.problem` | „Diese Fortsetzung gilt hier nicht“ |
| `invalid_file` | 422 | `rejected` mit `details.problem` | „Die Datei ist leer“, „Das Bild lässt sich nicht lesen“ |
| `invalid_owner` | 422 | `rejected` mit `details.problem` | „Dieser Besitzer ist unbekannt oder hier nicht erlaubt“ |
| `invalid_period` | 422 | `rejected` mit `details.problem` | – |
| `invalid_query` | 422 | `rejected` mit `details.problem` | „Diese Fortsetzung gibt es nicht“, „from und to brauchen eine Zeitzone“, „Zeitraum zwischen 0 und 400 Tagen“, „Mindestens zwei Zeichen“, „Nur für das laufende und das nächste Jahr“, „from und to müssen zum Zeitraum passen: 2026-10, 2026-Q4 oder 2026“, „Der Zeitraum darf höchstens 36 Monate lang sein“, „Diese Gruppe gibt es nicht“, „Zu viele Serien für einen Aufruf, bitte den Zeitraum verkürzen“ |
| `invalid_record` | 422 | `rejected` mit `details.problem` | „Der Datensatz passt nicht zur Sammlung“ |
| `invalid_target` | 422 | `rejected` mit `details.problem` | „Ein Ziel braucht eine Vorlage mit page“ |
| `no_files` | 422 | `rejected` mit `details.problem` | „Diese Sammlung nimmt keine Dateien an“ |
| `period_open` | 422 | `rejected` mit `details.problem` | „Statistik gibt es nur für abgeschlossene Zeiträume“ |
| `quota_exceeded` | 422 | `quota_exceeded` | [Grenze](grenzwerte.md) des Plugins, der Person, des Besitzers oder der Seiten ohne Zustimmung |
| `unknown_event` | 422 | `rejected` mit `details.problem` | „Diese Veranstaltung gibt es nicht mehr“, „Eine Eintragung wechselt nicht zu einer anderen Veranstaltung“ |
| `unknown_file` | 422 | `rejected` mit `details.problem` | „Eine Datei gibt es nicht mehr, oder jemand anders hat sie hochgeladen“ |
| `unknown_person` | 422 | `rejected` mit `details.problem` | „Eine genannte Person gibt es nicht“ |
| `notify_limit` | 429 | `rate_limited` | – |
| `rate_limited` | 429 | `rate_limited` | „Zu viele Versuche. Bitte warte ein paar Minuten.“ |
| `upload_quota` | 429 | `rejected` mit `details.problem` | „Zu viele abgelehnte Uploads, bitte später noch einmal versuchen“ |
| `storage_error` | 502 | `offline` | „Die Datei konnte nicht gespeichert werden“ |
| `attachments_off` | 503 | `unavailable` | „Anhänge sind auf diesem Server nicht eingerichtet“ |
| `upload_busy` | 503 | `offline` | „Das Hochladen hat zu lange gedauert, bitte noch einmal versuchen“, „Gerade werden zu viele Dateien verarbeitet, bitte gleich noch einmal versuchen“ |
<!-- Ende erzeugt -->

Nicht aufgeführt sind allgemeine Störungen: ohne Verbindung und bei Status 502 bis 504 kommt `offline`, bei 429 `rate_limited`.

## REST-API des Dienstes

Antworten mit Fehler haben den Typ `application/problem+json`:

```json
{ "type": "about:blank#missing_scope", "title": "missing_scope", "status": 403, "code": "missing_scope", "detail": "Dem Dienstkonto fehlt das Recht events:read", "scope": "events:read" }
```

<!-- erzeugt: fehler dienst -->
| Status | Code | Text |
| --- | --- | --- |
| 401 | `invalid_token` | „Unbekanntes Token“ |
| 401 | `token_expired` | „Token abgelaufen“ |
| 401 | `token_revoked` | „Token widerrufen“ |
| 401 | `unauthenticated` | „Token fehlt (Authorization: Bearer cfi_…)“ |
| 403 | `forbidden` | „Ein Dienst sieht Personen nur als Kennung“, „Dieses Dienstkonto ist auf eine Gruppe beschränkt; Benachrichtigungen gehen nur dorthin“, „Dieses Dienstkonto ist auf eine Gruppe beschränkt“, „In diese Sammlung darfst du hier nicht schreiben“ |
| 403 | `limited_to_groups` | „Dieses Plugin ist nur für einzelne Gruppen freigegeben. Für den ganzen Verein kann hier deshalb niemand etwas speichern“ |
| 403 | `missing_scope` | „Dem Dienstkonto fehlt das Recht …“, „Dem Plugin fehlt das Recht …“ |
| 403 | `namespace_taken` | „Dieser Namespace gehört einem anderen Dienstkonto oder Plugin“ |
| 403 | `plugin_account` | „Plugins bekommen Änderungen als Webhook, nicht als Liste“ |
| 404 | `channel_not_found` | „Diesen Kanal oder die Nachricht, auf die du antwortest, gibt es für das Plugin nicht“ |
| 404 | `collection_not_found` | „Diese Sammlung gibt es im Plugin nicht“ |
| 404 | `message_not_found` | „Nachricht nicht gefunden“ |
| 404 | `not_found` | „Integrationen sind nicht eingeschaltet“, „Termin nicht gefunden“, „Lieferung nicht gefunden“, „Gruppe nicht gefunden“, „Datensatz nicht gefunden“, „Datei nicht gefunden“, „Unterhaltung nicht gefunden“ |
| 404 | `plugin_not_found` | „Dieses Dienstkonto gehört zu keinem Plugin“, „Dieses Plugin gibt es nicht oder es ist abgeschaltet“ |
| 409 | `event_past` | „Der Termin ist schon vorbei und lässt sich nicht mehr ändern“ |
| 409 | `limit_reached` | „Hier ist nichts mehr frei oder es gibt den Eintrag schon“ |
| 409 | `record_id_taken` | „Unter dieser Kennung gibt es schon einen anderen Datensatz“ |
| 409 | `removed_by_club` | „Der Verein hat diesen Termin gelöscht oder übernommen“ |
| 409 | `run_pending` | „Es läuft schon ein Abgleich“ |
| 409 | `source_not_chosen` | „Dieses Konto ist nicht als Mitgliederquelle ausgewählt“ |
| 409 | `version_conflict` | „Der Datensatz wurde inzwischen geändert“ |
| 410 | `cursor_expired` | „Seit diesem Stand fehlen Änderungen. Lies alles neu und beginne ohne cursor“ |
| 422 | `empty_role` | „Diese Rolle hat gerade niemand“ |
| 422 | `event_past` | „Der Termin liegt in der Vergangenheit“ |
| 422 | `invalid_cursor` | „Diese Fortsetzung gilt hier nicht“ |
| 422 | `invalid_input` | „Der Zusagebeginn muss vor dem Anmeldeschluss liegen“ |
| 422 | `invalid_owner` | „Besitzer unbekannt oder für dieses Dienstkonto nicht erlaubt“, „Dieser Besitzer ist unbekannt oder hier nicht erlaubt“ |
| 422 | `invalid_query` | „from und to brauchen eine Zeitzone“, „Zeitraum zwischen 0 und 400 Tagen“, „Zeitraum zwischen 0 und … Tagen“ |
| 422 | `invalid_record` | „Der Datensatz ist kein gültiges JSON“, „Unbekannter Anzeige-Baustein …“, „… passt nicht zu Besitzer …“, „Der Baustein passt nicht zu seinem Schema“, „Namespace, Typ oder Schlüssel ungültig“, „Die Daten sind zu groß“, „Der Datensatz passt nicht zur Sammlung“ |
| 422 | `invalid_role` | „Diese Rolle hat das Plugin nicht“ |
| 422 | `invalid_rudel` | „Gruppe unbekannt oder für dieses Dienstkonto nicht erlaubt“ |
| 422 | `namespace_full` | „Höchstens … Zeilen und … MB je Namespace“ |
| 422 | `no_occurrences` | „Die Regel erzeugt keinen Termin“ |
| 422 | `quota_exceeded` | „Höchstens … Datensätze und … MB je Plugin; von Mitgliedern gelöschte zählen 30 Tage lang mit“, „Höchstens … Datensätze und … MB je Plugin“, „Höchstens … Datensätze an derselben Stelle“ |
| 422 | `single_event` | „Der Termin gehört zu keiner Serie, bitte den Termin selbst ändern“ |
| 422 | `too_many_records` | „Höchstens … Zeilen je Namespace und Besitzer“ |
| 422 | `unknown_file` | „Eine Datei gibt es nicht mehr, oder jemand anders hat sie hochgeladen“ |
| 422 | `unknown_person` | „Eine genannte Person gibt es nicht“ |
| 422 | `use_records` | „Für eine Sammlung gibt es /plugin/records“ |
| 429 | `bulk_change` | „Zu viele Absagen, Verschiebungen oder Löschungen in einer Stunde. Weiter geht es erst, wenn ein Vereins-Admin das freigibt“ |
| 429 | `event_limit` | – |
| 429 | `notify_limit` | – |
| 429 | `rate_limited` | „Höchstens … Anfragen pro Minute“ |
<!-- Ende erzeugt -->

Passt eine Anfrage schon in der Form nicht, etwa bei einer kaputten UUID, kommt `422 invalid_input`. Dort und bei `invalid_record` nennt `issues` meist die Stellen, höchstens 20:

```json
{ "status": 422, "code": "invalid_record", "detail": "Der Baustein passt nicht zu seinem Schema", "issues": [{ "path": "/title", "message": "Dieses Feld ist Pflicht" }] }
```

Im [Chat](dienst.md#im-kanal-einer-gruppe-schreiben) kommt außerdem `429 chat_limit`, wenn das Kontingent erschöpft ist, und `422 blocked_word`, wenn der Wortfilter anschlägt. `GET /attendance` und `GET /news` antworten mit `403 module_disabled`, wenn ihr Modul aus ist.

Wiederhole nur bei `429` (nach `Retry-After`) und bei `5xx`; alles andere scheitert beim nächsten Mal genauso.

## Knöpfe in Karten

Drückt jemand den Knopf einer [Karte](stellen-und-bloecke.md#anzeige-bausteine-des-dienstes), spricht die App selbst mit dem Server. Diese Fehler sieht nur die Person; dein Dienst bekommt dann keinen Webhook.

| Status | Code | Anlass |
|---|---|---|
| 403 | `module_disabled` | Das Modul **Integrationen** ist aus |
| 403 | `plugin_forbidden` | Die Person darf das Plugin nicht nutzen |
| 404 | `not_found` | Die Karte gibt es nicht mehr |
| 409 | `plugin_disabled` | Das Plugin ist abgeschaltet |
| 422 | `invalid_command` | Die Karte hat inzwischen keinen Knopf mit dieser `action` |
| 429 | `rate_limited` | Mehr als zehnmal in einer Minute gedrückt |

## Verwaltung

Diese Fehler sieht der Admin beim Hochladen, Freigeben und Einstellen. Beim Holen eines Updates kommen `502 update_unreachable` (Adresse nicht erreichbar oder Angaben dort ungültig) und `502 update_mismatch` (Prüfsumme oder Plugin passt nicht) dazu.

<!-- erzeugt: fehler verwaltung -->
| Status | Code | Text |
| --- | --- | --- |
| 403 | `disabled_by_admin` | „Ein Vereins-Admin hat dieses Plugin abgeschaltet. Nur Vereins-Admins schalten es wieder ein“ |
| 403 | `forbidden` | „Das dürfen nur Vereins-Admins“, „Dieses Plugin darfst du nicht verwalten“ |
| 404 | `plugin_not_found` | „Dieses Plugin ist nicht installiert“ |
| 409 | `namespace_taken` | „Dieser Name gehört schon einem Dienstkonto“, „Unter diesem Namen liegen noch Daten einer früheren Integration“ |
| 409 | `no_previous` | „Es gibt keine vorherige Fassung“ |
| 409 | `no_service` | „Dieses Plugin hat keinen Dienst“ |
| 409 | `no_update_url` | „Dieses Plugin nennt keine Adresse für Updates“ |
| 409 | `not_approved` | „Bitte das Plugin zuerst freigeben“ |
| 409 | `nothing_to_approve` | „Es wartet keine Fassung auf eine Freigabe“ |
| 409 | `private_group_used` | „Das Plugin hat dort schon Daten. Für einen Wechsel neu installieren“ |
| 409 | `scope_conflict` | „Diese Rechte schließen sich mit früher erteilten aus: …“ |
| 409 | `stale` | „Das Plugin wurde inzwischen geändert. Bitte neu ansehen“ |
| 409 | `sync_fixed` | „Diese Sammlungen sind schon auf den Geräten der Mitglieder und lassen sich nicht auf sync: false umstellen: …. Bitte dafür eine neue Sammlung anlegen“ |
| 409 | `version_changed` | „Inzwischen wartet eine andere Fassung. Bitte neu ansehen“ |
| 409 | `version_exists` | „Diese Fassung gibt es schon mit anderem Inhalt. Bitte die Versionsnummer erhöhen“ |
| 413 | `too_large` | „Die Datei ist zu groß“ |
| 415 | `unsupported_type` | „Bitte das Manifest als JSON-Datei oder das Paket als ZIP hochladen“ |
| 422 | `clubforge_too_old` | „Dieses Plugin braucht clubforge … oder neuer“ |
| 422 | `form_restricted` | „Ein öffentliches Formular geht nur, wenn das Plugin nicht auf Gruppen beschränkt ist“ |
| 422 | `identity_required` | „Öffentlich geht nur ein Plugin, das niemanden erkennt“ |
| 422 | `invalid_form` | „Dieses Formular gibt es im Plugin nicht“ |
| 422 | `invalid_host` | „Das Manifest nennt diesen Host nicht“ |
| 422 | `invalid_manifest` | „Das Manifest ist ungültig“ |
| 422 | `invalid_restriction` | „Eine Auswahl gibt es nur mit Beschränkung“ |
| 422 | `invalid_role` | „Diese Rolle gibt es im Plugin nicht“, „Eine Vereinsrolle oder Person gibt es nicht mehr“ |
| 422 | `invalid_rudel` | „Private und archivierte Gruppen lassen sich nicht freigeben“, „Dieses Plugin gehört nicht zu einer einzelnen Gruppe“, „Bitte wähle etwas, bei dem du selbst Mitglied bist“ |
| 422 | `invalid_scope` | „Das Manifest verlangt diese Rechte nicht: …“ |
| 422 | `invalid_setting` | „Diese Einstellung gibt es nicht“, „Der Wert passt nicht zu dieser Einstellung“ |
| 422 | `invalid_url` | „Ein Container neben clubforge hat keine eigene Adresse“, „Ungültige Adresse“ |
| 422 | `no_service` | „Dieses Plugin hat keinen Dienst“ |
| 422 | `own_host` | „Die eigene Adresse von clubforge ist als Ziel nicht erlaubt“ |
| 422 | `package_required` | „Dieses Plugin hat eigene Seiten und muss als ZIP-Datei hochgeladen werden“ |
| 422 | `private_group_required` | „Bitte die Gruppe wählen, zu der das Plugin gehört“ |
| 422 | `public_restricted` | „Öffentlich und nur für ausgewählte Personen geht nicht zusammen“ |
| 422 | `restriction_choice` | „Bitte wählen: Das Plugin darf im ganzen Verein etwas anlegen und ändern oder nur für ausgewählte Gruppen“ |
| 422 | `restriction_required` | „Mit den erteilten Rechten geht es nicht ohne Beschränkung“ |
| 422 | `scope_required` | „Ohne diese Rechte läuft das Plugin nicht: …“, „Diese Rechte wirken nur zusammen mit einem weiteren: …“ |
| 422 | `service_url_choice` | „Das Plugin nennt eine neue Adresse für den Dienst. Bitte die bisherige oder die neue wählen“ |
| 422 | `service_url_required` | „Bitte die Adresse des Dienstes angeben“ |
| 422 | `setting_required` | „Diese Einstellung ist Pflicht“ |
| 502 | `update_mismatch` | „Unter der Adresse für Updates liegt ein anderes Plugin“ |
<!-- Ende erzeugt -->

`invalid_manifest` bringt eine Liste mit Pfad und Meldung je Fehler mit. Dieselben Meldungen zeigt `python3 scripts/plugin.py check` schon vor dem Hochladen.
