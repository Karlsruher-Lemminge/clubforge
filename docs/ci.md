# Continuous Integration

GitHub Actions bildet die Prüfungen aus [AGENTS.md](../AGENTS.md) ab. Alles läuft in Containern; auf dem
Runner wird nichts installiert (Docker, `curl`, `openssl`, `node` und `python3` bringt `ubuntu-24.04` mit).

## Workflows

| Datei | Auslöser | Inhalt |
|---|---|---|
| `.github/workflows/ci.yml` | Push auf `main`, Pull Request; nicht für reine Doku, Webseite, E2E-Specs und `*.md` | Job `checks`, im Pull Request danach `app`, wenn der Bereich geändert ist |
| `.github/workflows/server.yml` | Label `server-tests` am Pull Request, manuell, `full.yml` | Server-Tests gegen den Stack |
| `.github/workflows/e2e.yml` | manuell, `full.yml` | Playwright-Suite gegen den vollen Stack |
| `.github/workflows/full.yml` | manuell, `release.yml` | `server` und `e2e` zusammen |
| `.github/workflows/release.yml` | Tags `v*` | baut und veröffentlicht die Images, erst nach grünem `full` auf demselben Commit ([Versionen](versionen.md)) |
| `.github/workflows/desktop.yml` | Tags `v*`, manuell (`workflow_dispatch`) | Windows-Installer der Desktop-App (NSIS, ohne Signatur) als Artefakt |
| `.github/workflows/testflight.yml` | manuell | iOS-App bauen und nach TestFlight hochladen ([App Store](app-store.md)) |
| `.github/workflows/app.yml` | Label `app-tests` am Pull Request, manuell | Android-App bauen, Maestro-Abläufe im Emulator auf Handy und Tablet ([App-Tests](app-tests.md)) |
| `.github/ci/changes.sh` | `checks` | entscheidet, ob `app` und die Prüfung der Caddyfiles laufen |
| `.github/actions/stack-up/` | von `server`, `e2e` und `app` genutzt | Images bauen (`clubforge:dev`, `-video`, `-test`), Testzertifikat und `deploy/.env` erzeugen, Stack starten, auf Bereitschaft warten, Testverein anlegen |
| `.github/ci/compose.ci.yaml` | von `stack-up` | Compose-Ergänzung: die API vertraut dem selbstsignierten Testzertifikat; dazu Hilfsdienste für E2E (`assistent`, `beispiel-app`) und Ausnahmen, die nie in den Betrieb gehören |
| `.github/ci/check-contract.py` | `server` | prüft in der JUnit-Datei, dass alle Contract-Tests gelaufen sind |

### Wann läuft was?

Actions-Minuten sind in privaten Repos und Forks begrenzt. Schnelle Prüfungen laufen deshalb immer, teure nur einmal je Anlass:

| Anlass | Was läuft | Minuten, etwa |
|---|---|---|
| Push in einen Pull Request | `ci`: `checks` und, wenn App oder Pakete geändert sind, `app` | 5 |
| Vor dem Mergen: Label `server-tests` | `server` | 30 bis 45 |
| App geändert, vor einem Release: Label `app-tests` oder von Hand | `app`: APK bauen, Abläufe auf Handy und Tablet | rund 40 min: APK 10 min, danach gleichzeitig Handy 26 min und Tablet 28 min |
| Push auf `main` | `ci`: nur `checks` | 1 |
| Vor einem Release: `full` von Hand auf `main`, sonst beim Tag | `server` und `e2e` | 60 bis 90 |

**Vor dem Mergen** das Label `server-tests` setzen, wenn der Pull Request Server, Betrieb, `Dockerfile` oder Sync ändert,
und den grünen Lauf abwarten. Der Check gehört zum Commit: Nach einem weiteren Push fehlt er, dann das Label entfernen und
neu setzen. Setzen darf es, wer im Repo mindestens die Rolle „Triage“ hat.

### `ci.yml`

- **checks**: ein Runner für die schnellen Prüfungen (jeder Job zählt mindestens eine volle Minute):
  `.github/ci/changes.sh` vergleicht mit dem Stand vor dem Push bzw. der Basis des Pull Requests; die Caddyfiles prüft
  es bei Änderungen an `server/`, `deploy/`, `scripts/`, `Dockerfile`, `VERSION`, `.github/` und dem Markenzeichen,
  `app` läuft bei `apps/`, `packages/`, den Plugin-Verträgen (`docs/plugins/schema`, `docs/plugins/sdk`,
  `server/clubforge/plugins/`), den pnpm-Dateien, `Dockerfile` und `.github/`. Ohne verwertbaren Vorgänger
  (neuer Branch, Force-Push) läuft beides. Dazu `ruff check` im offiziellen ruff-Image (Version wie in
  `server/uv.lock`, Konfiguration in `server/pyproject.toml`) und `scripts/check-version.sh`, der Abgleich
  von Plugin-, API- und MCP-Doku mit dem Code, die Suche nach Privatem und toten Links (`scripts/test-public-check.py`) und die
  Skript-Tests ohne Stack (`scripts/test-plugin-serve.py`, `test-rollback.sh`, `test-check.sh`, `test-backup.sh`). Blockierend.
- **app**: im Container `node:22.20.0-bookworm-slim` `pnpm install --frozen-lockfile`, `pnpm typecheck`
  (tsc für `@clubforge/core` und `apps/mobile`) und `pnpm test` (Vitest); danach der Web-Export (Ziel `web` des
  `Dockerfile` in der Repo-Wurzel; Docker-Layer-Cache gemeinsam mit dem Stack-Image).

### `server.yml`

Server-Image bauen, Stack starten (Postgres/ParadeDB, Zitadel mit Login und Bootstrap,
`migrate` mit `alembic upgrade head`, PowerSync, `api`, `worker`, `pdfrender`, `video`, Caddy, VaultS3, Mailpit),
Testverein per `seed`, dann `pytest` im Profil `tools` (`tests`) mit JUnit-Ausgabe. `check-contract.py` stellt sicher, dass
`test_contract.py` vollständig gelaufen ist, nicht übersprungen oder abgewählt. Der Web-Export
steckt im Image, wird hier aber nicht ausgeliefert.

### `e2e.yml`

Wie `server`, zusätzlich mit ausgeliefertem Web-Export und E2E-Image, danach `seed e2e` (Fixture-Termine) und
`npx playwright test`. Die Suite läuft in drei gleichzeitigen Teilen (`--shard`, ganze Dateien), jeder mit eigenem Stack.
Berichte (`results.json`, `measurements.json`, Screenshots, Traces) liegen je Teil als Artefakt `e2e-reports-<Teil>` am Lauf. `e2e/reports/auth/` (gespeicherte Sitzungen) wird nicht hochgeladen.

### `desktop.yml`

Baut auf `windows-2025` den Web-Export mit `EXPO_PUBLIC_DESKTOP=1` und daraus den NSIS-Installer
(`apps/desktop`, SPEC-desktop). Nur bei Tags und von Hand, weil Windows-Minuten doppelt zählen. macOS baut kein
Runner (zehnfacher Minutenpreis): `apps/desktop/scripts/build-macos.sh` auf dem Mac. Das Artefakt
`clubforge-desktop-windows` bleibt 14 Tage am Lauf; ans Release kommt es von Hand.

## Umgebung in der CI

- Hostname `ci.clubforge.example.org`; er gilt nur im Docker-Netz (Caddy-Alias). Der Runner erreicht den Stack
  über `127.0.0.1` mit `curl --resolve`, der Playwright-Container über den Alias.
- `deploy/gen-env.sh ci.clubforge.example.org 127.0.0.1` erzeugt frische Geheimnisse; das selbstsignierte
  Zertifikat liegt in `$RUNNER_TEMP`. Danach werden `TLS_CERT`/`TLS_KEY` umgeschrieben und `CF_SUBNET` und
  `CF_SMTP_HOST=mailpit` gesetzt.
- Caches: pnpm-Store (`actions/cache`, Schlüssel aus `pnpm-lock.yaml`) und Docker-Layer
  (`type=gha`, getrennte Scopes `image`, `release`, `e2e`). Die Basis-Images (Postgres, Zitadel, PowerSync,
  Caddy) zieht jeder Lauf neu.
- `permissions` ist `contents: read`; mehr bekommen nur einzelne Jobs in `release.yml`.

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
4. Zurücksetzen. In der CI genügt es, `server` von Hand auf dem Branch zu starten: Der Job muss rot werden.

Der Job `server` schlägt bei einem stillen Überspringen ebenfalls fehl (`check-contract.py`).
Der Test darf nie abgeschwächt werden, nur damit er grün wird.

## Bekannte Punkte

- **iPhone und iPad** baut und testet die CI noch nicht. Bis dahin von Hand: [App bauen und testen](app-tests.md).
- **Laufzeit des Seeds.** Der Seed erzeugt 100.000 Nachrichten; PowerSync repliziert sie mit. Das kostet in
  der CI einige Minuten und gehört in jeden `server`-Lauf. Ein kleinerer Seed für die CI wäre eine Code-Änderung.
- **Architektur.** Die Messungen laufen auf arm64; die CI läuft auf amd64. Die verwendeten Images sind
  Multi-Arch, ein Lauf muss es erst bestätigen.
- **Actions** sind auf Commit-SHAs festgelegt, der Tag steht als Kommentar daneben. Beides zusammen aktualisieren.
