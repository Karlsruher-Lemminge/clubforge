# Continuous Integration

GitHub Actions bildet die Prüfungen aus [AGENTS.md](../AGENTS.md) ab. Alles läuft in Containern; auf dem
Runner wird nichts installiert (Docker, `curl`, `openssl` und `python3` bringt `ubuntu-24.04` mit).

## Workflows

| Datei | Auslöser | Inhalt |
|---|---|---|
| `.github/workflows/ci.yml` | Push, Pull Request | Jobs `lint`, `app`, `server` (laufen parallel) |
| `.github/workflows/e2e.yml` | manuell (`workflow_dispatch`), nächtlich 02:17 UTC | Playwright-Suite gegen den vollen Stack |
| `.github/actions/stack-up/` | von beiden genutzt | Images bauen, Testzertifikat und `deploy/.env` erzeugen, Stack starten, auf Bereitschaft warten, Testverein anlegen |
| `.github/ci/compose.ci.yaml` | von `stack-up` | Compose-Ergänzung: die API vertraut dem selbstsignierten Testzertifikat |
| `.github/ci/check-contract.py` | `server` | prüft in der JUnit-Datei, dass alle Contract-Tests gelaufen sind |

### `ci.yml`

- **lint**: `ruff check` im offiziellen ruff-Image (Version wie in `server/uv.lock`). Konfiguration steht in
  `server/pyproject.toml`. Der Job ist vorläufig `continue-on-error` (siehe „Bekannte Punkte").
- **app**: im Container `node:22.20.0-bookworm-slim` `pnpm install --frozen-lockfile`, `pnpm typecheck`
  (tsc für `@clubforge/core` und `apps/mobile`) und `pnpm test` (Vitest); danach der Web-Export über
  `apps/mobile/Dockerfile`.
- **server**: Server-Image bauen, Stack starten (Postgres/ParadeDB, Zitadel mit Login und Bootstrap,
  `migrate` mit `alembic upgrade head`, PowerSync, `api`, `worker`, Caddy), Testverein per `seed`, dann
  `pytest` im Profil `tools` (`tests`) mit JUnit-Ausgabe. `check-contract.py` stellt sicher, dass
  `test_contract.py` vollständig gelaufen ist, nicht übersprungen oder abgewählt. Der Web-Export ist hier
  nicht nötig und wird nicht gebaut.

### `e2e.yml`

Wie `server`, zusätzlich Web-Export und E2E-Image, danach `seed e2e` (Fixture-Termine) und
`npx playwright test`. Berichte (`results.json`, `measurements.json`, Screenshots, Traces) liegen als Artefakt
`e2e-reports` am Lauf. `e2e/reports/auth/` (gespeicherte Sitzungen) wird nicht hochgeladen.

## Umgebung in der CI

- Hostname `ci.clubforge.example.org`; er gilt nur im Docker-Netz (Caddy-Alias). Der Runner erreicht den Stack
  über `127.0.0.1` mit `curl --resolve`, der Playwright-Container über den Alias.
- `deploy/gen-env.sh ci.clubforge.example.org 127.0.0.1` erzeugt frische Geheimnisse; das selbstsignierte
  Zertifikat liegt in `$RUNNER_TEMP`. Danach werden `TLS_CERT`/`TLS_KEY` umgeschrieben und `CF_SUBNET` gesetzt.
- Caches: pnpm-Store (`actions/cache`, Schlüssel aus `pnpm-lock.yaml`) und Docker-Layer
  (`type=gha`, getrennte Scopes `server`, `web`, `e2e`). Die Basis-Images (Postgres, Zitadel, PowerSync,
  Caddy) zieht jeder Lauf neu.
- Alle Actions sind auf exakte Tags festgelegt, `permissions` ist `contents: read`. Eine Umstellung auf
  Commit-SHAs ist vorgesehen (siehe „Bekannte Punkte").

## Wirksamkeit des Contract-Tests prüfen (Spike S11)

Der Contract-Test soll einen absichtlich eingebauten Fehler in einer Sync-Regel finden. Prüfen, ohne
den Fehler einzuchecken:

1. Auf einem Wegwerf-Branch in `deploy/powersync/sync-config.yaml` eine Regel lockern, z. B. in einem Stream die
   Bedingung auf `aud_rudel` oder `auth.user_id() IN …` entfernen, sodass Personen zu viele Zeilen
   bekommen.
2. `docker compose -f deploy/compose.yaml up -d --force-recreate powersync` (die Datei ist nur als Volume
   eingebunden, kein Image-Build nötig), dann
   `docker compose -f deploy/compose.yaml --profile tools run --rm tests pytest -q tests/test_contract.py`.
3. Erwartet: `test_powersync_matches_authz` schlägt fehl und nennt Tabelle, Mitglied und die Differenz
   („… fehlen, … zu viel"). Die anderen Tests bleiben grün.
4. Zurücksetzen. In der CI genügt es, den Branch zu pushen: der Job `server` muss rot werden.

Der Job `server` schlägt bei einem stillen Überspringen ebenfalls fehl (`check-contract.py`).
Der Test darf nie abgeschwächt werden, nur damit er grün wird.

## Bekannte Punkte

- **Lint ist nicht blockierend.** Der bestehende Code verletzt die konfigurierten Regeln: u. a. Zeilen über 110
  Zeichen in `tests/test_contract.py`, `test_ical.py`, `test_recurrence.py`, `test_auth_search.py`,
  `test_series.py` (E501) und unsortierte Importe in `tests/test_contract.py` (I001). Einmal `ruff check --fix`
  und Umbrüche, dann `continue-on-error` im Job `lint` entfernen.
- **Laufzeit des Seeds.** Der Seed erzeugt 100.000 Nachrichten; PowerSync repliziert sie mit. Das kostet in
  der CI einige Minuten und gehört in jeden `server`-Lauf. Ein kleinerer Seed für die CI wäre eine Code-Änderung.
- **Architektur.** Die Spike-Messungen laufen auf arm64; die CI läuft auf amd64. Die verwendeten Images sind
  Multi-Arch, ein Lauf muss es erst bestätigen.
- **Action-Versionen** sind exakte Tags (veränderbar). Vor der Veröffentlichung auf Commit-SHAs umstellen
  (z. B. mit Dependabot oder `pinact`).
