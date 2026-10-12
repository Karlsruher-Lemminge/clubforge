# clubforge

Offline-fähige Vereins-App (Arbeitstitel „clubforge"): Termine mit Zu-/Absagen und Warteliste,
Gruppen („Rudel") mit Kanälen, Benachrichtigungen, Suche. Erster Anwender ist ein deutscher Triathlon-Verein.
Open Source unter AGPL-3.0-or-later; ein Produkt, Branding pro Verein.

Stand: Spike-Stack (Variante B). Die Architekturentscheidungen stehen in der Spezifikation, die in einem
separaten, nicht öffentlichen Repository liegt. Im Code und in diesem Repo wird sie als „SPEC-v2 § x.y" zitiert.

## Architektur

```
 Expo-App (iOS/Android/Web) ── lokale SQLite ── PowerSync-SDK
        │ Commands (HTTPS)                         │ Sync (HTTPS, Streaming)
        ▼                                          ▼
      Caddy (TLS, 3 Ports: App+API / Sync / Login)
        │                  │                       │
   FastAPI (api)     PowerSync Service        Zitadel v4 (+ Login v2)
   Worker (outbox)          │                       │
        └──────────── PostgreSQL 17 (ParadeDB / pg_search) ──────┘
```

- **Postgres 17 mit ParadeDB** (`pg_search`): Fachdaten, Row Level Security, BM25-Volltextsuche. Logische
  Replikation für PowerSync. Eigene Rollen: `cf_owner` (Migrationen), `cf_api` (unterliegt RLS),
  `cf_worker` (BYPASSRLS), `cf_powersync` (Replikation).
- **Zitadel v4** mit Login-Oberfläche v2: Anmeldung per OIDC. Die API tauscht den Login gegen eigene
  EdDSA-Access-Tokens (JWKS unter `/api/v1/auth/jwks.json`), die PowerSync prüft.
- **FastAPI-API** (`server/`): Commands (`POST /api/v1/commands/{name}`, idempotent über Idempotency-Key),
  Auth, Suche. Verbindet sich als `cf_api` und setzt pro Transaktion `app.member_id` für RLS.
- **Worker**: verteilt Domain Events aus der Outbox (`domain_event`, LISTEN/NOTIFY) an Consumer
  (z. B. Benachrichtigungen) und pflegt das Sync-Fenster (`in_window`).
- **PowerSync (selbst gehostet)** mit Sync Streams (`deploy/powersync/sync-config.yaml`): bestimmt, welche
  Zeilen auf welches Gerät gelangen.
- **Expo SDK 57 / React Native** (`apps/mobile/`): eine Codebasis für iOS, Android und den statischen
  Web-Export, den Caddy ausliefert. Lesen aus der lokalen DB, Schreiben nur über die Command-Queue.
- **Caddy**: TLS mit vorhandenem Zertifikat (kein ACME), Reverse Proxy für alle Dienste.

## Repo-Layout

| Pfad | Inhalt |
|---|---|
| `deploy/` | `compose.yaml`, `gen-env.sh`, Caddyfile, PowerSync-Konfiguration, Zitadel-Bootstrap, Postgres-Init |
| `server/` | FastAPI-API und Worker (`clubforge/`), Alembic-Migrationen 0001–0006, pytest-Tests (`tests/`) |
| `packages/core/` | `@clubforge/core`: lokales Schema, Commands, Connector, IDs, Formatierung (TypeScript) |
| `apps/mobile/` | Expo-App (Routen in `app/`, Code in `src/`), Dockerfile für den Web-Export |
| `docs/` | Architecture Decision Records (`docs/adr/`), u. a. das Messprotokoll des Spikes (ADR 0001) |

## Schnellstart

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

## Testpersonen

Fiktiv, E-Mail-Domain `example.org`; angelegt von `deploy/zitadel/bootstrap.py` (Login) und
`server/clubforge/seed.py` (Daten im Testverein mit 400 Mitgliedern, 100 Rudeln, 100.000 Nachrichten).

| Person | E-Mail | Rolle im Testverein |
|---|---|---|
| Ada Admin | `ada.admin@example.org` | Vereinsadmin, Admin im Rudel „Orga Kasse" |
| Tom Trainer | `tom.trainer@example.org` | Rudel-Admin Schwimmen, verantwortlich für Trainings |
| Mia Mitglied | `mia.mitglied@example.org` | normales Mitglied in 8 Rudeln |
| Pia Privat | `pia.privat@example.org` | nur Rudel „Orga Kasse", zu einem privaten Termin eingeladen |
| Ole Offline | `ole.offline@example.org` | Mitglied in Schwimmen und Rad (für Offline-/Sync-Tests) |
| Eva Extern | `eva.extern@example.org` | in keinem Rudel (sieht nur Vereinsweites) |

## Entwicklung

Regeln für Mitwirkende und Coding-Agenten stehen in [AGENTS.md](AGENTS.md).

## Continuous Integration

GitHub Actions (`.github/workflows/`) baut den Stack in Containern und führt Lint, Typprüfung, Web-Export und
die Server-Tests inklusive Contract-Test aus; die Playwright-Suite läuft manuell und nächtlich. Aufbau,
Laufzeiten und die Prüfung des Contract-Tests stehen in [docs/ci.md](docs/ci.md).

## Lizenz

[GNU Affero General Public License v3.0 oder später](https://www.gnu.org/licenses/agpl-3.0.html)
(SPDX: `AGPL-3.0-or-later`).
