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
sudo -u clubforge ./update.sh --version 0.2.0    # auf eine bestimmte Version
```

Was `update.sh` tut:

1. Ermittelt die Zielversion (ohne `--version` die des Tags `latest`; Vorabversionen zählen dort nicht) und zieht das Image.
   Ist sie schon installiert, endet das Skript. Eine ältere Version als die installierte lehnt es ab (dafür gibt es `--rollback`).
2. **Backup** (`backup.sh`), damit es einen Rückweg gibt. (`--no-backup` überspringt das, nicht empfohlen.)
3. Merkt sich Version, Datenbankversion und Backup in `deploy/.update-state`.
4. Übernimmt die **Betriebsdateien aus dem neuen Image** (Compose-Dateien, Caddy, Zitadel, PowerSync, Skripte), trägt die neue
   Version in `.env` ein, **migriert die Datenbank**, erneuert die Web-App und startet die Dienste neu.
5. Führt `check.sh` aus. Ist alles in Ordnung, ist das Update fertig; sonst weist es auf den Rückweg hin.

**Lokale Dateien bleiben**: `.env`, `caddy/extra/*.caddy` und alles, was ihr in `branding/` selbst abgelegt oder geändert habt
(Logos, Schrift). Dateien, die das Image mitbringt und die in der neuen Version fehlen, werden entfernt; Änderungen an den
mitgelieferten Betriebsdateien (`compose.yaml` u. a.) gehen dabei verloren. Eigene Anpassungen gehören in `.env` oder
`caddy/extra/`.

Dauer: Minuten (Download des Images). Während der Migration und des Neustarts sind App und API kurz (Sekunden bis eine Minute)
nicht erreichbar; Geräte holen das nach, weil sie offline arbeiten können.

## Rückweg

```bash
sudo -u clubforge ./update.sh --rollback
```

Stellt Version und Betriebsdateien von vor dem letzten Update wieder her (das alte Image liegt noch auf dem Server) und
startet neu. Die **Datenbank** ist davon getrennt zu betrachten:

- Hat das Update keine Migration gebraucht, ist nichts weiter zu tun.
- Hat es die Datenbank verändert, steht sie auf der neueren Version. Zwei Wege: `update.sh --rollback --downgrade` (macht die
  Migrationen per `alembic downgrade` rückgängig; geht nur, wenn die Migrationen eine Rückführung haben) oder das **Backup von vor
  dem Update zurückspielen** ([Wiederherstellen](backups.md#wiederherstellen), das Skript nennt den Pfad). Letzteres verliert
  alles seit dem Update.

Installationen per Git (Entwickler, ohne `CLUBFORGE_VERSION` in `.env`) aktualisieren mit `update.sh --ref TAG`; das Image wird dabei
auf dem Server gebaut, der Rückweg geht über das gesicherte Image `clubforge:rollback` und den vorigen Commit.

## Versionsnummer prüfen

`deploy/check.sh` zeigt Image und Version (Abschnitte „Image und Version“ und „Endpunkte“). Die App zeigt sie unter
„Über die App“. Auf dem Server: `grep CLUBFORGE_VERSION /opt/clubforge/deploy/.env` oder `curl https://app.mein-verein.de/api/v1/version`.

## Gepinnte Fremdsoftware

PostgreSQL (ParadeDB), Zitadel, PowerSync und Caddy sind in `deploy/compose.yaml` auf feste Versionen gesetzt. Sie ändern sich
nur mit einer neuen clubforge-Version; die Release-Hinweise nennen Besonderheiten (z. B. Zitadel-Migrationen). Eigenmächtig
Versionen in `compose.yaml` zu ändern, macht spätere Updates schwer (lokale Änderungen im Checkout).

## Empfehlung

- Vor größeren Versionssprüngen zuerst die Release-Hinweise lesen und ein Backup von Hand ziehen.
- Updates außerhalb der Hauptnutzungszeit (nicht vor einem Termin mit vielen Zusagen).
- Nach dem Update `check.sh` lesen und die App einmal öffnen.
