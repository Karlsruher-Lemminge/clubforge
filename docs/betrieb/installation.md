# Installation

Es gibt vier Wege, alle führen zum selben Ergebnis. Vorher erledigt sein müssen die [Voraussetzungen](voraussetzungen.md)
und der [DNS](dns.md)-Teil: Server gemietet, die Namen zeigen auf seine IP.

| Weg | Wann |
|---|---|
| [A. Installer auf einem frischen Server](#a-installer) | Standard: per SSH anmelden, ein Befehl |
| [B. cloud-init](#b-cloud-init) | Der Server richtet sich beim ersten Start selbst ein (jeder Anbieter) |
| [C. Vorlagen (OpenTofu) je Anbieter](#c-anbieter-vorlagen) | Server, Firewall und feste IP gleich mit anlegen: Hetzner, AWS, Google Cloud |
| [D. Manuell](#d-manuell) | Wer jeden Schritt selbst machen will |

## Woher der Code kommt

Der Server **baut nichts und braucht kein Git**. Der Installer holt ein fertiges Image aus einer Registry
(`docker.io/clubforgeapp/clubforge`, alternativ `ghcr.io/karlsruher-lemminge/clubforge`; `--image` wählt) und entpackt daraus die
Betriebsdateien nach `/opt/clubforge/deploy`. Es braucht keinen Zugang zum GitHub-Repository.

Versionen sind Image-Tags (`0.1.0`, `0.2.0`, ...). Ohne `--version` nimmt der Installer die neueste (`latest`) und trägt die
**konkrete Nummer** in die `.env` ein, nie „latest“. Für den Vereinsbetrieb die Version festlegen: `--version 0.9.1`.
Verfügbare Versionen: <https://hub.docker.com/r/clubforgeapp/clubforge/tags>.

Das **Installationsskript** selbst liegt auf der Projektseite (und hängt am GitHub-Release). Erst laden und prüfen, dann
ausführen, kein blindes `curl | bash`:

```bash
curl -fsSLO https://karlsruher-lemminge.github.io/clubforge-site/install.sh
curl -fsSL  https://karlsruher-lemminge.github.io/clubforge-site/install.sh.sha256
sha256sum install.sh          # die Summe muss mit der angezeigten übereinstimmen
less install.sh               # wer will: lesen, es ist ein Shell-Skript
```

Beide Dateien kommen von derselben Adresse; die Prüfsumme erkennt Übertragungsfehler, schützt aber nicht vor einer
manipulierten Webseite. Wer mehr Sicherheit will, nimmt die Prüfsumme aus dem GitHub-Release oder liest das Skript.

Die **Images** sind (ab der Version nach 0.5.2) mit cosign signiert, ohne eigenen Schlüssel über Sigstore; die Identität ist
der Release-Workflow des Repositorys. Ist `cosign` auf dem Server installiert
([Anleitung](https://docs.sigstore.dev/cosign/system_config/installation/)), prüfen `install.sh` und `update.sh` jede
Version vor dem Start und brechen ohne gültige Signatur ab. Von Hand:

```bash
cosign verify --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github[.]com/(Karlsruher-Lemminge|cygnusb)/clubforge/[.]github/workflows/release[.]yml@refs/tags/v' \
  docker.io/clubforgeapp/clubforge:<version>
```

Entwickler können den Code stattdessen per Git holen (`--ref`, `--repo`, siehe [D. Manuell](#d-manuell)); dann wird das
Image auf dem Server gebaut.

## A. Installer

Per SSH als root (oder mit `sudo`) auf dem frischen Server, nachdem `install.sh` wie oben geladen und geprüft ist:

```bash
sudo bash install.sh \
  --app app.mein-verein.example --sync sync.mein-verein.example \
  --email vorstand@mein-verein.example --club "Mein Verein" --smtp-host smtp.example.org --version 0.9.1
```

Angemeldet wird ab Werk per **Link aus der Mail** (dafür `--smtp-host` und die übrigen `--smtp-*`, siehe [Mail](mail.md));
Google & Co. richten Vereins-Admins danach in der Verwaltung ein ([Anmeldung](anmeldung.md)). `--login login.mein-verein.example`
installiert zusätzlich **Zitadel** als eigenen Anmeldedienst unter diesem Namen (Passwort, Passkey); dann braucht es
drei DNS-Namen. Ein späterer Wechsel der Namen meldet alle Geräte ab
([Fehlerbehebung](fehlerbehebung.md#hostnamen-nachträglich-ändern)).

**Ohne Angaben** (`sudo bash install.sh`) fragt der Installer im Terminal alles Nötige ab: Domain (mit Vorschlag für die
Namen und sofortiger DNS-Prüfung; Zitadel nur auf Nachfrage), Verein, Version, Logo und Farben, Begriff für Gruppen, erste Admin-Person, Mail und Anhänge
(Passwörter verdeckt), Backup-Schlüssel. Geändert wird erst nach der Zusammenfassung; danach zeigt er den gleichwertigen
Aufruf mit Optionen, ohne Passwörter. Mit `--yes` fragt er nie (cloud-init), ohne Terminal bricht er mit einem Hinweis ab.
Die Befehle lassen sich auch im Assistenten auf der Projektseite zusammenstellen
(<https://karlsruher-lemminge.github.io/clubforge-site/einrichten/>).

Mit `--dry-run` zeigt das Skript zuerst nur, was es tun würde (nichts wird verändert):

```bash
sudo bash install.sh --dry-run --app ... --sync ... --email ...
```

Was der Installer tut (jeweils nur, wenn es noch nicht so ist; ein zweiter Aufruf ist gefahrlos):

1. Prüft System (Debian 12/13, Ubuntu 24.04; x86_64/arm64), Arbeitsspeicher und DNS.
2. Installiert Pakete, Docker (Engine und Compose-Plugin aus dem offiziellen Docker-Repository) und stellt die
   Log-Rotation der Container ein.
3. Richtet die Firewall `ufw` ein: **nur 22, 80 und 443** eingehend. (Docker veröffentlicht Ports an `ufw` vorbei; deshalb
   veröffentlicht der Stack ausschließlich 80 und 443. Alle anderen Dienste sind nur im internen Docker-Netz erreichbar.)
4. Schaltet automatische Sicherheitsupdates ein (`unattended-upgrades`).
5. Legt den Benutzer `clubforge` an, zieht das Image und entpackt die Betriebsdateien nach `/opt/clubforge/deploy`.
6. Erzeugt `deploy/.env` mit Zufalls-Geheimnissen (`gen-env.sh --public`) und einen **Schlüssel für die Backups**
   (siehe unten).
7. Richtet den täglichen Backup-Timer ein (03:15 Uhr, `clubforge-backup.timer`).
8. Startet den Stack (`docker compose up -d`; beim ersten Mal **einige Minuten**, vor allem PowerSync und, falls eingerichtet, Zitadel) und führt
   `check.sh` aus.

### Der Backup-Schlüssel

Backups werden verschlüsselt (age). Der **öffentliche** Schlüssel steht in der `.env`, der **geheime** Schlüssel liegt nicht
auf dem Server, damit ein Angreifer mit Serverzugang die Backups nicht lesen kann.

- **Interaktiv** zeigt der Installer den geheimen Schlüssel (`AGE-SECRET-KEY-1...`) einmal an. Ab in den Passwortmanager des
  Vereins (zwei Personen), erst dann mit `ja` bestätigen.
- **Ohne Rückfrage** (`--yes`, cloud-init) liegt er in `/root/clubforge-backup-key.txt`. Kopieren, in den Passwortmanager
  legen, Datei löschen (`check.sh` erinnert daran).
- **Selbst erzeugen** ist die sauberste Lösung: auf dem eigenen Rechner `age-keygen -o schluessel.txt`, den geheimen Teil
  speichern und nur den öffentlichen mitgeben: `--age-recipient age1...`.

Ohne den geheimen Schlüssel lässt sich kein Backup entschlüsseln. Siehe [Backups](backups.md).

### Optionen

`install.sh --help` listet alle. Wichtig: `--version` (Image-Version), `--image` (Registry), `--smtp-host/--smtp-port/--smtp-user/
--smtp-security/--smtp-from` (Mail; Passwort in der Umgebungsvariablen `CF_SMTP_PASSWORD`), `--age-recipient`,
`--s3-endpoint/--s3-region/--s3-bucket/--s3-access-key/--s3-prefix` (Object Storage für [Anhänge](anhaenge.md); Secret Key in der
Umgebungsvariablen `CF_S3_SECRET_KEY`; ohne `--s3-endpoint` gibt es keine Anhänge),
`--skip-dns-check`, `--no-start`, `--yes`, `--dry-run`.

**Vereinsmarke und erste Admin-Person** gleich mitgeben: `--club`, `--logo`, `--logo-light`, `--favicon`, `--primary`, `--dark`, `--accent`,
`--group-one/--group-other/--group-gender`, `--admin-first/--admin-last` (alle Angaben und Beispiele: [Vereinsmarke](vereinsmarke.md)).
So entsteht in einem Befehl ein laufender Vereinsserver im Vereinsdesign mit Admin-Konto. Schritt für Schritt bei Hetzner:
[Vom leeren Konto zum Vereinsserver](vom-konto-zum-verein.md).

### Nach der Installation

```bash
sudo -u clubforge /opt/clubforge/deploy/check.sh        # alles grün?
sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.example Vera Vorstand
```

Weiter mit [Erster Login und Admin](erster-login.md).

### Optionale Dienste

Alles Folgende lässt sich bei der Installation oder später einrichten; ohne läuft der Vereinsserver vollständig, nur ohne
die jeweilige Funktion. Alles steckt im selben clubforge-Image (nur Videos brauchen ein zweites, mit ffmpeg), auch der abgeschottete
Dienst `pdfrender` (ohne Netz, ohne Zugangsdaten, schreibgeschützt, eigener Benutzer), den `check.sh` mitprüft.

| Dienst | Bei der Installation | Später | Bedarf |
|---|---|---|---|
| Object Storage für Anhänge (und PDF-Vorschau) | `--s3-*` | Werte `CF_S3_*` in `.env`, dann `docker compose up -d --force-recreate api worker` ([Anhänge](anhaenge.md)) | eigener Bucket beim Anbieter, z. B. Hetzner Object Storage. Die PDF-Vorschau rendert der Dienst `pdfrender`, der immer mitläuft (höchstens 768 MB Arbeitsspeicher) |
| Videos im Chat | – | `./videos.sh` ([Anhänge](anhaenge.md#videos-im-chat-dienst-video)), dann Verwaltung › Module | Object Storage; Image rund 450 MB, bis zwei Kerne und 2 GB Arbeitsspeicher |
| Karten | – | `./maps.sh --region bw` ([Karten](karten.md)) | Platte: etwa 1 GB (Baden-Württemberg) bis 10 GB (Deutschland mit Alpenraum), Volume `maps-data` als `basemap-<Build>.pmtiles`; `maps.sh` trägt `CF_MAPS_*` selbst ein |
| Semantische Suche | – | `./embeddings.sh` ([Suche](suche.md)) | Arbeitsspeicher: rund 550 MB beim Nachrechnen (Grenze 1 GB); Platte: Modell 130 MB, Vektoren etwa 3 KB je Inhalt |
| Mitgliederquelle | – | in der Web-App ([Mitgliederquelle](mitgliederquelle.md)) | API-Schlüssel von easyVerein, eine CSV-Datei oder ein eigener Dienst |
| Google-Kalender | – | in der Web-App ([Google-Kalender](google-kalender.md)) | Google Workspace mit einem Service Account |
| Integrationen | – | in der Web-App ([Integrationen](../api/integration.md)) | ein eigener Dienst des Vereins außerhalb des Servers |

Im Testmodus (siehe [README](../../README.md#testmodus)) läuft für Anhänge VaultS3 als Dienst `s3` im selben Stack mit
(Profil `s3`). Für den Vereinsbetrieb ist das nicht gedacht: Dateien gehören in einen Object Storage beim Anbieter, getrennt
von Server und Backups.

## B. cloud-init

Die Datei [`deploy/cloud-init.yaml`](../../deploy/cloud-init.yaml) ist ein fertiges „user-data“ für den ersten Start. Der
Server lädt `install.sh` von der Projektseite, prüft die Prüfsumme (auf Wunsch eine selbst eingetragene, `INSTALL_SHA256`)
und zieht das Image; Git oder Zugangsdaten braucht er nicht. Die
Werte im Block „Einstellungen“ anpassen und beim Anlegen des Servers im Feld „Cloud-Init“ bzw. „User data“ einfügen.
**Vorher** die DNS-Einträge auf die IP des Servers setzen können, dazu die IP aber vorab kennen: bei den meisten Anbietern
legt man erst eine feste IP an und weist sie dem Server zu (die Vorlagen unter C tun das). Sind die Namen beim Start noch nicht
aufgelöst, bricht die Installation ab. Dann nach dem DNS-Eintrag erneut starten: `sudo /root/clubforge-install.sh`.

Fortschritt und Fehler: `sudo tail -f /var/log/clubforge-install.log`. Hinweis: user-data ist für den Anbieter und auf dem
Server lesbar; keine Passwörter darin ablegen. Das gilt auch für den Secret Key des Object Storage für [Anhänge](anhaenge.md): `S3_ENDPOINT` und Verwandte stehen im
Block „Einstellungen“, den Secret Key danach in die `.env` eintragen.

Anbieter-Besonderheiten: Hetzner und AWS (Ubuntu-Image) lesen user-data direkt. Bei **Google Cloud** bringen die
Debian-Images kein cloud-init mit; das Ubuntu-24.04-Image nutzen und das Metadatenfeld `user-data` setzen (die Vorlage
macht das). **AWS Lightsail** behandelt „Launch script“ als Shell-Skript, nicht als cloud-init: dort den Installer wie
unter A per SSH starten oder EC2 nehmen.

## C. Anbieter-Vorlagen

Unter [`deploy/cloud/`](../../deploy/cloud/README.md) liegen OpenTofu-/Terraform-Vorlagen, die Server, Firewall (22/80/443),
feste IP und die cloud-init-Einrichtung anlegen und am Ende IP-Adresse und nächste Schritte ausgeben:

| Anbieter | Anleitung |
|---|---|
| **Hetzner Cloud** (Hauptweg) | [deploy/cloud/hetzner](../../deploy/cloud/hetzner/README.md) |
| AWS (EC2) | [deploy/cloud/aws](../../deploy/cloud/aws/README.md) |
| Google Cloud (Compute Engine) | [deploy/cloud/gcp](../../deploy/cloud/gcp/README.md) |

Die Vorlagen enthalten keine Zugangsdaten. Die für Hetzner ist auf echter Hardware erprobt ([Erprobt](erprobt.md)), die für
AWS und Google Cloud sind nur mit `tofu validate` geprüft: dort den ersten `tofu plan` besonders genau lesen.

## D. Manuell

Wer Docker schon hat oder jeden Schritt selbst machen will (Docker Compose **ab 2.24** nötig). Mit dem fertigen Image, ohne Git:

```bash
# Docker Engine mit Compose-Plugin: https://docs.docker.com/engine/install/
docker pull docker.io/clubforgeapp/clubforge:0.9.1
cid=$(docker create docker.io/clubforgeapp/clubforge:0.9.1)
mkdir -p /opt/clubforge && docker cp "$cid:/opt/clubforge/deploy" /opt/clubforge/deploy && docker rm "$cid"

cd /opt/clubforge/deploy
CLUBFORGE_VERSION=0.9.1 ./gen-env.sh --public --app app.mein-verein.example --sync sync.mein-verein.example \
  --email vorstand@mein-verein.example --club "Mein Verein" --age-recipient age1...      # mit Zitadel: --login login.mein-verein.example
docker compose up -d                   # liest COMPOSE_FILE=compose.yaml:compose.public.yaml:compose.registry.yaml aus .env
./check.sh --wait 600
./admin.sh vorstand@mein-verein.example Vera Vorstand
```

Für Entwickler (Image aus dem Quelltext bauen): Repository klonen, Tag auswählen und
ohne `CLUBFORGE_VERSION` arbeiten; Compose baut dann das Image selbst. `install.sh --ref v0.9.1 [--repo URL]` macht das
auf einem frischen Server.

```bash
git clone https://github.com/Karlsruher-Lemminge/clubforge.git /opt/clubforge && cd /opt/clubforge && git checkout v0.9.1
deploy/gen-env.sh --public --app app.mein-verein.example --sync sync.mein-verein.example \
  --email vorstand@mein-verein.example --club "Mein Verein" --age-recipient age1...
cd deploy && docker compose up -d --build
```

`gen-env.sh --public` schreibt `COMPOSE_FILE=...` in die `.env`; deshalb **in `deploy/`
arbeiten** und `docker compose` ohne `-f` aufrufen. Dazu gehören noch: Firewall (nur 22/80/443), automatische Sicherheitsupdates,
ein täglicher Aufruf von `deploy/backup.sh` (systemd-Timer oder cron) und ein Benutzer ohne root für den Betrieb. Die Dateien, die
der Installer dafür schreibt, stehen in `install.sh` und sind als Vorlage lesbar.

## Zertifikat ausprobieren (Let's Encrypt Testumgebung)

Let's Encrypt begrenzt fehlgeschlagene Versuche. Wer zuerst nur den Ablauf testen will, setzt in `deploy/.env`
`ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory`. Die Zertifikate gelten dann als nicht vertrauenswürdig
(`check.sh` meldet das als Fehler, und der Server kann sich selbst nicht mehr anmelden). **Danach** `ACME_CA` wieder löschen,
das Volume leeren (`docker compose down && docker volume rm clubforge_caddy-data`) und neu starten.
