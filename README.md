<p align="center">
  <img src="docs/assets/banner.webp" alt="clubforge: Eure App. Euer Server. Euer Verein." width="100%">
</p>

# clubforge

[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue)](LICENSE)
[![Version](https://img.shields.io/badge/Version-0.8.1-informational)](CHANGELOG.md)
[![Status](https://img.shields.io/badge/Status-Pilot%20%2F%20in%20Entwicklung-orange)](#status)
[![Docker Hub](https://img.shields.io/docker/v/clubforgeapp/clubforge?label=Docker%20Hub&logo=docker&logoColor=white)](https://hub.docker.com/r/clubforgeapp/clubforge)
[![GHCR](https://img.shields.io/badge/GHCR-karlsruher--lemminge%2Fclubforge-2496ED?logo=github&logoColor=white)](https://github.com/Karlsruher-Lemminge/clubforge/pkgs/container/clubforge)
![Python 3.13](https://img.shields.io/badge/Python-3.13-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![Expo SDK 57](https://img.shields.io/badge/Expo-SDK%2057-000020?logo=expo&logoColor=white)
![React Native](https://img.shields.io/badge/React%20Native-61DAFB?logo=react&logoColor=black)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![PowerSync](https://img.shields.io/badge/PowerSync-offline--first-5A67D8)
![Zitadel](https://img.shields.io/badge/Zitadel-OIDC-FF8F00)

**clubforge** ist eine offline-fähige Vereins-App für iOS, Android und Web: Termine und Serien mit Zu- und
Absagen und Warteliste, Gruppen mit Kanälen und Chats, Mitfahrten, Umfragen, Neuigkeiten, Benachrichtigungen und
Suche, dazu ein Admin-Bereich für den Vorstand. Eine App für mehrere Vereine, aber jeder Verein betreibt seinen
eigenen Server. Open Source unter AGPL-3.0-or-later.

Die Grundbegriffe heißen **Gruppe, Abteilung, Mitglied, Termin, Kanal und Thema**. Jeder Verein kann sie im
Admin-Bereich umbenennen, etwa „Gruppe“ in „Team“ oder „Riege“; die App passt Einzahl, Mehrzahl und Artikel an.
Ohne eigene Einstellung gelten die neutralen Grundbegriffe.

Webseite: <https://karlsruher-lemminge.github.io/clubforge-site/> · Spezifikation: [docs/spec/](docs/spec/)

<p align="center">
  <img src="docs/assets/screens-app.webp" alt="Die App in hellem und dunklem Design: Kalender, Termindetail mit Zusage und Chats" width="100%">
</p>
<p align="center">
  <img src="docs/assets/screens-web.webp" alt="Die Web-Ansicht mit Seitenleiste: Kalender in der Wochenansicht und Termindetail mit Karte" width="100%">
</p>

*Beispieldaten, Bildschirmfotos aus dem Web-Export.*

## Funktionen

Für alle im Verein:

- **Termine und Serien** mit Zusage, Absage, „vielleicht", Warteliste, Anmeldeschluss und Gästen; Teilnehmerliste als
  CSV für Verantwortliche
- **Gruppen** (offen, auf Anfrage, privat) mit Mitgliedern, Terminen, Kanal und Themen
- **Chats**: direkt, in Gruppen und zu Terminen, mit Erwähnungen; selbstlöschende Nachrichten
- **Mitfahrten** zu Terminen mit Fahrt-Chat
- **Umfragen und Terminfindung** als Nachricht im Chat
- **Neuigkeiten** an Verein oder Gruppen, geplant, angeheftet oder als „Wichtig" mit Mail an alle
- **Anhänge**: Bilder, Dateien und GPX-Strecken mit Höhenprofil (optional, braucht S3)
- **Karten** für Strecken und Vereinsorte, Kacheln vom eigenen Server (optional)
- **Benachrichtigungen** per Push (im Browser; native Push kommt mit den Store-Apps), E-Mail und Glocke, je Person
  einstellbar, dazu eine Mail-Zusammenfassung täglich oder wöchentlich
- **Onboarding** beim ersten Login: Gruppen entdecken, Mitteilungen, Verhaltensregeln
- **Offline zuerst**: lokale Datenbank, Änderungen laufen über eine Command-Warteschlange
- **Suche** (BM25-Volltext), Mitgliederverzeichnis mit Freigabe pro Profilfeld, Kalender-Abo (iCal)
- **Datenschutz**: Löschanfrage und Datenexport in der App, Anonymisierung 30 Tage nach dem Austritt, feste
  Aufbewahrungsfristen
- Rechte werden in der Datenbank erzwungen (Row Level Security), nicht nur in der Oberfläche

Für Vorstand und Admins (Web):

- **Admin-Bereich**: Module ein- und ausschalten, Begriffe, Marke mit Logos (auch für die Anmeldeseite), Profilfelder,
  Sportarten, Infoseiten, Standardwerte, Protokoll aller Admin-Aktionen, App-Zugang sperren
- **Moderation**: Meldungen, Prüfansicht, Verwarnung, Schreib- und App-Sperre, Verhaltensregeln mit Bestätigung
- **Wartungsfenster und Systemhinweise**, die alle Geräte vorher bekommen (auch `deploy/maintenance.sh`,
  `update.sh --announce`)
- **Mitgliederquelle**: Abgleich mit easyVerein oder CSV, Konten in Zitadel (optional)
- **Anmeldung ohne Passwort**: Link und Code per Mail an jede Adresse aus der Mitgliederquelle, dazu Google Workspace,
  Microsoft, Authentik, Keycloak oder Zitadel, je Verein in der Verwaltung einstellbar ([Anmeldung](docs/betrieb/anmeldung.md))
- **Google-Kalender**: Vereinstermine automatisch in Google-Kalender übertragen (optionales Modul)
- **Integrationen von außen**: Dienstkonten mit begrenzten Tokens, Erweiterungsdaten mit festen Anzeige-Bausteinen,
  signierte Webhooks ([docs/api](docs/api/README.md))

**Eine App, ein Image**: Jeder Verein betreibt dasselbe zentrale Image; es gibt keine vereinseigenen Builds. Was
ein Verein anders haben will, ist Konfiguration (Admin-Bereich), ein Modul im Hauptprojekt, ein abgeschottetes
[Plugin](docs/plugins/README.md) oder eine Integration von außen ([SPEC-plattform § 4](docs/spec/docs/SPEC-plattform.md#4-erweiterungen)).

## Status

Pilotphase: läuft in einem Pilotverein, Funktionen und Schnittstellen ändern sich noch. Die Architekturentscheidungen
stehen in [docs/spec/](docs/spec/) und werden im Code als „SPEC-v2 § x.y" zitiert; die Umsetzung folgt
[docs/spec/docs/UMSETZUNG-B.md](docs/spec/docs/UMSETZUNG-B.md).

Noch nicht da:

- native Apps in App Store und Google Play (heute: Web-App im Browser, auch als installierbare PWA)
- weitere Grenzen der aktuellen Version: [CHANGELOG, Bekannte Einschränkungen](CHANGELOG.md)

## Versionen

Aktuelle Version: **0.8.1** (Datei [`VERSION`](VERSION), Änderungen im [CHANGELOG](CHANGELOG.md)). Die App zeigt ihre
und die Server-Version unter Ich › Über die App; der Server nennt sie unter `/api/v1/version`. Versionsregeln,
Kompatibilität von App und Server sowie der Release-Ablauf: [docs/versionen.md](docs/versionen.md).

## Architektur

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architektur-dunkel.svg">
    <img src="docs/assets/architektur-hell.svg" alt="Architektur: Die Expo-App mit lokaler SQLite-Datenbank und PowerSync-SDK spricht über Caddy mit FastAPI-API, PowerSync und Zitadel. Worker und PostgreSQL liegen auf dem Vereinsserver. Mail, Web Push und später ein Push-Gateway sind externe Dienste." width="100%">
  </picture>
</p>

Lesen geht immer aus der lokalen Datenbank, Schreiben nur über Commands (HTTPS, idempotent), und Sync Streams
verteilen das Ergebnis wieder an die Geräte. Die Grafik ist mit [Archify](https://github.com/tt-a1i/archify)
gerendert; die Beschreibung steht in
[docs/assets/architektur.architecture.json](docs/assets/architektur.architecture.json).

- **Postgres 17 mit ParadeDB** (`pg_search`): Fachdaten, Row Level Security, BM25-Volltextsuche. Logische
  Replikation für PowerSync. Eigene Rollen: `cf_owner` (Migrationen), `cf_api` (unterliegt RLS),
  `cf_worker` (BYPASSRLS), `cf_powersync` (Replikation).
- **Anmeldung** (`login_broker`): Link per Mail und beliebige OIDC-Anbieter (Google, Microsoft, Keycloak …), optional
  **Zitadel v4** als eigener Dienst (Compose-Profil `zitadel`). Die API tauscht den Login gegen eigene
  EdDSA-Access-Tokens (JWKS unter `/api/v1/auth/jwks.json`), die PowerSync prüft.
- **FastAPI-API** (`server/`): Commands (`POST /api/v1/commands/{name}`, idempotent über Idempotency-Key),
  Auth, Suche. Verbindet sich als `cf_api` und setzt pro Transaktion `app.member_id` für RLS.
- **Worker**: verteilt Domain Events aus der Outbox (`domain_event`, LISTEN/NOTIFY) an Consumer
  (z. B. Benachrichtigungen, Webhooks) und pflegt das Sync-Fenster (`in_window`). Was lange dauert oder auf fremde
  Dienste wartet (z. B. Anmeldeseite, Neuindizierung, Mitgliederquelle, Webhooks, Löschfristen), läuft in
  eigenen Fäden.
- **PowerSync (selbst gehostet)** mit Sync Streams (`deploy/powersync/sync-config.yaml`): bestimmt, welche
  Zeilen auf welches Gerät gelangen.
- **Expo SDK 57 / React Native** (`apps/mobile/`): eine Codebasis für iOS, Android und den statischen
  Web-Export, den Caddy ausliefert. Lesen aus der lokalen DB, Schreiben nur über die Command-Queue. Die nativen Apps
  laufen ab **iOS/iPadOS 16.4** und **Android 10** (API 29); die iOS-Grenze folgt dem Expo SDK
  ([Mindestversionen](docs/versionen.md#mindestversionen-der-geräte)).
- **Caddy**: TLS mit vorhandenem Zertifikat (kein ACME), Reverse Proxy für alle Dienste.

Optionale Bausteine, jeder für sich abschaltbar; ohne sie läuft alles andere unverändert:

| Baustein | Wofür | Einrichten |
|---|---|---|
| S3-kompatibler Object Storage | Anhänge, Profilbilder, PDF-Vorschau (produktiv Hetzner Object Storage, im Testmodus VaultS3); die Vorschau rendert der Dienst `pdfrender` aus demselben Image, ohne Netz und ohne Geheimnisse | [docs/betrieb/anhaenge.md](docs/betrieb/anhaenge.md) |
| Videos im Chat (Dienst `video`) | Kurze Videos umwandeln, isoliert wie `pdfrender`; eigenes Image mit ffmpeg, standardmäßig aus | [docs/betrieb/anhaenge.md](docs/betrieb/anhaenge.md#videos-im-chat-dienst-video) |
| Kartenkacheln (Volume `maps-data`, `basemap-<Build>.pmtiles`, Caddy unter `/maps/`) | Karten zu Strecken und Orten, nur vom eigenen Server | [docs/betrieb/karten.md](docs/betrieb/karten.md) |
| Anmeldung | Link per Mail, Google Workspace, weitere Anbieter, Notzugang | [docs/betrieb/anmeldung.md](docs/betrieb/anmeldung.md) |
| Mitgliederquelle (easyVerein oder CSV) | Mitglieder abgleichen, Konten in Zitadel anlegen | [docs/betrieb/mitgliederquelle.md](docs/betrieb/mitgliederquelle.md) |
| Zugriff für Programme | persönliche Keys und verbundene Assistenten (MCP), im Namen der Person | [docs/api](docs/api/README.md), [docs/mcp](docs/mcp/README.md) |
| Integrationen von außen | Dienstkonten, Erweiterungsdaten, Webhooks | [docs/api/integration.md](docs/api/integration.md) |
| Google-Kalender (Modul `gcal`) | Termine in Google-Kalender des Vereins übertragen | [docs/betrieb/google-kalender.md](docs/betrieb/google-kalender.md) |

## Repo-Layout

| Pfad | Inhalt |
|---|---|
| `Dockerfile` | ein Image für Server, Web-App und Betriebsdateien (siehe [Produktivbetrieb](#produktivbetrieb-für-einen-verein)) |
| `deploy/` | `compose.yaml`, `gen-env.sh`, Caddyfile, PowerSync-Konfiguration, Zitadel-Bootstrap, Postgres-Init, Installer und Betriebsskripte |
| `server/` | FastAPI-API und Worker (`clubforge/`), Alembic-Migrationen, pytest-Tests (`tests/`) |
| `packages/core/` | `@clubforge/core`: lokales Schema, Commands, Connector, IDs, Formatierung (TypeScript) |
| `apps/mobile/` | Expo-App (Routen in `app/`, Code in `src/`), Web-Export (wird im Image gebaut) |
| `docs/` | Betrieb für Vereine (`docs/betrieb/`), Schnittstellen für Programme (`docs/api/`, Beispiele in `docs/api/beispiele/` und `docs/beispiele/`), Assistenten (`docs/mcp/`), Versionen (`docs/versionen.md`), Architecture Decision Records (`docs/adr/`), CI-Beschreibung (`docs/ci.md`) |
| `docs/spec/` | Spezifikation: Anforderungen, Architektur, Umsetzungsplan (siehe [docs/spec/README.md](docs/spec/README.md)) |
| `site/` | Projektwebseite und Einladungsseite (statisch), `site/publish.sh` veröffentlicht sie |
| `e2e/` | Playwright-Ende-zu-Ende-Tests |

## Schnellstart

Zwei Betriebsarten: der **Testmodus** (unten: feste Ports, vorhandenes Zertifikat, fiktiver Testverein) für Entwicklung und
Tests, und der **Produktivbetrieb** für einen Verein ([weiter unten](#produktivbetrieb-für-einen-verein)).

### Testmodus

Alles läuft in Docker. Voraussetzungen: Docker mit Compose, ein Hostname und ein TLS-Zertifikat
(volle Kette) samt Schlüssel auf dem Zielhost.

```bash
deploy/gen-env.sh vereinsapp.example.org      # schreibt deploy/.env mit Zufalls-Geheimnissen
# Pfade TLS_CERT / TLS_KEY in deploy/.env prüfen
docker compose -f deploy/compose.yaml up -d --build
docker compose -f deploy/compose.yaml --profile tools run --rm seed    # Testverein (nur in leere DB)
docker compose -f deploy/compose.yaml --profile tools run --rm tests   # pytest, Stack muss laufen
```

Danach: App unter `https://<host>:8443`, PowerSync unter `:8444`, Login unter `:8445`
(Ports in `deploy/.env`). Beim Start legt `zitadel-bootstrap` Projekt, OIDC-Apps und Testpersonen an.
Das gemeinsame Passwort der Testpersonen steht als `TEST_USER_PASSWORD` in `deploy/.env`.

### Produktivbetrieb für einen Verein

Ein kleiner Server (4 GB RAM, Debian 12/13 oder Ubuntu 24.04), zwei DNS-Namen (`app.`, `sync.`; mit Zitadel dazu `login.`) auf seine IP, ein SMTP-Zugang für die Anmeldung per Mail,
ein Befehl. Der Server zieht ein **fertiges Image** (`docker.io/clubforgeapp/clubforge`, alternativ `ghcr.io/karlsruher-lemminge/clubforge`;
`linux/amd64` und `linux/arm64`), baut nichts und braucht weder Git noch Zugang zum Repository. Zertifikat (Let's Encrypt),
Firewall, Sicherheitsupdates und verschlüsselte tägliche Backups richtet der Installer ein:

```bash
curl -fsSLO https://karlsruher-lemminge.github.io/clubforge-site/install.sh
curl -fsSL  https://karlsruher-lemminge.github.io/clubforge-site/install.sh.sha256 ; sha256sum install.sh    # Summen vergleichen
sudo bash install.sh --app app.mein-verein.example --sync sync.mein-verein.example \
  --email vorstand@mein-verein.example --club "Mein Verein" --smtp-host smtp.example.org --version 0.8.0
sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.example Vera Vorstand      # erste Admin-Person
```

- **Vereinsmarke**: Name, Logo, Farben, Begriffe und die erste Admin-Person lassen sich gleich mitgeben
  (`--logo https://…/logo.svg --primary '#117733' --group-one Team --group-other Teams --admin-first Vera …`).
  Danach ändert man sie im Admin-Bereich der App oder mit `deploy/branding.sh` ([Vereinsmarke](docs/betrieb/vereinsmarke.md)).
- **Anhänge** brauchen einen S3-Speicher; den kann der Installer gleich einrichten (`--s3-endpoint`, `--s3-bucket`,
  `--s3-access-key` …) oder man trägt ihn später nach ([Anhänge](docs/betrieb/anhaenge.md)).
- **Ein Image für alle**: Die Web-App liest Name, Farben, Logo und Begriffe zur Laufzeit aus dem Instanz-Manifest des
  Servers; die Anmeldeseite folgt demselben Design.
- **Updates**: `update.sh [--version X.Y.Z | --rollback]`, mit `--announce` sehen alle Geräte vorher ein
  Wartungsfenster ([Updates](docs/betrieb/updates.md)).
- Auf einem Hetzner-Server erprobt ([Erprobt](docs/betrieb/erprobt.md)); Schritt für Schritt:
  [Vom leeren Konto zum Vereinsserver](docs/betrieb/vom-konto-zum-verein.md).
- Entwickler können den Code per Git holen (`install.sh --ref v0.2.1 --repo URL`) und das Image selbst bauen
  (`docker build -t clubforge:dev .`).

Vorlagen für Hetzner Cloud, AWS und Google Cloud (OpenTofu/cloud-init) liegen in [`deploy/cloud/`](deploy/cloud/README.md).
Die vollständige Anleitung für Vereins-Ehrenamtliche (Voraussetzungen, Kosten, DNS, Mail, Anhänge, Karten, Mitgliederquelle,
Backups und Restore, Updates und Wartung, Überwachung, Fehlerbehebung, Datenschutz, Deinstallation) steht in
[docs/betrieb/](docs/betrieb/README.md).

## Testpersonen

Fiktiv, E-Mail-Domain `example.org`; angelegt von `deploy/zitadel/bootstrap.py` (Login) und
`server/clubforge/seed.py` (Daten im Testverein mit 400 Mitgliedern, 100 Gruppen, 100.000 Nachrichten).

| Person | E-Mail | Rolle im Testverein |
|---|---|---|
| Ada Admin | `ada.admin@example.org` | Vereins-Admin, Admin in der Gruppe „Orga Kasse" |
| Tom Trainer | `tom.trainer@example.org` | Gruppen-Admin Schwimmen, verantwortlich für Trainings |
| Mia Mitglied | `mia.mitglied@example.org` | normales Mitglied in 8 Gruppen |
| Pia Privat | `pia.privat@example.org` | nur in der Gruppe „Orga Kasse", zu einem privaten Termin eingeladen |
| Ole Offline | `ole.offline@example.org` | Mitglied in Schwimmen und Rad (für Offline-/Sync-Tests) |
| Eva Extern | `eva.extern@example.org` | in keiner Gruppe (sieht nur Vereinsweites) |

Der Testverein nutzt die neutralen Grundbegriffe (Gruppe, Abteilung, Mitglied, Termin, Kanal, Thema).

## Mitmachen

Issues und Pull Requests sind willkommen, siehe [CONTRIBUTING.md](CONTRIBUTING.md); Sicherheitslücken bitte vertraulich
melden ([SECURITY.md](SECURITY.md)). Regeln für Mitwirkende und Coding-Agenten (Docker-only, Commands,
Rechte-Dreiklang, Tests) stehen in [AGENTS.md](AGENTS.md). Testdaten sind immer fiktiv (`example.org`).

## Continuous Integration

GitHub Actions (`.github/workflows/`) baut den Stack in Containern und führt Lint, Typprüfung, Web-Export und
die Server-Tests inklusive Contract-Test aus, jeweils nur für geänderte Bereiche; die Playwright-Suite läuft manuell
und wöchentlich. Aufbau,
Laufzeiten und die Prüfung des Contract-Tests stehen in [docs/ci.md](docs/ci.md).

## Lizenz

[GNU Affero General Public License v3.0 oder später](https://www.gnu.org/licenses/agpl-3.0.html)
(SPDX: `AGPL-3.0-or-later`). Ausgenommen sind das Plugin-SDK (`packages/plugin-sdk`, `docs/plugins/sdk`) und die Vorlagen und Beispiele
(`plugins/vorlagen`, `plugins/beispiele`): Sie stehen unter MIT, damit Plugins jede Lizenz tragen dürfen. Fremde Bestandteile nennt
[THIRD-PARTY.md](THIRD-PARTY.md).
