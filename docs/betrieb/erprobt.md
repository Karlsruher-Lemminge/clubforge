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

## 23.12.2026: Update von 0.7.0 auf 0.8, zurück und Wiederherstellung (lokal, abgeschottete Installation)

Das veröffentlichte 0.7.0 im Betrieb mit öffentlichen Adressen (Docker in Docker, arm64), Testverein mit 400 Mitgliedern und
100.000 Nachrichten. 0.8 war der Stand vor dem Release. Nach jedem Schritt verglichen: Zahl der Mitglieder, Nachrichten und Zusagen,
Prüfsummen über die Inhalte, laufende Images, Datenbankversion, Sync-Regeln und Caddyfile im Dienst.

| | |
|---|---|
| `update.sh` | Beim ersten Aufruf bricht das Skript von 0.7.0 mit `tar: Cannot unlink` ab, die Installation läuft unverändert weiter. Derselbe Befehl noch einmal: 0.8 läuft, `check.sh` in Ordnung, keine Daten verändert. Dauer 48 Sekunden mit Backup |
| `--rollback` ohne Angabe | bricht ab und nennt beide Wege, nichts verändert |
| `--rollback --downgrade` | zurück auf 0.7.0 in 40 Sekunden, alle Daten erhalten, danach erneutes Update auf 0.8 |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach genau der Stand vor dem Update, Änderungen seit dem Backup sind wie angekündigt weg |

Dazu eine Testinstanz auf einem Raspberry Pi (arm64, 8 GB RAM, eigene `compose.yaml`, 80 fiktive Mitglieder) von 0.6.1 auf 0.8 gebracht:
Migrationen 0046 bis 0054 liefen durch, Inhalte gleich, der Sync war nach etwa 10 Sekunden neu aufgebaut.

## 25.12.2026: Update von 0.8.0 auf 0.8.1, zurück, Wiederherstellung und Videos (lokal, abgeschottete Installation)

Das veröffentlichte 0.8.0 im Betrieb mit öffentlichen Adressen (Docker in Docker, arm64, ohne Zitadel), Testverein mit 400 Mitgliedern
und 100.000 Nachrichten. 0.8.1 war der Stand kurz vor dem Release, aus einer lokalen Registry. Nach jedem Schritt verglichen: Zahl der
Mitglieder, Nachrichten und Zusagen, Prüfsummen über die Inhalte, laufende Images, Datenbankversion, Sync-Regeln und Caddyfile im Dienst.

| | |
|---|---|
| `update.sh` | 0.8.1 läuft, `check.sh` in Ordnung, keine Daten verloren (nur abgelaufene selbstlöschende Nachrichten sind weg). Sitzungen gelten weiter, Anmeldung per Mail und Sync gehen. 47 bis 81 Sekunden mit Backup. Ohne eingerichtete Videos kommt kein neuer Dienst dazu |
| `--rollback --downgrade` | zurück auf 0.8.0 in 45 Sekunden, danach erneutes Update auf 0.8.1. Vorhandene Videos löscht dieser Weg endgültig, auch im Objektspeicher; alles andere bleibt. Die Warnung davor kam erst nach diesem Lauf ins Skript und ist nur mit nachgestelltem Docker geprüft |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach der Stand vor dem Update. Einer von drei Browsern zeigte weiter den alten Stand, bis die Person selbst etwas schrieb |
| Videos | `videos.sh`, Modul eingeschaltet, Testvideo 1080p mit 60 Bildern je Sekunde: nach 3 Sekunden MP4 (H.264, 720p, 30 Bilder), Aufnahmeort und Gerätedaten entfernt. Spielt und springt in Chrome mit `CF_S3_PRESIGN=false` und `true` (VaultS3). Nach `--remove` bleiben vorhandene abspielbar |

## 25.12.2026: Update von 0.8.1 auf 0.8.2, zurück und Wiederherstellung (lokal, abgeschottete Installation)

Das veröffentlichte 0.8.1 im selben Aufbau wie beim vorigen Lauf, mit demselben Testverein und denselben Vergleichen. 0.8.2 war der
Stand vor dem Release, aus einer lokalen Registry.

| | |
|---|---|
| `update.sh` | 0.8.2 läuft, `check.sh` in Ordnung, Mitglieder, Nachrichten, Zusagen und Anhänge unverändert (nur zwei abgelaufene selbstlöschende Nachrichten sind weg). 66 bis 75 Sekunden mit Backup |
| `--rollback` ohne Angabe | bricht ab und nennt beide Wege, nichts verändert |
| `--rollback --downgrade` | zurück auf 0.8.1 in 41 Sekunden, alle Daten erhalten, danach erneutes Update auf 0.8.2 |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach genau der Stand vor dem Update |

## 26.12.2026: Update von 0.8.2 auf 0.8.3, zurück und Wiederherstellung (lokal, abgeschottete Installation)

Beide Versionen waren der Stand vor dem Release, aus einer lokalen Registry; Aufbau, Testverein und Vergleiche wie beim vorigen Lauf.

| | |
|---|---|
| `update.sh` | 0.8.3 läuft, `check.sh` in Ordnung, Mitglieder, Nachrichten, Zusagen und Anhänge unverändert (nur zwei abgelaufene selbstlöschende Nachrichten sind weg). 61 bis 64 Sekunden mit Backup |
| `--rollback` ohne Angabe | bricht ab und nennt beide Wege, nichts verändert |
| `--rollback --downgrade` | zurück auf 0.8.2 in 46 Sekunden, alle Daten erhalten, danach erneutes Update auf 0.8.3 |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach genau der Stand vor dem Update |

## 26.12.2026: Update von 0.8.3 auf 0.8.4, zurück und Wiederherstellung (lokal, abgeschottete Installation)

Wieder der Stand vor dem Release aus einer lokalen Registry; Aufbau, Testverein und Vergleiche wie zuvor.

| | |
|---|---|
| `update.sh` | 0.8.4 läuft, `check.sh` in Ordnung, Mitglieder, Nachrichten, Zusagen und Anhänge unverändert (nur zwei abgelaufene selbstlöschende Nachrichten sind weg). 49 bis 51 Sekunden mit Backup |
| `--rollback` ohne Angabe | bricht ab und nennt beide Wege, nichts verändert |
| `--rollback --downgrade` | zurück auf 0.8.3 in 41 Sekunden, alle Daten erhalten, danach erneutes Update auf 0.8.4 |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach genau der Stand vor dem Update |

## 26.12.2026: Update von 0.8.4 auf 0.8.5, zurück und Wiederherstellung (lokal, abgeschottete Installation)

Wieder der Stand vor dem Release aus einer lokalen Registry; Aufbau, Testverein und Vergleiche wie zuvor.

| | |
|---|---|
| `update.sh` | 0.8.5 läuft, `check.sh` in Ordnung, Mitglieder, Nachrichten, Zusagen und Anhänge unverändert (nur zwei abgelaufene selbstlöschende Nachrichten sind weg). 46 Sekunden mit Backup, beim ersten Mal mit dem Laden des Images 83 |
| `--rollback` ohne Angabe | bricht ab und nennt beide Wege, nichts verändert |
| `--rollback --downgrade` | zurück auf 0.8.4 in 39 Sekunden, alle Daten erhalten, danach erneutes Update auf 0.8.5 |
| `--rollback --with-backup`, `restore.sh` | `--verify` bestanden; danach genau der Stand vor dem Update |

## Noch nicht auf echter Hardware erprobt

- `update.sh` auf einem Hetzner-Server (folgt mit dem nächsten Release, für ein Update braucht es eine zweite veröffentlichte Version).
- Ziehen aus GHCR (Docker Hub ist erprobt).
- Upload der Backups in S3-kompatiblen Speicher.
- Die Vorlagen für AWS und Google Cloud (geprüft mit `tofu validate`, nicht ausgeführt).
- Wiederherstellung auf einem neuen Server (`install.sh --restore`).
