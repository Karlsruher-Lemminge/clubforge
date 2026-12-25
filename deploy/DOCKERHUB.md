# clubforge

Vereins-App für Sport- und andere Vereine: Termine mit Zu- und Absagen, Gruppen, Chats, Mitfahrten, Neuigkeiten. Sie funktioniert
auch ohne Netz. Jeder Verein betreibt seinen eigenen Server. Open Source unter AGPL-3.0-or-later, zurzeit in der Pilotphase.

*In English:* open-source app for clubs, self-hosted by each club, available in German and English.
[Set-up guide](https://karlsruher-lemminge.github.io/clubforge-site/en/einrichten/).

Dieses Image enthält den Server (API und Worker), die Web-App und die Betriebsdateien (Compose, Caddy, PowerSync, Skripte). Es ist für
alle Vereine dasselbe: Name, Farben, Logo und Begriffe sind Einstellungen des Servers.

- Webseite mit Anleitung und Assistent: <https://karlsruher-lemminge.github.io/clubforge-site/>
- Quelltext und Betriebshandbuch: <https://github.com/Karlsruher-Lemminge/clubforge>

## Installation

Ihr braucht einen Server mit 4 GB RAM (Debian 12/13 oder Ubuntu 24.04), zwei DNS-Namen darauf (`app.` und `sync.`), offene Ports 80
und 443 und einen Mailzugang (SMTP) für die Anmeldung. Das Installationsskript kommt von der Webseite, nicht aus dem Image:

```bash
curl -fsSLO https://karlsruher-lemminge.github.io/clubforge-site/install.sh
curl -fsSL  https://karlsruher-lemminge.github.io/clubforge-site/install.sh.sha256
sha256sum install.sh        # beide Prüfsummen vergleichen
sudo bash install.sh        # fragt alles Nötige ab
```

Der Installer richtet Docker ein, zieht dieses Image, startet den Stack und sorgt für Firewall, ein Zertifikat von
Let's Encrypt und ein tägliches verschlüsseltes Backup. Angemeldet wird mit einem Link oder Code aus der Mail; Google, Microsoft oder ein eigener Anbieter
(OIDC) lassen sich später in der Verwaltung ergänzen. Zitadel als eigener Anmeldedienst ist optional und braucht einen dritten Namen
(`--login`).

## Updates

```bash
sudo -u clubforge /opt/clubforge/deploy/update.sh                   # neueste Version
sudo -u clubforge /opt/clubforge/deploy/update.sh --version X.Y.Z   # eine bestimmte
sudo -u clubforge /opt/clubforge/deploy/update.sh --rollback        # zurück auf die vorige
```

## Tags

| Tag | Bedeutung |
|---|---|
| `X.Y.Z` | genau diese Version; der Installer trägt immer eine solche Nummer ein |
| `X.Y` | neueste Version dieser Reihe |
| `latest` | neueste Version |
| `X.Y.Z-video` | dieselbe Version mit ffmpeg, für den optionalen Dienst, der Videos im Chat umwandelt. `videos.sh` zieht ihn, wenn ihr Videos einrichtet |

Plattformen: `linux/amd64` und `linux/arm64`. Dieselben Images liegen unter `ghcr.io/karlsruher-lemminge/clubforge`. Sie sind mit cosign
signiert; wie man das prüft, steht im
[Betriebshandbuch](https://github.com/Karlsruher-Lemminge/clubforge/blob/main/docs/betrieb/installation.md#woher-der-code-kommt).

## Inhalt

| Pfad im Image | Inhalt |
|---|---|
| `/app` | Server (FastAPI, Worker, Migrationen) |
| `/opt/clubforge/web` | Web-App |
| `/opt/clubforge/deploy` | Betriebsdateien, `VERSION` |

Allein startet das Image nicht sinnvoll: Zum Betrieb gehören PostgreSQL, PowerSync und Caddy. Der Installer entpackt die
Betriebsdateien nach `/opt/clubforge/deploy` und startet alles mit Docker Compose.
