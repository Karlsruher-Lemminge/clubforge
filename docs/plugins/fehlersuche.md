# Fehlersuche

Suche das Symptom, dann Ursache und Abhilfe. Codes wie `invalid_record` stehen in der Antwort des Servers unter `code`, auf einer Seite in `error.code`. Bei `rejected` steht der eigentliche Code in
`error.details.problem`.

Alle Codes ohne Erklärung nach Symptom: [Referenz Fehlercodes](referenz/fehlercodes.md).

**Wo nachsehen?** Fehler einer Seite: Entwicklerwerkzeuge des Browsers, Konsole; dort den Rahmen des Plugins auswählen. Vieles zeigt schon `python3 scripts/plugin.py serve <ordner>` auf deinem Rechner, [ohne Testverein](referenz/bruecke.md#ohne-testverein-ausprobieren). Fehler eines Dienstes: dessen eigene Ausgabe. Fehler beim Hochladen: direkt auf der Seite, oder vorher mit
`python3 scripts/plugin.py check <ordner>`.

## Hochladen

| Symptom oder Code | Ursache | Abhilfe |
|---|---|---|
| Kein Punkt **Plugins** in der Verwaltung | Modul ausgeschaltet oder du bist kein Vereins-Admin | **Verwaltung › Module › Integrationen** |
| „Das muss der Herausgeber ändern:“ (`invalid_manifest`) | Manifest passt nicht zum Schema oder eine Datei fehlt | die genannte Stelle ändern, etwa `/pages/0/path` = erste Seite, Feld `path` |
| `clubforge_too_old` | `min_clubforge` ist neuer als der Server | clubforge aktualisieren, oder `min_clubforge` senken, wenn du nichts Neueres brauchst |
| `version_exists` | dieselbe Versionsnummer mit anderem Inhalt | `version` erhöhen |
| `package_required` | Manifest nennt Seiten, hochgeladen wurde nur die JSON-Datei | den Ordner als ZIP packen |
| `unsupported_type` | weder ZIP noch JSON | mit `scripts/plugin.py pack` packen |
| `too_large` | mehr als 12 MB | Bilder verkleinern, nicht Benötigtes weglassen |
| `namespace_taken` | die `id` gehört schon einem anderen Dienstkonto, oder es liegen noch alte Daten darunter | andere `id` |
| `sync_fixed` | eine Sammlung mit `"sync": true` sollte nur noch online sein | neue Sammlung anlegen |
| `update_unreachable` | die Adresse für Updates antwortet nicht, oder die JSON-Datei dort ist ungültig | Adresse im Browser öffnen, [Aufbau](referenz/manifest.md#neue-fassungen-melden) prüfen |
| `update_mismatch` | Prüfsumme falsch, oder dort liegt ein anderes Plugin | der Herausgeber lädt erst das Paket hoch und ändert dann die JSON-Datei |
| ZIP vom Mac oder aus Windows wird abgelehnt | zusätzliche Dateien, oder das Manifest liegt in einem Unterordner | mit `scripts/plugin.py pack` packen |

## Freigeben

| Symptom oder Code | Ursache | Abhilfe |
|---|---|---|
| **Freigeben und aktivieren** lässt sich nicht drücken | Adresse des Dienstes fehlt, oder es ist nicht gewählt, wo das Plugin schreiben darf | Adresse eintragen; **Im ganzen Verein** oder **Nur für ausgewählte Gruppen** wählen (`restriction_choice`) |
| `invalid_url` | Adresse ohne `https`, mit anderem Port oder nicht öffentlich | öffentliche `https`-Adresse auf Port 443 |
| `own_host` | der Dienst soll unter der Adresse von clubforge laufen | eigene Adresse nehmen, etwa `dienst.example.org`, oder `"mode": "proxied"` für einen [Container daneben](betrieb.md#dienst-neben-clubforge) |
| `scope_required` | ein Pflichtrecht ist abgewählt | erteilen oder das Plugin nicht nutzen |
| `private_group_required` | das Plugin gehört zu einer einzelnen Gruppe, und keine ist gewählt | unter **Für wen ist es?** wählen. Fehlt eine private Gruppe, bist du dort nicht Mitglied |
| `private_group_used` | Wechsel der Gruppe, obwohl es dort schon Daten gibt | Gruppe behalten, oder das Plugin entfernen und neu installieren; die Daten sind dann weg |
| `scope_conflict` | zwei Rechte dürfen nicht zusammen erteilt werden | eines weglassen |
| `restriction_required` | ein erteiltes Recht gibt es nur mit Auswahl von Gruppen | **Nur für ausgewählte Gruppen** |
| `form_restricted` | öffentliches Formular an einem Plugin, das nur für Gruppen gilt | **Im ganzen Verein** wählen |
| `stale`, `version_changed` | jemand hat das Plugin inzwischen geändert | Seite neu laden |
| Token nicht notiert | clubforge zeigt es nur einmal | am Plugin **Dienst › Neues Token** |

## Seite öffnen

| Symptom | Ursache | Abhilfe |
|---|---|---|
| „Diese Seite gibt es nicht, das Plugin ist abgeschaltet oder nicht für dich freigegeben.“ | Tippfehler in der Adresse; Plugin abgeschaltet; Person nicht unter **Wer darf es nutzen?**; Seite nur für eine Rolle (`visible_to`) | der Reihe nach prüfen. Auch Vereins-Admins brauchen die Rolle, wenn `club_admin` nicht genannt ist |
| „Diese Seite kann die App noch nicht anzeigen.“ | Seite mit `"kind": "external_app"`; oder `"kind": "blocks"` in einer App vor 0.8.7 oder in einem Plugin mit `identity: none` | App aktualisieren oder Seite mit `"kind": "app"` bauen, siehe [Vorlage `formular`](../../plugins/vorlagen/formular) |
| Statt der Seite steht **Im Browser öffnen** | Handy- oder Desktop-App | Knopf tippen, siehe [Am Handy](README.md#am-handy) |
| Im Browser: „Dieser Link gilt nicht mehr. …“ | älter als zwei Minuten, ein zweites Mal geöffnet oder neu geladen | in der App noch einmal auf **Im Browser öffnen** tippen |
| „Das Plugin hat seine Seite verlassen und wurde deshalb geschlossen.“ | Link oder Weiterleitung im Rahmen | `ui.navigate` oder `ui.openExternal` verwenden |
| Kein Menüeintrag | Seite nicht unter `slots` oder nur an einer [Stelle ohne Anzeige](referenz/stellen-und-bloecke.md#was-stellen-heute-bewirken); `visible_to` nennt eine Rolle, die du nicht hast; **Einträge in der App zeigen** ist aus | der Reihe nach prüfen, danach die App neu laden |
| Datei des Pakets im eigenen Tab geöffnet: 404 | Seiten gibt es nur im Rahmen | über `/plugin/<plugin>/<seite>` öffnen |
| Seite bleibt leer, Konsole nennt „Content Security Policy“ | Skript im HTML, `onclick="…"`, oder ein nicht genannter Host | Skript in eine Datei; Host unter `connect_hosts` und freigeben |
| Konsole nennt `localStorage` und „SecurityError“ | der Rahmen hat keinen Speicher | Daten in einer Sammlung speichern |
| `confirm()` fragt nicht, `alert()` erscheint nicht | der Rahmen erlaubt keine Browserdialoge | Rückfrage auf der Seite selbst, [Abschottung](konzepte.md#abschottung) |
| Formular lädt die Seite neu | `submit` nicht abgefangen | `event.preventDefault()` |

## Brücke

| Code | Ursache | Abhilfe |
|---|---|---|
| `timeout` bei `connect()` | Seite läuft nicht im Rahmen von clubforge | über `/plugin/…` öffnen |
| `consent_required` | ohne Kennung geht der Aufruf nicht, und niemand wurde gefragt | nach einem Klick der Person `identity.token` aufrufen, dann wiederholen |
| `consent_denied` | die Person hat abgelehnt; bis zum Neuladen fragt clubforge nicht wieder | erklären, wofür du es brauchst; ohne auskommen |
| `missing_scope` | Recht fehlt im Manifest oder ist nicht erteilt | unter `scopes` eintragen, neue Fassung freigeben lassen |
| `identity_none` | Plugin ohne Identität ruft etwas mit Person auf | `access.token` und ein eigener Dienst, siehe [Kummerkasten](rezepte/kummerkasten.md) |
| `forbidden` | die Person darf das nicht | `read`, `write` und die Zuordnung der Rolle prüfen |
| `rejected` mit `limited_to_groups`, vor 0.8.3 `forbidden` | Einträge am Verein, aber das Plugin ist nur für Gruppen freigegeben | bei der Freigabe **Im ganzen Verein** wählen |
| `not_found` | gelöscht oder für diese Person nicht sichtbar | Liste neu laden |
| `conflict` | jemand hat den Datensatz inzwischen geändert | neu laden, Person entscheiden lassen, [Liste mit Bearbeiten](rezepte/liste-bearbeiten.md) |
| `rejected` mit `invalid_record` | Daten passen nicht zum `schema` | Das Feld nennt die Brücke nicht. [`plugin.py serve`](referenz/bruecke.md#ohne-testverein-ausprobieren) zeigt es unter „Aufrufe“; häufig Zahl als Text, leeres Feld statt weggelassen, unbekanntes Feld |
| `rejected` mit `invalid_owner` | `owner` hat eine andere Art als die Sammlung | `{ type: 'member' }`, `{ type: 'club' }` oder `{ type: 'occurrence', id }` passend zu `owner` im Manifest |
| `rejected` mit `blocked_word` | Wortfilter des Vereins | Text ändern lassen |
| `rejected` mit `muted`, `rules_not_accepted` | Schreibsperre; Verhaltensregeln nicht bestätigt | die Person klärt das in clubforge |
| `rejected` mit `limit_reached` | eine [Grenze](referenz/sammlungen.md#grenzen) der Sammlung ist erreicht; `details.limit` nennt sie | der Person sagen, dass nichts mehr frei ist. Kommt es sofort: Einstellung auf 0, oder der Datensatz mit der Zahl fehlt |
| `rejected` mit `document_too_large`, `too_many_documents` | mehr als 300 KB je Dokument oder 200 Dokumente | Plan aufteilen; denselben `key` wiederverwenden, siehe [Plan als PDF ablegen](rezepte/plan-als-pdf.md#grenzen) |
| `documents.put` liefert `state: "off"` | Modul Google Drive aus, kein Konto verbunden oder kein Ordner gewählt | **Verwaltung › Google Drive**; das PDF gibt es trotzdem mit `documents.read` |
| `quota_exceeded` | Plugin, Person oder Besitzer hat zu viele Einträge | Altes löschen; ein Eintrag statt vieler kleiner |
| `rate_limited`, `busy` | zu viele Aufrufe; schon ein Dialog offen | langsamer; Aufrufe nacheinander |
| `invalid_params` | Parameter falsch, etwa Zeit ohne Zeitzone | `toISOString()`; Typen in [`clubforge-plugin.d.ts`](sdk/clubforge-plugin.d.ts) |
| `unavailable` | Methode ist noch nicht eingebaut (`act.run`) | weglassen |
| `rejected` mit `period_open` | `stats.series` mit einem Zeitraum, der noch läuft | nur [abgeschlossene Zeiträume](referenz/bruecke.md#statsseries) abfragen |
| Statistik meldet `forbidden` | die Person hat keine Rolle aus `stats.visible_to`; auch Vereins-Admins brauchen eine, oder `club_admin` steht in der Liste | Rolle zuordnen |
| `offline`, `timeout` beim Speichern | keine Verbindung oder keine Antwort; der Datensatz kann trotzdem da sein | beim Anlegen mit demselben [`key`](referenz/bruecke.md#anlegen-ohne-doppel) wiederholen; sonst siehe [Fehler behandeln](referenz/bruecke.md#fehler-behandeln) |
| `record_key_used` | derselbe `key` mit anderem Inhalt, oder der Datensatz ist gelöscht | neu lesen und mit `id` ändern; für einen neuen Eintrag einen neuen `key` nehmen |
| Einträge doppelt | nach `offline` oder `timeout` ohne `key` wiederholt, oder doppelt geklickt | [`key`](referenz/bruecke.md#anlegen-ohne-doppel) mitgeben; Knopf sperren, solange der Aufruf läuft |
| Termine einer Gruppe fehlen in `events.list` | die Person ist nicht in der Gruppe; eine Rolle im Plugin hilft nicht, `club: true` schon | [welche Termine kommen](referenz/bruecke.md#eventslist) |
| nur ein Teil der Termine oder Einträge | `next_cursor` nicht beachtet | [blättern](rezepte/termine-anzeigen.md) |
| Konsole: „focus-without-user-activation“ | Fokus beim Laden der Seite gesetzt | erst nach einer Bedienung, siehe [Abschottung](konzepte.md#abschottung) |
| „Worker“ oder `worker-src` in der Konsole | Bibliothek startet einen Web Worker | [ohne Worker betreiben](konzepte.md#abschottung) |

`mine` und `author` sind `null`: Die Person hat nicht zugestimmt. Das ist kein Fehler.

## Dienst ruft clubforge auf

| Antwort | Ursache | Abhilfe |
|---|---|---|
| `401 unauthenticated` | Kopfzeile fehlt | `Authorization: Bearer cfi_…` |
| `401 invalid_token` | Tippfehler oder Token eines anderen Vereins | Token prüfen |
| `401 token_expired` | nach einem Jahr abgelaufen | **Dienst › Neues Token** |
| `401 token_revoked` | durch ein neues ersetzt, oder das Plugin ist abgeschaltet | neues Token eintragen oder das Plugin einschalten lassen |
| `403 missing_scope` | Recht nicht erteilt | `GET /plugin` zeigt unter `scopes`, was gilt |
| `403 namespace_taken` | falscher Name im Pfad `/ext/<id>/…` | die `id` des eigenen Plugins verwenden |
| `404 not_found` auf alles | Modul **Integrationen** ausgeschaltet | einschalten lassen |
| `422 invalid_owner` | Karte am Verein trotz Beschränkung auf Gruppen, oder Termin einer anderen Gruppe | **Im ganzen Verein** wählen oder nur an erlaubten Stellen schreiben |
| `422 invalid_record` | Baustein passt nicht zum festen Schema | Felder und Längen prüfen; `link.url` braucht `https` |
| `429 rate_limited` | mehr als 120 Anfragen je Minute | `Retry-After` abwarten, Aufrufe zusammenfassen |
| `429 notify_limit` | Kontingent für Mitteilungen erschöpft | [Grenzen](rezepte/benachrichtigung-senden.md#grenzen) |
| `429 chat_limit` | mehr als 30 Nachrichten je Kanal und Stunde oder 300 am Tag | `Retry-After` abwarten, Meldungen zusammenfassen |
| `404 channel_not_found` | Gruppe nicht freigegeben, Kanal unbekannt, oder die Nachricht unter `reply_to_id` spricht das Plugin nicht an | `GET /plugin/channels` nennt die erlaubten Kanäle |
| `429 bulk_change` | zu viele Termine in einer Stunde abgesagt, verlegt oder gelöscht | ein Vereins-Admin prüft und wählt am Plugin **Wieder freigeben** |
| `409 source_not_chosen` | der Dienst ist nicht als Mitgliederquelle ausgewählt | **Verwaltung › Mitgliederquelle** |
| `CERTIFICATE_VERIFY_FAILED` | selbst signiertes Zertifikat im Testverein | `SSL_CERT_FILE` auf dessen Stammzertifikat setzen |

## Ereignisse kommen nicht an

1. Ist die **Adresse des Dienstes** öffentlich? clubforge hängt `/webhook` an. Läuft er als Container neben clubforge, zeigt `deploy/plugin.sh list` auf dem Server, ob er läuft; Schritt 2 entfällt dann.
2. Antwortet der Dienst? `curl -i -X POST https://dienst.example.org/webhook` muss mit `401` antworten, nicht mit einem Fehler des Webservers.
3. Steht am Plugin „Nach vielen Fehlversuchen bekommt der Dienst keine Ereignisse mehr.“? Erst reparieren, dann **Ereignisse wieder senden**.
4. Nennt das Manifest das Ereignis unter `webhooks`, und ist das Recht dazu erteilt?
5. Bei Zusagen: Sehen nur Verantwortliche die Teilnehmerliste, kommt absichtlich nichts.

| Der Dienst lehnt mit 401 ab, weil | Abhilfe |
|---|---|
| das Geheimnis alt ist | nach einem Wechsel in `CLUBFORGE_SECRET` eintragen, Dienst neu starten |
| er den Text vor dem Prüfen verändert (JSON gelesen und neu geschrieben) | über die unveränderten Bytes prüfen |
| seine Uhr falsch geht | Zeit abgleichen |

## Seite erreicht den Dienst nicht

| Symptom | Ursache | Abhilfe |
|---|---|---|
| Konsole nennt „CORS“ | Dienst erlaubt den Ursprung nicht; die Seite schickt `Origin: null` | `Access-Control-Allow-Origin: *`, dazu `OPTIONS` mit `Access-Control-Allow-Headers: authorization, content-type` beantworten |
| Konsole nennt „Content Security Policy“ | Seite ruft eine andere Adresse auf als bei der Freigabe eingetragen | beide angleichen, Einstellung und **Adresse des Dienstes** |
| Dienst antwortet 401 | Token abgelaufen, für ein anderes Plugin, oder `CLUBFORGE_URL` weicht vom Aussteller ab | vor jeder Anfrage `identity.token` aufrufen; `CLUBFORGE_URL` genau wie im Browser, ohne Schrägstrich am Ende |

## Daten sind nicht da

| Symptom | Ursache |
|---|---|
| Vereins-Admin sieht eine Sammlung nicht | `read` nennt `role:club_admin` nicht. So gewollt |
| Jemand hat eine Rolle und sieht trotzdem nichts | unter **Rechte und Zuordnung** nicht gespeichert, oder die Vereinsrolle wurde entzogen |
| Einträge einer Person verschwunden | ausgetreten und anonymisiert, Termin oder Gruppe gelöscht, oder selbst gelöscht |
| Karte fehlt auf „Heute“ | dort stehen nur Karten mit Knopf oder für die Person selbst, höchstens drei; alle anderen unter **Verein › Apps**. Oder das Plugin ist für die Person nicht freigegeben |
| Alte Einträge ohne neues Feld | [Sammlungsschema ändern](rezepte/schema-aendern.md) |
