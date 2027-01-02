# Datenschutz-Hinweise für den Betrieb

Das ist eine praktische Checkliste, keine Rechtsberatung. Der Verein bleibt **Verantwortlicher** im Sinne der DSGVO; die
Datenschutzbeauftragte bzw. der Datenschutzbeauftragte des Vereins (falls vorhanden) gehört in die Planung.

## Der eigene Server ist der Kern

Bei clubforge liegen die Vereinsdaten auf dem Server des Vereins, nicht bei einem Anbieter der App. Das heißt aber auch:
Server, Zugänge und Backups sind eure Verantwortung. Wer Root-Zugang hat, kann alle Daten lesen; die Ende-zu-Ende-Verschlüsselung
von Nachrichten gibt es bewusst nicht (Spezifikation § 1.3).

## 1. Auftragsverarbeitung (AVV) mit dem Hoster

Der Hoster verarbeitet in eurem Auftrag Daten auf seinen Servern. Dafür braucht ihr einen **Vertrag zur Auftragsverarbeitung**
(Art. 28 DSGVO):

| Anbieter | Wo |
|---|---|
| Hetzner | In der Konsole (Verwaltung, „Auftragsverarbeitung“ bzw. „AV-Vertrag“) abschließen und herunterladen |
| AWS | AWS Data Processing Addendum, gilt über die Servicebedingungen; in AWS Artifact einsehbar |
| Google Cloud | Cloud Data Processing Addendum, in den Kontoeinstellungen/ der Konsole annehmen |

Ablegen: Vertrag, Datum, Ansprechperson in der Dokumentation des Vereins. Dasselbe gilt für weitere Dienstleister in der Kette:
**Mailversand** (SMTP-Anbieter), **Objektspeicher für Anhänge** und **für Backup-Kopien**, **Domain/DNS**-Anbieter, ggf. der
Überwachungsdienst (er sieht nur die Adresse und die Erreichbarkeit, keine Vereinsdaten).

## 2. Serverstandort

- **EU/EWR** wählen: Hetzner (Falkenstein, Nürnberg, Helsinki), AWS `eu-central-1` (Frankfurt) / `eu-north-1` / `eu-west-1`,
  Google `europe-west3` (Frankfurt) / `europe-west1` / `europe-west4`. Die Vorlagen unter `deploy/cloud/` setzen EU-Standorte als
  Vorgabe.
- Bei US-Konzernen (AWS, Google) bleibt die Frage nach Zugriffen aus Drittländern; mit dem DPA und den dortigen
  Standardvertragsklauseln ist das regelbar, aber ein zusätzlicher Prüfpunkt. Hetzner (deutsches Unternehmen) vereinfacht das.
- Backup-Kopien gehören in dieselbe Rechtszone. Der Objektspeicher soll in der EU liegen, und die Dateien sind ohnehin
  verschlüsselt (siehe unten).

## 3. Verschlüsselung

| Was | Stand |
|---|---|
| Übertragung | HTTPS mit Zertifikaten von Let's Encrypt, HSTS aktiv |
| Backups | Verschlüsselt (age), Schlüssel nicht auf dem Server und nicht beim Speicher ([Backups](backups.md)) |
| Daten auf dem Server (ruhend) | **Nicht durch diese Installation** verschlüsselt. Die Spezifikation (NF-SEC-04) fordert einen verschlüsselten Datenträger (LUKS) mit Entsperren per Clevis/Tang oder Passphrase. Der Installer richtet das **nicht** ein. AWS-Platten sind mit der Vorlage verschlüsselt, Google verschlüsselt Platten standardmäßig; bei Hetzner und sonstigen Servern ist das ein manueller Zusatz. |
| Passwörter in Zitadel | Gehasht (bcrypt/Argon2 je Zitadel-Standard) |
| Geheimnisse | `deploy/.env` (Modus 600, nur `clubforge` und root), nie einchecken |

Volle Platten-Verschlüsselung schützt bei Zugriff auf Datenträger oder Snapshots (Hoster, Ausmusterung), nicht gegen Angriffe auf
das laufende System oder Personen mit Server-Zugang.

## 4. Zugriffe und Sicherheit

- SSH nur mit Schlüsseln, am besten nur von bekannten Adressen (`ssh_allowed_cidrs` in den Vorlagen, `ufw`).
- Zugang zum Server **nur für wenige Personen**, mit persönlichen Konten und Protokoll in einer Liste.
- Zitadel-Verwaltung mit `CONSOLE_ALLOW` einschränken ([Erster Login](erster-login.md#die-zitadel-verwaltung-nur-mit-zitadel)).
- Sicherheitsupdates laufen automatisch; Neustarts nach Kernel-Updates nicht ([Updates](updates.md)).
- **Verwaltung › System** zeigt Vereins-Admins, wie viele Sitzungen welche Version, Plattform und Hauptversion des
  Betriebssystems nutzen, ohne Namen. Unter 5 steht keine Zahl da, alle anderen sind auf Fünferstufen abgerundet
  („mindestens 5“, „mindestens 10“). Was bleibt: Wer zwei Abrufe vergleicht, sieht, wenn eine Zahl über eine Stufe springt,
  wenn eine Version neu auftaucht oder wenn Betriebssysteme aus- oder eingeblendet werden. Dahinter kann ein einzelner
  Wechsel stecken.
- Nach Weggang einer Admin-Person: SSH-Schlüssel entfernen, `.env`-Geheimnisse bei Bedarf wechseln, Zitadel-Admin-Passwort ändern.

## Terminvorschau offener Gruppen

Gruppen mit Sichtbarkeit „offen“ oder „auf Anfrage“ können in ihren Einstellungen die **Terminvorschau** einschalten
(Standard: aus; Gruppen-Admins und Vereins-Admins). Dann sehen **alle aktiven Mitglieder des Vereins** die Termine dieser
Gruppe als Vorschau im Kalender, damit sie aus dem Termin heraus beitreten können.

| Was | Stand |
|---|---|
| Felder auf dem Gerät | Titel, ganztägig, Beginn, Ende, Absage (Zeitpunkt) und die Gruppe (über ihre ID; Name, Farbe und Sichtbarkeit sind ohnehin für alle sichtbar). **Nicht:** Ort, Beschreibung, Zusagen, Zähler, Teilnehmende, Verantwortliche, Anhänge, Strecken, Chat, Mitfahrten |
| Welche Termine | nur Termine an Gruppen (nicht private Einladungen), die heute oder später beginnen, bis 90 Tage voraus |
| Wann sie verschwinden | sobald der Termin aus dem Fenster fällt (Worker, stündlich); sofort, wenn die Gruppe die Vorschau ausschaltet, privat oder archiviert wird oder der Termin gelöscht wird |
| Private Gruppen | nie; wird eine Gruppe privat, geht die Vorschau automatisch aus |
| Technik | eigene Tabelle `event_preview` (Migration 0032), Sync-Stream `events_open_preview`; die Spalten prüft `server/tests/test_event_preview.py` gegen eine Erlaubnisliste |
| Benachrichtigungen, Digest, Kalender-Abo, Google-Kalender | keine; die lesen nur echte Termine |

Die Gruppeneinstellung sagt beim Einschalten: „Alle Mitglieder des Vereins sehen Titel und Zeit eurer Termine, nicht Ort und
Details.“ Die Vorlage der Datenschutzerklärung (`server/clubforge/templates/datenschutz.html`) erwähnt die Vorschau unter „Wer
die Daten sieht“.

## 5. Speicherdauer und Löschen (Verzeichnis der Fristen)

Die Fristen aus der Spezifikation (§ 10.4) und wo sie umgesetzt sind. Die Jobs laufen im Worker, stündlich.

| Daten | Frist | Umgesetzt in |
|---|---|---|
| Zugang nach Austritt (Sitzungen, Push, Kalender-Abo) | sofort | Abgleich der Mitgliederquelle (`member_sync.deactivate_access`) |
| Mitteilungen, Keys und verbundene Assistenten nach „Alle Sitzungen beenden“ (verlorenes Gerät) | sofort; selbst verknüpfte Anmeldewege nur, wenn in der Rückfrage gewählt; der Kalender-Link bleibt gültig | `club_admin.member_end_sessions`, `cf_end_push`, `cf_oauth_end`, `auth_providers.unlink_own` |
| Eigene Profilfelder des Vereins (`member_profile_field`, `own.<id>`: was die Person selbst einträgt, mit eigener Freigabe) | bis die Person sie löscht; streicht der Verein das Feld, binnen einer Stunde | `lifecycle.retention` |
| Adresse im Profil (`member_profile_field`, `address`), nur wenn der Verein das Feld anbietet; übernommene sieht zuerst nur die Person selbst, freigeben kann nur sie. Nicht in Protokollen, Webhooks, Integrations-API und Suche | selbst eingetragene, bis die Person sie löscht; übernommene, bis die Quelle keine mehr liefert, sofort beim Abschalten von „Adressen übernehmen“ oder beim Wechsel zu einer Quelle ohne Anschriften. **Das Feld abzuwählen löscht nichts**, es verbirgt die Adressen nur; braucht der Verein sie nicht mehr, auch die Übernahme ausschalten. Beide spätestens mit der Anonymisierung | Trigger aus Migration `0102`, `member_sync.sync_field` |
| Telefon aus der Mitgliederquelle (`member_profile_field`, `phone`, `origin = source`), nur mit „Telefonnummern übernehmen“; zuerst sieht sie nur die Person selbst | bis die Quelle keine mehr liefert, sofort beim Abschalten | Trigger auf `member_source`, `member_sync.sync_field` |
| Geburtstag aus der Mitgliederquelle (`member_profile_field`, `birthday`, `origin = source`), nur mit „Geburtstage übernehmen“; zuerst sieht ihn nur die Person selbst, das Jahr gibt sie eigens frei | bis die Quelle keinen mehr liefert, sofort beim Abschalten | Trigger auf `member_source`, `member_sync.sync_field` |
| Jahrgang und Geschlecht aus der Mitgliederquelle (`member_trait`), nur mit „Jahrgang und Geschlecht übernehmen“. Niemand sieht sie, auch nicht über die API; Apps erfahren nur ja, nein oder unbekannt zu festen Bedingungen und nur von Personen, die zugestimmt haben | bis die Quelle sie nicht mehr liefert, sofort beim Abschalten, beim Austritt mit dem nächsten Abgleich | Trigger auf `member_source`, `member_sync.sync_traits` |
| Ehemalige Mitglieder | **anonymisiert 30 Tage nach dem Austritt**: Name „Ehemaliges Mitglied“, Profilfelder, Adressen, Einstellungen, Gruppen, künftige Zusagen und Mitfahrten (mit Benachrichtigung), Geräte, Zitadel-Konto, Profilbild, Erweiterungsdaten von Integrationen, Sanktionen, angenommene Verhaltensregeln und das Protokoll ihrer Commands; Kommentare an früheren Zusagen, Namen und Notizen ihrer Gäste, Treffpunkt und Notiz ihrer Fahrten, Notiz der Löschanfrage; der Name in Glocke, Zustellaufträgen und Zusammenfassungen anderer wird zu „Ehemaliges Mitglied“; eigene Meldungen bleiben ohne Kommentar, Meldungen gegen die Person mit Beleg bis zu ihrer Frist; Nachrichten bleiben ohne Namen, auf Wunsch (Art. 17) ohne Inhalt, ohne Anhänge und ohne eigene Umfragen | `lifecycle.anonymize_due` |
| Wiedereintritt | innerhalb der 30 Tage: Konto wird reaktiviert, nichts geht verloren | Abgleich bzw. Status `active` |
| Selbst gelöschte App-Konten (Person bleibt im Verein) | Sitzungen und Push sofort, Kalender-Abo sofort gesperrt, künftige Zusagen und Fahrten binnen Sekunden; 30 Tage wiederherstellbar, dann anonymisiert wie ehemalige Mitglieder, Nachrichten-Inhalte je nach Wahl (vorausgewählt: löschen) | `app_account.py`, `lifecycle.cancel_deleted`, `lifecycle.anonymize_due` |
| Sperreintrag eines gelöschten App-Kontos (`app_account_block`: HMAC der externen ID, ohne externe ID der Adressen; bestehende App- und Schreibsperren verschlüsselt; seit wann die Person in der Quelle fehlt). Pseudonym, nicht anonym: Mit `CF_SECRET_KEY` und der externen ID lässt sich der Eintrag einer Person zuordnen | bis die Person 30 Tage in der Quelle fehlt oder ausgetreten ist oder ein Vereins-Admin sie zurückholt; ohne Mitgliederquelle unbefristet | `member_sync.apply` |
| Adressen für die Mails zu Beginn und Abschluss der Löschung (`goodbye_mail`) | bis zum Versand, höchstens 7 Tage | `lifecycle.send_goodbyes` |
| Glocke und Zustellaufträge | 90 Tage | `lifecycle.retention` |
| Mail-Zusammenfassung (Inhalt im Zustellauftrag) | Inhalt geleert, sobald verschickt oder verworfen; Auftrag nach 30 Tagen gelöscht | `digest.housekeeping` (in `digest_once`, Worker jede Minute) |
| Erweiterungsdaten von Integrationen | weich gelöscht: sofort weg von den Geräten, endgültig 30 Tage danach | `integrations.housekeeping` (Worker, stündlich) |
| Kennungen der Plugins (`plugin_subject`: Person, zufällige Kennung je Plugin; über die Seiten des Plugins nur für Personen mit gültiger Zustimmung) | bis das Plugin entfernt wird; nach der Anonymisierung, sobald der Dienst davon weiß, spätestens nach rund 7 Tagen vergeblicher Versuche | `lifecycle.retention` |
| Datensätze der Plugins (`plugin_record`, `extension_record`): was eine Person eingetragen hat oder was an ihr hängt | sofort mit der Anonymisierung (in `extension_record` der Inhalt sofort, die leere Zeile nach 30 Tagen); sonst bis das Plugin, der Besitzer (Termin, Gruppe) oder der Datensatz gelöscht wird. Beides steht im Export | `lifecycle.anonymize_member`, Trigger, `integrations.housekeeping` |
| Dateien an Datensätzen der Plugins (`plugin_record_file`, Inhalt im Object Storage; nur wer den Datensatz liest, liest auch sie) | mit dem Datensatz oder wenn er sie nicht mehr nennt; hochgeladen, aber nie gespeichert: 24 Stunden. An Einträgen anderer bleiben sie nach der Anonymisierung, wie Text dort auch | Trigger `cf_trg_plugin_record_file_gone` setzt `file.purge_after`, `files.purge_files` löscht |
| Einsendungen aus öffentlichen Formularen (`plugin_submission`: was jemand ohne Konto geschrieben hat; lesen kann es nur, wer prüft) | mit dem Übernehmen oder Ablehnen, sonst nach der Frist des Formulars, höchstens 90 Tage. Das Übernommene ist ein Datensatz des Plugins | `plugins/public_form.py`, `plugins/jobs.py` |
| Bildschirme im Vereinsheim (`screen`: Name, Auswahl, Prüfsumme des Links, letzter Abruf; keine Personen) | bis ein Vereins-Admin sie entfernt | – |
| Kalender für die Website (`web_calendar`: Überschrift, Auswahl, erlaubte Websites, Prüfsumme des Links, letzter Abruf; keine Personen, keine Besuchenden) | bis ein Vereins-Admin sie entfernt | – |
| Zustimmungen zu Plugins (Person, Recht, Zeitpunkt) | bis zum Widerruf unter Ich › Plugins, bis das Plugin entfernt wird, längstens bis zur Anonymisierung; im Hintergrund wirken sie höchstens ein Jahr | `plugins/consent.py`, `lifecycle.OWN_ROWS` |
| Benachrichtigungen der Plugins (`plugin_notice`, `plugin_notice_to`: welches Plugin wann wen benachrichtigt hat und wer die Seite dabei benutzte, ohne Text), nur um Grenzen zu zählen; Plugins sehen es nicht | 2 Tage | `lifecycle.retention` |
| Nachrichten von Plugins in Gruppenkanälen (`message.source_name`, ohne Person); was Mitglieder einem Plugin mit `@Name` schreiben, holt dessen Dienst ab und speichert es selbst | wie jede Nachricht im Kanal; sie bleiben, wenn das Plugin entfernt wird | `plugins/chat.py` |
| Stummgeschaltete Plugins (`plugin_mute`) | bis die Person es ändert oder das Plugin entfernt wird, längstens bis zur Anonymisierung. Steht im Export | `lifecycle.OWN_ROWS` |
| Freigaben auf den Namen einer Person (`access_grant`: wer ein Plugin, persönliche Keys oder MCP nutzen oder Plugins betreuen darf) | bis ein Vereins-Admin sie ändert oder das Plugin entfernt wird, längstens bis zur Anonymisierung. Steht im Export | `access.py`, `lifecycle.OWN_ROWS` |
| Persönliche Keys für Programme (`personal_key`: Name, Rechte, Hash, letzte Nutzung, Zahl der Anfragen; gelesene Inhalte stehen nirgends) | gültig 30, 90 oder 365 Tage, längstens bis zum Widerruf, zur App-Sperre, zum Austritt oder zum Löschen des App-Kontos; gelöscht 90 Tage danach, bei der Anonymisierung sofort. Steht im Export, ohne den Hash | `personal/keys.py`, `lifecycle.retention`, `lifecycle.OWN_ROWS` |
| Verbundene Assistenten (`oauth_connection`: Name und Adresse des Programms, Rechte, letzte Nutzung, Zahl der Anfragen; `oauth_token` und `oauth_code`: nur Hashes; gelesene Inhalte stehen nirgends) | 90 Tage ab der letzten Erneuerung, längstens bis zum Trennen, bis der Verein den Server des Assistenten bzw. Programme auf dem eigenen Gerät nicht mehr zulässt, zur App-Sperre, zum Austritt oder zum Löschen des App-Kontos; gelöscht 90 Tage danach, bei der Anonymisierung sofort. Token bis zu ihrem Ablauf, Codes einen Tag. Steht im Export, ohne die Hashes. Zur Zustimmung ruft der Server die Angaben des Assistenten bei dessen Anbieter ab, ohne etwas über die Person zu senden | `personal/oauth.py`, `lifecycle.retention`, `lifecycle.OWN_ROWS` |
| Apps mit clubforge-Anmeldung: Kennung je App und gesehener Hinweis (`oidc_subject`) | bis die App gelöscht wird, längstens bis zur Anonymisierung. Steht im Export | `oidc/provider.py`, `lifecycle.OWN_ROWS` |
| Zugriff einer App im Namen der Person (`oauth_connection` mit `app_id`: Rechte, letzte Nutzung, Zahl der Anfragen; Token nur als Hash; Zustimmung in `oidc_subject.api_rights`) | endet mit der Anmeldung bei der App, gelöscht 30 Tage nach ihr; die Zustimmung, bis die Person sie zurücknimmt. Steht im Export | `oidc/api.py`, `lifecycle.retention` |
| Anmeldungen bei Apps (`oidc_login`: App, Zeitpunkt, Rollen, Ende; Zugangstoken und Code nur als Hash) | 30 Tage, Codes 1 Tag, bei der Anonymisierung sofort. Steht im Export, ohne die Hashes | `lifecycle.retention`, `lifecycle.OWN_ROWS` |
| Abmeldungen an Apps (`oidc_logout`: Kennung, Ergebnis) | 30 Tage | `lifecycle.retention` |
| Kennungen anonymisierter Personen je App (`oidc_forgotten`), damit der Verein sie dort löschen lassen kann; ohne Bezug zur Person in clubforge | 90 Tage | `lifecycle.retention` |
| Änderungen über Keys und Assistenten (`personal_change`: Funktion, Zugang, Zeitpunkt, Schlüssel des Programms, Hash der Eingabe und des Bestätigungscodes; keine Inhalte) | 30 Tage, nie bestätigte Vorschauen 1 Tag, bei der Anonymisierung sofort. Steht im Export, ohne die Hashes. Dazu je Änderung ein Eintrag im Protokoll der Verwaltung und der Name des Keys im Ereignis | `personal/changes.py`, `lifecycle.retention`, `lifecycle.OWN_ROWS` |
| Sitzungen von Plugin-Seiten im System-Browser (Hash, Person, Plugin) | gültig 60 Minuten, längstens bis zum Abmelden, Widerruf oder Abschalten des Plugins; gelöscht einen Tag nach Ablauf | `lifecycle.retention` |
| Entfernte Plugins (Dienstkonto, letzte Zustellung) | Daten sofort; Konto nach der letzten Zustellung `PluginUninstalled`, spätestens nach 8 Tagen. Was der Dienst selbst gespeichert hat, muss er löschen; clubforge kann das nicht prüfen | `plugins/jobs.py` (Worker, stündlich) |
| Webhook-Zustell-Log | 30 Tage (offene Zustellungen bis zum Abschluss) | `webhooks.housekeeping` (Worker, stündlich) |
| Google-Gruppen: Mitgliedschaften und Vereinsrollen aus Google (`source = google` in `rudel_membership` und `member_role`), Zuordnungen und Zahlen des letzten Laufs (`google_group_map`, ohne Personen) | Mitgliedschaft bis zum nächsten Abgleich nach dem Verlassen der Google-Gruppe, spätestens bis zur Anonymisierung; Zuordnung und Schlüssel, bis ein Vereins-Admin sie löscht | `google_groups.apply` (eigener Faden im Worker), `lifecycle.py` |
| Dokumente aus Plugins (`document`): Inhalt des Plans, Personen nur als Kennung | bis das Plugin gelöscht wird; Namen Anonymisierter verschwinden beim nächsten Bau und mit dem nächsten Ablegen aus der Datei im Drive, nicht aus älteren Fassungen dort | `documents.py` (eigener Faden im Worker), `lifecycle.py` |
| Google-Kalender: übertragene Termine und ihre Zuordnung (`gcal_mapping`) | was nicht mehr übertragen werden soll, beim nächsten Abgleich in Google und in der Zuordnung gelöscht; „Alles aus Google entfernen“ löscht alle übertragenen Termine in Google und alle Zuordnungen | `gcal.sync_occurrence` und `gcal.purge_once` (eigener Faden `gcal.loop` im Worker) |
| Sitzungen (mit App-Version, Plattform und Hauptversion des Betriebssystems, je Sitzung nur der letzte Stand; dazu der Zeitpunkt der Anmeldung beim Anbieter, falls er ihn nennt) | 90 Tage nach Ablauf bzw. Abmeldung | `lifecycle.retention` |
| Zusagen | 24 Monate nach dem Termin aggregiert: Zählungen bleiben, Personenbezug entfällt; danach nimmt der Server keine Zusagen mehr an (`retention_expired`) | `lifecycle.retention`, `commitment.set` |
| Anwesenheit (`attendance`, nur mit eingeschaltetem Modul: Person, da oder nicht da, wer es wann eingetragen hat) | 24 Monate nach dem Termin gelöscht, bei der Anonymisierung und beim Löschen des ganzen Events sofort; es bleibt eine Zahl je Termin (`attendance_total`), nur für Verantwortliche und Vereins-Admins (nach dem Löschen des Events für niemanden) und nie auf Geräten | `lifecycle.retention`, `lifecycle.anonymize_due`, Trigger `event_attendance` |
| Vorgemerkte späte Absagen (`late_decline`: Termin, Person, vorige Antwort, Zeitpunkt; nur auf dem Server), um sie den Verantwortlichen gebündelt zu melden | bis zum Beginn des Termins, höchstens 24 Stunden; bei der Anonymisierung sofort | `late_decline.report` (Worker, jede Minute), `lifecycle.OWN_ROWS` |
| Lesestand (`conversation_participant`: Person, Unterhaltung, zuletzt gelesene Nachricht) und Schalter der Lesebestätigung (`read_receipt`). Wer eine Nachricht geschrieben hat, sieht die Namen der Lesenden, wenn Verein und beide Personen sie eingeschaltet haben; Standard an, ohne Uhrzeiten | solange die Person in der Unterhaltung ist, der Schalter bis zur Anonymisierung. Beides steht im Export, nur für die Person selbst | `cf_message_readers`, `lifecycle.OWN_ROWS` |
| Live-Standort (`live_location`, nur mit eingeschaltetem Modul: Person, Chat, Beginn, Ende, letzter Punkt auf rund 11 m gerundet, Genauigkeit; kein Verlauf) | mit „Beenden“ und beim Abmelden sofort, beim Ablauf, nach Verlassen des Chats, Sperre, Austritt oder Ausschalten des Moduls binnen etwa einer Minute; sichtbar ist er dann schon nicht mehr. Nicht im Backup, im WAL oder in Protokollen. Steht im Export, solange er gilt | `live_location.sweep` (Worker, jede Minute), `cf_live_points`, `lifecycle.OWN_ROWS` |
| Co-Hosts der Videotreffen (`meet_cohost`: Person, Adresse) und angelegte Treffen (`meet_space`: Person, Zeitpunkt), nur mit verbundenem Google-Konto | Co-Hosts bis einen Tag nach dem letzten Termin, Treffen 2 Tage; bei der Anonymisierung sofort. Steht im Export | `meet_cohosts`, `lifecycle.retention`, `lifecycle.OWN_ROWS` |
| Zurückgenommene Anwesenheit (`attendance_withdrawn`: Termin, Person, Zeitpunkt; nur auf dem Server) | 21 Tage nach dem Ende des Termins, bei der Anonymisierung sofort | `lifecycle.retention`, `lifecycle.anonymize_due` |
| Teilnahme an geheimen Wahlen (`poll_ballot`: Person und Umfrage, ohne Zeitpunkt und ohne Wahl; `poll_tally`: Summen je Option) | mit der Nachricht der Umfrage; die Teilnahme auch bei der Anonymisierung, die Summe bleibt. Die Teilnahme steht im Export | `lifecycle.OWN_ROWS` |
| Gästenamen | 3 Monate nach dem Termin | `worker.refresh_windows` |
| Gelöschte Nachrichten (vorgehaltener Text) | 30 Tage | `worker.refresh_windows` |
| Frühere Fassungen bearbeiteter Nachrichten (`message_edit`, nur für Prüfende einer Meldung lesbar) | mit der Nachricht; gelöschte und entfernte Nachrichten 30 Tage; bei der Anonymisierung mit dem Wunsch „ohne Inhalt“ sofort | Fremdschlüssel, `worker.refresh_windows`, `lifecycle.anonymize_due` |
| Vektoren der semantischen Suche | mit dem Inhalt (gelöscht, abgelaufen, abgesagt, von der Moderation geprüft oder entfernt) | `embeddings.process_once` (Worker) bzw. Fremdschlüssel |
| Selbstlöschende Nachrichten | spätestens 1 Stunde nach Ablauf; **in Backups bis zu 30 Tage länger** | `worker.expire_messages` |
| Meldungen | 12 Monate nach Abschluss; der Text entfernter Inhalte darin 30 Tage nach der Entscheidung | `moderation.housekeeping` (mit der Moderation) |
| Schreibsperren und Verwarnungen | 12 Monate nach Ablauf | `moderation.housekeeping` (mit der Moderation) |
| Protokoll der Verwaltung (`audit_log`) | 2 Jahre | `moderation.housekeeping` (mit der Moderation) |
| Verlauf der Einstellungen (`config_snapshot`: Stand aller Einstellungen, Personen nur als ID, keine Geheimnisse; lesbar nur für Vereins-Admins) | 2 Jahre, der neueste Stand bleibt | `config_history.snapshot_once`. Kopien außerhalb des Servers löscht clubforge nicht, die Frist dort legt der Verein fest |
| Löschanfragen | 2 Jahre nach Erledigung | `lifecycle.retention` |
| Fehlerberichte (`problem_report`: Beschreibung der Person, Versionen, Sync-Zustand, Fehlercodes, auf Wunsch das technische Protokoll; lesbar für die Person im Export und für Vereins-Admins) | 90 Tage, auch wenn offen; bei der Anonymisierung sofort | `lifecycle.retention`, `lifecycle.anonymize_due` |
| Datenexporte | Download 48 Stunden, Eintrag 30 Tage | `lifecycle.retention` |
| Anmelde-Links und -Codes (`login_ticket`: Adresse, Mitglied, Hash von Link und Code) | gültig 15 Minuten (Einmal-Codes für die App 2 Minuten), gelöscht 1 Tag nach Ablauf; offene sofort mit „Alle Sitzungen beenden“, App-Sperre, Austritt, Löschen des App-Kontos und Anonymisierung | `lifecycle.retention`, `lifecycle.anonymize_due`, `auth.end_login_tickets` |
| Grenzen der Anmeldung (`login_attempt`: Adresse bzw. IP-Adresse, Zeitpunkt) | 1 Tag | `lifecycle.retention` |
| Verknüpfte Anmeldekonten (`member_identity`: Anbieter, Kennung, Adresse beim Anbieter, letzte Nutzung) | bis die Person die Verknüpfung löst, der Anbieter gelöscht wird oder die Anonymisierung | `lifecycle.anonymize_due` |
| Zweiter Schritt beim Anmelden (`second_factor`: Art, Name des Geräts, öffentlicher Schlüssel des Passkeys bzw. verschlüsselter Schlüssel der Authenticator-App, letzte Nutzung; `second_factor_code`: Hash der Ersatzcodes; `second_factor_grace`: Frist). Gesicht und Fingerabdruck bleiben auf dem Gerät | bis die Person ihn entfernt, ein Vereins-Admin ihn zurücksetzt oder die Anonymisierung | `lifecycle.anonymize_due` |
| Protokoll der Commands (`command_log`: Idempotency-Key, Person, Art der Änderung, Zeitpunkt, Antwort des Servers) | Antwort nach 30 Tagen auf Status und Fehlercode gekürzt; Eintrag nach 180 Tagen gelöscht (mindestens die längste Sitzung, `session_max_days`); bei der Anonymisierung sofort | `commands.housekeeping` (Worker, stündlich), `lifecycle.anonymize_due` |
| Protokoll der Ereignisse (`domain_event`: Art der Änderung, betroffene Zeile, handelnde Person, Angaben für Benachrichtigungen und Integrationen; bei Terminen Zeit, Ort, Titel und Limit vor und nach einer Änderung. Daraus liest der Änderungsverlauf am Termin, sichtbar für alle, die ihn bearbeiten dürfen; Anonymisierte ohne Namen) | 13 Monate, aber erst, wenn alle Verteiler im Worker es verarbeitet haben | `lifecycle.retention` |
| Festgelegte Adressen (`email_owner`: Adresse, Mitglied, wer es festgelegt hat und wann; lesbar für Vereins-Admins) | bis ein Admin die Festlegung aufhebt oder die Anonymisierung | `lifecycle.anonymize_due` |
| Abgleich der Mitgliederquelle | hochgeladene CSV 7 Tage, Berichte 1 Jahr | `member_sync.cleanup` |
| Konflikte der Mitgliederquelle | erledigte 30 Tage nach der Erledigung; abgelehnte Anmeldungen schließen nach 30 Tagen, also höchstens 60 Tage. Bei der Anonymisierung verlieren Konflikte Text und Adresse, Berichte die Einträge der Person | `member_sync.cleanup`, `member_sync.forget` |
| Dateien gelöschter Anhänge (Object Storage) | Anhang sofort weg von den Geräten; die Datei bei gelöschten Nachrichten und von der Moderation entfernten Neuigkeiten 30 Tage danach, sonst (Besitzer gelöscht, Anhang entfernt, Profil- oder Gruppenbild ersetzt, Gruppe archiviert, Anonymisierung) sofort | Trigger bzw. `cf_drop_attachments` setzen `file.purge_after`, `files.purge_files` (Worker, jede Minute) |
| Nie angehängte Uploads | 7 Tage | `files.purge_files` |
| Protokoll der App (nur auf dem Gerät: feste Ereigniscodes, keine Namen, Inhalte, Adressen) | Arbeitsspeicher, die letzten 200 Einträge; ein Absturz-Eintrag höchstens 24 Stunden; das ausführliche Protokoll nur nach Einschalten und höchstens 7 Tage; gelöscht beim Abmelden, bei beendeter Sitzung und beim Wechsel von Person oder Verein | `packages/core/src/diag-log.ts` |
| Zuletzt gesuchte Wörter (nur auf dem Gerät, gehen nie an den Server) | die letzten 6; jederzeit löschbar, sonst beim Abmelden | lokale Tabelle `recent_search` |
| Linkvorschau (`message.link_preview`, Bild im Object Storage) | mit der Nachricht: gelöscht, abgelaufen, von der Moderation entfernt, Link entfernt oder Vorschau entfernt, jeweils sofort; das Bild innerhalb einer Minute | Trigger (Migration 0048), `files.purge_files` |
| Server-Logs | keine feste Frist: je Container die letzten 50 MB (5 Dateien zu 10 MB), wie lange das reicht, hängt vom Betrieb ab | Docker (`/etc/docker/daemon.json`; der Installer legt sie nur an, wenn er Docker installiert und es sie noch nicht gibt) |
| Backups | 30 Tage rollierend | [Backups](backups.md) |

**Warum diese Fristen beim Protokoll der Commands.** Jede Änderung aus der App trägt einen Idempotency-Key; der Server
merkt sich Key und Antwort, damit eine Wiederholung (Antwort unterwegs verloren, Gerät war offline) nicht doppelt wirkt.
Die Tabelle enthält keine Eingaben der App, wohl aber Antworten mit Personenbezug (z. B. Anzeigename, Geburtstag, IDs
anderer Personen, Fehlertexte) und als Zeile, wer wann welche Art von Änderung geschickt hat. Die volle Antwort braucht nur,
wer bald danach wiederholt, daher 30 Tage. Den Key braucht es, solange ein Gerät den Command noch senden kann: Die App
verliert ihre Warteschlange mit der Sitzung, und eine Sitzung lebt höchstens 180 Tage. Im Browser bleibt die Warteschlange
über eine neue Anmeldung erhalten; deshalb lehnt der Server Commands ab, deren Key (UUIDv7 mit Zeitstempel) älter als die
Frist ist (`410 command_expired`), statt sie womöglich ein zweites Mal auszuführen. Gelöscht wird eine Zeile erst, wenn
auch ihr Key so alt ist; eine vorgehende Uhr des Geräts öffnet so keine Lücke. Eine nachgehende Uhr (mehr als 180 Tage)
ließe frische Änderungen ablehnen. Im Datenexport steht das Protokoll nicht: Es ist technisch, seine Inhalte stehen
dort schon (Profil, Zusagen, Nachrichten).

Das gehört in die Datenschutzerklärung des Vereins (und in den Hinweis der App beim Einschalten selbstlöschender Nachrichten).

**Live-Standort** (Modul, standardmäßig aus). Mitglieder teilen freiwillig und befristet, wo sie sind; es sehen alle, die den
Chat lesen dürfen. Der Zweck (sich auf Ausfahrten oder Läufen finden) gehört vor dem Einschalten in die Datenschutzerklärung des
Vereins, bei Minderjährigen auch die Frage der Einwilligung. „In der Karten-App öffnen“ gibt den Punkt an den Kartendienst des Geräts.

**Anwesenheit** (Modul, standardmäßig aus). Wer es einschaltet, erhebt zusätzlich, wer bei welchem Termin war. Das
sehen Verantwortliche des Termins, Vereins-Admins (nur bei Terminen, die sie selbst sehen) und die Person selbst (am Termin und im Datenexport), sonst niemand; es gibt
keine Auswertung je Person. Zweck (z. B. Nachweis von Trainingsstunden, Aufsicht) und Frist gehören vor dem Einschalten in die
Datenschutzerklärung des Vereins. Ausschalten blendet alles aus und nimmt nichts mehr an; Einträge bleiben bis zur Frist.
Berichtigung (Art. 16 DSGVO): Verantwortliche und Vereins-Admins können einen falschen Eintrag am Termin jederzeit ändern oder
zurücknehmen, auch nach Absage oder Fristende; nur neue Einträge sind an das Zeitfenster gebunden. Liegt der Termin nicht
mehr auf dem Gerät (älter als 30 Tage), geht das nur über die API. Bei ausgeschaltetem Modul muss es dafür kurz an sein.
Wird das ganze Event gelöscht, gehen die Einträge sofort mit; nur die Zahl bleibt. Löschen dürfen es auch Ersteller:innen und
Gruppen-Admins, die die Anwesenheit selbst nicht lesen (derzeit nur über die API, die App bietet es nicht an).

## Anhänge

Fotos, Videos, Dokumente und GPX-Strecken liegen im **Object Storage des Vereins** ([Anhänge](anhaenge.md)), nicht beim Anbieter der App.
Der Anbieter des Speichers ist Auftragsverarbeiter: AVV abschließen (siehe oben), Standort in der EU, Bucket privat. Die
Dateien sind nicht Ende-zu-Ende-verschlüsselt; wer Zugang zum Bucket und zur `.env` hat, kann sie lesen. Die Backups des Vereinsservers
enthalten nur die Metadaten, nicht die Dateien ([Backups](backups.md#anhänge-im-object-storage)).

Der Server bereinigt Anhänge vor dem Speichern:

- **Bilder** werden von EXIF- und GPS-Angaben befreit (Aufnahmeort, Zeit, Gerät). Das gilt auch in Originalgröße: Der
  Server kodiert das Bild neu, nur Farbprofil und Drehung bleiben. Das Original wird mit dem Bild gelöscht.
- **Videos** im Chat (Modul „Videos“, standardmäßig aus) wandelt der Vereinsserver selbst um, kein fremder Dienst. Aufnahmeort,
  Zeit und Gerät fallen dabei weg; die hochgeladene Datei wird nach dem Umwandeln gelöscht.
- **GPX-Dateien** verlieren Zeitstempel, Herzfrequenz und ähnliche Sensordaten; es bleibt die Strecke.

**Gesichtsprüfung bei Profilbildern:** Wer ein Profilbild wählt, bekommt einen Ausschnitt vorgeschlagen, auf dem das Gesicht gut zu sehen ist.
Dafür schickt die App eine verkleinerte Fassung (höchstens 640 Pixel) an den **Vereinsserver**; ein kleines Modell dort sagt, wo ein Gesicht
ist und wie groß, nicht wessen. Es gibt keine Wiedererkennung, keinen Vergleich und keine biometrischen Merkmale, kein fremder Dienst ist beteiligt.
Das Bild für die Prüfung und ihr Ergebnis speichert und protokolliert der Server nicht. Ein schon vorhandenes Bild prüft die App der Person
selbst einmal; das Ergebnis bleibt auf ihrem Gerät. Tippt sie den Hinweis dazu weg oder übernimmt ein Bild trotz Hinweis, merkt sich der Server
in ihren persönlichen Einstellungen nur, dass der Hinweis zu diesem Bild erledigt ist; andere Mitglieder und die Verwaltung der App sehen das nicht.

Das **eigene Bild einer Gruppe** sehen alle, die die Gruppe sehen, das einer privaten Gruppe nur ihre Mitglieder. Gespeichert ist nur der
zugeschnittene Ausschnitt. Es gehört der Gruppe und bleibt, wenn die Person, die es hochgeladen hat, den Verein verlässt.

**Gemeldete Bilder und Videos** sind ab der ersten Meldung für alle ausgeblendet, bis die Moderation entscheidet; sehen können sie dann nur die
Person, die sie hochgeladen hat, und die Prüfenden. Schaltet der Verein „Bilder und Videos erst nach Freigabe zeigen“ ein (Verwaltung ›
Meldungen), gilt dasselbe für neue Bilder und Videos in Kanälen, Neuigkeiten, Terminen und Profilen. Auf andere Geräte geht bis dahin nur
ein Platzhalter ohne Namen und Datei, bei Videos mit Dauer und Seitenverhältnis. Ein vorsignierter S3-Link, der kurz vorher
ausgestellt wurde, gilt noch bis zu 5 Minuten, zum Abspielen eines Videos bis zu 15.

Der **Wortfilter** vergleicht Nachrichten, Neuigkeiten, Umfragen und Profiltexte auf dem eigenen Server mit einer Wortliste und
lehnt Treffer ab. Es gibt keine Auswertung durch Dritte; abgelehnte Texte erscheinen nicht im Protokoll der Verwaltung.

Karten kommen vom eigenen Server ([Karten](karten.md)); kein Kartendienst eines Dritten erfährt, wer welche Strecke oder
welchen Ort ansieht. Erst „Route planen“ übergibt die Koordinaten des Ziels an die Karten-App des Geräts.

Ohne Object Storage gibt es keine Anhänge, dann entfällt dieser Abschnitt. Die Speicherdauer richtet sich nach dem Beitrag, an dem
ein Anhang hängt; gelöschte Anhänge bleiben bei aktivierter Versionierung am Bucket bis zum Ablauf der Lebenszyklus-Regel erhalten
(in die Datenschutzerklärung aufnehmen).

## Videotreffen

Der Link zu einem Videotreffen ist der Zugang dazu: Wer ihn hat, kann meist teilnehmen, je nach Einstellung des Dienstes auch ohne Konto.

| Wo | Was dort steht |
| --- | --- |
| Termin in der App, eigenes Kalender-Abo, eigener API-Key | Link, Telefonnummer, Meeting-ID und PIN, für alle, die den Termin sehen |
| Mitteilungen auf dem Sperrbildschirm und per Mail | nur der Name des Dienstes |
| Bildschirm im Vereinsheim | nur der Name des Dienstes |
| Kalender für die Website | nichts |
| Google-Kalender des Vereins | „Videotreffen, Link in der App“; den Link nur, wenn ihr das einschaltet |

Die App bettet kein Video ein. Erst „Teilnehmen“ öffnet ihn; ab dann gelten seine Regeln. Wer teilgenommen hat,
erfährt clubforge nicht.

Mit [verbundenem Google-Konto](videotreffen.md) legt der Server Treffen bei Google an. Über den Termin geht dabei nichts an
Google. Von den Verantwortlichen bekommt Google die Mail-Adresse, damit sie Co-Host sind; einen Tag nach dem letzten Termin trägt der
Server sie wieder aus. Wer wann eines angelegt hat, merkt sich der Server zwei Tage lang, für das Tageslimit.

## Google Drive

Mit dem Modul [Google Drive](google-drive.md) legt der Server Pläne und Listen aus Plugins als PDF bei Google ab. Standard ist aus. An
Google geht der fertige Plan, je nach Plugin mit den Namen eingeteilter Mitglieder. Wer den Ordner öffnen kann, bestimmt der Verein im Drive.
Von den Freigaben speichert der Server die Namen von Gruppen und Domains und die Zahl der Personen, keine Adressen. In die
Datenschutzerklärung gehört, welche Pläne im Drive liegen und wer sie dort sieht.

Hat eine Gruppe einen eigenen Ordner, fragt der Server bei Google nach Namen und Inhalt der Dateien, sobald jemand aus der Gruppe sie öffnet.
Google sieht dabei das Konto des Vereins und Suchbegriffe, nicht die Person. Eine Kopie der Dateien speichert der Server nicht.

## Google-Gruppen

Mit [Google-Gruppen](google-gruppen.md) liest der Server stündlich, wer in den zugeordneten Google-Gruppen ist. Standard ist aus.
Namen, Adressen und Kennungen aus der Antwort speichert er nicht, auch nicht von Personen, die kein Mitglied sind. An Google
gehen nur die Domain und die Adressen der Google-Gruppen. Das Protokoll nennt je Lauf nur Zahlen, bei Vereinsrollen wie bei
der Vergabe von Hand auch die Person, und der Datenexport einer Person zeigt bei
ihren Gruppen, dass die Mitgliedschaft aus Google stammt. In der Datenschutzerklärung gehört dazu, dass die Mitgliedschaft in
Google-Gruppen des Vereins über Gruppen und Vereinsrollen in der App entscheidet.

## Kalender für die Website

Ein Vereins-Admin kann kommende Termine [öffentlich zeigen](website-kalender.md). Standard ist aus. Nach außen gehen Titel, Zeit, Ort
(abschaltbar), Gruppe, Abteilung und Absage, nie Personen oder Zahlen. Steht ein Name im Titel oder eine Privatadresse im Ort, wird
auch das öffentlich; dafür braucht es die Einwilligung der Person.

Wer die Website besucht, lädt den Rahmen vom Server des Vereins und übermittelt ihm dabei die IP-Adresse. clubforge setzt dort keine Cookies
und wertet nichts aus; die Adresse zählt nur eine Minute lang im Arbeitsspeicher für die Grenze der Abrufe. Läuft die Website bei einem
anderen Anbieter, nennt ihre Datenschutzerklärung den Abruf vom Vereinsserver.

## Statistik in Plugins

Nur mit den Rechten `stats:…`, die ein Vereins-Admin dem Plugin erteilt, und nur für Personen mit einer der Rollen, die das Plugin dafür nennt.

- **Zusammengefasst** (`stats:read`): Zahlen je Terminserie und abgeschlossenem Monat. Werte aus weniger als fünf Personen fehlen, auch in Quartalen, Jahren
  und Summen. Keine Namen.
- **Einzelne Antworten ohne Namen** (`stats:pseudonymous`): Termin, Uhrzeit und eine Kennung statt des Namens. Das sind weiter personenbezogene Daten, denn wer
  den Verein kennt, erkennt manche Person. Erteilt das Recht nur, wenn die Zahlen nicht reichen.

Termine privater Gruppen kommen in beiden nicht vor. Gespeichert wird dafür nichts zusätzlich.

## Umfragen auswerten

Wer eine Umfrage angelegt hat, sieht online, wer noch fehlt, und kann das Ergebnis mit Namen als CSV speichern (Eintrag im
Protokoll der Verwaltung). Gespeichert wird dafür nichts Neues; die Datei liegt danach bei der Person. Bei anonymen Umfragen und geheimen
Wahlen nennen Anzeige und Datei keine Namen, nur Summen.

## Geheime Wahl

Bei einer anonymen Umfrage sehen andere nur Zahlen, in der Datenbank steht die Stimme aber mit der Person. Bei einer **geheimen
Wahl** (Umfrage › Einstellungen) gibt es diese Zeile nicht: Der Server merkt sich getrennt, wer abgestimmt hat und wie viele
Stimmen jede Option hat. Eine Stimme lässt sich deshalb nicht ändern, zurückziehen oder nachträglich zuordnen.

- Zahlen gibt es erst nach dem Ende und nur ab drei Stimmen. Bis dahin sieht niemand etwas, auch nicht die Beteiligung.
- Beendet ist beendet: Wieder öffnen und neue Optionen gibt es nicht.
- Abstimmen braucht eine Verbindung und die App ab 0.8.7. Ältere Apps zeigen die Umfrage und bitten um das Update.

**Was sie nicht leistet:** Wer den Server betreibt und während der Wahl die Datenbank, ihre Sicherungen oder den Datenverkehr
beobachtet, kann Stimmen zuordnen, etwa wenn sich eine Summe genau dann ändert, wenn eine Person abstimmt. Bei einem
einstimmigen Ergebnis weiß jede Person, wie die anderen gestimmt haben. Und wer dabei zusieht, sieht den Bildschirm. Ob
eure Satzung für Wahlen und Beschlüsse eine elektronische Abstimmung zulässt, müsst ihr selbst prüfen.

## Linkvorschau im Chat

Mit dem Modul **Linkvorschau** (Verwaltung › Module, standardmäßig an) zeigt der Chat zum ersten Link einer Nachricht Titel,
Beschreibung und Bild der Seite. Dafür ruft der **Vereinsserver** die verlinkte Seite einmal ab.

| Was | Stand |
|---|---|
| Welche Nachrichten | neue und bearbeitete in allen Unterhaltungen, **auch Direktnachrichten**; ältere nicht |
| Was die fremde Seite erfährt | die abgerufene Adresse, die IP-Adresse des Servers und die Kennung `clubforge-link-preview`. **Nicht:** wer den Link geteilt oder angesehen hat, den Text der Nachricht, Cookies |
| Geräte der Mitglieder | laden Text und Bild nur vom Vereinsserver; erst ein Tipp auf den Link öffnet die fremde Seite |
| Was gespeichert wird | Link, Titel, Beschreibung, Name der Seite an der Nachricht; das Bild neu kodiert (höchstens 512 Pixel) im Object Storage, ohne Object Storage kein Bild |
| Wer das sieht | wer die Nachricht lesen darf |
| Nicht abgerufen | Adressen, die nach Einmal- oder Zugangslink aussehen (z. B. `?token=…`, `/invite/…`, `/unsubscribe/…`), der eigene Server, Ziele im internen Netz, alles außer `https`. Die Erkennung arbeitet mit Namen und kann einen ungewöhnlichen Einmal-Link übersehen: Der Abruf könnte ihn verbrauchen |
| Entfernen | die Person, die geschrieben hat, über „Vorschau entfernen“; sie kommt beim Bearbeiten nicht wieder |
| Abschalten | Modul aus: keine neuen Abrufe, vorhandene Vorschauen bleiben bis zum Löschen der Nachricht |

Solange das Modul an ist, steht der Abruf von selbst in der mitgelieferten Datenschutzseite (`/privacy`). Vereine mit
**eigener Datenschutzerklärung** ergänzen sie, zum Beispiel: „Teilst du im Chat einen Link, auch in einer Direktnachricht,
ruft unser Server die Seite ab, um Titel und Bild anzuzeigen. Der Anbieter der Seite erfährt dabei nicht, wer den Link
geteilt hat.“ Titel und Bilder stammen von fremden Seiten; Urheberrecht und Verantwortung für geteilte Links bleiben
wie beim Link selbst.

## Semantische Suche

Mit der optionalen semantischen Suche ([Suche](suche.md)) rechnet ein Dienst **auf dem eigenen Server** aus Terminen,
Nachrichten, Neuigkeiten und Mitfahrten Vektoren (Zahlenreihen, die die Bedeutung eines Textes abbilden). Kein Text und keine
Suchanfrage verlässt den Server; das Modell liegt im Volume `embeddings-model` und wird nur beim Einrichten heruntergeladen.

| Was | Stand |
|---|---|
| Welche Inhalte | Titel, Ort und Beschreibung von Terminen; Nachrichten; Neuigkeiten (auch Entwürfe, gefunden nur von der verfassenden Person); Treffpunkt und Hinweis aktiver Mitfahrten. **Nicht:** selbstlöschende Nachrichten, Systemnachrichten, Nachrichten unter Prüfung („Wird geprüft“) oder von der Moderation entfernt, Dateien, Profile |
| Wer findet was | nur, was die Person auch sonst sieht: Der Server verbindet die Treffer mit denselben Rechten (RLS) wie die übrige Suche |
| Wann ein Vektor verschwindet | mit dem Inhalt (gelöscht, abgelaufen, abgesagt, von der Moderation entfernt), spätestens beim nächsten Schritt des Workers; hart gelöschte Zeilen nehmen ihn sofort mit |
| Auf den Geräten | nichts; die Vektoren gehen nicht in den Sync |
| Suchanfragen | werden nicht gespeichert und nicht protokolliert (auch nicht vom Dienst) |
| Abschalten | für den Verein in der Verwaltung (Suche); ganz mit `deploy/embeddings.sh --remove` |

Die Vektoren liegen in der Datenbank und damit in den Backups. Aus einem Vektor lässt sich der Text nicht wörtlich
zurückgewinnen, wohl aber ungefähr sein Thema; sie sind deshalb so zu behandeln wie die Inhalte selbst.

## QR-Code scannen auf Android

Die Android-App liest QR-Codes mit ML Kit von Google (über `expo-camera`). Bild und Inhalt bleiben laut Google auf dem Gerät. An Google
gehen technische Daten: Gerätemodell, Android- und App-Version, eine Kennung je Installation, Dauer und Bildgröße des Scans, Fehlercodes.
Einen Schalter dagegen beschreibt Google nicht ([Angaben von Google](https://developers.google.com/ml-kit/android-data-disclosure)). Die
Datenschutzseite des Servers nennt das. Wer nicht scannt, tippt die Adresse des Vereins ein.

## 6. Dokumentation, die ihr braucht

- **Verzeichnis von Verarbeitungstätigkeiten** (Art. 30): Zweck, Datenarten (Name, E-Mail, Termine, Nachrichten, Profilangaben),
  Empfänger (Hoster, Mailanbieter), Fristen, technisch-organisatorische Maßnahmen (dieses Dokument liefert Bausteine).
- **Datenschutzerklärung** für Mitglieder und Hinweis zu Push-Diensten der Plattformen (Apple/Google), sobald mobile Push-Nachrichten
  genutzt werden. Empfänger sind dann das Push-Gateway des Projekts, Apple und Google; der Inhalt ist für alle drei verschlüsselt.
  Sie sehen Metadaten: Gerätetoken, Zeitpunkt und Größe, das Gateway auch IP-Adresse und Vereinsserver
  ([vollständige Liste](push-gateway.md#was-es-sieht)). Freiwillig und in der App abschaltbar. ([Mitteilungen in der App](app-push.md)).
  Beim Abmelden und wenn ihre Sitzung beendet wurde, löscht die App ihre Schlüssel und das Gerät beim Gateway.
- **Auftragsverarbeitungsverträge** (siehe oben) und die Liste der Zugriffsberechtigten.
- **Restore-Protokoll** ([Backups](backups.md#restore-test-vierteljährlich)) als Nachweis, dass die Wiederherstellung funktioniert.
- **Meldeweg bei Datenpannen** (72 Stunden, Art. 33): wer informiert wen.

## 7. Datenschutzseite, Auskunft und Löschung

**Datenschutzseite.** Der Server liefert unter `/privacy` einen neutralen Standardtext (Verantwortlicher, Zwecke,
Rechtsgrundlagen, Empfänger, Fristen, Rechte). Die App verlinkt ihn unter „Ich“ und auf der Anmeldeseite.

Die Angaben pflegen Vereins-Admins im Web unter **Verwaltung › Datenschutz und Impressum** (Schlüssel `legal` der
Vereinskonfiguration, jede Änderung im Protokoll); sie gelten sofort, ohne Neustart. Fehlt auf der öffentlichen Seite
noch eine Pflichtangabe, steht das dort oben und in der Übersicht der Verwaltung:

- **Anschrift des Vereins**, **Kontakt für Datenschutzfragen** (eine E-Mail-Adresse wird verlinkt) und **Hosting-Anbieter
  und Serverstandort** füllen die Platzhalter in eckigen Klammern im Standardtext; der Kontakt steht auch auf
  `/delete-account`.
- **Eigene Seiten** (nur `https://`): eigene Datenschutzerklärung, Impressum und Seite zum Löschen des Kontos. Mit
  Adresse leiten `/privacy` bzw. `/delete-account` dorthin weiter, und das Instanz-Manifest (`legal`) nennt sie.
- **Ergänzung zum Standardtext**, je Sprache (Deutsch, Englisch) in Markdown-light (`*fett*`, `_kursiv_`,
  `[Text](Adresse)`, Listen mit `- `, Zitate mit `> `, Überschriften mit `## `; kein HTML, Links nur http(s) und mailto).
  Sie steht unter „Ergänzungen des Vereins“ vor den Rechten, z. B. für Fotos bei Terminen oder die Mitgliederverwaltung.
  Fehlt die englische, zeigt die englische Seite die deutsche. Der Standardtext bleibt dabei stehen, damit Fristen und Rechte zur jeweiligen Version der Software passen;
  wer einen ganz eigenen Text will, verlinkt ihn als eigene Datenschutzerklärung.

Was dort leer ist, kommt aus den Startwerten in `deploy/.env` (wie bei der Marke; „Auf Startwerte zurücksetzen“ führt
dorthin zurück):

```
CF_PRIVACY_CONTACT=datenschutz@mein-verein.example     # Kontakt für Datenschutzfragen
CF_CLUB_ADDRESS="Mein Verein e. V., Musterstraße 1, 12345 Musterstadt"
# Eigene Seiten des Vereins; /privacy bzw. /delete-account leiten dorthin weiter:
CF_LEGAL_PRIVACY_URL=https://mein-verein.example/privacy
CF_LEGAL_IMPRINT_URL=https://mein-verein.example/impressum
CF_LEGAL_ACCOUNT_DELETION_URL=
```

Änderungen an den Startwerten wirken nach `docker compose up -d api`. Ohne beides bleiben die Platzhalter sichtbar.
Den Vereinsnamen nimmt die Seite aus der Marke (Verwaltung › Verein und Marke), sonst aus `CF_CLUB_NAME`.

**Auskunft.** Jedes Mitglied lädt seine Daten selbst herunter: Ich › Meine Daten herunterladen (ZIP mit JSON:
Profil, Zusagen, Anwesenheit, Verantwortung und Einladungen, eigene Nachrichten, Reaktionen, Stimmen, Mitfahrten,
Videotreffen, Neuigkeiten, Einstellungen, eigener Lesestand, Geräte, eigene Meldungen, Verwarnungen und Sperren,
Erweiterungsdaten von Integrationen zur eigenen Person, Liste der hochgeladenen Dateien ohne deren Inhalt; die Dateien selbst
öffnet man in der App). Was nicht darin steht und warum, führt `server/tests/test_privacy_tables.py` je Spalte auf, etwa die Glocke
(zitiert andere) und Meldungen gegen die Person (schützen, wer gemeldet hat). Höchstens drei Exporte in 24 Stunden, jeder 48 Stunden abrufbar. Der
Download-Link gilt nur 10 Minuten; die App holt beim Tippen einen neuen. Stammdaten aus easyVerein gibt die
Mitgliederverwaltung heraus.

**Abmelde-Links in Mails** (`List-Unsubscribe`) gelten 13 Monate ab Versand und nur für aktive Mitglieder; danach
verweist die Seite auf die Einstellungen in der App.

**Konto und Daten löschen** (Pflicht für die App-Stores). Konten entstehen mit der Mitgliedschaft; die App erklärt das
unter Ich › Konto und Daten löschen und schickt auf Wunsch eine Löschanfrage an die Vereins-Admins (Glocke und Mail,
Eintrag im Protokoll), optional mit dem Wunsch, auch die Inhalte der eigenen Nachrichten zu löschen. Für Google Play gibt es die
öffentliche Seite `https://<app-adresse>/delete-account` (ohne Anmeldung); sie gehört in die Store-Angaben.

**Nur das App-Konto löschen.** Auf derselben Seite löscht ein Mitglied sein App-Konto selbst, ohne auszutreten und ohne
die Admins. Es wirkt sofort; 30 Tage lang führt eine Anmeldung nur zu der Frage „Konto wiederherstellen?“. Die Daten der
Person auf ihren Geräten löscht die App, sobald sie davon erfährt, auch noch nicht gesendete Änderungen; das
Wiederherstellen holt diese nicht zurück, und die Rückfrage sagt es. Auf dem Gerät, auf dem sie löscht, fragt die App
vorher nach. Die letzte
Vereins-Admin-Person muss das Amt vorher übergeben. Danach wird anonymisiert, und ein Sperreintrag ohne Klartext hält den
Abgleich davon ab, die Person neu anzulegen. Möchte sie zurück, gibt ein Vereins-Admin unter Verwaltung › Löschanfragen
ihre externe ID oder Adresse ein; der nächste Abgleich legt sie neu an, eine App- oder Schreibsperre gilt weiter.
Details: [Mitgliederquelle](mitgliederquelle.md#selbst-gelöschte-app-konten). Zu Beginn geht eine Mail an alle hinterlegten
Adressen, mit Zeitpunkt, letztem Tag und Weg zurück, falls jemand anders am Gerät war. Auch wer gesperrt ist, kann sich
dafür anmelden: Diese Sitzung zeigt nur den Hinweis und „App-Konto löschen“, und die Sperre bleibt.

**Was nach der Anonymisierung bleibt** (steht so in der App und auf `/delete-account`; `test_app_account.py` durchsucht
die Datenbank danach): Neuigkeiten und Termine samt Text und Bildern ohne Namen, auch bei „Inhalte löschen“; Nachrichten
ohne Namen, wenn die Person sie behalten wollte; Zusagen vergangener Termine an der namenlosen Person (24 Monate, danach
nur Zahlen); Texte anderer, auch wenn der Name darin steht; Meldungen mit Beleg bis zu ihrer Frist; Protokoll der Verwaltung (2 Jahre) mit
der Kennung der Person, Gründen und Notizen der Admins und bei von Hand zugeordneten Anmeldewegen deren Kennung; die externe ID in den Ereignissen der Outbox
(13 Monate). In Glocke und Zustellaufträgen anderer (90 Tage) ersetzt die Anonymisierung nur den letzten
Anzeigenamen und „Vorname Nachname“; frühere Namen bleiben dort bis zum Ablauf stehen. Ein einteiliger Anzeigename wird nur
ersetzt, wo die App ihn selbst eingesetzt hat („Mia hat dich erwähnt“), nicht in Titeln und Texten anderer. Tragen zwei
Mitglieder denselben Namen, kann auch der Name der anderen Person ersetzt werden.

Ablauf für die Admins (Verwaltung › Löschanfragen):

1. Die Person in der Mitgliederverwaltung austragen (easyVerein: Austrittsdatum; CSV: Zeile entfernen oder `ausgetreten`;
   ohne Quelle: Status `inactive`). Der nächste Abgleich sperrt den Zugang sofort.
2. Die Anfrage als erledigt markieren.
3. 30 Tage später anonymisiert der Server von selbst (mit dem Art.-17-Wunsch auch die Nachrichten-Inhalte) und löscht
   das Zitadel-Konto. Scheitert Zitadel, erscheint ein Konflikt auf der Seite Mitgliederquelle und der nächste Lauf
   versucht es erneut.

Backups enthalten bis zu 30 Tage alte Stände; sie laufen von selbst aus.
