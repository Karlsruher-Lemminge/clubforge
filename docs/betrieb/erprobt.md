# Erprobt

Was auf echter Hardware getestet wurde, mit Datum und Ergebnis. Was fehlt, ist unten genannt.

## 14.10.2026 (erster Lauf): Hetzner Cloud, OpenTofu-Vorlage, Installer mit Git

| | |
|---|---|
| Server | Hetzner Cloud **CAX11** (2 vCPU arm64, 4 GB RAM), Ubuntu 24.04, Falkenstein |
| Aufbau | OpenTofu-Vorlage `deploy/cloud/hetzner` (Primary IPv4 und IPv6, Firewall, SSH-Schlüssel); DNS A und AAAA für die drei Namen |
| Installer | Docker, Firewall, Sicherheitsupdates, Benutzer, `.env`, Backup-Timer 03:15, Bau und Start: komplett durchgelaufen |
| `check.sh` | alles in Ordnung; echte Let's-Encrypt-Zertifikate für alle drei Namen, Port 80 leitet auf 443 weiter, Version 0.1.0, Datenbankversion 0013 |
| Dauer | vom Booten bis zum grünen `check.sh` unter 20 Minuten, einschließlich des Baus auf dem Server (mit fertigen Images entfällt der Bau) |
| Admin | `admin.sh` legte Mitglied und Zitadel-Konto an |
| Backup | `backup.sh`: 6 verschlüsselte Dateien, 676 KB; `restore.sh --verify` bestanden (Wegwerf-Postgres) |
| Ressourcen im Betrieb | Arbeitsspeicher etwa 1,2 von 3,8 GB belegt, Platte 22 % von 40 GB |

Bei dem Lauf gefunden und behoben: Der Installer brach beim Erzeugen des Backup-Schlüssels still ab (`age-keygen -o` gegen eine
schon angelegte Datei). Seitdem schreibt er den Schlüssel per Umleitung.

## 14.10.2026 (zweiter Lauf): Release 0.1.1 aus Docker Hub, Vereinsmarke, nur cloud-init

Genau nach [Vom leeren Konto zum laufenden Vereinsserver](vom-konto-zum-verein.md): Vorlagen per `docker cp` aus dem veröffentlichten
Image geholt, `terraform.tfvars` ausgefüllt, `tofu apply`. Danach keine Handgriffe auf dem Server; cloud-init lud `install.sh` von der
Projektseite (Prüfsumme geprüft) und zog das Image `docker.io/cygnusbn/clubforge:0.1.1`. Kein Git, kein Zugang zum Repository.

| | |
|---|---|
| Server | Hetzner Cloud **CAX11** (2 vCPU arm64, 4 GB RAM), Ubuntu 24.04, Falkenstein |
| Vereinsmarke | fiktiver Verein „Radtreff Beispiel“: Kurzname, Logo für hellen und dunklen Grund und Favicon per https-Adresse, drei Farben, Begriff „Treff/Treffs“, erste Admin-Person |
| Dauer | `tofu apply` bis grünes `check.sh` etwa **2,5 Minuten** (kein Bau auf dem Server) |
| `check.sh` | alles in Ordnung: Image und laufende Version 0.1.1, echte Let's-Encrypt-Zertifikate für alle drei Namen, Port 80 leitet auf 443 weiter |
| Design | Web-App und Zitadel-Anmeldeseite zeigen Logo und Farben des Vereins, die App-Texte sagen „Treffs“ |
| Admin | vom Installer angelegt; Einmalpasswort nur in `/root/clubforge-erste-anmeldung.txt` (nur root), nicht in Logs; auch der Backup-Schlüssel steht in keinem Log |
| Backup | `backup.sh`: 768 KB; `restore.sh --verify` ohne Verzeichnisangabe (neuestes Backup) bestanden |
| Ressourcen im Betrieb | Arbeitsspeicher etwa 1,3 von 3,8 GB belegt, Platte 16 % von 40 GB; Image 797 MB |

## Mit dem fertigen Image (lokal erprobt, 14.10.2026)

Lokal in Docker durchgespielt (Teile davon inzwischen auch auf Hetzner, siehe zweiter Lauf):

- Stack nur aus dem Image gestartet (kein Bau), `check.sh` grün; Image für `linux/arm64` nativ und `linux/amd64` gebaut.
- Zwei verschiedene Vereinsmarken aus demselben Image (Name, Farben, Logo, Begriffe): Web-App und Zitadel-Anmeldeseite folgen dem Verein;
  `branding.sh` im laufenden Betrieb geändert.
- `update.sh` von 0.1.0 auf 0.1.1 und mit `--rollback` zurück (eigene `.env`, `caddy/extra/` und Logos blieben).
- Server-Tests (244) und End-zu-Ende-Tests (42) gegen den Stack aus dem Image.

## Noch nicht auf echter Hardware erprobt

- `update.sh` auf einem Hetzner-Server (folgt mit dem nächsten Release, für ein Update braucht es eine zweite veröffentlichte Version).
- Ziehen aus GHCR (Docker Hub ist erprobt).
- Upload der Backups in S3-kompatiblen Speicher.
- Die Vorlagen für AWS und Google Cloud (geprüft mit `tofu validate`, nicht ausgeführt).
- Wiederherstellung auf einem neuen Server (`install.sh --restore`).
