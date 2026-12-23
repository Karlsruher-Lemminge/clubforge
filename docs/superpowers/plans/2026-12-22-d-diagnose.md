# Strang D: Versionen im Einsatz, Protokoll, „Fehler melden“ – Plan

> Umsetzung durch den Strang-Agenten selbst, Aufgabe für Aufgabe, Tests zuerst (superpowers:executing-plans).

**Ziel:** Der Verein sieht App-Versionen im Einsatz und bekommt Fehlerberichte, die nichts enthalten, was die Person nicht gesehen hat.

**Aufbau:** Alles Prüfbare liegt als reine Funktion in `packages/core` (dort läuft Vitest), die App verdrahtet nur. Der Server bekommt ein
Modul `clubforge/diagnose.py` (REST) und die Migration `0060_diagnose`.

**Spec:** [Push, Diagnose, Store § 3](../specs/2026-12-22-push-diagnose-store-design.md), [Koordination](2026-12-22-koordination.md)

## Feste Vorgaben

- `revision = "0060"`, `down_revision = "0058"`, Datei `0060_diagnose.py`. Migration in einem Zug fertig schreiben, `downgrade` muss gehen.
- Nicht anfassen: `VERSION`, `CHANGELOG.md`, `app/index.tsx`, Navigation in `ui/shell.tsx`, `app.config.ts`.
- 200 Einträge im Arbeitsspeicher; ein Absturz-Eintrag höchstens 24 Stunden; ausführliches Protokoll 7 Tage; 5 Berichte in 24 Stunden; 90 Tage.
- Texte in `diag.json` (de, en); in geteilte Kataloge nur, was dort stehen muss (`notify.*`, `admin.audit.*`).

## Entscheidungen

| Frage | Festlegung |
|---|---|
| Versionsangabe beim Refresh | tolerant: Unbekanntes wird verworfen, nie `422`. Im selben `UPDATE` wie die Rotation, sonst droht `token_reuse` |
| Web | Header `X-CF-App-Version` an `GET /auth/token`; `platform = web`, keine OS-Version (Browser melden sie nicht verlässlich) |
| Aktive Sitzung | nicht widerrufen, nicht abgelaufen, Person aktiv, in 14 Tagen benutzt (SPEC-v2 § 9.5). Ohne Version = „unbekannt“, zählt nicht als aktuell |
| Erlaubte Werte im Protokoll | nur Aufzählungen aus Positivlisten und begrenzte Zahlen; Unbekanntes wird `other`. Nie `error.message` |
| Nutzlast | ein Objekt; Anzeige läuft generisch über alle Blätter, es gibt keine zweite Feldliste |
| Protokollzeilen | in der Nutzlast schon als Text, so wie angezeigt |
| Kennung | aus der ID des Berichts, die das Gerät erzeugt; steht schon in der Vorschau, macht Wiederholungen idempotent |
| Anonymisierung | Berichte der Person werden gelöscht (`OWN_ROWS`) |

## Worauf besonders zu achten ist

1. Refresh mit unsinnigen Angaben (`app_version` als Zahl, 5000 Zeichen): Sitzung läuft weiter, Wert bleibt der alte.
2. Fehlermeldung mit Zeilenumbruch und Name im Stacktrace: weder Meldung noch Vereinsadresse (Bundle-URL) bleiben übrig.
3. Antwort auf das Senden geht verloren, Person tippt erneut: ein Bericht, dieselbe Kennung, zählt einmal.
4. Uhr des Geräts wird zurückgestellt: ausführliches Protokoll läuft trotzdem höchstens 7 Tage; beschädigter Speicher stört den Start nicht.
5. Absturz ohne Sitzung oder in der Sitzungsschicht: Fehlerseite erscheint trotzdem, dann nur Teilen und Kopieren.

## Aufgaben

### 1. Server: Migration, Versionen, Verwaltung › System
Dateien: `0060_diagnose.py`, `auth.py`, `login_broker.py`, `login_email.py`, `diagnose.py`, `main.py`, `tests/test_diagnose.py`
- `session.os_major smallint`; Tabelle `problem_report` (`id`, `member_id`, `note` ≤ 2000, `data jsonb`, `status open|done`, `created_at`, `done_at`,
  `done_by`) mit RLS: lesen Person selbst und Vereins-Admins, anlegen nur für sich, ändern nur Vereins-Admins (Spalten `status`, `done_at`, `done_by`).
- `auth.client_info(app_version, platform, os_major) -> dict` verwirft Ungültiges.
- `GET /api/v1/admin/system` → `{server_version, server_build, min_app_version, active, supported, unknown, versions: [{version, platform, count, supported}], systems: [{platform, os_major, count}]}`
- Tests: Refresh aktualisiert, alte App ohne Angaben behält den Wert, Unsinn schadet nicht, Web-Header, Zählung samt „unbekannt“, nur Admins, keine Namen in der Antwort.

### 2. Server: Fehlerberichte
Dateien: `diagnose.py`, `notify_rules.py`, `notify_recipients.py`, `lifecycle.py`, `authz.py`, Kataloge, `test_contract.py`, `seed.py`
- `POST /api/v1/problem-reports` `{id, note, data}` → `{id, ref}`; `429 problem_report_limit`; Wiederholung mit derselben ID idempotent.
- `GET /api/v1/admin/problem-reports?status=open|all`, `POST …/{id}/status {status}` mit Audit `problem_report.done|reopen`.
- Regel `problem_report` (Glocke), Ereignis `ProblemReported`, Ziel `/admin/fehlerberichte`, alle aktiven Vereins-Admins außer der Person selbst.
- Aufbewahrung in `retention`, `fehlerberichte.json` im Export, `OWN_ROWS`.

### 3. core: Protokoll
Dateien: `diag-events.ts`, `diag-log.ts` und Tests
- `diag.log(code, fields)`, `diag.lines()`, `diag.crash(kind, error)`, `diag.lastCrash()`, `diag.setVerbose(on)`, `diag.attach(store)`; Speicher als
  Schnittstelle `DiagStore { read(key), write(key, value | null) }`, Uhr als Parameter.
- Tests: jede erlaubte Zeichenkette kommt aus einer Liste; feindliche Werte (Name, Adresse, Telefon, JWT, URL) landen bei keinem Code und keinem Feld im
  Protokoll; Stacktrace ohne Meldung und Host; Fristen; `ROUTES` stimmt mit den Dateien unter `app/` überein.

### 4. core: Bericht
Dateien: `problem-report.ts` und Test, `connector.ts`
- `buildReport(input)`, `withoutLog(report)`, `reportRows(report)`, `reportText(report)`, `githubText(report)`, `reportRef(id)`.
- Tests: Zeilen der Anzeige ergeben zurückgerechnet genau die Nutzlast, auch bei unbekannten zusätzlichen Feldern; GitHub-Fassung ohne Person, Freitext und Adresse.

### 5. App
Dateien: `src/diag-store.{native,web}.ts`, `src/diagnostics.ts`, `src/ui/problem-report.tsx`, `src/ui/crash.tsx`, `app/profil/fehler-melden.tsx`, `ueber.tsx`,
`connect-club.tsx`, `_layout.tsx`, `session.tsx`, `auth.*.ts`, `desktop/bridge.ts`, `desktop-shell.desktop.tsx`, Capability `log:default`
### 6. Verwaltung: `app/admin/system.tsx`, `app/admin/fehlerberichte.tsx`, `useAdminAreas`
### 7. Doku: `datenschutz.md`, Vorlagen der Datenschutzerklärung, `SPEC.md`, `SPEC-v2-architektur.md`, `AGENTS.md`
### 8. E2E `51-fehler-melden.spec.ts`: angezeigter Text gleich abgefangener Nutzlast, Bericht in der Verwaltung, erledigt
### 9. Prüfungen: ruff, typecheck, vitest, Web-Export, ganze pytest-Suite
