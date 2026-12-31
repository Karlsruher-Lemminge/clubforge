# Updates und Versionen

Es gibt zwei Arten von Updates: das **Betriebssystem** (automatisch) und **clubforge** (von Hand, mit einem Befehl).

## Betriebssystem

Sicherheitsupdates der Distribution installiert `unattended-upgrades` selbst (vom Installer eingeschaltet). Kernel-Updates
wirken erst nach einem Neustart: Existiert die Datei `/var/run/reboot-required`, in einem ruhigen Moment `sudo reboot`. Der Stack
startet danach von allein (alle Dienste haben `restart: unless-stopped`; Docker startet mit dem System).

Docker selbst kommt aus dem Docker-Repository und wird mit `apt-get upgrade` aktualisiert (nicht automatisch).

## clubforge

Versionen sind Image-Tags (`1.0.0`, `1.1.0`, ...). Ein Update **zieht das neue Image** aus der Registry; auf dem Server wird nichts
gebaut. Verträgliche Updates (kleine Version) sind rückwärtskompatibel zur vorherigen Datenbankversion.

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./update.sh                    # auf die neueste Version
sudo -u clubforge ./update.sh --version 0.9.3    # auf eine bestimmte Version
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

Selten endet es zwischen den Betriebsdateien und der `.env`. Dann vorher dort die alte Version eintragen (`CLUBFORGE_VERSION=…`). Bei `--with-backup` statt der drei Befehle das Backup zurückspielen:
`./restore.sh --identity SCHLÜSSEL <Backup>`. Das hilft auch, wenn der Datenbankstand unbekannt war und die alte Version nicht startet.

Bricht `--rollback --downgrade` nach dem Zurücksetzen der Datenbank, aber vor dem Umschalten ab, denselben Befehl noch einmal
aufrufen. Wer lieber bei der neueren Version bleibt: `docker compose run --rm migrate`.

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
