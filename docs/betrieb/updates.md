# Updates und Versionen

Es gibt zwei Arten von Updates: das **Betriebssystem** (automatisch) und **clubforge** (von Hand, mit einem Befehl).

## Betriebssystem

Sicherheitsupdates der Distribution installiert `unattended-upgrades` selbst (vom Installer eingeschaltet). Kernel-Updates
wirken erst nach einem Neustart: Existiert die Datei `/var/run/reboot-required`, in einem ruhigen Moment `sudo reboot`. Der Stack
startet danach von allein (alle Dienste haben `restart: unless-stopped`; Docker startet mit dem System).

Docker selbst kommt aus dem Docker-Repository und wird mit `apt-get upgrade` aktualisiert (nicht automatisch).

## clubforge

Versionen sind Image-Tags (`0.1.0`, `0.2.0`, ...). Ein Update **zieht das neue Image** aus der Registry; auf dem Server wird nichts
gebaut. Verträgliche Updates (kleine Version) sind rückwärtskompatibel zur vorherigen Datenbankversion.

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./update.sh                    # auf die neueste Version
sudo -u clubforge ./update.sh --version 0.9.1    # auf eine bestimmte Version
```

Was `update.sh` tut:

1. Ermittelt die Zielversion (ohne `--version` die des Tags `latest`; Vorabversionen zählen dort nicht) und zieht das Image.
   Ist sie schon installiert, endet das Skript. Eine ältere Version als die installierte lehnt es ab (dafür gibt es `--rollback`).
2. **Backup** (`backup.sh`), damit es einen Rückweg gibt. (`--no-backup` überspringt das, nicht empfohlen.)
3. Merkt sich Version, Datenbankversion und Backup in `deploy/.update-state`.
4. Übernimmt die **Betriebsdateien aus dem neuen Image** (Compose-Dateien, Caddy, Zitadel, PowerSync, Skripte), trägt die neue
   Version in `.env` ein, **migriert die Datenbank**, erneuert die Web-App und startet die Dienste neu (auch PowerSync und Caddy,
   die ihre Konfiguration nur beim Start lesen).
5. Führt `check.sh` aus. Ist alles in Ordnung, ist das Update fertig; sonst weist es auf den Rückweg hin.

**Lokale Dateien bleiben**: `.env`, `caddy/extra/*.caddy` und alles, was ihr in `branding/` selbst abgelegt oder geändert habt
(Logos, Schrift). Dateien, die das Image mitbringt und die in der neuen Version fehlen, werden entfernt; Änderungen an den
mitgelieferten Betriebsdateien (`compose.yaml` u. a.) gehen dabei verloren. Eigene Anpassungen gehören in `.env` oder
`caddy/extra/`.

Dauer: Minuten (Download des Images). Während der Migration und des Neustarts sind App und API kurz (Sekunden bis eine Minute)
nicht erreichbar; Geräte holen das nach, weil sie offline arbeiten können.

## Wartung ankündigen

`update.sh --announce 10m` kündigt das Update vorher in der App an: Es legt ein Wartungsfenster ab „jetzt + 10 Minuten“ an
(30 Minuten lang, einstellbar mit `--announce-window 1h`), wartet so lange, damit die Geräte es bekommen, und beendet es nach
einem erfolgreichen Update. Schlägt das Update fehl, verlängert es das Fenster um 30 Minuten. Längere Wartungen und Hinweise
für alle: [Wartung und Hinweise](wartung.md).

## Von 0.8 auf 0.9

Ein normales `update.sh`; die Sync-Konfiguration ändert sich, PowerSync verarbeitet danach alle Daten neu. Vorher lesen:

- **Zweiter Schritt für Vereins-Admins**: ab 0.9.0 Pflicht, mit sieben Tagen Zeit zum Einrichten
  ([Anmeldung](anmeldung.md#zweiter-schritt-passkey-oder-code)). Kommt niemand mehr hinein:
  `./admin.sh --reset-second-factor <e-mail>`.

## Von 0.8.0 auf 0.8.1 oder neuer

Ein normales `update.sh`. Wer eine eigene Sync-Konfiguration nutzt, übernimmt die geänderten Abfragen für Anhänge
(`video_status`, `duration_ms`, auch in den Zeilen für ausgeblendete Bilder und Videos). Neu und optional:

- **Videos im Chat**: `./videos.sh` richtet den Dienst ein, danach Verwaltung › Module › Videos ([Anhänge](anhaenge.md#videos-im-chat-dienst-video)).
  Ohne diesen Schritt ändert sich nichts. Ein eigener Reverse Proxy vor Caddy muss dafür größere Uploads durchlassen.

## Von 0.7.0 und älter auf 0.8 oder neuer

Dieses Update führt noch das alte Skript aus. Zwei Dinge sind deshalb von Hand zu tun:

1. **Bricht es ab**, mit Zeilen wie `tar: ./caddy: Cannot unlink: Directory not empty` (gesehen mit GNU tar unter Debian 12, Debian 13
   und Ubuntu 24.04): Die alte Version läuft weiter, die neuen Betriebsdateien liegen aber schon da. **Denselben Befehl gleich noch
   einmal aufrufen**; jetzt läuft das neue Skript und führt das Update zu Ende. War `--announce` dabei, den zweiten Lauf ohne
   `--announce` starten und das erste Wartungsfenster danach beenden: `./maintenance.sh close <ID>` (die ID nennt der erste
   Lauf, sonst `./maintenance.sh list`).
2. **Lief es beim ersten Mal durch**, laufen PowerSync und Caddy noch mit ihrer alten Konfiguration: Neue Spalten (in 0.8 die
   Link-Vorschau) kommen nicht auf die Geräte. Ein zweiter Aufruf hilft nicht, er meldet „nichts zu tun“. Einmal:

   ```bash
   cd /opt/clubforge/deploy
   sudo -u clubforge docker compose up -d --force-recreate powersync caddy
   ```

   Bei aufgeteiltem PowerSync alle seine Dienste nennen; ohne den mitgelieferten Caddy `caddy` weglassen.
   Mehrfach aufrufen schadet nicht.

PowerSync verarbeitet danach alle Daten neu; bis dahin zeigen Geräte „synchronisiert …“. Ab 0.8 legt `update.sh` beide Dienste bei
jedem Update und bei jeder Rückkehr selbst neu an. Nach einer Rückkehr auf 0.7 gilt dieser Abschnitt beim nächsten Update wieder.

## Von 0.6.1 und älter auf 0.7.0 oder neuer

Seit 0.7.0 liegt das Image bei Docker Hub unter einem neuen Namen, und Zitadel ist optional. Das alte `update.sh` kennt beides
nicht: Es meldet „nichts zu tun“, und nach dem Update fehlte die Anmeldeseite von Zitadel. Deshalb **vorher** in `deploy/.env`
eintragen:

```
CLUBFORGE_IMAGE=docker.io/clubforgeapp/clubforge
COMPOSE_PROFILES=zitadel
CF_LOGIN_SITE=zitadel
```

`CLUBFORGE_IMAGE` ersetzt die vorhandene Zeile; wer das Image von GHCR bezieht, nimmt `ghcr.io/karlsruher-lemminge/clubforge`.
Steht in `COMPOSE_PROFILES` schon etwas, `zitadel` mit Komma anhängen. Dann `update.sh` und den vorigen Abschnitt beachten. Die
App muss mindestens Version 0.7.0 haben.

Neu und optional:

- **Eigene Schrift des Vereins** über `CLUB_CUSTOM_FONT_*` (siehe `deploy/gen-env.sh`): Dateien je Schnitt als `.woff2`
  und `.ttf` unter `deploy/branding/fonts` (von Git ignoriert: die Schrift gehört dem Verein, nicht ins gemeinsame Image), danach in der Verwaltung
  unter Verein und Marke wählbar. `update.sh` übernimmt `compose.yaml` (Variablen im Dienst `api`) und die Caddyfiles
  (`font-src 'self'` für `/privacy` und `/delete-account`). Für die Anmeldeseite `BRAND_FONT=fonts/<schnitt>.ttf`.

## Von 0.5.2 auf 0.6.0

Ein normales `update.sh`. Die Härtung des Betriebs ändert einiges im Stack; vorher ein Backup ziehen (macht `update.sh`):

- **Zitadel ohne Superuser.** Zitadel lief bisher als Postgres-Superuser `postgres` und als root. Der neue Dienst
  `prepare` legt bei jedem Start die Rolle `zitadel` an, überträgt ihr die Datenbank `zitadel` mit allen Objekten
  (einmalig, dann nichts mehr zu tun) und schreibt den Zugang in das Volume `zitadel-db`; `zitadel-init` prüft das
  Schema, `zitadel-api` startet mit `start-from-setup`. Nichts von Hand zu tun. Ein Rollback auf die Vorversion
  funktioniert weiter (der Superuser darf alles), die Datenbank gehört danach aber weiter `zitadel`.
- **Neue Variable `ZITADEL_MARKER_KEY`** (Marker der SMTP-Einrichtung von Zitadel, statt `CF_SECRET_KEY`). `update.sh`
  ergänzt sie ab dem übernächsten Update von selbst; bis dahin richtet `zitadel-bootstrap` SMTP bei jedem Start neu ein,
  das ist harmlos. Sofort: `deploy/lib.sh` laden und `env_fill_secrets` aufrufen oder die Zeile von Hand mit einem
  zufälligen Wert eintragen.
- **`POWERSYNC_API_TOKEN` entfällt.** Die Admin-API von PowerSync nimmt keine Anfragen mehr an, Caddy sperrt sie
  zusätzlich. Die Zeile in der `.env` kann bleiben.
- **Zitadel-Verwaltung als Positivliste.** Öffentlich sind nur noch die Anmeldeseite und OIDC; Console, alle
  Verwaltungs-, v2- und gRPC-Schnittstellen nur für `CONSOLE_ALLOW` ([Erster Login](erster-login.md)).
- **Sicherheits-Kopfzeilen und Größengrenzen.** Caddy setzt eine Content-Security-Policy für die Web-App,
  `X-Frame-Options`, `Permissions-Policy` und begrenzt Anfragen (25 MB für Anhänge, 5 MB für die übrige API, 1 MB für
  die Web-App). API, Worker, PowerSync und Zitadel haben Speichergrenzen; alle Dienste laufen ohne Capabilities außer den
  nötigen und mit `no-new-privileges`, API und Worker mit schreibgeschütztem Dateisystem.
- **Signierte Images.** Ab dieser Version sind die Images mit cosign signiert (keyless, Sigstore). Ist `cosign` auf dem
  Server installiert, prüfen `install.sh` und `update.sh` die Signatur und brechen ohne gültige ab. Ohne `cosign` gibt es
  nur einen Hinweis. Empfohlen: `cosign` installieren
  ([Anleitung](https://docs.sigstore.dev/cosign/system_config/installation/)).
- **Fremde Images mit Digest.** `compose.yaml` nennt PostgreSQL, Zitadel, PowerSync, Caddy und die übrigen Dienste mit
  Tag und Digest; ein umgehängter Tag bei Docker Hub oder GHCR ändert nichts.

## Von 0.4.2 auf 0.5.0

Ein normales `update.sh`. Neue Images für PowerSync (1.27.2) und Zitadel (4.20.0, Anmeldung und Login-Oberfläche), beide
mit Node.js 24.22.1 (CVE-2026-111497). Beide migrieren ihren Speicher beim Start selbst, nur vorwärts. Wer danach auf
die Vorversion zurück will, nimmt `update.sh --rollback` (mit `--with-backup`, wenn das Skript es verlangt) und spielt
auch das Backup vor dem Update ein (`restore.sh`, [Backups](backups.md)).

## Von 0.4.1 auf 0.4.2

Ein normales `update.sh --version 0.4.2`. Keine Migration, keine Änderung der Sync-Konfiguration. Vorher lesen:

- **Neu: Sync-Speicher verdichten** nach jedem Backup (`deploy/powersync-compact.sh`, am Ende von `backup.sh`);
  `check.sh` meldet, wenn das länger als drei Tage nicht gelaufen ist. Nichts zu konfigurieren.
- **Anmeldeseite hinter eigenem Proxy:** Logo, Icon und Schrift der Anmeldeseite lädt der Browser von Zitadel unter
  `/assets/v1/<Instanz-ID>/policy/label/…` des Login-Hosts. Wer dort nur bestimmte Pfade durchlässt, muss diese
  freigeben (nur lesend; Uploads gehen an `/assets/v1/instance/…`), sonst fehlt das Logo.

## Von 0.4.0 auf 0.4.1

Ein normales `update.sh --version 0.4.1`. Vorher lesen:

- **Migration** `0042` (weggeklickte Hinweise je Person), rein ergänzend; ältere Apps arbeiten weiter.
- **Sync-Konfiguration geändert** (`member_setting` mit `dismissed_hints`): PowerSync verarbeitet nach dem Neustart
  alle Daten neu. Bis das fertig ist, zeigen Geräte „synchronisiert …“ statt „aktuell“; im Testverein dauerte das unter
  einer Minute, bei großen Vereinen auf kleiner Hardware länger.
- **Neu: ältere Termine online** über `/api/v1/calendar/…` (nur lesen, RLS wie das Kalender-Abo); nichts zu konfigurieren.
- **Empfohlen danach:** einmal `docker compose run --rm powersync compact` (bei umbenannten Diensten deren Namen). Das
  räumt überholte Einträge im Sync-Speicher ab; im Testverein lud ein neues Gerät danach 19 statt 60 MB.

## Von 0.3.0 auf 0.4.0

Ein normales `update.sh --version 0.4.0`. Vorher lesen:

- **Migrationen** `0039` (Bearbeitungsverlauf für die Moderation), `0040` (Hinweis, wenn eine Zusage nicht geklappt hat)
  und `0041` (Neuindizierung der Suche). Alle rein ergänzend, die Sync-Konfiguration bleibt gleich; ältere Apps arbeiten
  weiter.
- **Datenschutzseite**: Anschrift, Kontakt und Links pflegt jetzt Verwaltung › „Datenschutz und Impressum“.
  `CF_PRIVACY_CONTACT`, `CF_CLUB_ADDRESS` und `CF_LEGAL_*` aus `.env` gelten nur noch, bis dort etwas gespeichert ist.
- **Protokoll der Ereignisse**: Einträge, die älter als 13 Monate und verarbeitet sind, löscht der Worker ab jetzt.
- **Web-App-Manifest**: Die API liest dafür `branding/` mit (nur lesend); die App-Symbole kommen aus dem ersten Rasterbild
  unter Favicon und Logos.
- **Hostnamen** lassen sich jetzt ohne neues Zitadel ändern ([Fehlerbehebung](fehlerbehebung.md#hostnamen-nachträglich-ändern)).
- Native Apps brauchen einen neuen Build; sie laufen ab iOS/iPadOS 16.4 und Android 10.

## Von 0.2.4 auf 0.3.0

Ein normales `update.sh --version 0.3.0`. Vorher lesen:

- **Migrationen** `0036` (Suchindex für Mitfahrten), `0037` (Gäste je Termin) und `0038` (Tabellen für die semantische
  Suche). Die Sync-Konfiguration überträgt zwei neue Spalten der Termine, PowerSync startet dafür neu. Ältere Apps
  arbeiten weiter.
- **Semantische Suche (optional)**: Ohne weiteres bleibt die Suche wie bisher. Wer sie möchte, führt danach
  `./embeddings.sh` aus (Modell rund 130 MB, Arbeitsspeicher rund 550 MB); `check.sh` meldet, wie weit die Vektoren
  sind. Details: [Suche](suche.md).
- **Farbschema**: Neuer Startwert `CLUB_SCHEME_DEFAULT` (`system`, `dark` oder `light`) für Vereine mit
  `CLUB_SCHEME=choice`; ohne Angabe folgt die App wie bisher dem Gerät. Einstellbar auch unter Verwaltung › Verein und Marke.
- Native Apps brauchen einen neuen Build (Monatsansicht, Wochenwechsel, neue Suchergebnisse).

## Von 0.2.3 auf 0.2.4

Ein normales `update.sh --version 0.2.4`: Korrektur der nativen Apps (Änderungen gingen auf Geräten verloren), keine
Migration, keine neuen Einstellungen. Wer die App auf iPhone, iPad oder Android nutzt, braucht einen neuen Build.

## Von 0.2.2 auf 0.2.3

Ein normales `update.sh --version 0.2.3`: Korrekturen der App (Uhrzeiten im Kalender, Tastatur auf dem iPhone) und der
Kalender-Filter „Meine Termine“; keine Migration, keine neuen Einstellungen. Native Apps brauchen einen neuen Build. Wer von 0.2.1 kommt, liest zusätzlich den Abschnitt zu 0.2.2.

## Von 0.2.1 auf 0.2.2

Ein normales `update.sh --version 0.2.2`. Vorher lesen:

- **Migration** `0035`: Die Sprache jeder Person kommt dazu (`member_setting.locale`, leer = keine Festlegung, die App folgt dem Gerät); die
  Sync-Konfiguration überträgt sie, PowerSync startet dafür neu.

- **Neue Standardfarben**: Ohne eigene Farben trägt die App jetzt die clubforge-Farben (Tinte und Ember). Bisher waren
  blaue Farben der Standard. Wer `CLUB_PRIMARY`, `CLUB_DARK`, `CLUB_ACCENT`, `CLUB_SIGNAL`, `CLUB_HEADER_DARK` oder
  `CLUB_SIGNAL_DARK` nicht gesetzt hat und auch unter Verwaltung › Verein und Marke keine Farben eingetragen hat, sieht nach dem Update
  andere Farben. Die alten Standardwerte zum Übernehmen in `.env`:

  ```bash
  CLUB_PRIMARY=#095291
  CLUB_DARK=#021934
  CLUB_ACCENT=#76cae5
  CLUB_SIGNAL=#e8590c
  CLUB_HEADER_DARK=#01101f
  CLUB_SIGNAL_DARK=#ff8a4c
  ```

- **Neu, optional**: `CLUB_FONT` (Schriftpaar `fjalla-lato` oder `bigshoulders-barlow`, Standard `fjalla-lato`) und
  `CLUB_SCHEME` (`choice`, `dark` oder `light`, Standard `choice`). Beides lässt sich auch in der Verwaltung setzen.
- **Native Apps** brauchen einen neuen Build, damit das neue Erscheinungsbild auf den Geräten ankommt; die Web-App
  bekommt es mit dem Update.

## Von 0.2.0 auf 0.2.1

Ein normales `update.sh --version 0.2.1`. Vorher lesen:

- **Migrationen** `0031` bis `0034`:
  - Mehrfach-Reaktionen einer Person auf dieselbe Nachricht oder Neuigkeit werden auf die jüngste reduziert.
  - Die Termin-Vorschau offener Gruppen kommt dazu, standardmäßig aus.
  - Der Anzeigename von Integrationen wird gespeichert.
  - Das Protokoll der Commands bekommt Indizes für seine Löschfrist.
- **Begriff „Gruppe“ statt „Rudel“**: Wer keinen eigenen Begriff gesetzt hat, sieht nach dem Update „Gruppe“. Soll es
  „Rudel“ (oder ein anderer Begriff) bleiben: Verwaltung › Verein und Marke › Begriffe in der App, oder
  `deploy/branding.sh --group-one Rudel --group-other Rudel --group-gender n`. Ein schon gesetzter Begriff bleibt.
- **Löschfrist für das Protokoll der Commands**:
  - Der Worker leert Antworten nach 30 Tagen und löscht Einträge nach 180 Tagen. Der erste Lauf nach dem Update räumt den
    Altbestand in Stücken ab.
  - Änderungen, die länger als 180 Tage auf einem Gerät gewartet haben, lehnt der Server mit `410 command_expired` ab.
- **`.env`** bleibt unverändert; es gibt keine neuen Pflichtwerte.

## Von 0.1.x auf 0.2.0

0.2.0 bringt Mitfahrten, Umfragen, Neuigkeiten, Gäste, Anhänge, Karten, Moderation, den Admin-Bereich, die
Mitgliederquelle, Datenschutz-Funktionen, Integrationen, Mail-Zusammenfassung, Onboarding und Google-Kalender. Das Update
selbst ist ein normales `update.sh --version 0.2.0`; vorher lesen:

- **Migrationen**: Die Datenbank geht von `0013` (Stand 0.1.x) auf `0030`, in einem Schritt (`0017` und `0018` gibt es nicht).
  Alle Migrationen haben eine Rückführung (`--rollback --downgrade`); sicherer ist das Backup von vor dem Update, das
  `update.sh` selbst anlegt.
- **`.env` bleibt, wie sie ist.** Alle neuen Einstellungen sind optional und haben Standardwerte; ohne sie läuft 0.2.0 wie
  0.1.x plus die neuen Funktionen. Neu sind:

  | Variable | Wofür | Standard |
  |---|---|---|
  | `CF_S3_ENDPOINT`, `CF_S3_REGION`, `CF_S3_BUCKET`, `CF_S3_ACCESS_KEY`, `CF_S3_SECRET_KEY`, `CF_S3_PREFIX`, `CF_S3_PRESIGN` | Object Storage für Anhänge, siehe [Anhänge](anhaenge.md) | leer: keine Anhänge |
  | `CF_MAPS_PMTILES`, `CF_MAPS_BUILD`, `CF_MAPS_ASSETS` | Kartenkacheln; die ersten beiden trägt `maps.sh` selbst ein (nur Pfade wie `/maps/basemap-<Build>.pmtiles`, keine fremden Adressen). `CF_MAPS_ASSETS` ist der Pfad zu Schriften und Symbolen, leer heißt `/maps`. Siehe [Karten](karten.md) | leer: Strecken ohne Hintergrundkarte |
  | `CF_PRIVACY_CONTACT`, `CF_CLUB_ADDRESS` | Kontakt und Anschrift im Standardtext der Seite `/privacy`, siehe [Datenschutz](datenschutz.md) | leer |
  | `CF_LEGAL_PRIVACY_URL`, `CF_LEGAL_IMPRINT_URL`, `CF_LEGAL_ACCOUNT_DELETION_URL` | eigene Datenschutz-, Impressums- und Kontolöschungsseite des Vereins statt der des Servers | leer: Seiten des Servers |
  | `CF_MODULES` | nur noch **Startwert** der Module; danach schalten Vereins-Admins sie im Admin-Bereich | alle an |

  Mitgliederquelle, Google-Kalender und Integrationen richtet ihr in der Web-App ein, nicht in `.env`.
- **Mail von Zitadel**: `zitadel-bootstrap` richtet den Mailversand von Zitadel jetzt aus denselben `CF_SMTP_*`-Werten ein
  wie den der App (Einladungen, „Passwort vergessen“). Ein von Hand in der Zitadel-Verwaltung eingetragener SMTP-Zugang
  wird dabei ersetzt, wenn `CF_SMTP_HOST` gesetzt ist. SPF und DKIM der Absenderadresse müssen also auch für diese Mails
  passen, siehe [Mail](mail.md).
- **Vereinsmarke**: Name, Logos, Farben und Begriffe aus `.env` und `branding/` sind Startwerte. Ab 0.2.0 pflegen
  Vereins-Admins sie im Admin-Bereich; was dort gesetzt ist, hat Vorrang. Die Anmeldeseite übernimmt Änderungen nach
  spätestens etwa einer Stunde (Zwischenspeicher von Zitadel), siehe [Vereinsmarke](vereinsmarke.md).
- **Neuer Dienst `pdfrender`** für die PDF-Vorschau: aus demselben Image, ohne Netz und ohne Zugangsdaten, bis 768 MB
  Arbeitsspeicher. `update.sh` startet ihn mit, `check.sh` prüft ihn.
- **Karten** sind neu und optional: Nach dem Update eine Region mit `maps.sh` laden. Spätere Updates lassen die Kacheln im
  Volume `maps-data` unangetastet.
- **App-Version**: Der Server verlangt weiter mindestens App 0.1.0 (`min_app_version` unverändert). Ältere Apps verbinden
  sich also weiter; Karten zeigen die nativen Apps erst ab einem neuen App-Build, bis dahin Strecken als Linie. Siehe
  [Versionen](../versionen.md).
- **Ankündigen**: `update.sh --version 0.2.0 --announce 10m` gibt den Geräten zehn Minuten Vorlauf.
- Danach `check.sh` lesen: Neu sind die Abschnitte für Anhänge und Karten (Hinweis statt Fehler, wenn nicht eingerichtet).

## Rückweg

```bash
sudo -u clubforge ./update.sh --rollback
```

Stellt Version und Betriebsdateien von vor dem letzten Update wieder her (das alte Image liegt noch auf dem Server) und
startet neu. Die **Datenbank** ist davon getrennt zu betrachten:

- Hat das Update keine Migration gebraucht, ist nichts weiter zu tun.
- Hat es die Datenbank verändert, startet die alte Version damit nicht. `--rollback` allein **bricht dann ab, ohne etwas zu
  ändern**, und nennt zwei Wege:
  - `update.sh --rollback --downgrade` nimmt die Migrationen per `alembic downgrade` zurück (nur, wenn sie eine Rückführung haben).
    Scheitert das auf halbem Weg, bleibt die neue Version, aber ein Teil der Migrationen kann schon zurückgenommen sein. Wieder
    nach vorn geht es mit `docker compose run --rm migrate` (in `deploy/`).
    **Von 0.8.1 auf 0.8.0 oder älter löscht dieser Weg alle Videos im Chat endgültig**, auch im Objektspeicher; die Nachrichten
    bleiben. Das Skript nennt die Zahl vorher und lässt im Terminal zehn Sekunden zum Abbrechen.
  - `update.sh --rollback --with-backup` schaltet nur um. Danach das **Backup von vor dem Update zurückspielen**
    ([Wiederherstellen](backups.md#wiederherstellen), das Skript nennt den Befehl); erst das startet die alte Version. Alles seit dem
    Backup geht verloren. Fehlt das Backup vom letzten Update, warnt das Skript; dann nur mit einem anderen von vorher weitermachen.
- Lässt sich nicht feststellen, ob eine Migration dazwischen lag, warnt das Skript und geht trotzdem zurück. Startet die alte
  Version dann nicht, hilft ebenfalls das Backup.

**Bricht der Rückweg nach dem Umschalten ab** (Platte voll, Docker antwortet nicht), liegt schon das alte Skript da, und ein weiterer
`--rollback` hilft nicht. Das Skript nennt dann die fehlenden Schritte. Nach der Behebung in `deploy/`, nur mit den Diensten, die es
hier gibt:

```bash
docker compose run --rm --no-deps web
docker compose up -d
docker compose up -d --force-recreate api worker pdfrender powersync caddy
```

Selten endet es zwischen den Betriebsdateien und der `.env`. Dann vorher dort die alte Version eintragen (`CLUBFORGE_VERSION=0.7.0`)
und, wenn es auf 0.6.1 oder älter zurückgeht, auch den alten Namen des Images (`CLUBFORGE_IMAGE=docker.io/cygnusbn/clubforge`; ab
0.7.0 heißt es `docker.io/clubforgeapp/clubforge`). Bei `--with-backup` statt der drei Befehle das Backup zurückspielen:
`./restore.sh --identity SCHLÜSSEL <Backup>`. Das hilft auch, wenn der Datenbankstand unbekannt war und die alte Version nicht startet.

Bricht `--rollback --downgrade` nach dem Zurücksetzen der Datenbank, aber vor dem Umschalten ab, denselben Befehl noch einmal
aufrufen. Wer lieber bei der neueren Version bleibt: `docker compose run --rm migrate`.

Von 0.8 auf 0.7 zurück heißt außerdem: In der Web-App müssen sich alle neu anmelden, dort noch nicht gesendete Änderungen
gehen verloren ([Versionen](../versionen.md#kompatibilität-app-und-server)). Das Skript weist darauf hin, wartet im Terminal
zehn Sekunden und beendet die Web-Sitzungen, die seit dem Update benutzt wurden (nicht bei `--with-backup`: das Backup brächte sie zurück). Die Apps bleiben angemeldet.

Installationen per Git (Entwickler, ohne `CLUBFORGE_VERSION` in `.env`) aktualisieren mit `update.sh --ref TAG`; das Image wird dabei
auf dem Server gebaut, der Rückweg geht über das gesicherte Image `clubforge:rollback` und den vorigen Commit.

## Versionsnummer prüfen

`deploy/check.sh` zeigt Image und Version (Abschnitte „Image und Version“ und „Endpunkte“). Die App zeigt sie unter
„Über die App“. Auf dem Server: `grep CLUBFORGE_VERSION /opt/clubforge/deploy/.env` oder `curl https://app.mein-verein.example/api/v1/version`.

## Gepinnte Fremdsoftware

PostgreSQL (ParadeDB), Zitadel, PowerSync und Caddy sind in `deploy/compose.yaml` auf feste Versionen gesetzt, mit dem
Digest der Manifestliste (`image:tag@sha256:…`, gilt für amd64 und arm64). Sie ändern sich
nur mit einer neuen clubforge-Version; die Release-Hinweise nennen Besonderheiten (z. B. Zitadel-Migrationen). Eigenmächtig
Versionen in `compose.yaml` zu ändern, macht spätere Updates schwer (lokale Änderungen im Checkout).

## Empfehlung

- Vor größeren Versionssprüngen zuerst die Release-Hinweise lesen und ein Backup von Hand ziehen.
- Updates außerhalb der Hauptnutzungszeit (nicht vor einem Termin mit vielen Zusagen).
- Nach dem Update `check.sh` lesen und die App einmal öffnen.
