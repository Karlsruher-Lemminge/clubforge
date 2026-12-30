# Voraussetzungen und Kosten

## Was ihr braucht

| Voraussetzung | Details |
|---|---|
| **Server** | Linux, Debian 12 oder 13 oder Ubuntu 24.04. x86_64 oder arm64. **Mindestens 2 vCPU und 4 GB RAM**, 40 GB Platte. Der Server baut nichts, die Datenbank und PowerSync brauchen aber ihren Platz. |
| **Öffentliche IPv4-Adresse** | Fest (nicht wechselnd). IPv6 ist möglich, siehe [DNS](dns.md#ipv6). |
| **Domain** | Ihr müsst zwei Einträge setzen können (z. B. `app.` und `sync.` unter der Vereins-Domain), mit Zitadel einen dritten (`login.`). |
| **Offene Ports** | 22 (SSH, am besten nur von eurer Adresse), **80** und **443** aus dem Internet. Port 80 braucht Let's Encrypt zur Prüfung, auch wenn danach alles über 443 läuft. |
| **Mail-Zugang (SMTP)** | Nötig für die Anmeldung per Link aus der Mail und für E-Mail-Benachrichtigungen. Ohne ihn kommen Mitglieder nur über Google, Microsoft, einen eigenen Anbieter oder Zitadel hinein. Siehe [Mail](mail.md). |
| **Speicher für Backups** | Optional: S3-kompatibler Objektspeicher (Hetzner, AWS, Google) für Kopien außerhalb des Servers. Ohne ihn liegen Backups nur auf dem Server selbst. |
| **Object Storage für Anhänge** | Optional: S3-kompatibler Speicher (Hetzner, AWS, Google) für Fotos, Dokumente und GPX-Strecken. Ohne ihn läuft alles, nur ohne Anhänge. Eigener Bucket, getrennt von den Backups. Siehe [Anhänge](anhaenge.md). |
| **Platz für Karten** | Optional: Die Kartenkacheln der Region liegen auf dem Server (etwa 1 GB für Baden-Württemberg, 7,4 GB für Deutschland). Ohne sie zeigt die App Strecken als Linie ohne Karte. Siehe [Karten](karten.md). |
| **Mitgliederverwaltung** | Optional: ein API-Schlüssel für easyVerein, eine CSV-Datei aus eurer Mitgliederverwaltung oder ein eigener Dienst. Ohne legt ihr Mitglieder von Hand an. Siehe [Mitgliederquelle](mitgliederquelle.md). |
| **Google Workspace** | Optional: für [Google-Kalender](google-kalender.md), [Google-Gruppen](google-gruppen.md), [Google Drive](google-drive.md) und [Google Meet](videotreffen.md). |
| **Zugang zur Image-Registry** | Docker Hub (`docker.io/clubforgeapp/clubforge`) oder GHCR (`ghcr.io/karlsruher-lemminge/clubforge`) müssen vom Server erreichbar sein. Die Images sind öffentlich, ein Konto braucht es nicht. |
| **Passwortmanager** | Für den Backup-Schlüssel und die `.env`, mit Zugriff für **zwei** Personen. |
| **Zeit** | Etwa 1 Stunde, davon einige Minuten Wartezeit beim ersten Start (Image laden, Zertifikat). |

Auf eurem Rechner: ein SSH-Client. Für die Vorlagen unter `deploy/cloud/` zusätzlich [OpenTofu](https://opentofu.org/)
oder Terraform.

## Kosten (grobe Richtwerte)

Preise ändern sich und hängen von Steuern und Währung ab. Vor der Bestellung beim Anbieter nachsehen; die Zahlen
hier sind Größenordnungen, keine Zusagen.

| Posten | Richtwert |
|---|---|
| **Hetzner Cloud** CAX11 (arm64, 2 vCPU, 4 GB) oder CX23 (x86, 2 vCPU, 4 GB) | ca. 7 bis 8 € im Monat |
| Hetzner: Server-Backups (optional, +20 %) | ca. 1 € im Monat |
| Hetzner Object Storage für Backup-Kopien (optional) | ab ca. 5 € im Monat (Grundpreis) |
| Hetzner Object Storage für Anhänge (optional) | Grundpreis wie oben, Speicher und Datenverkehr nach Verbrauch (Preisliste des Anbieters) |
| **AWS** EC2 t4g.medium mit Elastic IP und 40 GB Platte | ca. 25 bis 35 € im Monat |
| **Google Cloud** e2-medium mit statischer IP und 40 GB Platte | ca. 25 bis 35 € im Monat |
| Domain | ca. 10 bis 15 € im Jahr |
| Zertifikat (Let's Encrypt) | 0 € |
| Software (clubforge, Zitadel, PostgreSQL, Caddy) | 0 € (Open Source) |

Hetzner ist der Hauptweg: günstig, Auftragsverarbeitungsvertrag direkt in der Konsole. Der kleine ARM-Server (CAX11) läuft in Falkenstein, Nürnberg und Helsinki; AMD-Cloud gibt es zusätzlich in Ashburn (Virginia), Hillsboro (Oregon) und Singapur. Object Storage nur in Deutschland und Finnland. Für Vereine in der EU bleiben die europäischen Standorte die Empfehlung. AWS und Google Cloud funktionieren genauso, kosten aber ein Vielfaches.

Nicht in dieser Rechnung: die Konten für die Veröffentlichung der App in den App Stores (Apple Developer Program,
Google Play). Sie sind unabhängig vom Server und stehen in [SPEC-plattform](../spec/docs/SPEC-plattform.md).

## Größe

Die Empfehlung (2 vCPU, 4 GB RAM) trägt einen Verein mit einigen hundert Mitgliedern. Anhänge belegen keinen Platz auf
dem Server (sie liegen im Object Storage), Karten schon:

| Optionaler Dienst | Platte | Arbeitsspeicher |
|---|---|---|
| Anhänge | nichts (Object Storage beim Anbieter, nach Verbrauch) | Bilder wandelt die API beim Hochladen um |
| PDF-Vorschau (Dienst `pdfrender`, läuft immer mit) | nichts (Austausch über ein tmpfs-Volume, höchstens 256 MB) | höchstens 768 MB (`mem_limit`) |
| Videos im Chat (Dienst `video`, [einrichten](anhaenge.md#videos-im-chat-dienst-video)) | Image 450 MB, je Video beim Umwandeln vorübergehend bis 1 GB | höchstens 2 GB (`CF_VIDEO_MEM`), dazu bis zwei Kerne. Auf dem kleinsten Server (2 vCPU, 4 GB) dauert das Umwandeln; wer Videos viel nutzt, nimmt einen größeren |
| Karten, Baden-Württemberg | 1,0 GB (bis Zoom 14: 470 MB) | nichts zusätzlich, Caddy liefert die Datei aus |
| Karten, Deutschland | 7,4 GB (bis Zoom 14: 3,5 GB) | wie oben |
| Karten, Deutschland mit Alpenraum | 9,9 GB (bis Zoom 14: 4,9 GB) | wie oben |
| Mitgliederquelle, Google-Kalender, Integrationen | vernachlässigbar (Datenbank) | läuft im vorhandenen Worker |

Mit Karten für Deutschland reicht die 40-GB-Platte weiterhin (ein frischer Server belegt etwa 16 %, siehe
[Erprobt](erprobt.md)). Der Speicherbedarf wächst sonst mit Nachrichten; bei Platte über 85 % Belegung meldet
[`check.sh`](ueberwachung.md) eine Warnung. Eine größere Platte bekommt ihr bei allen Anbietern im laufenden Betrieb (der Server startet dann einmal neu).

## Bevor es losgeht: Entscheidungen

- **Namen** festlegen (`app.`, `sync.`, mit Zitadel `login.`). Ein späterer Wechsel meldet alle Geräte ab ([DNS](dns.md#namen-später-ändern)).
- **Wer** verwaltet den Server (SSH-Zugang), **wer** hat den Backup-Schlüssel (zwei Personen)?
- **Standort** in der EU wählen (Datenschutz, siehe [Datenschutz](datenschutz.md)). Hetzner hat auch Standorte in den USA und in Singapur (nur AMD-Cloud, ohne CAX11 und ohne Object Storage); für den Datenschutz bleiben die EU-Standorte die Empfehlung.
- **Mail**: Welches Postfach bzw. welcher Dienst versendet Anmelde-Links und Benachrichtigungen?
