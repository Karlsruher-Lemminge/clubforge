# Push, Diagnose und Store-Reife – Entwurf

Stand 2026-12-22, Basis `main` 854e313 (0.7.0). Status: **freigegeben am 2026-12-22**.
Schwesterdokument: [Plugin-System](2026-12-22-plugin-system-design.md).

Kennzeichnung: **[N]** = vom Auftraggeber entschieden, **[E]** = Festlegung dieses Entwurfs, änderbar bei der Freigabe.

## 1. Ziel

1. Mitglieder bekommen Mitteilungen auf iPhone und Android, ohne dass Apple, Google oder das Gateway Inhalte sehen.
2. Der Verein sieht, welche App-Versionen im Einsatz sind, und bekommt brauchbare Fehlerberichte. **[N]**
3. Die Mehrvereins-App ist im Code bereit für die Einreichung bei Apple.

**Nicht-Ziele:** Nutzungsstatistik, automatische Absturzberichte an uns, Sentry oder GlitchTip, UnifiedPush, eigene Store-Apps je Verein.

4. Verantwortliche können auf Wunsch des Vereins abhaken, wer wirklich da war. **[N]**

Die Teile sind voneinander unabhängig und werden parallel gebaut.

## 2. Push

### 2.1 Ansätze

| Ansatz | Bewertung |
|---|---|
| **Gateway mit APNs und FCM, Entschlüsselung im Gerät** | gewählt: passt zu SPEC-v2 § 3.6 und SPEC-plattform § 7.1, Instanzen senden unverändert Web Push |
| Android direkt über Web Push an FCM | kein Firebase-Projekt nötig, aber Anmeldung nicht offiziell dokumentiert, Google sähe jeden Verein einzeln |
| Expo Push Service oder Firebase für beide | Inhalte bzw. iOS-Geräte liefen über Dritte |

### 2.2 Gateway (`server/clubforge/pushgw`)

- `DeviceIn` nimmt `ios` und `android` an, dazu `transport` (`apns`, `fcm`), `target`, `target_kind` (`token`, `fid`), `environment`, `app_id`.
- `PUT /v1/devices/me/target` bei jedem App-Start: aktualisiert Token und `last_seen`.
- **Aufräumen:** Heute verschwinden Geräte nach 90 Tagen ohne WebSocket (`store.py:177-184`). Für Handys zählt die Token-Meldung,
  Frist 270 Tage; ungültige Ziele löscht der Rückkanal von Apple und Google.
- APNs über HTTP/2 mit ES256-Token (Abhängigkeit `h2`), FCM über HTTP v1 mit Dienstkonto. Schlüssel als nur lesbare Dateien, nur im Gateway.
- Direkt weiterreichen statt ablegen, Zeitlimit 5 Sekunden. Fehler übersetzen: erloschenes Ziel → `410`, eigener Konfigurationsfehler → `503`
  (Gerät nie löschen), Drosselung → `429`.
- Grenzen: rund 2,8 kB je Nachricht (`413`), zusätzlich eine Grenze je Gerät. Neue Geräte zählen erst nach einer bestätigten Test-Mitteilung voll.
- Der VAPID-Kontakt (oft die Admin-Adresse) wird nicht protokolliert.
- `GET /v1/info` nennt die betriebsbereiten Transporte. Die Instanz fragt stündlich ab und meldet sie im Manifest als
  `push_gateway_transports` (`apns`, `fcm` getrennt). Kein Verein muss etwas umstellen, wenn ein Konto dazukommt.

### 2.3 App

- `expo-notifications` für Erlaubnis, Token, Kanäle, Antippen. Kein Firebase-SDK auf iOS.
- Neues Modul `apps/mobile/modules/push-crypto`: Entschlüsselung nach RFC 8291 in Swift (Notification Service Extension) und Kotlin (eigener
  Service), gemeinsame Testvektoren mit der Desktop-App. Schlüssel je Verein in Keychain-Gruppe bzw. Keystore, nie das Refresh-Token.
- Eigenes Config-Plugin legt Extension, Zugriffsgruppe, Service und den Android-Signaturblock an.
- Android zeigt **immer** eine Mitteilung, im Fehlerfall den Platzhalter; sonst stuft FCM die App herab.
- `push.native.ts` nach dem Vorbild von `push.desktop.ts`: mehrere Vereine, Vereinswechsel beim Antippen, Abmelden.
- Badge: ungelesene Nachrichten in nicht stummen Unterhaltungen plus ungelesene Glocken-Einträge, die nicht zu einer solchen Nachricht
  gehören. Eine Definition, umgesetzt auf dem Server und in core, mit gemeinsamen Testfällen. Je Verein in der Nachricht, Summe auf dem Gerät.
- `CF_NATIVE_PUSH=0` baut ohne Push-Berechtigung, damit Gerätebuilds mit kostenlosem Apple-Team weiter gehen. **[E]**

### 2.4 Prüfung und Abhängigkeiten

Ohne Konten prüfbar: Gateway gegen nachgebaute Apple- und Google-Server, Entschlüsselung, Prebuild, Simulator, Anzeige auf Android.
**Erst mit Konten:** Zustellung auf dem iPhone, Neustart, Doze, Token-Wechsel. Bis dahin gilt Push als gebaut, nicht als abgenommen, und
bleibt in der App ausgeblendet, solange `push_gateway_transports` den Transport der Plattform nicht nennt.

## 3. Diagnose

### 3.1 Versionen im Einsatz

- `session` führt App-Version, Plattform und Hauptversion des Betriebssystems. Aktualisiert bei Anmeldung und jedem Refresh; das Web schickt
  die Version beim Holen des Tokens. Ein Wert je Sitzung, kein Verlauf, kein Gerätemodell.
- **Verwaltung › System** zeigt Zahlen je Version und Plattform und den Anteil oberhalb von `min_app_version`, ohne Namen.
- Der Herausgeber sieht Versionen über alle Vereine nur in App Store Connect und Play Console. **[N]**

### 3.2 Protokoll in der App

- Kleiner Logger in core mit **festen Ereigniscodes und erlaubten Feldern** statt freier Texte. Nie Inhalte, Namen, Adressen, Tokens, Suchbegriffe
  oder Payloads. Muster für E-Mail, Telefon und Tokens als zweite Sicherung.
- Standard: letzte 200 Einträge nur im Arbeitsspeicher. Von einem Absturz im JavaScript bleibt genau ein Eintrag (Typ, Code, gekürzter Stacktrace),
  höchstens 24 Stunden.
- **Ausführliches Protokoll** schaltet die Person unter „Über die App“ selbst ein: mehr Ereignisse, auf dem Gerät gespeichert, endet nach 7 Tagen
  von allein. Es verlässt das Gerät nur mit einem Bericht.
- Die Desktop-App nutzt denselben Logger; ihr heutiges ungeschwärztes Protokoll (`desktop/bridge.ts:88-114`) entfällt.
- Neue Fehlerseite (ErrorBoundary) mit „Neu laden“ und „Fehler melden“.

### 3.3 „Fehler melden“

1. Einstieg: „Über die App“, Fehlerseite, „Verein verbinden“ (dort nur Teilen, weil es noch keinen Verein gibt).
2. Inhalt: Freitext, Versionen, Sprache, Module, Sync-Zustand, Zahl und Alter wartender Commands, letzte Fehlercodes, Protokoll.
3. Die Person sieht **alles** im Klartext, kann das Protokoll abwählen und sieht Absender und Empfänger. Gesendet wird nur, was gezeigt wurde.
4. `POST /api/v1/problem-reports`, bewusst REST statt Command, weil eine festhängende Warteschlange ein typischer Grund ist. Höchstens 5 am Tag.
5. Ohne Netz: teilen oder kopieren. Nach dem Senden erscheint eine Kennung.
6. Vereins-Admins bekommen eine Glocke und sehen Berichte unter **Verwaltung › Fehlerberichte** (Status offen, erledigt). „Für GitHub kopieren“ erzeugt
   eine Fassung ohne Person, Freitext und Vereinsadresse.
7. Aufbewahrung 90 Tage, Teil von Export und Anonymisierung.

Der Client-Teil mit Sentry und GlitchTip entfällt in der Spezifikation: SPEC-v2 § 9.3 und die Verweise in `SPEC-v2-architektur.md:55, 530, 597, 642`
sowie `SPEC.md:1119, 1155, 1222`.

## 4. Store-Reife

### 4.1 Paket

- `app.config.ts`: `privacyManifests`, Standort-Text (die Kartenbibliothek enthält die Funktion, die App nutzt sie nicht), `usesNonExemptEncryption: false`
  (liegt uncommittet im Worktree `testflight` und wird übernommen, samt `testflight.sh`), Berechtigungstexte deutsch und englisch.
- Frisches Archiv bauen und den Privacy Report prüfen; Befunde stammen bisher von einem Paket aus 0.6.0.

### 4.2 Texte und Einstieg

- Geräte-Seite und Einführung ohne „Dieser Browser“ und ohne Hinweis auf fehlendes Push. Link zum Quelltext nur, wenn `SOURCE_URL` gesetzt ist.
- Links zu Datenschutz, Support und Nutzungsbedingungen auf dem ersten Bildschirm und unter „Über die App“, Adressen aus Build-Variablen.
  Der Store-Build bricht ab, wenn sie fehlen.
- „Demo ansehen“, sobald `EXPO_PUBLIC_DEMO_HOST` gesetzt ist.

### 4.3 Nutzerinhalte

- Zustimmung zu den Nutzungsbedingungen vor der ersten Anmeldung in der Store-App.
- **Neue** Instanzen starten mit Standard-Verhaltensregeln; Vereine dürfen sie ändern, aber nicht leeren. **Bestehende** Instanzen ohne Regeln
  bekommen sie als Vorschlag in der Verwaltung, in Kraft setzt sie der Vereins-Admin. So sperrt kein Update das Schreiben. Der Text ist ein
  neutraler Entwurf aus diesem Vorhaben, deutsch mit englischer Fassung darunter im selben Feld; der Auftraggeber liest ihn gegen.
- Wortfilter auf dem Server für Nachrichten, Neuigkeiten, Umfragen und Profiltexte: Treffer werden abgelehnt, mit verständlichem Hinweis. Liste je
  Verein erweiterbar und einzelne Wörter abschaltbar.
- **Bilder [E]:** kein Prüfmodell. Ein gemeldetes Bild ist ab der ersten Meldung bis zur Entscheidung ausgeblendet. Anhänge brauchen dafür einen
  eigenen Prüfzustand in Tabelle, RLS, Streams und `authz.py`; heute gibt es ihn nur für Nachrichten ab drei Meldungen.
- **Bilder erst nach Freigabe [E]:** wahlweise je Verein, nur für Gruppenkanäle, Neuigkeiten, Termine und Profilbilder. Der Text erscheint sofort,
  das Bild zeigt „wird geprüft“. Freigeben dürfen dieselben Personen wie bei Meldungen. Direktnachrichten und Fahrt-Chats sind ausgenommen, weil
  Prüfende private Inhalte nur nach einer Meldung sehen dürfen. Ob Apple das genügt, zeigt erst die Prüfung.
- **Blockieren [E]:** Blockaden bleiben privat. Der Dialog bietet „Auch der Moderation melden“ an, vorausgewählt und abwählbar; das erzeugt eine
  normale Meldung. Bestehende Blockaden ändern sich nicht. Blockieren wirkt künftig auch bei Neuigkeiten und geht direkt im Profil.
- Meldungen gehen nach 24 statt 48 Stunden an die Vereins-Admins.

### 4.4 App-Konto löschen

Getrennt vom Vereinsaustritt, mit eigenem Zustand (`member.app_deletion_at`), **nicht** über `status = inactive`: Den setzt der Abgleich zurück, und
die Anmeldung wäre gesperrt.

1. **Sofort:** alle Sitzungen erlöschen, die Person ist nicht mehr `listed`, künftige Zusagen und Fahrten werden über dieselben Funktionen wie beim
   Austritt abgesagt. Sie kommen bei einer Rückkehr nicht wieder.
2. **30 Tage Bedenkzeit:** Wer sich anmeldet, sieht nur „Konto wiederherstellen?“. Erst die Bestätigung stellt es her.
3. **Danach:** Anonymisierung wie beim Austritt, das Löschen eigener Nachrichten ist vorausgewählt. Eine Mail bestätigt den Abschluss.

- **Sperreintrag:** Damit der Abgleich die Person nicht neu anlegt, bleibt ein HMAC ihrer externen ID (ohne externe ID: ihrer Adressen), Schlüssel
  aus `CF_SECRET_KEY`. Er verfällt, sobald die Person in der Quelle fehlt, oder wenn ein Vereins-Admin sie auf ihren Wunsch zurückholt. Er steht
  im Verzeichnis der Fristen (`docs/betrieb/datenschutz.md`).
- Eine bestehende App- oder Schreibsperre geht auf den Sperreintrag über und gilt nach einer Rückkehr weiter.
- Der letzte Vereins-Admin muss das Amt vorher übergeben.

### 4.5 Anmeldung

Ist ein sozialer Anbieter (Google, Microsoft) aktiv, lässt sich der Mail-Weg nicht abschalten. „Mit Apple anmelden“ erst, wenn Apple es verlangt.

## 5. Anwesenheit (F-RSVP-06)

Modul `attendance`, **standardmäßig aus**, je Verein zuschaltbar. **[N]** Alles Weitere ist **[E]**:

- Eigene Tabelle `attendance` (Einzeltermin, Person, da oder nicht da, gesetzt von, Zeitpunkt), nicht das in SPEC.md genannte Feld an der Zusage:
  Zusagen liegen auf den Geräten aller, die den Termin sehen, und es kommen auch Personen ohne Zusage.
- **Abhaken** dürfen Verantwortliche des Termins und Vereins-Admins, ab 60 Minuten vor Beginn bis 14 Tage danach. Command `attendance.set`, auch offline.
  Vorbelegt ist die Liste der Zusagen, noch nichts gilt als bestätigt. Weitere Mitglieder lassen sich ergänzen, sofern sie den Termin sehen dürfen.
  Gäste werden nicht je Name abgehakt, sondern gezählt.
- **Sehen** dürfen einen Eintrag die Person selbst, Verantwortliche des Termins und Vereins-Admins. Andere sehen nichts, auch keine Zahl. Keine
  Rangliste, keine Benachrichtigung.
- **Vorschlag, Entscheidung offen:** Vereins-Admins bekommen Einträge und Zahl nur zu Terminen, die sie selbst sehen, also nicht zu
  privaten Terminen, zu solchen fremder Gruppen oder zu gelöschten. Grund: SPEC.md:133 („keine stillen Mitleser“) und SPEC.md:702 (§ 4.1 Nr. 2, durch
  F-RSVP-06 AK5 jetzt Zeile 703: kein Lesezugriff auf private Termine ohne Beteiligung). Umgesetzt als eigener, letzter Commit, der sich einzeln zurücknehmen lässt.
- Wird das Modul ausgeschaltet, verschwindet die Anzeige und niemand kann mehr abhaken; vorhandene Einträge folgen der Frist.
- **Aufbewahrung:** wie Zusagen 24 Monate, danach bleibt nur die Zahl je Termin. Teil von Export und Anonymisierung, Eintrag in `datenschutz.md`.
- Rechte an drei Stellen (`authz.py`, RLS, Streams) samt Contract-Test. `SPEC.md:417-418, 861, 1171` wird angepasst.

## 6. Was nur Menschen erledigen können

| Aufgabe | Blockiert |
|---|---|
| Apple Developer Program als Verein, Schlüssel für APNs | Abnahme Push auf iOS, Einreichung |
| Firebase-Projekt ohne Analytics, Dienstkonto | Abnahme Push auf Android |
| `push.clubforge.org` mit TLS | Betrieb des Gateways |
| Herausgeber, Datenschutzerklärung, Impressum, Support-Adresse, Nutzungsbedingungen | Einreichung |
| Demo-Instanz mit festen Zugangsdaten | Einreichung |
| Zusatzerlaubnis zur AGPL für App Stores | vor dem ersten fremden Beitrag |

## 7. Aufteilung

| Strang | Inhalt | Migration |
|---|---|---|
| P1 | Gateway | eigene SQLite-Migration |
| P2 | `push-crypto`, Config-Plugin, App-Anbindung | – |
| D | Versionen, Logger, Fehler melden | `0048` |
| S1 | Paket, Texte, Einstieg, Anmeldung, Umstellung auf `__Host-cf_session` (Vorarbeit für Plugins) | – |
| S2 | Filter, Regeln, Blockieren, Bilder | `0049` |
| S3 | App-Konto löschen | `0050` |
| A | Anwesenheit | `0051` |

P2 und S1 ändern beide `app.config.ts`; S1 ist zuerst dran. Ziel ist Version 0.8.0.

**Zusammenarbeit (gilt auch für das Plugin-System):** je Strang ein Worktree und Branch. `sync-config.yaml`, i18n-Kataloge, `commands.py`, `CHANGELOG.md`
und die Migrationskette führt ein Agent zusammen. pytest und E2E laufen je Stack nie gleichzeitig; höchstens zwei Test-Stacks
laufen zur selben Zeit.
Lokale Commits auf Feature-Branches, kein Push und kein Release ohne Auftrag.

## 8. Dem Bau überlassen

Ereigniscodes des Loggers, Grundliste des Wortfilters, Gestaltung im vorhandenen Stil, Aufteilung in Dateien.
