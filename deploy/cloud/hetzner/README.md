# Hetzner Cloud

Der Hauptweg: günstig, Auftragsverarbeitungsvertrag in der Konsole. Voreinstellung und Empfehlung sind die EU-Standorte
Falkenstein, Nürnberg und Helsinki. AMD-Cloud gibt es zusätzlich in Ashburn (Virginia), Hillsboro (Oregon) und Singapur.
Der kleine ARM-Server (CAX11) nur in Deutschland und Finnland.

| Was | Vorgabe | Kosten grob |
|---|---|---|
| Server | `cax11` (Ampere arm64, 2 vCPU, 4 GB, 40 GB), Alternative `cx23` (x86) | 7 bis 8 € / Monat |
| Feste IPv4 und IPv6 | Primary IPs, bleiben bei Neubau des Servers | im Serverpreis bzw. gering |
| Firewall | 22 (einschränkbar), 80, 443 | 0 € |
| Server-Backups (optional) | `server_backups = true` | +20 % |
| Volume (optional) | `volume_size_gb = 20` | ca. 0,05 € je GB / Monat |
| DNS (optional) | `dns_zone = "mein-verein.example"` | 0 € |

Verfügbarkeit der Typen und Preise stehen in der Konsole; die Servertypen ändern sich. `cax11` ist ARM und nur in
Falkenstein, Nürnberg und Helsinki bestellbar; `cx23` (x86) nur in Deutschland und Finnland. In Ashburn, Hillsboro und Singapur gibt es nur
AMD-Cloud: dort einen AMD-Typ nehmen, nicht `cax11` (`server_type`).

## Schritt für Schritt

1. **Konto und Projekt** bei [console.hetzner.cloud](https://console.hetzner.cloud/) anlegen. Für den Server ein eigenes Projekt
   verwenden; Object Storage für Backups am besten in einem **zweiten** Projekt.
2. **API-Token** (Lesen und Schreiben): Projekt, Sicherheit, API-Tokens. Nicht in Dateien schreiben:

   ```bash
   export TF_VAR_hcloud_token='...'
   ```

3. **AVV abschließen** (Konsole, Auftragsverarbeitung), siehe [Datenschutz](../../../docs/betrieb/datenschutz.md).
4. **OpenTofu installieren** (`brew install opentofu` oder [opentofu.org](https://opentofu.org/docs/intro/install/)).
5. Werte eintragen:

   ```bash
   cd deploy/cloud/hetzner
   cp terraform.tfvars.example terraform.tfvars
   $EDITOR terraform.tfvars          # Namen, E-Mail, Vereinsname, SSH-Schlüssel; ssh_allowed_cidrs einschränken
   ```

6. **Erst die feste IP**, damit der DNS vor dem Start steht:

   ```bash
   tofu init
   tofu apply -target=hcloud_primary_ip.v4
   tofu output ipv4
   ```

   Danach die A-Einträge für `app.` und `sync.` (mit Zitadel auch `login.`) auf diese IP setzen (oder `dns_zone` setzen, dann legt Schritt 7 sie an)
   und mit `dig +short app.mein-verein.example` prüfen ([DNS](../../../docs/betrieb/dns.md)).

7. **Den Rest anlegen**:

   ```bash
   tofu plan          # genau lesen
   tofu apply
   ```

8. **Warten und beobachten.** Die Installation läuft beim ersten Start (wenige Minuten):

   ```bash
   $(tofu output -raw installationsprotokoll)
   ```

   Am Ende steht dort der Bericht von `check.sh`. Bricht sie wegen DNS ab, nach dem Setzen der Einträge auf dem Server
   `sudo /root/clubforge-install.sh` ausführen.

9. **Admin-Person und Backup-Schlüssel** (Ausgabe `tofu output naechste_schritte`):

   ```bash
   ssh root@<ipv4> sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.example Vera Vorstand
   ssh root@<ipv4> cat /root/clubforge-backup-key.txt     # in den Passwortmanager, dann die Datei auf dem Server löschen
   ```

   Besser: vorab selbst einen Schlüssel erzeugen und `age_recipient` setzen; dann entsteht keine Schlüsseldatei auf dem Server.

Die Vorlage nimmt auch Vereinsdesign und erste Admin-Person entgegen (`logo`, `color_primary`, `group_one`, `admin_first`, ... in der
`terraform.tfvars.example`); die ausführliche Anleitung dazu steht in
[docs/betrieb/vom-konto-zum-verein.md](../../../docs/betrieb/vom-konto-zum-verein.md).

## Object Storage für Anhänge (optional)

Fotos, Dokumente und GPX-Strecken liegen im Object Storage; ohne ihn gibt es keine Anhänge, alles andere läuft
([docs/betrieb/anhaenge.md](../../../docs/betrieb/anhaenge.md)). Die Vorlage legt den Bucket **nicht** an (Object Storage
verwaltet Hetzner getrennt vom Server, in der Konsole bzw. über die S3-Schnittstelle). Bucket und Zugangsschlüssel entstehen von Hand:

1. Konsole, Projekt, **Object Storage, Bucket erstellen**: Standort in der EU (`fsn1`, `nbg1`, `hel1`). Object Storage gibt es nicht in den USA. Name z. B.
   `mein-verein-anhaenge`, privat. Ein eigener Bucket, nicht der der Backups.
2. **Sicherheit, S3-Zugangsdaten, Zugangsdaten erstellen**: Access Key und Secret Key (der Secret Key erscheint nur einmal) in den
   Passwortmanager.
3. In der `terraform.tfvars` eintragen (Endpunkt = `https://<Standort>.your-objectstorage.com`):

   ```
   s3_endpoint   = "https://fsn1.your-objectstorage.com"
   s3_region     = "fsn1"
   s3_bucket     = "mein-verein-anhaenge"
   s3_access_key = "ACCESS-KEY"
   s3_prefix     = "anhaenge"     # optional
   ```

4. **Secret Key:** Variable `s3_secret_key` (sensitiv, am besten `export TF_VAR_s3_secret_key=…`) reicht ihn ins user-data durch; dort
   ist er beim Anbieter und auf dem Server lesbar. Sicherer: weglassen und nach der Installation `CF_S3_SECRET_KEY=…` in
   `/opt/clubforge/deploy/.env` ergänzen, dann `docker compose up -d api worker`.
5. Prüfen: `sudo -u clubforge /opt/clubforge/deploy/check.sh`, Abschnitt „Anhänge (Object Storage)“.

Den Bucket später nachzurüsten geht ohne Neubau des Servers: Werte direkt in die `.env` eintragen (ein `tofu apply` ändert das
user-data eines laufenden Servers nicht, siehe oben).

## Hinweise

- **IPv6:** Der Server bekommt eine IPv6-Adresse (`tofu output ipv6`). Die Vorlage setzt nur A-Einträge. Einen AAAA-Eintrag nur
  setzen, wenn ihr sicher seid ([DNS](../../../docs/betrieb/dns.md#ipv6)).
- **Volume:** Mit `volume_size_gb` entsteht ein Zusatz-Volume (`/mnt/HC_Volume_<id>`, Ausgabe `volume_mount`). Es dient z. B. für lokale
  Backups: `BACKUP_DIR=/mnt/HC_Volume_<id>/backups` in `deploy/.env` setzen und das Verzeichnis dem Benutzer `clubforge`
  übergeben. Das Volume ist nicht verschlüsselt.
- **Änderungen** an `user_data`, SSH-Schlüssel und Image löst `tofu apply` nicht als Neubau des laufenden Servers aus
  (`ignore_changes`); der Server ist kein Wegwerfgerät, seine Daten liegen darauf.
- **Server-Backups** von Hetzner (`server_backups`) sind ein Image des ganzen Servers; sie ersetzen nicht das verschlüsselte
  Backup von clubforge ([Backups](../../../docs/betrieb/backups.md)).
- **Abbau:** `tofu destroy` löscht Server, IPs, Firewall, Volume und DNS-Einträge dieser Vorlage
  ([Deinstallation](../../../docs/betrieb/deinstallation.md)).
