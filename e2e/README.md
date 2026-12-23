# E2E-Tests (Playwright)

Browser-Tests gegen den laufenden Stack (Web-Export, API, PowerSync, Zitadel-Login). Sie laufen im Container
`e2e` (Playwright, arm64-fähig) und messen nebenbei die Kriterien (Latenz, Speicher, Start).

## Ausführen

Stack muss laufen (`docker compose -f deploy/compose.yaml up -d --build`), im Verzeichnis `deploy/`:

```bash
# 1. frische Fixture-Termine anlegen (Kapazität, Ablehnung, Latenz); nach Änderungen an seed.py: build migrate
docker compose --profile tools run --rm -T seed python -m clubforge.seed e2e
# 2. Suite
docker compose build -q e2e && docker compose --profile tools run --rm -T e2e npx playwright test
```

- Die Fixtures liegen außerhalb des E2E-Containers (Datenbankzugriff), deshalb ist Schritt 1 ein eigener Aufruf.
  Die Tests nehmen jeweils den neuesten Fixture-Termin (Zeitstempel im Titel) und räumen ihre Zusagen auf; die
  Suite lässt sich mit denselben Fixtures wiederholen.
- `CF_BASE_URL` und `CF_TEST_PASSWORD` setzt `compose.yaml`. Einzelne Dateien: `npx playwright test 04`.
- Projekte: `mobile` (390×844) und `desktop` (1280×800, nur `desktop.spec.ts` und die Stichprobe der Größen). Weitere
  Größen laufen nur mit der Stichprobe `44-groessen.spec.ts` (Start, Kalender, Termin anlegen und zusagen, Gruppe, Chat,
  Mitglied, Profil, Verwaltung): `groesse-360`, `groesse-320` (nur Darstellung), `tablet-768`, `tablet-1180`,
  `quer-844`, `schrift-200` (Basis-Schriftgröße 32 px) und `zoom-200` (1280×800 bei 200 %). Jede besuchte Seite wird auf
  waagerechtes Scrollen und Tippflächen unter 44 px geprüft (`expectLayout` in `helpers.ts`), z. B.
  `npx playwright test 42 --project=tablet-768`.

## Abschottung der Plugins

`e2e/plugin-sandbox/run.sh` prüft in Chromium, Firefox und WebKit die Kopfzeilen der Plugin-Pakete
(`server/clubforge/plugins/headers.v1.json`) und die Brücke mit SDK und Host ([ADR 0004](../docs/adr/0004-plugin-system.md)). Es braucht nur
das E2E-Image, keinen Stack, und läuft nicht mit der Suite oben. WebKit ist hier die Linux-Fassung von Playwright, nicht Safari.

## Ergebnisse

Unter `reports/` (nicht eingecheckt): `results.json`, `measurements.json` (Latenz p50/p95, Speicher,
Start- und Sync-Zeiten), Screenshots und Traces fehlgeschlagener Tests, `auth/` (gespeicherte Sitzungen).

## Hinweise

- `ownerSql` (helpers.ts) greift über `CF_E2E_DB_URL` als Eigentümer auf die Datenbank zu, nur für Tests, die Zeit
  überspringen müssen (z. B. Nachricht auf „abgelaufen“ setzen, `14-selbstloeschend.spec.ts`).
- Anmeldung einmal je Persona in `tests/global-setup.ts`; die Tests starten mit leerer lokaler Datenbank.
- Mit selbstsigniertem Zertifikat (lokaler Stack) übernimmt der Shared Worker von PowerSync `ignoreHTTPSErrors` nicht:
  Der Sync auf dem Sync-Port scheitert mit `ERR_CERT_AUTHORITY_INVALID`, die App bleibt „offline“. Abhilfe lokal: eine
  eigene Konfiguration, die `playwright.config.ts` um `launchOptions: { args: ['--ignore-certificate-errors'] }` ergänzt
  (`npx playwright test -c <datei>`).
- Offline wird mit einem lokalen Proxy simuliert (`helpers.ts`, `openApp(..., offlineable)`), weil
  `context.setOffline` den Shared Worker der Synchronisation nicht erreicht.
- Latenzwerte auf dem Raspberry Pi und im Docker-Netz sind nur Richtwerte; gemessen wird vom Klick auf A bis zur
  Änderung im DOM von B (gleicher Rechner, gleiche Uhr).
- E2E und die Server-Tests (pytest) nicht gleichzeitig starten: beide ändern die Benachrichtigungs-Einstellungen
  derselben Testpersonen (`16-benachrichtigungen`, `test_notifications.py`), und die Server-Tests spielen die Outbox
  neu ab. Läuft beides parallel, kann ein Glocken-Eintrag trotz abgeschalteter Glocke entstehen.
- `19-zustellung.spec.ts` liest die Mails des Testsystems über die Mailpit-API (`CF_MAILPIT_URL`, im Dienst `e2e`
  gesetzt). Push selbst (Abo im Browser, Zustellung) prüfen die Server-Tests; Headless-Chromium erreicht den Push-Dienst
  nicht zuverlässig.
