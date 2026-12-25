# Überwachung

Ein Vereinsserver braucht keine große Überwachung, aber jemand soll merken, wenn er ausfällt, die Platte voll läuft oder die
Backups stehen bleiben.

## Gesundheitsprüfung von Hand

```bash
sudo -u clubforge /opt/clubforge/deploy/check.sh
```

Prüft und bewertet mit `OK`, `WARNUNG` oder `FEHLER`:

| Abschnitt | Prüft |
|---|---|
| Dienste | Laufen alle Container; waren `migrate` und `zitadel-bootstrap` erfolgreich |
| DNS | Zeigen alle Namen auf diesen Server (A und AAAA) |
| Zertifikat | Gültig, vertrauenswürdig, Name passt, Restlaufzeit (Warnung unter 21, Fehler unter 7 Tagen) |
| Endpunkte | App, `/api/v1/readyz`, Instanz-Manifest `/.well-known/clubforge.json`, Version, Sync, Anmeldung, OIDC-Aussteller; Port 80 leitet um |
| Backup | Schlüssel eingetragen, letztes erfolgreiches Backup jünger als 36 Stunden, Schlüsseldatei vom Installer noch da |
| Platte | Belegung des Wurzeldateisystems (Warnung ab 85 %, Fehler ab 95 %) |

Der Exit-Code ist 0 bei Erfolg (Warnungen erlaubt) und 1 bei mindestens einem Fehler, taugt also für Skripte. Mit
`--wait 300` wartet die Prüfung bis zu fünf Minuten auf die Erreichbarkeit (nach Start oder Neustart).

## Alarm bei Ausfall (empfohlen)

1. **Externer Check** von außerhalb: Uptime Kuma, healthchecks.io, UptimeRobot o. ä. ruft alle fünf Minuten
   `https://app.mein-verein.example/api/v1/readyz` auf (Antwort 200, `{"ok":true}`) und mit Zitadel zusätzlich
   `https://login.mein-verein.example/ui/v2/login/`. Bei Ausfall eine Mail an zwei Personen.
2. **Backup-Herzschlag**: `BACKUP_HEARTBEAT_URL` in der `.env` auf die Ping-Adresse eines Checks setzen. Bleibt der Ping aus,
   gibt es Alarm. So fällt ein stilles Backup-Ende auf.
3. **Prüfung regelmäßig** per Cron/systemd-Timer mit Mail bei Fehler, falls kein externer Dienst genutzt wird, z. B.
   `/etc/cron.d/clubforge-check`:

   ```
   MAILTO=vorstand@mein-verein.example
   17 7 * * * clubforge /opt/clubforge/deploy/check.sh --no-dns >/dev/null || /opt/clubforge/deploy/check.sh --no-dns
   ```

   (Das Skript gibt den Bericht nur beim zweiten Aufruf aus, wenn der erste einen Fehler meldete; Cron mailt die Ausgabe. Ein
   lokaler Mailversand auf dem Server muss dafür eingerichtet sein.)
4. Auf **Zertifikatsablauf** achten: Caddy erneuert 30 Tage vor Ablauf selbst. `check.sh` warnt, falls das nicht klappt.

## Logs

```bash
cd /opt/clubforge/deploy
docker compose ps                         # Zustand der Dienste
docker compose logs -f --tail=100 api     # API (auch: worker, caddy, powersync, zitadel-api, zitadel-login)
docker compose logs --since 1h caddy      # Zertifikate und Zugriffe
```

Docker rotiert die Container-Logs (10 MB, 5 Dateien je Dienst; vom Installer eingestellt). Das System-Journal:
`journalctl -u docker -u clubforge-backup.service`.

## Kapazität

- Platte: `df -h /`, `docker system df`, `du -sh /var/backups/clubforge`. Alte Images räumt `docker image prune` weg
  (nicht `-a`, solange das letzte Update im Rollback-Zweig gebraucht wird).
- Datenbankgröße: `docker compose exec -T postgres psql -U postgres -c '\l+'`.
- Arbeitsspeicher: `free -h`, `docker stats --no-stream`.
