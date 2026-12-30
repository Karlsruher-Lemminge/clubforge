<p align="center">
  <img src="docs/assets/banner.webp" alt="clubforge: Die App für euren Verein, auf eurem Server. Dieselbe App in den Farben dreier Vereine" width="100%">
</p>

# clubforge

[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue)](LICENSE)
[![Version](https://img.shields.io/badge/Version-0.9.1-informational)](CHANGELOG.md)
[![Status](https://img.shields.io/badge/Status-Pilotphase-orange)](#status)
[![Docker Hub](https://img.shields.io/docker/v/clubforgeapp/clubforge?label=Docker%20Hub&logo=docker&logoColor=white)](https://hub.docker.com/r/clubforgeapp/clubforge)

**clubforge** ist eine Vereins-App für Termine mit Zu- und Absagen, Gruppen, Chats, Mitfahrten und Neuigkeiten. Sie ist für
Sport- und andere Vereine gedacht, die ihre Daten auf einem eigenen Server haben wollen. Die App funktioniert auch ohne Netz,
und jeder Verein gibt ihr seinen Namen, seine Farben und seine Begriffe („Team“ oder „Riege“ statt „Gruppe“).

*In English:* clubforge is an open-source app for sports and other clubs: events with sign-ups, groups, chat, car pools and news,
available offline, in German and English. Each club runs its own server. It is in a pilot phase; use it in the browser for now.
[Set up a club](https://karlsruher-lemminge.github.io/clubforge-site/en/einrichten/) ·
[run it locally](#testmodus) · [write a plugin or connect a program](docs/api/README.md) (documentation in German).

| Du willst … | Hier geht es los |
|---|---|
| **einen Verein betreiben** | [Produktivbetrieb](#produktivbetrieb-für-einen-verein), [Betriebshandbuch](docs/betrieb/README.md), [Webseite mit Assistent](https://karlsruher-lemminge.github.io/clubforge-site/) |
| **ausprobieren oder mitentwickeln** | [Testmodus](#testmodus), [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) |
| **ein Plugin schreiben oder ein Programm anbinden** | [Plugins](docs/plugins/README.md), [Schnittstellen](docs/api/README.md), [Assistenten (MCP)](docs/mcp/README.md) |

<p align="center">
  <img src="docs/assets/screens.webp" alt="Die Web-App mit dem Kalender in der Wochenansicht, davor drei Handys: Startseite „Heute“, ein Termin mit Radstrecke und eine Umfrage im Chat" width="100%">
</p>

*Beispieldaten eines erfundenen Vereins.*

## Status

**Pilotphase:** clubforge läuft in einem Pilotverein. Funktionen und Schnittstellen ändern sich noch.

- Heute läuft die App im Browser und lässt sich von dort auf Handy und Computer
  [installieren](docs/betrieb/desktop-app.md), mit Offline-Start und Push.
- Die Apps für iOS und Android sind noch nicht in den Stores. Die Desktop-App für macOS und Windows ist eine Vorschau.

Aktuelle Version: **0.9.1**. Was sich ändert, steht im [CHANGELOG](CHANGELOG.md), die Regeln dazu in
[docs/versionen.md](docs/versionen.md).

## Funktionen

**Für alle im Verein**

- **Heute:** Die Startseite zeigt, worauf noch eine Antwort fehlt und was als Nächstes ansteht.
- **Termine und Serien** mit Zusage, Warteliste, Anmeldeschluss, Gästen, Mitfahrten und Kalender-Abo
- **Gruppen und Chats:** offen, auf Anfrage oder privat; Direktnachrichten, Umfragen, Formatierung, Linkvorschau,
  selbstlöschende Nachrichten
- **Neuigkeiten** für den Verein oder einzelne Gruppen, auf Wunsch geplant oder als „Wichtig“ mit Mail an alle
- **Benachrichtigungen** per Push, Mail und Glocke, je Person einstellbar
- **Suche** über alles, was man sehen darf, und ein Mitgliederverzeichnis mit Freigabe je Profilfeld
- **Datenschutz:** Export, Löschanfrage und das Löschen des App-Kontos direkt in der App

**Für Vorstand und Admins**

- **Verwaltung** im Browser: Module, Begriffe, Farben und Logo, Infoseiten, Protokoll aller Admin-Aktionen
- **Anmeldung ohne Passwort** per Link oder Code aus der Mail, dazu Google, Microsoft oder ein
  [eigener Anbieter](docs/betrieb/anmeldung.md) (OIDC). Ein zweiter Schritt mit Passkey oder Authenticator-App ist für
  Vereins-Admins Pflicht
- **Mitglieder abgleichen** mit easyVerein oder einer CSV-Datei, Gruppen und Rollen auf Wunsch mit
  [Google-Gruppen](docs/betrieb/google-gruppen.md)
- **Termine nach außen zeigen:** auf der [eigenen Website](docs/betrieb/website-kalender.md) oder einem
  [Bildschirm im Vereinsheim](docs/betrieb/bildschirm.md), ohne Namen von Mitgliedern
- **Moderation:** Meldungen, Wortfilter, Bilder erst nach Freigabe, Schreibsperre, Verhaltensregeln
- **Diagnose:** Mitglieder melden Fehler aus der App und sehen vorher, was sie senden; dazu Versionen im Einsatz

**Was der Verein erst einschaltet**

| Funktion | Braucht |
|---|---|
| Anwesenheit abhaken | Modul „Anwesenheit“ |
| Live-Standort im Chat, befristet und nur bei offener App | Modul „Live-Standort“, am besten mit [Karten](docs/betrieb/karten.md) |
| [Plugins](docs/plugins/README.md), [Dienstkonten und Webhooks](docs/api/integration.md) | Modul „Integrationen“. Seiten mit eigenem Code öffnen sich in den Apps über einen Knopf im Browser |
| [Eigene Programme](docs/api/persoenlich.md) und [Assistenten (MCP)](docs/mcp/README.md) | Modul „Zugriff für Programme“. Sie handeln im Namen einer Person und sehen nie mehr als sie |
| [Eigene Apps mit der Vereinsanmeldung](docs/apps/README.md) | Modul „Apps“ |
| [Google-Kalender](docs/betrieb/google-kalender.md) | Modul „Google-Kalender“ und ein Google-Dienstkonto |
| [Google Drive](docs/betrieb/google-drive.md) für Pläne als PDF (ab der nächsten Version) | Modul „Google Drive“ und ein Google-Konto des Vereins |
| [Bilder, Dateien und GPX-Strecken](docs/betrieb/anhaenge.md) | S3-kompatiblen Speicher |
| [Videos im Chat](docs/betrieb/anhaenge.md#videos-im-chat-dienst-video) | S3-Speicher, den Dienst `video` und das Modul „Videos“ |
| [Karten](docs/betrieb/karten.md) | Kartendaten der Region auf dem eigenen Server |

## Schnellstart

### Testmodus

Zum Ausprobieren und Entwickeln, mit einem erfundenen Verein. Alles läuft in Docker. Voraussetzungen: Docker mit Compose, ein
Hostname und dafür ein TLS-Zertifikat (volle Kette) samt Schlüssel.

```bash
deploy/gen-env.sh vereinsapp.example.org      # schreibt deploy/.env mit zufälligen Geheimnissen
# TLS_CERT und TLS_KEY in deploy/.env auf euer Zertifikat zeigen lassen
docker compose -f deploy/compose.yaml up -d --build
docker compose -f deploy/compose.yaml --profile tools run --rm seed    # Testverein, nur in eine leere Datenbank
```

Danach läuft die App unter `https://<host>:8443`. Der Testmodus hat zusätzlich Zitadel, damit man sich mit Passwort anmelden
kann, zum Beispiel als `mia.mitglied@example.org`. Das Passwort steht als `TEST_USER_PASSWORD` in `deploy/.env`. Alle Testpersonen
und kleinere Testvereine: [Testdaten](docs/betrieb/testdaten.md). Tests: [AGENTS.md](AGENTS.md#checks-ausführen).

### Produktivbetrieb für einen Verein

Ihr braucht einen kleinen Server (4 GB RAM, Debian 12/13 oder Ubuntu 24.04), zwei DNS-Namen darauf (`app.` und `sync.`) und
einen Mailzugang (SMTP) für die Anmeldung. Der Installer fragt alles Nötige ab und richtet Zertifikat, Firewall,
Sicherheitsupdates und tägliche verschlüsselte Backups ein:

```bash
curl -fsSLO https://karlsruher-lemminge.github.io/clubforge-site/install.sh
curl -fsSL  https://karlsruher-lemminge.github.io/clubforge-site/install.sh.sha256 ; sha256sum install.sh   # Summen vergleichen
sudo bash install.sh
```

Er lädt ein fertiges Image, für alle Vereine dasselbe. Den Befehl mit allen Angaben stellt der
[Assistent](https://karlsruher-lemminge.github.io/clubforge-site/einrichten/) zusammen. Weiter geht es mit
[Vom leeren Konto zum Vereinsserver](docs/betrieb/vom-konto-zum-verein.md), den [Vorlagen für Hetzner, AWS und Google
Cloud](deploy/cloud/README.md) und [Updates](docs/betrieb/updates.md).

## Architektur

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architektur-dunkel.svg">
    <img src="docs/assets/architektur-hell.svg" alt="Architektur: Die App mit lokaler Datenbank spricht über Caddy mit API und PowerSync; Worker, PostgreSQL und auf Wunsch Zitadel laufen auf dem Vereinsserver. Mail, Web Push und Push-Gateway sind externe Dienste, Programme und Plugins greifen über die API zu." width="100%">
  </picture>
</p>

Die App liest immer aus ihrer lokalen Datenbank. Änderungen gehen als Commands an die API (FastAPI), PowerSync verteilt das Ergebnis
an die Geräte. Wer was sehen darf, erzwingt PostgreSQL (Row Level Security), nicht nur die Oberfläche. Der Worker verschickt
Benachrichtigungen und Webhooks. Zitadel, S3-Speicher, Karten und Videos sind optional. Entscheidungen und Einzelheiten:
[Spezifikation](docs/spec/README.md), [ADRs](docs/adr/), [Dienste im Betrieb](docs/betrieb/README.md#was-läuft-wo).

## Repo-Layout

| Pfad | Inhalt |
|---|---|
| `server/` | API und Worker (Python), Migrationen, Tests |
| `apps/mobile/` | Expo-App für iOS, Android und Web |
| `apps/desktop/` | Desktop-App (Tauri) um den Web-Export |
| `packages/core/` | gemeinsame Logik der App: lokales Schema, Commands, Übersetzungen |
| `packages/plugin-sdk/`, `packages/plugin-host/` | Brücke zwischen Plugin und App: Seite des Plugins, Seite der App |
| `plugins/vorlagen/` | Vorlagen für Plugins: Formular, Web-App, Dienst |
| `deploy/` | Compose, Installer, Betriebsskripte, Cloud-Vorlagen; das eine Image baut das `Dockerfile` |
| `docs/` | Betrieb, Schnittstellen, Plugins, Assistenten, [Anmeldung für eigene Apps](docs/apps/README.md), Spezifikation, [CI](docs/ci.md), [Tests der Android-App](docs/app-tests.md) |
| `site/`, `e2e/` | Projektwebseite; Playwright-Tests |

## Mitmachen

Issues und Pull Requests sind willkommen: [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte vertraulich melden:
[SECURITY.md](SECURITY.md). Testdaten sind immer erfunden (`example.org`).

## Lizenz

[AGPL-3.0-or-later](LICENSE). Das Plugin-SDK (`packages/plugin-sdk`, `docs/plugins/sdk`) und die Vorlagen und Beispiele
(`plugins/vorlagen`, `plugins/beispiele`) stehen unter MIT, damit Plugins jede Lizenz tragen dürfen. Fremde Bestandteile: [THIRD-PARTY.md](THIRD-PARTY.md).
