# Hetzner Cloud

Der Hauptweg: günstig, Standorte in Deutschland (Falkenstein, Nürnberg) und Finnland, Auftragsverarbeitungsvertrag in der
Konsole.

| Was | Vorgabe | Kosten grob |
|---|---|---|
| Server | `cax11` (Ampere arm64, 2 vCPU, 4 GB, 40 GB), Alternative `cx22` (x86) | 4 bis 6 € / Monat |
| Feste IPv4 und IPv6 | Primary IPs, bleiben bei Neubau des Servers | im Serverpreis bzw. gering |
| Firewall | 22 (einschränkbar), 80, 443 | 0 € |
| Server-Backups (optional) | `server_backups = true` | +20 % |
| Volume (optional) | `volume_size_gb = 20` | ca. 0,05 € je GB / Monat |
| DNS (optional) | `dns_zone = "mein-verein.de"` | 0 € |

Verfügbarkeit der Typen und Preise stehen in der Konsole; die Servertypen ändern sich. Ist `cax11` am Standort nicht
bestellbar, einen anderen Standort oder `cx22` nehmen (`server_type`).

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

   Danach die A-Einträge für `app.`, `sync.`, `login.` auf diese IP setzen (oder `dns_zone` setzen, dann legt Schritt 7 sie an)
   und mit `dig +short app.mein-verein.de` prüfen ([DNS](../../../docs/betrieb/dns.md)).

7. **Den Rest anlegen**:

   ```bash
   tofu plan          # genau lesen
   tofu apply
   ```

8. **Warten und beobachten.** Die Installation läuft beim ersten Start (10 bis 20 Minuten):

   ```bash
   $(tofu output -raw installationsprotokoll)
   ```

   Am Ende steht dort der Bericht von `check.sh`. Bricht sie wegen DNS ab, nach dem Setzen der Einträge auf dem Server
   `sudo /root/clubforge-install.sh` ausführen.

9. **Admin-Person und Backup-Schlüssel** (Ausgabe `tofu output naechste_schritte`):

   ```bash
   ssh root@<ipv4> sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.de Vera Vorstand
   ssh root@<ipv4> cat /root/clubforge-backup-key.txt     # in den Passwortmanager, dann die Datei auf dem Server löschen
   ```

   Besser: vorab selbst einen Schlüssel erzeugen und `age_recipient` setzen; dann entsteht keine Schlüsseldatei auf dem Server.

Die Vorlage nimmt auch Vereinsdesign und erste Admin-Person entgegen (`logo`, `color_primary`, `group_one`, `admin_first`, ... in der
`terraform.tfvars.example`); die ausführliche Anleitung dazu steht in
[docs/betrieb/vom-konto-zum-verein.md](../../../docs/betrieb/vom-konto-zum-verein.md).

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
