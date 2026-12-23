# Strang F: „Heute“ und Navigation – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Die App öffnet mit „Heute“ (was steht an, wo fehlt eine Antwort); der Kalender ist wieder nur Kalender, Gruppen, Mitglieder und Apps
liegen unter „Verein“.

**Architecture:** `app/index.tsx` wird wörtlich in Bausteine unter `src/ui/calendar/` und `src/ui/home/` geteilt. Was eine offene Antwort ist, entscheidet
eine reine Funktion in core über Zeilen einer lokalen Abfrage, mit der Uhr als Parameter. Reihenfolge der Abschnitte kommt aus einem Register in core.

**Tech Stack:** Expo Router, React Native Web, PowerSync (SQLite lokal), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-startseite-navigation-design.md`, Schritte 1, 2, 3 und 5. Schritt 4 baut Strang F4 auf Aufgabe 1.

## Global Constraints

- Alle alten Adressen bleiben. Links auf den Kalender zeigen auf `/kalender`, `/` ist „Heute“.
- `nav-kalender`, `nav-chats`, `nav-rudel`, `nav-verzeichnis`, `nav-profil`, `nav-admin` bleiben an den Zielen; ebenso `profile-admin-*`.
- Texte nur über die Kataloge (de und en), neue Schlüssel unter `home.*`, `clubpage.*`, `nav.*`. Begriffe über `useTerms`/`useAllTerms`.
- Tippflächen mindestens 44 px; jede Antwort im Screenreader mit Titel und Datum.
- „Heute“ nur aus der lokalen Datenbank, Ziel unter 300 ms. Keine Migration, kein neuer Command, keine Änderung am Sync.
- `VERSION`, `CHANGELOG.md`, `app.config.ts` nicht anfassen; in geteilten Dateien nur eigene Zeilen ergänzen.

## Festlegungen

- **Persönlich eingeladen** heißt auf dem Gerät `event.visibility = 'private'`: Nur dann gibt es `event_invitee` (`events.py`), und wer den Termin
  dann sieht, ist eingeladen, verantwortlich oder hat ihn angelegt. Eingeladene selbst sind nicht im Sync.
- **Acht Wochen** sind lokal vorhanden: Eigene Zusagen und ihre Termine kommen ohne Fenster (`events_committed`, `aud_always`).
- **Bekannte Grenze:** „Dieser und alle folgenden“ erzeugt ein neues Event; dort zählt die alte Zusage nicht mehr.
- **Rückgängig:** Der Server kennt keine Rücknahme auf „keine Antwort“. Die Antwort steht deshalb erst 8 s als lokale Zeile (`pending_answer`,
  nur auf dem Gerät), danach wird daraus das übliche `commitment.set`. Rückgängig löscht nur die Zeile. Beim Verlassen von „Heute“, im Hintergrund und beim
  nächsten Start wird sofort übernommen, damit nichts verloren geht.
- **Voller Termin:** mit Warteliste heißt der Knopf „Warteliste“ und führt auf die Terminseite; ohne Warteliste gilt die Anmeldung als geschlossen.
- **Filter „Ohne Antwort“:** alle Termine ohne eigene Antwort, deren Anmeldung offen ist, nicht nur die der Regel.

## Review Focus

1. Antwort getippt und App sofort geschlossen oder neu geladen: Die Antwort darf nicht verloren gehen (Aufgabe 3, E2E).
2. Zwei Tabs offen: Aus einer Antwort wird genau ein Command (Aufgabe 3, Vitest mit doppelter Übernahme).
3. Anmeldeschluss läuft ab, während „Heute“ offen ist: Die Zeile verschwindet von selbst (Aufgabe 2, Frist genau erreicht).
4. Verein ohne Verzeichnis, Neuigkeiten, Umfragen oder Integrationen: kein leerer Abschnitt, kein toter Eintrag (Aufgabe 5).
5. Person ohne Gruppe, ohne Termine oder vor dem ersten Sync: „Heute“ sagt nicht zu früh „nichts los“ (Aufgabe 4).

---

### Aufgabe 1: Kalender herauslösen (Schritt 1)

**Files:** Create `apps/mobile/app/kalender.tsx`, `src/ui/calendar/{screen,list,calm-list,week,month,parts}.tsx`, `src/ui/home/{next-start,news}.tsx`;
Modify `app/index.tsx`.

**Interfaces:** `CalendarScreen()` aus `screen.tsx`; `ListView`, `DaySection`, `OccurrenceRow` aus `list.tsx`; `CalmDays` aus `calm-list.tsx`;
`WeekView`, `MonthView`; `ArchiveNote`, `attendanceLabel`, `untilText`, `StatusTag`, `MyStatus`, `pressed` aus `parts.tsx`; `NextStart`, `NewsLead`,
`NewsStrip`, `CalmNews` unter `home/`.

- [ ] Code wörtlich verschieben, Kennungen und Merker (`calendar.*`) unverändert. `/` und `/kalender` zeigen denselben Bildschirm.
- [ ] Prüfen, dass keine Zeile verloren ging (sortierter Vergleich der Rümpfe), `pnpm typecheck`, `pnpm test`, Web-Export.
- [ ] Commit `chore: Kalender in Bausteine geteilt, Adresse /kalender`; Nachricht mit Commit an `main`.

### Aufgabe 2: Regel und Register in core (Schritt 2)

**Files:** Create `packages/core/src/open-answers.ts`, `home-blocks.ts` samt `.test.ts`; Modify `queries.ts`, `index.ts`.

**Interfaces:**
- `answerDeadline(o): string` (Beginn minus `rsvp_deadline_min`), `isFull(o): boolean`, `canAnswer(o, now: string): boolean`
- `openAnswers<T extends AnswerRow>(rows: T[], me: string, now: string): T[]`, `HOME_ANSWERS = 3`
- `Q_UPCOMING` zusätzlich mit `rsvp_deadline_min`, `waitlist_on`, `responsible_ids`, `in_my_group`, `series_accepted_at`
- `layoutBlocks(blocks: Block[], cfg?: {order?: string[]; hidden?: string[]}): string[]`, `HOME_BLOCKS`, `CLUB_BLOCKS`; `Block = {id, fixed?, required?}`

- [ ] Tests: Serie mit Zusage vor 55 und vor 57 Tagen; private Einladung; verantwortlich; Einzeltermin eigener und fremder Gruppe; Vereinstermin ohne
  Gruppe zählt nicht; eigene Antwort; Absage; Frist genau erreicht und eine Minute davor; voll mit und ohne Warteliste, Gäste zählen mit; 14 Tage
  über beide Zeitumstellungen (Kalendertage in Vereinszeit); Sortierung nach Schluss, dann Beginn.
- [ ] Tests Register: Standardreihenfolge, feste Abschnitte lassen sich nicht verschieben, unbekannte Kennungen übergangen, neue an ihrer Stelle, nur
  „news“ und „apps“ ausblendbar.
- [ ] Rot, umsetzen, grün, Commit.

### Aufgabe 3: Antwort mit Rückgängig

**Files:** Modify `packages/core/src/schema.ts` (`pending_answer`, `localOnly`), `commands.ts`; Test `commands.answers.test.ts`; Create
`apps/mobile/src/answers.ts`.

**Interfaces:** `holdAnswer(db, occurrenceId, status)`, `undoAnswer(db, occurrenceId)`, `commitAnswers(db, me, before?: string)`, `ANSWER_UNDO_MS = 8000`;
`useAnswers()` liefert die gehaltenen Antworten und übernimmt sie nach Ablauf.

- [ ] Tests: Übernahme schreibt Zusage und genau einen Eintrag in `command_queue`; zweite Übernahme nichts; Rückgängig hinterlässt nichts; `before`
  lässt frische stehen; eine inzwischen anders gegebene Antwort gewinnt.
- [ ] Umsetzen, Commit.

### Aufgabe 4: „Heute“ und Kalender ohne fremde Blöcke

**Files:** Create `src/ui/home/{screen,hints,answers,news-list,apps}.tsx`; Modify `app/index.tsx`, `calendar/screen.tsx`, `ui/extensions.tsx`, Kataloge `home.json`.

- [ ] Abschnitte in der Reihenfolge des Registers, `OnboardingGate` außen; Kennungen `home`, `home-hints`, `home-next`, `home-answers`,
  `answer-<id>`, `answer-<id>-going|-declined|-undo`, `answers-all`, `home-empty`. Bestehende Kennungen (`next-start`, `news-home`, `open-polls`, `ext-card-*`) ziehen mit um.
- [ ] Kalender: nächster Start, Neuigkeiten, Umfragen, Karten, Regeln weg; dritter Filter `filter-open`; `/kalender?filter=offen` wählt ihn.
- [ ] Links auf den Kalender umstellen, Commit.

### Aufgabe 5: Reiter, Seitenleiste, „Verein“ (Schritt 3)

**Files:** Create `app/verein.tsx`, `src/ui/club-page.tsx`; Modify `src/ui/shell.tsx`, `app/profil.tsx`, Kataloge.

- [ ] Handy und Tablet: Heute, Kalender, Chats, Verein, Ich. Desktop: Heute, Kalender, Chats, Gruppen, Mitglieder, Apps, Verwaltung, Profil.
- [ ] „Verein“: eigene Gruppen, alle Gruppen, Mitglieder, Neuigkeiten, Apps, Vereinsseiten, Verwaltung (nur Admins) aus `CLUB_BLOCKS`. Verwaltung verlässt das Profil.
- [ ] Reiter „Verein“ ist auch auf `/rudel`, `/verzeichnis`, `/neuigkeiten`, `/admin` aktiv. Commit.

### Aufgabe 6: Hinweis, Doku, E2E (Schritt 5)

**Files:** Modify `notify_cmds.py` (ein Schlüssel `hint:home-nav`), `test_notifications.py`, `docs/spec/docs/SPEC.md`, `SPEC-darstellung.md`, `AGENTS.md`/`CLAUDE.md`,
`e2e/tests/helpers.ts` und betroffene Tests, `.maestro/*`; Create `e2e/tests/52-heute.spec.ts` (freie Nummer prüfen).

- [ ] Schließbarer Hinweis je Person, zusätzlich lokal gemerkt (älterer Server lehnt den Schlüssel ab).
- [ ] E2E neu: Zusage offline von „Heute“, Rückgängig ohne Spur auf dem Server, Neuladen im Rückgängig-Fenster, Filter „Ohne Antwort“, alte Adressen, „Verein“ für Admin und Mitglied.
- [ ] typecheck, vitest, Web-Export, pytest für den Hinweis, E2E; Bilder bei 390, 768, 1280 px in vier Darstellungen ansehen und nachbessern.
