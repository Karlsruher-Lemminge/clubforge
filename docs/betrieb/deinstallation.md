# Deinstallation

Vor dem Abbau entscheiden, **was bleiben muss**: Mitgliederdaten, Chats, Termine. Die App exportiert nur die Daten
einzelner Personen (Ich › Meine Daten herunterladen), nicht die des ganzen Vereins; dessen Sicherung ist ein Backup
(verschlüsselt, mit dem Schlüssel aus dem Passwortmanager lesbar).

## 1. Letztes Backup und Aufbewahrung

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./backup.sh                 # letztes Backup, mit Kopie im Objektspeicher
cp -r /var/backups/clubforge/clubforge-<Zeitstempel> /sicherer/ort/
```

Entscheiden, ob und wie lange das Backup aufbewahrt wird (Datenschutz: nur solange es einen Zweck gibt) und wann es samt
Schlüssel gelöscht wird.

## 2. Dienste und Daten auf dem Server entfernen

```bash
cd /opt/clubforge/deploy
./plugin.sh list                              # Dienste von Plugins laufen eigenständig, jeden zuerst entfernen:
# ./plugin.sh remove <id> --delete-data
docker compose down -v --remove-orphans       # stoppt alles und LÖSCHT die Volumes (Datenbank, Schlüssel, Zertifikate)
docker image rm $(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '/clubforge:|^clubforge:') 2>/dev/null
sudo systemctl disable --now clubforge-backup.timer
sudo rm -f /etc/systemd/system/clubforge-backup.{service,timer} && sudo systemctl daemon-reload
sudo rm -rf /opt/clubforge /var/backups/clubforge /root/clubforge-src /root/install.sh /root/install.sh.sha256 /root/clubforge-install.sh \
  /root/clubforge-backup-key.txt /root/clubforge-erste-anmeldung.txt /var/log/clubforge-install.log
sudo userdel -r clubforge
```

`down -v` ist **nicht umkehrbar**. Ohne `-v` bleiben die Volumes (und damit die Datenbank) erhalten.

Firewall und Automatik-Updates des Servers bleiben gesetzt; sie schaden nicht. Wer den Server weiterverwendet, kann `ufw` anpassen.

## 3. Server und Zusatzdienste kündigen

- **Mit OpenTofu angelegt**: im Vorlagen-Verzeichnis `tofu destroy`. Das entfernt Server, Firewall, IP-Adresse und DNS-Einträge,
  die OpenTofu angelegt hat. Reservierte IP-Adressen und Volumes, die nicht zu Tofu gehören, in der Konsole prüfen.
- **Von Hand angelegt**: Server in der Konsole löschen. Danach prüfen, ob **feste IP-Adressen**, **Volumes**, **Snapshots** und
  **Server-Backups** des Anbieters mit gelöscht sind (sie laufen sonst weiter und kosten).
- **Backup-Kopien** im Objektspeicher löschen (Bucket leeren und löschen), wenn sie nicht mehr gebraucht werden.
- **DNS-Einträge** `app.`, `sync.` und mit Zitadel `login.` entfernen, damit sie nicht auf eine fremd vergebene IP zeigen.
- **Mailkonto/Zugang** für den Versand widerrufen, **Zugangsdaten** (Objektspeicher, API-Token) löschen.
- **Domain/DNS**, **Überwachung** (Uptime-Check) und **Passwortmanager**-Einträge aufräumen.

## 4. Nachweis

Datum des Abbaus, wer ihn durchgeführt hat und dass Server, Backups und Schlüssel gelöscht sind, in die Dokumentation des
Vereins eintragen (Datenschutz). Hosterseitig ist die Löschung mit Kündigung des Servers erledigt; Details im AV-Vertrag.

## Nur umziehen statt abbauen

Wer den Verein auf einen neuen Server verlegt: [Auf einem neuen Server wiederherstellen](backups.md#auf-einem-neuen-server-totalausfall-umzug).
Den alten Server erst abschalten, wenn der neue läuft und `check.sh` grün ist.
