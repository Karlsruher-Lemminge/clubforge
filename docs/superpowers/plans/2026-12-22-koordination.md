# Koordination 0.8.0 und Plugin-Welle 0

Gilt für alle Stränge. Entwürfe: [Push, Diagnose, Store](../specs/2026-12-22-push-diagnose-store-design.md),
[Plugin-System](../specs/2026-12-22-plugin-system-design.md). Bei Widerspruch gilt der Entwurf, dann dieses Dokument, dann der Plan des Strangs.

## Stränge

| Strang | Branch und Worktree (`~/git/clubforge-wt/…`) | Entwurf | Migration | Stack |
|---|---|---|---|---|
| P1 Gateway | `feat/gateway` | Push § 2.2 | SQLite im Gateway | `gateway` |
| P2 Push in der App | `feat/pushapp` | Push § 2.3 | – | – |
| D Diagnose | `feat/diagnose` | Push § 3 | `0060_diagnose` (0048 gehört der Linkvorschau aus #20) | `diagnose` |
| S1 Store-Paket | `feat/store` | Push § 4.1, 4.2, 4.5, Cookie aus Plugin § 7.1 | – | `store` |
| S2 Nutzerinhalte | `feat/inhalte` | Push § 4.3 | `0049_inhalte` | `inhalte` |
| S3 App-Konto | `feat/konto` | Push § 4.4 | `0050_app_konto` | `konto` |
| A Anwesenheit | `feat/anwesenheit` | Push § 5 | `0051_attendance` | `anwesenheit` |
| P1 Nachtrag: Push an mehrere Geräte | `feat/gateway` | Push § 2 | `0058` (0052–0057 gehören den Plugins) | `gateway` |
| P2 Nachtrag: Abos beim Beenden der Sitzungen löschen | `feat/pushapp` | Push § 2.3 | `0059` | – |
| F Startseite und Navigation | `feat/startseite` | Startseite, Schritte 1 bis 3 und 5 | – | `startseite` |
| F4 Termin neben der Liste, Schnellsuche | `feat/schnellsuche`, ab F Schritt 1 | Startseite, Schritt 4 | – | – |
| W0 Plugin-Verträge | `feat/plugin0` | Plugin § 12 Welle 0 | – | – |
| 1a Registrierung | `feat/plugin1a` | [Schnittstellen](2026-12-22-plugin-schnittstellen.md) | `0052_plugins` | `plugin1a` |
| 1d Paket und Brücke | `feat/plugin1d`, ab 1a Schritt 1 | Schnittstellen | `0053_plugin_web`, nach `0052` | `plugin1d` |
| 1c Sammlungen | `feat/plugin1c`, ab 1d Schritt 1 | Schnittstellen | `0054_plugin_records`, nach `0053` | `plugin1c` |
| 1b Blöcke | `feat/plugin1b`, ab 1a Schritt 1 und Strang F | Schnittstellen, vorerst nur `ui.form`, `ui.table` | – | – |

Basis ist `feat/0.8`. Dorthin führt nur die Koordination zusammen. Plugin-Welle 1 bis 4 werden nach der Prüfung von W0 geplant, „Layout und
Stellen“ setzt Strang F voraus. Trainings-Plugin (OpenAthlete, intervals.icu) ist zurückgestellt.

## Regeln

1. Nur im eigenen Worktree arbeiten. Nie auf `main` oder `feat/0.8` committen, nie pushen, kein Release, keine fremden Worktrees oder Stacks ändern.
2. **Migration:** Dateiname und `revision` tragen die Nummer aus der Tabelle, `down_revision` ist in jedem Strang die von `0047_first_login.py`.
   Die Koordination hängt die Kette beim Zusammenführen um. Nicht „nächste freie Nummer“ nehmen.
   **Ausnahme Plugin-Welle 1:** `0052` → `0053` → `0054` sind schon in den Strängen verkettet, siehe Schnittstellen § 2.
3. **Geteilte Dateien** (`sync-config.yaml`, `commands.py`, `authz.py`, `club_config.py`, i18n-Kataloge, `schema.ts`, `test_contract.py`, `integrations.py`, `lifecycle.py`,
   `webhooks.py`, `outbox.py`): nur eigene
   Zeilen ergänzen, nichts umsortieren oder umformatieren. Schlüssel in Katalogen tragen einen eigenen Präfix.
4. **Nicht anfassen:** `VERSION`, `CHANGELOG.md` (Text im Abschlussbericht liefern), `apps/mobile/app/index.tsx` und die Navigation in
   `ui/shell.tsx` (gehören Strang F).
5. `app.config.ts` gehört S1. P2 schreibt sein Config-Plugin in eigene Dateien und trägt es erst ein, wenn S1 seinen Commit dazu gemacht hat
   (`git log feat/store -- apps/mobile/app.config.ts`), nach `git merge feat/store`.
6. **Test-Stack:** Befehle nur über `~/.clubforge-local/slot <stack> <befehl…>`. Höchstens zwei laufen gleichzeitig, das Skript wartet auf einen
   freien Platz, startet den Stack und hält ihn danach an. `slot <stack> up` baut Image, Stack und Testverein (nötig nach Änderungen an Server-Code
   oder Migration), `slot <stack> test [pytest-Argumente]` lässt Tests laufen. Im Hintergrund starten, Wartezeit einplanen. Nie `docker prune`.
7. Der Hauptstack `clubforge` gehört dem Menschen: nicht stoppen, nicht neu bauen.
8. TypeScript: Prüfung wie in `.github/workflows/ci.yml` (Schritt „Typprüfung und Tests im Container“). Python: ruff wie dort.
9. Commits klein, Betreff deutsch `typ: …`, letzte Zeile `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Keine echten Personen- oder
   Vereinsdaten, keine Geheimnisse.
10. Tests zuerst. Ein Test, der wegen fehlender Konten nicht laufen kann, wird benannt, nicht vorgetäuscht.

## Nahtstelle Gateway und App

Ein Endpunkt im Gateway gehört zu genau einem Verein auf einem Gerät. Der `aes128gcm`-Inhalt geht unverändert durch.

- **APNs:** `{"aps": {"alert": {"title": "clubforge", "body": "Neue Mitteilung"}, "mutable-content": 1}, "cf": {"v": 1, "e": "<endpoint_id>", "b": "<base64url>"}}`,
  Kopfzeilen `apns-push-type: alert`, `apns-topic: <app_id>`, `apns-priority` und `apns-expiration` aus Urgency und TTL.
- **FCM:** nur Daten, keine `notification`: `{"cf_v": "1", "cf_e": "<endpoint_id>", "cf_b": "<base64url>"}`, `android.priority = HIGH`.
- `e` ist die `endpoint_id` aus der Antwort von `POST /v1/endpoints`; damit findet das Gerät Schlüssel und Verein.
- Gerät anlegen: `POST /v1/devices` mit `platform`, `transport`, `target`, `target_kind`, `environment` (`production`, `sandbox`), `app_id`. Token
  melden: `PUT /v1/devices/me/target` mit denselben Feldern ohne `platform`, Antwort `204`.
- Manifest: `push_gateway_transports: string[]` auf oberster Ebene, fehlt das Feld, gilt es als leer.
- Test-Mitteilung: Bestätigt ist ein Gerät, sobald Apple bzw. Google das Ziel annimmt (iOS als unsichtbarer Background-Push, Android mit
  `validate_only`). Ohne Rückmeldung der App; ein fremdes, gültiges Token fiele nicht auf. Dagegen wirken nur die Grenzen je Gerät. Ob
  `validate_only` abgemeldete Ziele erkennt, ist erst mit Firebase-Konto prüfbar.

## Fertig heißt

Plan unter `docs/superpowers/plans/`, alle Aufgaben umgesetzt und committet, Prüfungen gelaufen. Danach prüft je Strang ein Agent, der nicht mitgebaut
hat. Erst dann wird nach `feat/0.8` zusammengeführt, in der Reihenfolge der Migrationen, mit vollem pytest und E2E.
