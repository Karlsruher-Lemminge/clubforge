# clubforge

Vereinsverwaltung für Sportvereine: Termine und Zusagen, Gruppen, Chat, Verzeichnis, Benachrichtigungen.
Jeder Verein betreibt seinen eigenen Server; die Daten bleiben beim Verein. Open Source unter AGPL-3.0-or-later.

Dieses Image enthält **alles in einem**: den Server (API und Worker), die Web-App und die Betriebsdateien (Compose,
Caddy, Zitadel, PowerSync, Skripte). Es ist unabhängig vom Verein: Name, Farben, Logo und Begriffe kommen zur Laufzeit
aus der Konfiguration des Servers (`.env`), nicht aus dem Image.

Projektseite mit Anleitung: <https://karlsruher-lemminge.github.io/clubforge-site/>

## Installation (frischer Server, Debian 12/13 oder Ubuntu 24.04)

Das Installationsskript kommt von der Projektseite (nicht aus dem Image). Erst laden und prüfen, dann ausführen:

```bash
curl -fsSLO https://karlsruher-lemminge.github.io/clubforge-site/install.sh
curl -fsSL  https://karlsruher-lemminge.github.io/clubforge-site/install.sh.sha256
sha256sum install.sh        # beide Prüfsummen vergleichen
sudo bash install.sh \
  --app app.mein-verein.example --sync sync.mein-verein.example --login login.mein-verein.example \
  --email vorstand@mein-verein.example --club "Mein Verein" --version 0.2.1
```

Der Installer richtet Docker, Firewall, ein Zertifikat von Let's Encrypt und ein tägliches verschlüsseltes Backup ein,
zieht dieses Image und startet den Stack. Voraussetzungen: ein Server mit 4 GB RAM, drei DNS-Namen, offene Ports 80
und 443.

## Updates

```bash
sudo -u clubforge /opt/clubforge/deploy/update.sh               # neueste Version
sudo -u clubforge /opt/clubforge/deploy/update.sh --version 0.2.1
sudo -u clubforge /opt/clubforge/deploy/update.sh --rollback    # zurück auf die vorige Version
```

## Tags

| Tag | Bedeutung |
|---|---|
| `0.2.1` | genau diese Version (für den Betrieb festlegen) |
| `0.1` | neueste Version 0.1.x |
| `latest` | neueste Version ohne Vorabversionen |

Plattformen: `linux/amd64` und `linux/arm64`. Dasselbe Image gibt es unter `ghcr.io/karlsruher-lemminge/clubforge`.

## Inhalt

| Pfad im Image | Inhalt |
|---|---|
| `/app` | Server (FastAPI, Worker, Migrationen) |
| `/opt/clubforge/web` | statischer Web-Export der App |
| `/opt/clubforge/deploy` | Betriebsdateien, `VERSION` |

Das Image ist nicht zum alleinigen Starten gedacht: Zum Betrieb gehören Postgres, Zitadel, PowerSync und Caddy. Die
Betriebsdateien liegen deshalb im Image und werden vom Installer nach `/opt/clubforge/deploy` entpackt.
