# Installation

Es gibt drei Wege, alle führen zum selben Ergebnis. Vorher erledigt sein müssen die [Voraussetzungen](voraussetzungen.md)
und der [DNS](dns.md)-Teil: Server gemietet, drei Namen zeigen auf seine IP.

| Weg | Wann |
|---|---|
| [A. Installer auf einem frischen Server](#a-installer) | Standard: per SSH anmelden, ein Befehl |
| [B. cloud-init](#b-cloud-init) | Der Server richtet sich beim ersten Start selbst ein (jeder Anbieter) |
| [C. Vorlagen (OpenTofu) je Anbieter](#c-anbieter-vorlagen) | Server, Firewall und feste IP gleich mit anlegen: Hetzner, AWS, Google Cloud |
| [D. Manuell](#d-manuell) | Wer jeden Schritt selbst machen will |

## Zugriff auf den Code

Der Installer holt den Code per `git clone`. Solange das Repository **privat** ist, braucht der Server Lesezugriff, z. B. mit
einem schreibgeschützten Deploy-Token in der Adresse:
`--repo https://<token>@github.com/cygnusb/clubforge.git`. Das Token steht dann in `/opt/clubforge/.git/config`; ein
Token nur mit Leserecht auf dieses eine Repository verwenden. Öffentlich entfällt das.

Versionen sind Git-Tags (`v0.1.0`, ...). Ohne Angabe nimmt der Installer das neueste Tag `v*`; gibt es noch keins,
bleibt es beim Standardbranch (mit Warnung). Für den Vereinsbetrieb immer ein Tag festlegen: `--ref v0.1.0`.

## A. Installer

Per SSH als root (oder mit `sudo`) auf dem frischen Server:

```bash
git clone https://github.com/cygnusb/clubforge.git /root/clubforge-src
sudo /root/clubforge-src/deploy/install.sh \
  --app app.mein-verein.de --sync sync.mein-verein.de --login login.mein-verein.de \
  --email vorstand@mein-verein.de --club "Mein Verein" --ref v0.1.0
```

Mit `--dry-run` zeigt das Skript zuerst nur, was es tun würde (nichts wird verändert):

```bash
sudo /root/clubforge-src/deploy/install.sh --dry-run --app ... --sync ... --login ... --email ...
```

Was der Installer tut (jeweils nur, wenn es noch nicht so ist; ein zweiter Aufruf ist gefahrlos):

1. Prüft System (Debian 12/13, Ubuntu 24.04; x86_64/arm64), Arbeitsspeicher und DNS.
2. Installiert Pakete, Docker (Engine und Compose-Plugin aus dem offiziellen Docker-Repository) und stellt die
   Log-Rotation der Container ein.
3. Richtet die Firewall `ufw` ein: **nur 22, 80 und 443** eingehend. (Docker veröffentlicht Ports an `ufw` vorbei; deshalb
   veröffentlicht der Stack ausschließlich 80 und 443. Alle anderen Dienste sind nur im internen Docker-Netz erreichbar.)
4. Schaltet automatische Sicherheitsupdates ein (`unattended-upgrades`).
5. Legt den Benutzer `clubforge` an, klont den Code nach `/opt/clubforge` und checkt die Version aus.
6. Erzeugt `deploy/.env` mit Zufalls-Geheimnissen (`gen-env.sh --public`) und einen **Schlüssel für die Backups**
   (siehe unten).
7. Richtet den täglichen Backup-Timer ein (03:15 Uhr, `clubforge-backup.timer`).
8. Baut und startet den Stack (`docker compose up -d --build`; **10 bis 20 Minuten** beim ersten Mal) und führt `check.sh` aus.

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

`install.sh --help` listet alle. Wichtig: `--ref` (Version), `--repo` (Code-Quelle), `--smtp-host/--smtp-port/--smtp-user/
--smtp-security/--smtp-from` (Mail; Passwort in der Umgebungsvariablen `CF_SMTP_PASSWORD`), `--age-recipient`,
`--skip-dns-check`, `--no-start`, `--yes`, `--dry-run`.

### Nach der Installation

```bash
sudo -u clubforge /opt/clubforge/deploy/check.sh        # alles grün?
sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.de Vera Vorstand
```

Weiter mit [Erster Login und Admin](erster-login.md).

## B. cloud-init

Die Datei [`deploy/cloud-init.yaml`](../../deploy/cloud-init.yaml) ist ein fertiges „user-data“ für den ersten Start. Die
Werte im Block „Einstellungen“ anpassen und beim Anlegen des Servers im Feld „Cloud-Init“ bzw. „User data“ einfügen.
**Vorher** die DNS-Einträge auf die IP des Servers setzen können, dazu die IP aber vorab kennen: bei den meisten Anbietern
legt man erst eine feste IP an und weist sie dem Server zu (die Vorlagen unter C tun das). Sind die Namen beim Start noch nicht
aufgelöst, bricht die Installation ab. Dann nach dem DNS-Eintrag erneut starten: `sudo /root/clubforge-install.sh`.

Fortschritt und Fehler: `sudo tail -f /var/log/clubforge-install.log`. Hinweis: user-data ist für den Anbieter und auf dem
Server lesbar; keine Passwörter darin ablegen.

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

Die Vorlagen enthalten keine Zugangsdaten. Sie sind mit `tofu validate` geprüft, wurden aber nicht gegen echte Konten
ausgeführt: den ersten `tofu plan` also in Ruhe lesen.

## D. Manuell

Wer Docker schon hat oder jeden Schritt selbst machen will (Docker Compose **ab 2.24** nötig):

```bash
# Docker Engine mit Compose-Plugin: https://docs.docker.com/engine/install/
git clone https://github.com/cygnusb/clubforge.git /opt/clubforge
cd /opt/clubforge && git checkout v0.1.0

deploy/gen-env.sh --public --app app.mein-verein.de --sync sync.mein-verein.de --login login.mein-verein.de \
  --email vorstand@mein-verein.de --club "Mein Verein" --age-recipient age1...

cd deploy
docker compose up -d --build          # liest COMPOSE_FILE=compose.yaml:compose.public.yaml aus .env
./check.sh --wait 600
./admin.sh vorstand@mein-verein.de Vera Vorstand
```

`gen-env.sh --public` schreibt `COMPOSE_FILE=compose.yaml:compose.public.yaml` in die `.env`; deshalb **in `deploy/`
arbeiten** und `docker compose` ohne `-f` aufrufen. Dazu gehören noch: Firewall (nur 22/80/443), automatische Sicherheitsupdates,
ein täglicher Aufruf von `deploy/backup.sh` (systemd-Timer oder cron) und ein Benutzer ohne root für den Betrieb. Die Dateien, die
der Installer dafür schreibt, stehen in `install.sh` und sind als Vorlage lesbar.

## Zertifikat ausprobieren (Let's Encrypt Testumgebung)

Let's Encrypt begrenzt fehlgeschlagene Versuche. Wer zuerst nur den Ablauf testen will, setzt in `deploy/.env`
`ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory`. Die Zertifikate gelten dann als nicht vertrauenswürdig
(`check.sh` meldet das als Fehler, und der Server kann sich selbst nicht mehr anmelden). **Danach** `ACME_CA` wieder löschen,
das Volume leeren (`docker compose down && docker volume rm clubforge_caddy-data`) und neu starten.
