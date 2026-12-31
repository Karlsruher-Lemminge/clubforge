# Backups und Wiederherstellen

## Was gesichert wird

Täglich um 03:15 Uhr (systemd-Timer `clubforge-backup.timer`, Verzögerung bis 10 Minuten) läuft `deploy/backup.sh`. Es schreibt
nach `/var/backups/clubforge/clubforge-<Zeitstempel>/` drei **verschlüsselte** Dateien, mit Zitadel fünf:

| Datei | Inhalt |
|---|---|
| `clubforge.dump.age` | Datenbank `clubforge` (alle Vereinsdaten) |
| `zitadel.dump.age` | nur mit Zitadel: Datenbank `zitadel` (Anmeldungen, Passwörter, Apps) |
| `api-keys.tar.age` | Schlüsselverzeichnis der API (Token-Signatur, Web-Push-Schlüssel) |
| `zitadel-bootstrap.tar.age` | nur mit Zitadel: Einrichtung (OIDC-Zugangsdaten, Dienstkonten) |
| `config.tar.age` | `deploy/.env` (alle Geheimnisse, auch der Zitadel-Masterschlüssel), `deploy/branding/` (Logos, Schrift) und eigene Caddy-Dateien |
| `MANIFEST.txt` | Zeitpunkt, Stand der Datenbankversion, Prüfsummen (unverschlüsselt, ohne Geheimnisse) |

Nicht gesichert werden außerdem die **Dateien der Anhänge** im Object Storage (siehe [unten](#anhänge-im-object-storage)).
Außerdem nicht gesichert wird, was sich neu aufbauen lässt: der Bucket-Speicher von PowerSync (wird bei der Wiederherstellung aus der
Datenbank neu erzeugt), Images und die Web-App.

**Sync-Speicher verdichten:** Im Anschluss ruft `backup.sh` `deploy/powersync-compact.sh` auf. Das räumt überholte
Einträge im Bucket-Speicher von PowerSync ab (geänderte und gelöschte Zeilen), damit ein neues Gerät beim ersten Abgleich
nur den aktuellen Stand lädt; ohne das wächst der Speicher mit jeder Änderung (im Testverein 60 statt 19 MB je Gerät).
Es läuft im Betrieb, Geräte merken nichts. Scheitert es, bleibt das Backup gültig; `check.sh` meldet, wenn es länger
als drei Tage nicht gelaufen ist.

**Dienste von Plugins:** Ihre Daten kommen als `plugin-<id>.tar.age` dazu, je Dienst bis 2 GB (`BACKUP_PLUGIN_MAX_MB`). Lassen
sie sich nicht lesen oder sind sie größer, meldet `backup.sh` das und sichert alles andere trotzdem. Was fehlt, steht im `MANIFEST.txt`, und `check.sh` weist darauf hin.

Aufbewahrung: **30 Tage** rollierend (`BACKUP_KEEP_DAYS`). Selbstlöschende Nachrichten sind in Backups noch bis zu 30 Tage
nach ihrem Ablauf enthalten (verschlüsselt); das gehört in die Datenschutzhinweise für die Mitglieder.

Den Verlauf der Einstellungen und ihre eigene verschlüsselte Kopie beschreibt
[Einstellungen sichern](einstellungen-sichern.md). Sie ersetzt kein Backup.

## Verschlüsselung und Schlüssel

Verschlüsselt wird mit [age](https://age-encryption.org) für einen **öffentlichen** Schlüssel (`BACKUP_AGE_RECIPIENT=age1...`
in der `.env`). Der Server kann Backups schreiben, aber nicht lesen. Es liegen nie unverschlüsselte Backup-Dateien auf der Platte.

Der **geheime** Schlüssel (`AGE-SECRET-KEY-1...`) gehört in den Passwortmanager des Vereins, mit Zugriff für **zwei** Personen,
und **nicht** auf den Server oder zum Backup-Speicher. Ohne ihn sind alle Backups wertlos; mit ihm kann jeder, der ein Backup
bekommt, alles lesen. Schlüssel selbst erzeugen:

```bash
age-keygen -o schluessel.txt      # schreibt den geheimen Schlüssel, zeigt den öffentlichen ("Public key: age1...")
```

Den öffentlichen Schlüssel in die `.env` eintragen (`BACKUP_AGE_RECIPIENT`), die Datei `schluessel.txt` in den Passwortmanager
und vom Rechner löschen. Schlüssel tauschen (Rotation): neuen Schlüssel erzeugen, `BACKUP_AGE_RECIPIENT` ersetzen; alte
Backups bleiben mit dem alten Schlüssel lesbar, also auch den alten aufbewahren, solange es alte Backups gibt.

## Kopie außerhalb des Servers

Ein Backup auf demselben Server schützt nicht vor dessen Verlust. Deshalb kann `backup.sh` jedes Backup per `rclone` in
S3-kompatiblen Speicher kopieren. In der `.env`:

```
BACKUP_S3_ENDPOINT=https://fsn1.your-objectstorage.com     # Hetzner; AWS: https://s3.eu-central-1.amazonaws.com
BACKUP_S3_REGION=fsn1
BACKUP_S3_BUCKET=mein-verein-backups
BACKUP_S3_PREFIX=clubforge
BACKUP_S3_ACCESS_KEY=...
BACKUP_S3_SECRET_KEY=...
```

| Anbieter | Endpunkt (Beispiel) | Hinweis |
|---|---|---|
| Hetzner Object Storage | `https://fsn1.your-objectstorage.com` | Bucket in einem **anderen Hetzner-Projekt** als der Server anlegen |
| AWS S3 | `https://s3.eu-central-1.amazonaws.com` | Bucket in einer EU-Region, Zugriff per IAM-Benutzer nur auf diesen Bucket |
| Google Cloud Storage | `https://storage.googleapis.com` | Interoperabilitäts-Zugriff (HMAC-Schlüssel) aktivieren |

Empfehlungen: Zugangsdaten, die **schreiben, aber nicht löschen** dürfen, und eine Lebenszyklus-Regel am Bucket (Löschen nach
30 Tagen) statt Aufräumen durch das Skript. Kann das Skript nicht löschen, meldet es das als Warnung, nicht als Fehler.
Optional meldet `BACKUP_HEARTBEAT_URL` (z. B. ein Check bei healthchecks.io) jeden erfolgreichen Lauf; fällt er aus, kommt eine Mail.

## Anhänge im Object Storage

Wer [Anhänge](anhaenge.md) nutzt, hat zwei Teile, die zusammengehören:

| Teil | Wo | Im Backup |
|---|---|---|
| Metadaten (welche Datei, an welchem Beitrag, Name, Typ, Größe; keine Prüfsumme der Datei) | Datenbank `clubforge` | ja |
| Die Dateien selbst | Bucket im Object Storage | **nein** |

Nach einer Wiederherstellung kennt der Server also alle Anhänge, findet die Dateien aber nur, wenn der Bucket noch da ist. Der
Verein sichert den Bucket deshalb selbst:

- **Versionierung** am Bucket einschalten, damit versehentlich oder böswillig gelöschte und überschriebene Dateien zurückkehren,
  und eine **Lebenszyklus-Regel**, die alte Versionen nach einer Frist (z. B. 30 Tage) endgültig entfernt. Was der Anbieter
  dafür bietet (Konsole oder S3-Schnittstelle, z. B. mit `aws s3api` oder `rclone`), beim Anbieter nachlesen.
- Alternativ oder zusätzlich den Bucket regelmäßig in einen zweiten Bucket bei einem anderen Konto oder Anbieter spiegeln
  (`rclone sync`); die Dateien sind dort unverschlüsselt, der Zugang gehört entsprechend geschützt.
- **Eigener Bucket oder eigenes Präfix**, getrennt von den Backup-Kopien (`BACKUP_S3_*`). Die Lebenszyklus-Regel der Backups (Löschen
  nach 30 Tagen) darf nie die Anhänge treffen.
- Die Zugangsdaten des Buckets stehen in der `.env` und damit im Backup. Geht der Bucket verloren, wird er ohne Dateien neu
  angelegt (`python -m clubforge.storage ensure-bucket`); die zugehörigen Anhänge fehlen dann in der App.

Den Zugangsschlüssel für Anhänge so berechtigen, dass er nur diesen Bucket lesen, schreiben und löschen kann.

## Von Hand sichern und prüfen

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./backup.sh                 # sofort ein Backup (--no-upload: ohne Objektspeicher)
systemctl list-timers clubforge-backup.timer  # nächster Lauf
journalctl -u clubforge-backup.service -n 50  # Protokoll
sudo -u clubforge ./check.sh                  # Abschnitt "Backup": letztes erfolgreiches Backup < 36 h
sudo -u clubforge ./powersync-compact.sh      # Sync-Speicher sofort verdichten (sonst täglich nach dem Backup)
```

## Restore-Test (vierteljährlich)

Ein Backup, das nie zurückgespielt wurde, ist nur eine Hoffnung. `restore.sh --verify` (ohne Verzeichnisangabe das neueste Backup) entschlüsselt ein Backup, spielt die
Datenbanken in einen **Wegwerf-Container** ein und zeigt Kennzahlen. Der laufende Betrieb wird nicht berührt.

```bash
# Schlüssel aus dem Passwortmanager vorübergehend in eine Datei (z. B. /dev/shm), danach löschen
install -m 600 /dev/null /dev/shm/age-key.txt && nano /dev/shm/age-key.txt
cd /opt/clubforge/deploy
./restore.sh --identity /dev/shm/age-key.txt --verify /var/backups/clubforge/clubforge-<Zeitstempel>
shred -u /dev/shm/age-key.txt
```

Erwartet: „Restore-Test bestanden“ mit Zahlen für Mitglieder, Termine, Nachrichten und die Datenbankversion. Das Ergebnis mit Datum
in ein Protokoll des Vereins eintragen (wer, welches Backup, Ergebnis). Backups aus dem Objektspeicher vorher herunterladen
(`rclone copy`, S3-Werkzeug des Anbieters); das Verzeichnis muss die `*.age`-Dateien und `MANIFEST.txt` enthalten.

Auch den Schlüssel einmal mit jemand anderem durchspielen: Kommt die zweite Person an ihn heran?

## Wiederherstellen

**Wann:** Datenverlust, defekter Server, Umzug auf einen neuen Server.

### Auf demselben Server (Daten zurücksetzen)

```bash
cd /opt/clubforge/deploy
./restore.sh --identity /dev/shm/age-key.txt /var/backups/clubforge/clubforge-<Zeitstempel>
```

Das Skript fragt nach („ja“ eingeben), hält die Dienste an, spielt die Datenbanken zurück, ersetzt die Schlüsselverzeichnisse,
legt den PowerSync-Speicher neu an und startet alles. Alles seit dem Backup Geschriebene geht verloren.

### Auf einem neuen Server (Totalausfall, Umzug)

1. Neuen Server mieten, **DNS umstellen** auf die neue IP (dieselben Namen!).
2. Backup und Schlüssel bereitlegen (Backup auf den neuen Server kopieren).
3. Installer (`install.sh`, geladen und geprüft wie in der [Installation](installation.md#woher-der-code-kommt) beschrieben) mit Wiederherstellung statt Neuinstallation. Die Version gleich oder neuer als die des Backups wählen (steht in `MANIFEST.txt`):

   ```bash
   sudo bash install.sh --restore /root/clubforge-20261013T031500Z --identity /root/age-key.txt --version 0.2.1
   ```

   Die `.env` (Namen, Passwörter, Zitadel-Masterschlüssel) kommt aus dem Backup; ohne sie wäre die Zitadel-Datenbank nicht
   lesbar. Der Installer richtet Docker, Firewall, Updates und den Backup-Timer ein, spielt das Backup ein, startet den Stack und
   führt `deploy/check.sh` aus. Das Zertifikat holt der neue Server selbst, sobald der DNS stimmt.
4. Ist die Version neuer als das Backup, aktualisiert der Start die Datenbank selbst (Dienst `migrate`).
5. Geräte synchronisieren sich neu, sobald PowerSync den Speicher aufgebaut hat (je nach Datenmenge Minuten);
   `deploy/check.sh --wait 600` wartet darauf und meldet bis dahin einen Fehler.
   Was Geräte nach dem Backup schon gesendet hatten, fehlt auf dem Server und verschwindet beim Abgleich auch vom Gerät.
   Noch nicht Gesendetes bleibt in der Warteschlange und geht danach raus; bezieht es sich auf etwas, das der Server nicht
   mehr kennt, lehnt er es ab.
   War das Gerät beim Einspielen noch nicht fertig mit dem Abgleich seiner letzten Änderung, zeigt es zunächst den alten Stand,
   auch wenn „aktuell“ dasteht. Die App löst das selbst: beim nächsten Öffnen oder, wenn sie offen bleibt, etwa ein bis
   zwei Minuten nach dem Verbinden. App-Versionen ohne diese Korrektur (bis 0.8.1) zeigen den alten Stand, bis die Person
   selbst etwas schreibt oder die App aktualisiert.
