# Continuous Integration

GitHub Actions bildet die Prüfungen aus [AGENTS.md](../AGENTS.md) ab. Alles läuft in Containern; auf dem
Runner wird nichts installiert (Docker, `curl`, `openssl` und `python3` bringt `ubuntu-24.04` mit).

## Workflows

| Datei | Auslöser | Inhalt |
|---|---|---|
| `.github/workflows/ci.yml` | Push auf `main`, Pull Request; nicht für reine Doku, Webseite, E2E-Specs und `*.md` | Job `checks`, danach `app` und `server` (parallel, je nach geändertem Bereich) |
| `.github/workflows/e2e.yml` | manuell (`workflow_dispatch`), montags 02:17 UTC, wenn sich `main` seit dem letzten grünen Lauf geändert hat | Playwright-Suite gegen den vollen Stack |
| `.github/workflows/desktop.yml` | Tags `v*`, manuell (`workflow_dispatch`) | Windows-Installer der Desktop-App (NSIS, ohne Signatur) als Artefakt |
| `.github/ci/changes.sh` | `checks` | entscheidet, ob `app` und `server` laufen |
| `.github/actions/stack-up/` | von beiden genutzt | Image bauen (`clubforge:dev`), Testzertifikat und `deploy/.env` erzeugen, Stack starten, auf Bereitschaft warten, Testverein anlegen |
| `.github/ci/compose.ci.yaml` | von `stack-up` | Compose-Ergänzung: die API vertraut dem selbstsignierten Testzertifikat |
| `.github/ci/check-contract.py` | `server` | prüft in der JUnit-Datei, dass alle Contract-Tests gelaufen sind |

### `ci.yml`

Actions-Minuten sind im privaten Repo begrenzt; deshalb laufen die teuren Jobs nur, wenn ihr Bereich
sich geändert hat, und Branches nur über den Pull Request. Größter Posten ist `server` (rund 10 Minuten je Lauf).

- **checks**: ein Runner für die schnellen Prüfungen (jeder Job zählt mindestens eine volle Minute):
  `.github/ci/changes.sh` vergleicht mit dem Stand vor dem Push bzw. der Basis des Pull Requests; `server` läuft bei
  Änderungen an `server/`, `deploy/`, `scripts/`, `Dockerfile`, `VERSION`, `.github/` und dem Markenzeichen,
  `app` bei `apps/`, `packages/`, den pnpm-Dateien, `Dockerfile` und `.github/`. Ohne verwertbaren Vorgänger
  (neuer Branch, Force-Push) laufen beide. Dazu `ruff check` im offiziellen ruff-Image (Version wie in
  `server/uv.lock`, Konfiguration in `server/pyproject.toml`) und `scripts/check-version.sh`. Blockierend.
- **app**: im Container `node:22.20.0-bookworm-slim` `pnpm install --frozen-lockfile`, `pnpm typecheck`
  (tsc für `@clubforge/core` und `apps/mobile`) und `pnpm test` (Vitest); danach der Web-Export (Ziel `web` des
  `Dockerfile` in der Repo-Wurzel; Docker-Layer-Cache gemeinsam mit dem Stack-Image).
- **server**: Server-Image bauen, Stack starten (Postgres/ParadeDB, Zitadel mit Login und Bootstrap,
  `migrate` mit `alembic upgrade head`, PowerSync, `api`, `worker`, Caddy), Testverein per `seed`, dann
  `pytest` im Profil `tools` (`tests`) mit JUnit-Ausgabe. `check-contract.py` stellt sicher, dass
  `test_contract.py` vollständig gelaufen ist, nicht übersprungen oder abgewählt. Der Web-Export ist hier
  nicht nötig und wird nicht gebaut.

### `e2e.yml`

Der Job `gate` vergleicht beim Zeitplan den Commit mit dem des letzten grünen Laufs und überspringt die Suite, wenn
sich nichts geändert hat (rund 30 Minuten je Lauf). Vor einem Release von Hand starten.

Wie `server`, zusätzlich Web-Export und E2E-Image, danach `seed e2e` (Fixture-Termine) und
`npx playwright test`. Berichte (`results.json`, `measurements.json`, Screenshots, Traces) liegen als Artefakt
`e2e-reports` am Lauf. `e2e/reports/auth/` (gespeicherte Sitzungen) wird nicht hochgeladen.

### `desktop.yml`

Baut auf `windows-2025` den Web-Export mit `EXPO_PUBLIC_DESKTOP=1` und daraus den NSIS-Installer
(`apps/desktop`, SPEC-desktop). Nur bei Tags und von Hand, weil Windows-Minuten doppelt zählen. macOS baut kein
Runner (zehnfacher Minutenpreis): `apps/desktop/scripts/build-macos.sh` auf dem Mac. Das Artefakt
`clubforge-desktop-windows` bleibt 14 Tage am Lauf; ans Release kommt es von Hand.

## Umgebung in der CI

- Hostname `ci.clubforge.example.org`; er gilt nur im Docker-Netz (Caddy-Alias). Der Runner erreicht den Stack
  über `127.0.0.1` mit `curl --resolve`, der Playwright-Container über den Alias.
- `deploy/gen-env.sh ci.clubforge.example.org 127.0.0.1` erzeugt frische Geheimnisse; das selbstsignierte
  Zertifikat liegt in `$RUNNER_TEMP`. Danach werden `TLS_CERT`/`TLS_KEY` umgeschrieben und `CF_SUBNET` gesetzt.
- Caches: pnpm-Store (`actions/cache`, Schlüssel aus `pnpm-lock.yaml`) und Docker-Layer
  (`type=gha`, getrennte Scopes `image`, `release`, `e2e`). Die Basis-Images (Postgres, Zitadel, PowerSync,
  Caddy) zieht jeder Lauf neu.
- Alle Actions sind auf exakte Tags festgelegt, `permissions` ist `contents: read`. Eine Umstellung auf
  Commit-SHAs ist vorgesehen (siehe „Bekannte Punkte").

## Wirksamkeit des Contract-Tests prüfen (S11)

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

- **Laufzeit des Seeds.** Der Seed erzeugt 100.000 Nachrichten; PowerSync repliziert sie mit. Das kostet in
  der CI einige Minuten und gehört in jeden `server`-Lauf. Ein kleinerer Seed für die CI wäre eine Code-Änderung.
- **Architektur.** Die Messungen laufen auf arm64; die CI läuft auf amd64. Die verwendeten Images sind
  Multi-Arch, ein Lauf muss es erst bestätigen.
- **Action-Versionen** sind exakte Tags (veränderbar). Vor der Veröffentlichung auf Commit-SHAs umstellen
  (z. B. mit Dependabot oder `pinact`).
