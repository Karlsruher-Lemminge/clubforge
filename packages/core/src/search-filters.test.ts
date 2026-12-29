import { describe, expect, it } from 'vitest';

import { dayStartIso, filterParams, filtersFromParams, personTerm, presetRange, rangeIso, rangeLabel, suggest, type SuggestContext } from './search-filters';

// Samstag, 24.10.2026 (wie im Entwurf)
const TODAY = '2026-10-24';
const CTX: SuggestContext = {
  today: TODAY,
  locale: 'de',
  people: [
    { id: 'p-tom', name: 'Tom Trainer' },
    { id: 'p-tob', name: 'Tobias Schwimmer' },
    { id: 'p-mia', name: 'Mia Mitglied' },
  ],
  groups: [{ id: 'g-lauf', name: 'Laufgruppe Abend' }],
};

describe('Zeitraum', () => {
  it('Schnellwahl', () => {
    expect(presetRange('today', TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(presetRange('week', TODAY)).toEqual({ from: '2026-10-19', to: '2026-10-25' });
    expect(presetRange('next7', TODAY)).toEqual({ from: TODAY, to: '2026-10-30' });
    expect(presetRange('month', TODAY)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(presetRange('last30', TODAY)).toEqual({ from: '2026-09-25', to: TODAY });
    expect(presetRange('past', TODAY)).toEqual({ to: '2026-10-23' });
  });

  it('Mitternacht in Berlin, auch an den Tagen der Zeitumstellung', () => {
    expect(dayStartIso('2026-10-24')).toBe('2026-10-23T22:00:00.000Z');
    expect(dayStartIso('2026-12-01')).toBe('2026-11-30T23:00:00.000Z');
    expect(dayStartIso('2026-10-25')).toBe('2026-10-24T22:00:00.000Z');
    expect(dayStartIso('2026-03-29')).toBe('2026-03-28T23:00:00.000Z');
    expect(rangeIso({ from: '2026-10-24', to: '2026-10-24' })).toEqual({ since: '2026-10-23T22:00:00.000Z', until: '2026-10-24T22:00:00.000Z' });
  });

  it('Beschriftung', () => {
    expect(rangeLabel({ from: '2026-10-31', to: '2026-10-31' })).toBe('Sa., 31.10.');
    expect(rangeLabel({ from: '2026-05-01', to: '2026-05-31' })).toBe('Mai 2026');
    expect(rangeLabel({ from: '2026-11-02', to: '2026-11-15' })).toBe('2.11. – 15.11.');
    expect(rangeLabel({ from: '2026-10-01' })).toBe('ab 1.10.');
    expect(rangeLabel({ to: '2026-11-15' }, 'en')).toBe('until 11/15');
  });

  it('URL-Parameter: nur, was passt', () => {
    const f = filtersFromParams({ from: '2026-10-01', to: 'gestern', author: '0190a1b2-0000-7000-8000-000000000001', rudel: 'x', sort: 'date' });
    expect(f).toEqual({ from: '2026-10-01', author: '0190a1b2-0000-7000-8000-000000000001', sort: 'date' });
    expect(filterParams(f)).toEqual({ from: '2026-10-01', author: '0190a1b2-0000-7000-8000-000000000001', sort: 'date' });
  });
});

describe('Vorschläge beim Tippen', () => {
  it('Wochentag: der nächste nach heute', () => {
    const [s] = suggest('lauftreff samstag', CTX);
    expect(s).toMatchObject({ kind: 'date', filters: { from: '2026-10-31', to: '2026-10-31' }, rest: 'lauftreff' });
  });

  it('Doppelpunkt hinter dem Schlüsselwort', () => {
    for (const q of ['lauftreff von: tom', 'lauftreff von:tom', 'lauftreff Von : Tom'])
      expect(suggest(q, CTX)).toEqual([expect.objectContaining({ kind: 'person', filters: { author: 'p-tom' }, rest: 'lauftreff' })]);
    expect(suggest('in: lauf', CTX)[0]).toMatchObject({ kind: 'group', filters: { rudel: 'g-lauf' }, rest: '' });
    expect(suggest('plan seit: 1.10.', CTX)[0]).toMatchObject({ filters: { from: '2026-10-01' }, rest: 'plan' });
    expect(suggest('plan until:15.11.', { ...CTX, locale: 'en' })[0]).toMatchObject({ filters: { to: '2026-11-15' }, rest: 'plan' });
  });

  it('Suchwort hinter dem Namen: nur, wenn der Name ganz dasteht', () => {
    expect(suggest('von: tom training', CTX)[0]).toMatchObject({ kind: 'person', name: 'Tom Trainer', rest: 'training' });
    expect(suggest('von Tom  Trainer plan', CTX)[0]).toMatchObject({ name: 'Tom Trainer', rest: 'plan' });
    expect(suggest('von to training', CTX)).toEqual([]);
  });

  it('fragt das Verzeichnis nach dem ersten Wort des Namens', () => {
    expect(personTerm('plan von: Tom Tr', 'de')).toBe('Tom');
    expect(personTerm('from:mia', 'en')).toBe('mia');
    expect(personTerm('davon tom', 'de')).toBe('');
  });

  it('Person nach Namensanfang, höchstens drei', () => {
    const s = suggest('lauftreff von to', CTX).filter((x) => x.kind === 'person');
    expect(s.map((x) => x.name)).toEqual(['Tom Trainer', 'Tobias Schwimmer']);
    expect(s[0]).toMatchObject({ filters: { author: 'p-tom' }, rest: 'lauftreff' });
    // Nachname zählt auch
    expect(suggest('von mitgl', CTX).map((x) => x.name)).toEqual(['Mia Mitglied']);
  });

  it('Gruppe, Art und Monat', () => {
    const s = suggest('nachrichten trinkflasche im mai in lauf', CTX);
    expect(s.find((x) => x.kind === 'type')).toMatchObject({ type: 'message', rest: 'trinkflasche im mai in lauf' });
    expect(s.find((x) => x.kind === 'date')).toMatchObject({ filters: { from: '2026-05-01', to: '2026-05-31' }, rest: 'nachrichten trinkflasche in lauf' });
    expect(s.find((x) => x.kind === 'group')).toMatchObject({ filters: { rudel: 'g-lauf' }, rest: 'nachrichten trinkflasche im mai' });
  });

  it('Monat: der nächstgelegene, bei Gleichstand der vergangene', () => {
    const month = (q: string) => suggest(q, CTX).find((x) => x.kind === 'date')?.filters;
    expect(month('dezember')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(month('april')).toEqual({ from: '2026-04-01', to: '2026-04-30' });
    expect(month('januar')).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('Tage als Zahl, offen nach einer Seite', () => {
    const range = (q: string) => suggest(q, CTX).find((x) => x.kind === 'date')?.filters;
    expect(range('seit 1.10.')).toEqual({ from: '2026-10-01' });
    expect(range('bis 15.11.')).toEqual({ to: '2026-11-15' });
    expect(range('31.10.2025')).toEqual({ from: '2025-10-31', to: '2025-10-31' });
    expect(range('31.2.')).toBeUndefined();
  });

  it('nichts erkannt, nichts vorgeschlagen; Wörter mitten im Wort zählen nicht', () => {
    expect(suggest('schwimmtraining', CTX)).toEqual([]);
    expect(suggest('heutemorgen', CTX)).toEqual([]);
    expect(suggest('von t', CTX)).toEqual([]);
  });

  it('englisch', () => {
    const s = suggest('ride tomorrow from tom', { ...CTX, locale: 'en' });
    expect(s.map((x) => x.kind).sort()).toEqual(['date', 'person', 'type']);
  });

  it('Begriffe des Vereins als Art', () => {
    const s = suggest('trainings im mai', { ...CTX, typeWords: { event: ['trainings'] } });
    expect(s.find((x) => x.kind === 'type')).toMatchObject({ type: 'event', rest: 'im mai' });
  });
});
