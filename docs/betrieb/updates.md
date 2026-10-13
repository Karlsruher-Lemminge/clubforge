# Updates und Versionen

Es gibt zwei Arten von Updates: das **Betriebssystem** (automatisch) und **clubforge** (von Hand, mit einem Befehl).

## Betriebssystem

Sicherheitsupdates der Distribution installiert `unattended-upgrades` selbst (vom Installer eingeschaltet). Kernel-Updates
wirken erst nach einem Neustart: Existiert die Datei `/var/run/reboot-required`, in einem ruhigen Moment `sudo reboot`. Der Stack
startet danach von allein (alle Dienste haben `restart: unless-stopped`; Docker startet mit dem System).

Docker selbst kommt aus dem Docker-Repository und wird mit `apt-get upgrade` aktualisiert (nicht automatisch).

## clubforge

Versionen sind Git-Tags (`v0.1.0`, `v0.2.0`, ...). Die Images werden **auf dem Server gebaut** (es gibt keine Registry).
Verträgliche Updates (kleine Version) sind rückwärtskompatibel zur vorherigen Datenbankversion.

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./update.sh                  # auf das neueste Tag v*
sudo -u clubforge ./update.sh --ref v0.2.0     # auf eine bestimmte Version
```

Was `update.sh` tut:

1. Holt neue Tags, zeigt die Änderungen (Commit-Liste) und bricht bei lokalen Änderungen im Checkout ab.
2. **Backup** (`backup.sh`), damit es einen Rückweg gibt. (`--no-backup` überspringt das, nicht empfohlen.)
3. Merkt sich Stand, Datenbankversion und Backup in `deploy/.update-state` und sichert die laufenden Images als `:rollback`.
4. Checkt die neue Version aus, baut Images, **migriert die Datenbank**, erneuert die Web-App, startet die Dienste neu.
5. Führt `check.sh` aus. Ist alles in Ordnung, ist das Update fertig; sonst weist es auf den Rückweg hin.

Dauer: auf einem kleinen Server einige Minuten (Bau der Images). Während der Migration und des Neustarts sind App und API kurz
(Sekunden bis eine Minute) nicht erreichbar; Geräte holen das nach, weil sie offline arbeiten können.

## Rückweg

```bash
sudo -u clubforge ./update.sh --rollback
```

Stellt Code und Images von vor dem letzten Update wieder her und startet neu. Die **Datenbank** ist davon getrennt zu betrachten:

- Hat das Update keine Migration gebraucht, ist nichts weiter zu tun.
- Hat es die Datenbank verändert, steht sie auf der neueren Version. Zwei Wege: `update.sh --rollback --downgrade` (macht die
  Migrationen per `alembic downgrade` rückgängig; geht nur, wenn die Migrationen eine Rückführung haben) oder das **Backup von vor
  dem Update zurückspielen** ([Wiederherstellen](backups.md#wiederherstellen), das Skript nennt den Pfad). Letzteres verliert
  alles seit dem Update.

## Versionsnummer prüfen

`deploy/check.sh` zeigt die Version (Abschnitt „Endpunkte“, sobald der Server `/api/v1/version` anbietet). Die App zeigt sie unter
„Über die App“. Auf dem Server: `git -C /opt/clubforge describe --tags`.

## Gepinnte Fremdsoftware

PostgreSQL (ParadeDB), Zitadel, PowerSync und Caddy sind in `deploy/compose.yaml` auf feste Versionen gesetzt. Sie ändern sich
nur mit einer neuen clubforge-Version; die Release-Hinweise nennen Besonderheiten (z. B. Zitadel-Migrationen). Eigenmächtig
Versionen in `compose.yaml` zu ändern, macht spätere Updates schwer (lokale Änderungen im Checkout).

## Empfehlung

- Vor größeren Versionssprüngen zuerst die Release-Hinweise lesen und ein Backup von Hand ziehen.
- Updates außerhalb der Hauptnutzungszeit (nicht vor einem Termin mit vielen Zusagen).
- Nach dem Update `check.sh` lesen und die App einmal öffnen.
