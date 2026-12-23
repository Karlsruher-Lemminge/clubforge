# Strang F4: Termin neben der Liste und Schnellsuche – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Am Rechner öffnet sich ein Termin rechts neben der Kalenderliste, und ⌘K bzw. Strg+K öffnet eine Schnellsuche über der Seite.

**Architecture:** Der Kalender wird ein vierter Bereich von `SplitFrame`, aber nur in der Ansicht „Liste“; die Pfadregeln stehen als reine Funktionen in
core. Die Schnellsuche ist ein Dialog über `Shell`, der die vorhandenen Abfragen (Gerät und Server) nutzt; feste Einträge, Reihenfolge und Auswahl sind reine
Funktionen in core.

**Tech Stack:** Expo Router, React Native Web, PowerSync, Vitest (nur core), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-startseite-navigation-design.md` § 5 letzter Absatz und § 6; `SPEC-darstellung.md` § 1.1.

## Global Constraints

- Nicht anfassen: `app/index.tsx`, `app/profil.tsx`, `src/ui/home/*`, `VERSION`, `CHANGELOG.md`. In `ui/shell.tsx` genau eine Zeile, in `calendar/screen.tsx` nur
  Kopf und Ansicht.
- Texte in einer eigenen Katalogdatei `quick.json` (de, en); `nav.split.calendar` für den Hinweis. Begriffe über `useAllTerms`.
- Kein neuer Suchdienst, keine Migration. Alte Adressen bleiben, `useRemembered` behält Signatur und Schlüssel (`calendar.*`).
- Tippflächen mindestens 44 px. Neue Kennungen beginnen mit `quick-`; `search-input` bleibt der Seite `/suche`.

## Festlegungen

- **Spalten im Kalender:** Schwelle wie `SplitFrame` (`splitAvailable`). Breiten nach der freigegebenen Vorschau: der Termin rechts schmal (40 %, 370 bis
  520 px), die Liste bekommt den Rest. Bei Chats, Gruppen und Mitgliedern bleibt es bei 320 bis 380 px links.
- **Wann geteilt:** `/kalender`, `/termin/<id>` und `/vorschau/<id>` (Vorschauen stehen in derselben Liste), wenn die Ansicht „Liste“ gilt. Ohne gemerkte
  Ansicht gilt der Standard (Woche, „Minimalistisch“: Liste); ein Link öffnet dann wie heute die ganze Seite.
- **Ansicht wechseln, während ein Termin offen ist:** führt nach `/kalender`, sonst stünde der Termin allein da.
- **Kürzel:** am Mac nur ⌘K (Strg+K löscht dort in Textfeldern die Zeile), sonst nur Strg+K; nie mit Alt oder Umschalt. Es wirkt auch aus
  Eingabefeldern, deren Inhalt und Fokus bleiben; bei einem anderen offenen Dialog passiert nichts. Nochmals drücken schließt.
- **Reihenfolge:** Seiten, Personen, Gruppen, Termine, Apps, Vom Verein, Verwaltung, Nachrichten, Neuigkeiten, zuletzt „Vom Server“ und „Alle Treffer“. Treffer
  vom Server verschieben nichts, was schon dasteht.
- „Heute“ zeigt auf `/`; bis zum Zusammenführen mit F ist das noch der Kalender.

## Review Focus

1. Schnell getippt und sofort Enter: Es öffnet sich der Treffer zum Getippten, nicht der zum vorigen Buchstaben (Aufgabe 4, E2E).
2. Server antwortet spät oder mit dem vorigen Begriff: Auswahl und Liste springen nicht (Aufgabe 3, `quickSections`, `currentKey`).
3. Mitglied ohne Vereinsrolle sucht „Verwaltung“ oder „Protokoll“: kein Eintrag (Aufgabe 4, E2E).
4. Rechts ein Termin offen, links auf „Woche“ gewechselt: Die Woche erscheint (Aufgabe 2, E2E).
5. AltGr+K, Strg+Umschalt+K, Strg+K am Mac im Chat: nichts passiert (Aufgabe 3, Vitest).

---

### Aufgabe 1: Pfadregeln und Breiten in core

**Files:** Create `packages/core/src/split.ts`, `split.test.ts`; Modify `index.ts`.

**Interfaces (Produces):** `SPLIT_SECTIONS`, `SplitSection` (`/chats | /rudel | /verzeichnis | /kalender`), `CalendarMode = 'list' | 'week' | 'month'`,
`defaultCalendarMode(width, calm): CalendarMode`, `calendarDetailId(path): string | null`, `splitSection(path, mode): SplitSection | null`,
`splitWidths(width, section): {list: number; detail: number}`.

- [ ] Tests:
```ts
expect(splitSection('/kalender', 'list')).toBe('/kalender');
expect(splitSection('/kalender', 'week')).toBeNull();
expect(splitSection('/termin/t1', 'list')).toBe('/kalender');
expect(splitSection('/termin/t1', 'month')).toBeNull();
for (const p of ['/', '/termin/neu', '/termin/bearbeiten/t1', '/termin', '/kalenderblatt']) expect(splitSection(p, 'list')).toBeNull();
expect(splitSection('/chats/c1', 'week')).toBe('/chats');
expect(calendarDetailId('/vorschau/p1')).toBe('p1');
expect(defaultCalendarMode(1280, false)).toBe('week'); // calm oder < 700: 'list'
expect(splitWidths(1280, '/kalender')).toEqual({ list: 602, detail: 402 });
expect(splitWidths(1280, '/chats')).toEqual({ list: 380, detail: 624 });
// alle Breiten ab der Schwelle: Liste >= 320, Termin 370 bis 520
```
- [ ] Rot, umsetzen, grün, Commit `feat: Regeln für den Termin neben der Kalenderliste`.

### Aufgabe 2: Termin neben der Liste

**Files:** Modify `src/ui/remember.ts` (`useStored<T>(key): [T | undefined, (v: T) => void]`, abonnierbar), `src/ui/split.tsx`, `src/ui/shell.tsx` (eine Zeile),
`app/_layout.tsx`, `app/kalender.tsx`, `src/ui/calendar/{screen,list,calm-list}.tsx`, `src/ui/event-preview.tsx`, `src/ui/calm.tsx`, `src/ui/onboarding.tsx`,
`app/termin/[id].tsx`, Katalog `nav.json`; Create `src/ui/calendar/mode.ts`, `e2e/tests/54-termin-neben-liste.spec.ts`.

**Interfaces:** Consumes Aufgabe 1. Produces `useCalendarMode()`, `useSplitSection(): SplitSection | null`, `useDetailWidth(): number` (Spalte statt Fenster),
`useCompactPane(): boolean` (Liste schmaler als 560 px), `useSelectedOccurrence(): string | null`.

- [ ] Rahmen, Shell und Kalender lesen dieselbe Ansicht. Rechts ohne Auswahl `SplitEmpty` mit `nav.split.calendar`.
- [ ] Gewählte Zeile: Fläche und `aria-current`, in allen drei Zeilenarten (Termin, „Minimalistisch“, Vorschau).
- [ ] Terminseite entscheidet nach `useDetailWidth()`; Rückfall von Zurück ist `/kalender`.
- [ ] Die Begrüßung leitet aus der Spalte nur auf `/kalender` um, nie von einem geöffneten Link weg.
- [ ] E2E: öffnen, Adresse, markierte Zeile, Scrollstand, zweiter Termin, Zurück, Neuladen; Bearbeiten ganze Seite; Woche ganze Breite; Wechsel auf
  Woche bei offenem Termin; 900 px und Handy einspaltig.
- [ ] typecheck, Commit `feat: Termin öffnet sich neben der Kalenderliste`.

### Aufgabe 3: Schnellsuche in core

**Files:** Create `packages/core/src/quick-search.ts`, `quick-search.test.ts`, `i18n/messages/{de,en}/quick.json`; Modify `index.ts`, `i18n/catalog.ts`,
`i18n/coverage.test.ts`.

**Interfaces (Produces):** `isApple(platform): boolean`, `isQuickKey(e, apple): boolean`, `QUICK_PAGES: QuickPage[]` (`{id, href, label?, term?, hint?, module?}`),
`matchEntries<T extends {title: string; words?: string}>(q, entries, limit): T[]`, `QuickRow = {key, kind, title, sub?, href?, url?}`,
`quickSections(rows, server): {kind: QuickKind | 'server'; rows: QuickRow[]}[]`, `currentKey(keys, picked): string | null`, `moveKey(keys, current, dir): string | null`.

- [ ] Tests: Kürzel (Review Focus 5); `matchEntries`: alle Wörter, am Wortanfang vor mitten im Wort, Titel vor Hinweis, „uber“ findet „Über die App“, ab
  drei Buchstaben auch mitten im Wort, leerer Begriff nichts; `quickSections`: Reihenfolge, Grenze je Art, Dubletten des Servers fallen weg, Zeilen davor
  bleiben gleich; `moveKey` läuft um; `currentKey` fällt auf den ersten zurück.
- [ ] `coverage.test.ts` prüft Schlüssel aus `QUICK_PAGES` und `quick.kind.*`.
- [ ] Rot, umsetzen, grün, Commit `feat: Regeln der Schnellsuche`.

### Aufgabe 4: Dialog, Kürzel und Knopf

**Files:** Create `src/search.ts` (`Hit`, `hitTarget`, `deviceHits`, `useServerSearch` wörtlich aus `app/suche.tsx`), `src/ui/quick-search.tsx`,
`src/ui/quick-search-dialog.tsx`, `e2e/tests/55-schnellsuche.spec.ts`; Modify `app/suche.tsx`, `src/data.ts` (`useLocalSearch` meldet `fetching`), `app/_layout.tsx`,
`src/ui/week-nav.tsx` (Kalendertasten ruhen in Dialogen).

**Interfaces:** Produces für Strang F: `QuickSearchButton()` aus `src/ui/quick-search` (Kennung `quick-search-open`, außerhalb des Rechners `null`), `useQuickSearch():
{open(): void} | null`; `QuickSearchProvider` liegt in `_layout.tsx` über `Shell`.

- [ ] Abfragen laufen nur bei offenem Dialog. Feste Einträge sofort, Gerät nach 80 ms, Server nach 250 ms.
- [ ] Feld als `combobox` mit `aria-activedescendant`, Liste `listbox`/`option`, Dialog mit Namen, Zahl der Treffer als `status`. Fokus bleibt im Feld und geht nach
  dem Schließen an das Element, das ihn beim Öffnen hatte.
- [ ] Enter vor dem Ergebnis wartet auf das Ergebnis zum getippten Begriff.
- [ ] E2E nur mit Tastatur: öffnen, Pfeile, Enter, Escape, Fokus zurück, Text im Chatfeld bleibt, Woche springt nicht, Verwaltung nur für Admin, offline.
- [ ] typecheck, vitest, `export:web`, `export:desktop`; Commit `feat: Schnellsuche mit ⌘K und Strg+K`.
