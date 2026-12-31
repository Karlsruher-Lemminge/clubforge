# Anhänge (Object Storage)

Fotos, Dokumente und GPX-Strecken an Beiträgen, Terminen und Nachrichten liegen nicht in der Datenbank, sondern in einem
**Object Storage** (S3-kompatibel). Er ist **optional**: Ohne ihn läuft clubforge unverändert, nur gibt es keine Anhänge.

## Ohne Object Storage

Ist `CF_S3_ENDPOINT` in der `.env` leer (oder fehlen Bucket und Zugangsdaten), meldet der Server im Instanz-Manifest
(`/.well-known/clubforge.json`), dass es keine Anhänge gibt. Die App blendet die Knöpfe dazu aus; alles andere funktioniert wie
bisher. Nachrüsten geht jederzeit: Werte eintragen, `docker compose up -d --force-recreate api worker`. Bereits vorhandene
Inhalte bleiben unberührt.

## Die Einstellungen

Alle in `/opt/clubforge/deploy/.env`. Der Installer schreibt sie als auskommentierte Vorlage; `install.sh` und die
Anbieter-Vorlagen setzen sie auf Wunsch gleich ([Installation](installation.md)).

| Variable | Bedeutung |
|---|---|
| `CF_S3_ENDPOINT` | Adresse des Object Storage, z. B. `https://fsn1.your-objectstorage.com`. **Leer = keine Anhänge.** |
| `CF_S3_REGION` | Region, z. B. `fsn1` (Hetzner) oder `eu-central-1` (AWS) |
| `CF_S3_BUCKET` | Name des Buckets, nur für Anhänge |
| `CF_S3_ACCESS_KEY`, `CF_S3_SECRET_KEY` | Zugangsschlüssel (nur für diesen Bucket berechtigt) |
| `CF_S3_PREFIX` | Optional: Unterordner im Bucket, falls der Bucket noch anderes enthält |
| `CF_S3_PRESIGN` | `true` (Standard): Geräte laden Dateien direkt vom Object Storage über kurz gültige, vorsignierte Adressen. `false`: Die API reicht die Dateien durch. |

`CF_S3_PRESIGN=true` ist richtig, wenn der Endpunkt aus dem Internet erreichbar ist (Hetzner, AWS, Google). `false` braucht ihr nur,
wenn die Geräte den Endpunkt nicht erreichen, etwa beim internen VaultS3 im Testsystem. Hochgeladen wird immer über die API; sie
prüft Rechte und Größe und bereinigt die Dateien (siehe [Datenschutz](datenschutz.md#anhänge)).

**Eigener Bucket oder mindestens eigenes Präfix**, getrennt von den Backups (`BACKUP_S3_*`). Backups gehören nie in denselben
Bucket-Bereich wie Anhänge: Aufräumregeln und Zugriffsrechte der beiden sind verschieden.

## Hetzner Object Storage, Schritt für Schritt

1. In der [Hetzner-Konsole](https://console.hetzner.cloud/) das Projekt öffnen, **Object Storage**, **Bucket erstellen**. Standort
   in der EU wählen (Falkenstein `fsn1`, Nürnberg `nbg1`, Helsinki `hel1`), Namen vergeben (er ist weltweit eindeutig, z. B.
   `mein-verein-anhaenge`), Sichtbarkeit **privat** lassen.
2. **Sicherheit, S3-Zugangsdaten, Zugangsdaten erstellen.** Access Key und Secret Key erscheinen **einmal**: sofort in den
   Passwortmanager. Die Zugangsdaten gelten für alle Buckets des Projekts. Wer Anhänge und Backups strikt trennen will, legt den
   Backup-Bucket in einem zweiten Projekt an (wie in [Backups](backups.md#kopie-außerhalb-des-servers) empfohlen).
3. In die `.env` eintragen (Endpunkt = `https://<Standort>.your-objectstorage.com`):

   ```
   CF_S3_ENDPOINT=https://fsn1.your-objectstorage.com
   CF_S3_REGION=fsn1
   CF_S3_BUCKET=mein-verein-anhaenge
   CF_S3_ACCESS_KEY=...
   CF_S3_SECRET_KEY=...
   CF_S3_PRESIGN=true
   ```

4. Übernehmen und prüfen:

   ```bash
   cd /opt/clubforge/deploy
   docker compose up -d --force-recreate api worker
   sudo -u clubforge ./check.sh                    # Abschnitt "Anhänge (Object Storage)"
   ```

Bei einer Neuinstallation mit dem Installer gleich mitgeben:

```bash
export CF_S3_SECRET_KEY='...'
sudo -E ./install.sh --app ... --s3-endpoint https://fsn1.your-objectstorage.com --s3-region fsn1 \
     --s3-bucket mein-verein-anhaenge --s3-access-key ...
```

Mit OpenTofu setzt ihr `s3_endpoint`, `s3_region`, `s3_bucket`, `s3_access_key` und `s3_prefix` in der `terraform.tfvars`
([deploy/cloud/](../../deploy/cloud/README.md)). Den Secret Key besser **nicht** durchreichen: das user-data ist beim Anbieter
und auf dem Server lesbar. Stattdessen nach der Installation in die `.env` eintragen und `docker compose up -d` ausführen.

## Andere S3-kompatible Anbieter

| Anbieter | Endpunkt (Beispiel) | Hinweis |
|---|---|---|
| AWS S3 | `https://s3.eu-central-1.amazonaws.com` | Bucket in einer EU-Region, IAM-Benutzer nur mit Lese-, Schreib- und Löschrecht auf diesen Bucket |
| Google Cloud Storage | `https://storage.googleapis.com` | Interoperabilitäts-Zugriff mit HMAC-Schlüssel eines Dienstkontos |
| MinIO, Garage, Ceph u. ä. | eigene Adresse | Dienst muss S3-Signatur v4 und vorsignierte GET-Adressen beherrschen |

Regel für alle: Region in der EU, privater Bucket, Zugangsschlüssel nur für diesen Bucket, Auftragsverarbeitung mit dem
Anbieter ([Datenschutz](datenschutz.md#1-auftragsverarbeitung-avv-mit-dem-hoster)).

## Testsystem: VaultS3

`gen-env.sh <hostname>` (Testmodus) schaltet standardmäßig den Compose-Dienst `s3` ein ([VaultS3](https://github.com/eniz1806/vaults3),
Profil `s3`): `COMPOSE_PROFILES=s3`, `CF_S3_ENDPOINT=http://s3:9000`, Bucket `clubforge-files`, zufällige Zugangsdaten und
`CF_S3_PRESIGN=false`. Der Dienst veröffentlicht keinen Port, die API reicht die Dateien durch. Die API legt den Bucket beim
Start an. Mit `CF_S3=off ./gen-env.sh <hostname>` bleibt der Block auskommentiert, dann gibt es keine Anhänge.

VaultS3 ist für Demo und Entwicklung gedacht, nicht für den Vereinsbetrieb. Einen vorhandenen Testaufbau ohne Anhänge rüstet ihr
nach, indem ihr die Zeilen aus dem auskommentierten Block der `.env` einschaltet und `docker compose up -d` ausführt.

## Prüfen

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./check.sh
```

`check.sh` ruft bei gesetztem `CF_S3_ENDPOINT` `python -m clubforge.storage check` im Dienst `api` auf: Es schreibt ein
Testobjekt, liest es zurück und löscht es wieder. Ohne Object Storage steht dort „Anhänge: nicht eingerichtet“ als Hinweis, kein
Fehler. Einzeln, mit der Meldung im Klartext (Exit-Code 0 = in Ordnung, 1 = Fehler, 2 = nicht eingerichtet):

```bash
docker compose exec -T api python -m clubforge.storage check
docker compose exec -T api python -m clubforge.storage ensure-bucket     # legt den Bucket an, falls er fehlt (idempotent)
```

Typische Fehler: falscher Standort im Endpunkt, Bucket-Name vertippt oder nicht angelegt, Secret Key mit Leerzeichen oder
Anführungszeichen kopiert, Uhr des Servers geht falsch (Signaturen sind zeitabhängig; `timedatectl`), ausgehender HTTPS-Verkehr
gesperrt.

## Sichern und aufräumen

Das Backup von clubforge enthält die Datenbank mit den Metadaten der Anhänge, **nicht** die Dateien im Bucket. Wie ihr den
Bucket absichert, steht in [Backups](backups.md#anhänge-im-object-storage).

Der Worker löscht Dateien entfernter Anhänge (Nachrichten nach 30 Tagen, sonst sofort) und Uploads, die nie angehängt
wurden, nach 7 Tagen. Scheitert das Löschen einer Datei (Speicher kurz nicht erreichbar), bleibt sie für den nächsten Lauf
stehen; im Log steht „Datei … nicht gelöscht“.

## Grenzen und Schutz

- Dateien bis 20 MB, Bilder bis 10 MB und 25 Megapixel; der Server bearbeitet höchstens zwei Bilder gleichzeitig.
- Je Person höchstens 50 Uploads bzw. 200 MB in 24 Stunden, die noch an nichts hängen (sonst `429`). Anhängen gibt das
  Kontingent frei.
- **Speicher je Person**: 2 GB, einstellbar von 1 bis 1000 GB unter Verwaltung › Standardwerte › Dateien (gilt sofort, ohne
  Neustart). Es zählt alles zusammen, was die Person hochgeladen hat, gleich welche Art und Qualität und auch das
  Profilbild; Gelöschtes zählt, bis die Datei endgültig entfernt ist. Nicht gezählt werden die kleinen Vorschaubilder.
  Verkleinern löscht nichts: Wer darüber liegt, kann erst wieder hochladen, wenn genug frei ist. Vor dem Erhöhen den Platz
  im Object Storage prüfen.
- Bilder werden auf 2048 Pixel verkleinert (meist einige Hundert KB). Nur wer am Bild „Originalgröße“
  einschaltet (Chat, Neuigkeiten, Termine), legt zusätzlich die volle Auflösung ab, bis rund 10 MB je Bild; sie zählt mit.
- Der Typ wird am Inhalt erkannt, die Endung des Dateinamens passt der Server an. GPX-Dateien werden immer neu geschrieben;
  was kein GPX ist oder mehr als 100.000 Punkte hat, lehnt er ab.
- Zum Anzeigen ausgeliefert werden nur die verkleinerten Bilder (WebP) und umgewandelte Videos (MP4), alles andere, auch
  Originale, als Download mit dem erkannten Typ. Reicht
  die API die Dateien durch (`CF_S3_PRESIGN=false`), sendet sie zusätzlich `X-Content-Type-Options: nosniff` und eine
  Content-Security-Policy ohne Skripte; bei vorsignierten Adressen sind Typ und Download in der Signatur festgelegt.
- Videos: siehe [unten](#videos-im-chat-dienst-video).

## PDF-Vorschau (Dienst `pdfrender`)

PDF-Anhänge zeigen ihre erste Seite. Gerendert wird sie im Compose-Dienst `pdfrender`: dasselbe Image wie API und Worker,
aber ohne Netz, ohne Zugangsdaten, mit schreibgeschütztem Dateisystem, ohne Rechte und unter eigenem Benutzer. Ein
bösartiges PDF erreicht dort weder Datenbank noch Speicher noch das Internet. Der Worker legt die Datei in ein gemeinsames
tmpfs-Volume, `pdfrender` legt das Bild zurück.

Läuft `pdfrender` nicht, gibt es keine neuen Vorschauen; alles andere läuft weiter. Der Worker schreibt dann einmal „PDF-Vorschau
aus: Dienst pdfrender läuft nicht“ ins Log, `check.sh` meldet es im Abschnitt „Anhänge“. Starten mit
`docker compose up -d pdfrender`; offene Vorschauen holt der Worker danach nach.

## Videos im Chat (Dienst `video`)

Mitglieder können kurze Videos in den Chat stellen. Der Server wandelt jedes in ein Format um, das alle Geräte abspielen
(MP4, H.264, höchstens 720p und 30 Bilder je Sekunde), und entfernt dabei Aufnahmeort und Gerätedaten. Das Original wird
danach gelöscht. **Standardmäßig ist das aus**, weil es Rechenzeit und Speicher braucht. Einschalten in zwei Schritten:

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./videos.sh              # Dienst einrichten; --cpus 1.5 begrenzt die Kerne selbst
```

Danach schaltet ein Vereins-Admin **Verwaltung › Module › Videos** ein. Solange der Dienst nicht läuft, lässt sich das Modul
nicht einschalten, die Verwaltung nennt den Grund.

| Einstellung | Wo | Standard |
|---|---|---|
| Höchstdauer | Verwaltung › Standardwerte › Videos | 30 Sekunden (10 bis 300) |
| Gleichzeitig umwandeln | ebenda | 1 (bis 4) |
| Kerne für den Dienst | `CF_VIDEO_CPUS` in `.env`, setzt `videos.sh` | höchstens zwei, einer bleibt für den Rest frei |
| Arbeitsspeicher für den Dienst | `CF_VIDEO_MEM` in `.env` | `2g`; ein 4K-Video braucht rund 400 MB |

- **Dauer**: Das Umwandeln läuft im Hintergrund, der Chat zeigt so lange „Video wird umgewandelt“. Datenbank und API gehen
  bei der Rechenzeit vor. Weitere Videos warten in der Schlange.
- **Größe**: Die Quelle darf je nach Höchstdauer 200 MB bis 1 GB groß sein (bei 30 Sekunden 600 MB). So viel Platz braucht
  der Server beim Umwandeln je Video vorübergehend auf der Platte (Volume `video`). Im Object Storage bleibt nur das
  Ergebnis; es zählt zum Speicher der Person.
- **Eigener Reverse Proxy** vor Caddy: Er muss Uploads bis 1,1 GB auf `/api/v1/files/videos` durchlassen, ohne sie erst
  ganz zwischenzuspeichern.
- **Abschottung** wie bei `pdfrender`: ohne Netz, ohne Zugangsdaten, schreibgeschützt, ohne Rechte, eigener Benutzer.
  ffmpeg steckt in einem eigenen Image (Tag `<Version>-video`, rund 450 MB), das nur zieht, wer Videos einrichtet;
  `update.sh` aktualisiert es mit.
- **Ausfall**: Läuft der Dienst nicht, bietet die App keine Videos an, wartende wandelt er nach dem Start um. `check.sh`
  meldet es im Abschnitt „Anhänge“; starten mit `docker compose up -d video`.
- **Wieder abschalten**: `./videos.sh --remove`. Vorhandene Videos bleiben abspielbar.
- **Zurück auf 0.8.0**: `update.sh --rollback --downgrade` löscht alle Videos endgültig ([Rückweg](updates.md#rückweg)).
