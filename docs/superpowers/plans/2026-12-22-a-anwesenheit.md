# Anwesenheit (Modul `attendance`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Umsetzung durch den Strang A selbst, ohne Subagenten.

**Goal:** Verantwortliche und Vereins-Admins haken je Einzeltermin ab, wer da war, auch offline; andere sehen nichts davon.

**Architecture:** Eigene Tabelle `attendance` mit eigenen Triggern für `aud_members` und `in_window`; die eigene Zeile kommt über den Stream `me`,
alle anderen über `events_personal` (Bucket je Person, kein neuer). Gelöschte Einträge (Frist, Anonymisierung) wandern als Zahl nach
`attendance_total`, das nur auf dem Server liegt. Geschrieben wird nur über `attendance.set`.

**Tech Stack:** Alembic, FastAPI/pydantic, PowerSync Sync Streams, React Native (Expo), Playwright.

**Spec:** [Entwurf § 5](../specs/2026-12-22-push-diagnose-store-design.md), [Koordination](2026-12-22-koordination.md)

## Global Constraints

- Migration `0051_attendance.py`, `revision = "0051"`, `down_revision = "0047"`. Keine geteilte Funktion ersetzen (parallele Stränge).
- Modul standardmäßig aus. Keine Benachrichtigung, keine Rangliste, kein Domänenereignis.
- Jede Stream-Abfrage endet auf `auth.user_id() IN me_ok`, kein `OR`, keine `aud_*`-Spalte auf dem Gerät.
- `VERSION`, `CHANGELOG.md`, `apps/mobile/app/index.tsx`, `ui/shell.tsx` (Navigation) bleiben unberührt. Kataloge: Präfix `attendance`.
- Befehle gegen den Stack nur über `~/.clubforge-local/slot anwesenheit …`.

## Festlegungen

| Frage | Entscheidung |
|---|---|
| Fenster | `[start_at − 60 min, end_at + 14 Tage]`; „danach“ zählt ab **Ende**, damit mehrtägige Termine passen |
| Zeitpunkt der Erfassung | Payload `marked_at`. Der Server kappt auf seine Uhr (Zukunft gibt es nicht) und prüft ihn gegen das Fenster |
| Umgehung | Eine Geräteuhr lässt sich verstellen. Deshalb nimmt der Server höchstens **7 Tage** nach Fensterende noch etwas an; `received_at` hält den Eingang fest, `set_by` die Person |
| Reihenfolge | Der spätere `marked_at` gewinnt; ein älterer Nachzügler ändert nichts (`stale: true`). Offen: Nach einem Zurücknehmen fehlt die Zeile, ein älterer Nachzügler trägt dann wieder ein |
| `present` | `true`, `false` oder `null` = Eintrag zurücknehmen (Fehlgriff beim Ergänzen) |
| Vereins-Admins | lesen alle Einträge; abhaken nur bei Terminen, die sie sehen (sonst `404`) |
| Verantwortliche | `event_responsible` ∪ `occurrence_responsible`, wie `commitment.set` |
| Anonymisierung | eigene Einträge werden gelöscht, die Zahl bleibt in `attendance_total` |
| Termin löschen | Anwesenheit zählt als Abhängigkeit (`has_dependencies`), kein Kaskadieren |
| Gelöschter Termin | Verantwortliche sehen nichts mehr, die Person ihren Eintrag und Vereins-Admins weiter |

## Review Focus

1. Verantwortung wechselt bei vorhandenen Einträgen: neue Person sieht sie, frühere nicht mehr (Task 1).
2. Gerät schickt nach Tagen ohne Netz: innerhalb der Nachfrist zählt die Erfassung, danach kommt eine verständliche Ablehnung (Task 2).
3. Zwei Verantwortliche haken dieselbe Person verschieden ab: die spätere Erfassung gilt, unabhängig von der Reihenfolge des Eingangs (Task 2).
4. Modul aus, während noch Commands warten: `module_disabled`, Daten bleiben (Task 2).
5. Anonymisierung nach der Aufbewahrung zählt niemanden doppelt (Task 3).

---

### Task 1: Tabelle, Rechte an drei Stellen, Contract-Test

**Files:** Create `server/alembic/versions/0051_attendance.py`, `server/tests/test_attendance.py`; Modify `deploy/powersync/sync-config.yaml`,
`server/clubforge/authz.py`, `server/clubforge/seed.py`, `server/tests/test_contract.py`, `server/tests/test_definer_grants.py`

**Interfaces (Produces):**
- `attendance(id, occurrence_id, member_id, present, set_by, marked_at, received_at, created_at, updated_at, aud_members, in_window)`, eindeutig je Termin und Person, `id = stable("attendance", occurrence_id, member_id)`
- `attendance_total(id = Einzeltermin, present, absent, updated_at)`, nicht in der Publication
- `cf_my_attendance_occurrence_ids()` (cf_api), `cf_occurrence_has_attendance(uuid)` (cf_api), `cf_refresh_attendance(uuid)` (nur Trigger)
- `Visibility.attendance(m, id)`, `Visibility.manages_attendance(m, occurrence_id)`; `python -m clubforge.seed attendance`

- [ ] Contract-Test: beide Tabellen in `RLS_TABLES`; `test_attendance_sanity` (Person ohne Zusage, eingeschränkte Liste, abweichende Verantwortliche,
      Admin ohne Verantwortung, eigene Zeile außerhalb des Fensters, unbeteiligtes Mitglied des Rudels sieht 0 Zeilen)
- [ ] `test_audience_follows_responsibles`: Verantwortliche am Event und am Termin wechseln, Admin-Recht kommt und geht, Termin gelöscht; RLS und `aud_members` stimmen jeweils überein
- [ ] Migration, Streams, `authz.py`, Seed; `slot anwesenheit up`, `slot anwesenheit test tests/test_contract.py tests/test_definer_grants.py tests/test_attendance.py` grün; Commit

### Task 2: Modul und Command `attendance.set`

**Files:** Create `server/clubforge/attendance.py`; Modify `club_config.py`, `commands.py`, `events.py` (Abhängigkeit), `locales/*/modules.json`,
`locales/en/problems.json`; Test `test_attendance.py`

**Interfaces (Produces):** `AttendanceSet{occurrence_id, member_id, present: bool | None, marked_at: AwareDatetime | None}` → `{id, present, stale}`;
`OPENS_BEFORE = 60 min`, `CLOSES_AFTER = 14 Tage`, `ACCEPT_LATE = 7 Tage`; Codes `attendance_too_early`, `attendance_closed`, `not_in_audience`

- [ ] Tests: Rechte (Mitglied und Rudel-Admin `403`, Verantwortliche, abweichende Verantwortliche und Admin ok), Modul aus, Fenster mit allen vier Grenzen,
      Zukunft gekappt, Nachfrist, Reihenfolge, Zurücknehmen, Person ohne Zusage in/außerhalb der Zielgruppe, abgesagt, Idempotenz, gleiche ID wie in core, Löschen des Termins `has_dependencies`
- [ ] Umsetzen, grün, Commit

### Task 3: Aufbewahrung, Anonymisierung, Export, Archiv

**Files:** Modify `lifecycle.py`, `archive.py`, `docs/betrieb/datenschutz.md`, `docs/spec/docs/SPEC.md`, `SPEC-v2-architektur.md`, `AGENTS.md`; Test `test_attendance.py`

**Interfaces:** `attendance.freeze(conn, *, before: datetime | None = None, member_id: UUID | None = None) -> int`,
`attendance.totals(conn, occurrence_id) -> dict | None`; Export `anwesenheit.json`; Archiv-Antwort `attendance: {present, absent} | null`

- [ ] Tests in zurückgerollter Transaktion: Frist 24 Monate, Zahl bleibt, zweiter Lauf ändert nichts, Anonymisierung nach Teil-Frist zählt nicht doppelt, Export nur eigene Zeilen, Archiv-Zahl nur für Berechtigte und nur mit Modul
- [ ] Umsetzen, grün, Commit

### Task 4: core

**Files:** Create `packages/core/src/attendance.ts`, `attendance.test.ts`, `i18n/messages/{de,en}/attendance.json`; Modify `club-config.ts`, `schema.ts`,
`commands.ts`, `queries.ts`, `ids.test.ts`, `i18n/catalog.ts`, `admin.json`, `index.ts`

**Interfaces (Produces):** `attendanceId(occ, member)`, `attendancePhase(startAt, endAt, now): 'early' | 'open' | 'closed'`,
`setAttendance(db, me, occurrenceId, memberId, present: boolean | null)` (`target_id` = ID des Eintrags, damit „Deine Antwort“ nicht auf „Wird gesendet“ springt),
`Q_ATTENDANCE`, `Q_MY_ATTENDANCE`, `Q_ATTENDANCE_CANDIDATES`

- [ ] Tests: Grenzen der Phase, ID-Vektor gleich wie pytest, Modul standardmäßig aus; umsetzen, Commit

### Task 5: Oberfläche und E2E

**Files:** Create `apps/mobile/src/ui/attendance.tsx`, `e2e/tests/51-anwesenheit.spec.ts` (nächste freie Nummer); Modify `apps/mobile/app/termin/[id].tsx`,
`src/data.ts`, `src/archive.ts`, `ui/archived-occurrence.tsx`, `seed.py` (E2E-Termin)

- [ ] Abschnitt „Anwesenheit“ für Verantwortliche und Admins, direkt unter dem Überblick, solange das Fenster offen ist (danach nur lesen): Zeile je Person
      mit zwei Tasten rechts (mindestens 52 px, „Da“ und „Nicht da“, erneutes Tippen nimmt zurück), Zähler „x da, y nicht da, z offen“, Zahl der Gäste, Suche zum Ergänzen
- [ ] Eigener Eintrag als eine Zeile in „Deine Antwort“
- [ ] E2E: Tom hakt Mia ab und ergänzt Ole offline, nach der Verbindung steht es auf dem Server; Mia sieht nur ihren Eintrag; Modul aus blendet aus

### Task 6: Abschluss

- [ ] ruff, typecheck, vitest, ganze pytest-Suite, E2E; Abschlussbericht mit Changelog-Zeilen
