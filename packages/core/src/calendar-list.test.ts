import { describe, expect, it } from 'vitest';

import { answerWord, dayEntries, listDays, weekBlocks, foldedCancelled } from './calendar-list';

const o = (id: string, start_at: string) => ({ id, start_at });
const p = (id: string, start_at: string, all_day = 0) => ({ id, start_at, all_day });
const ids = (e: { row: { id: string } }[]) => e.map((x) => x.row.id);

describe('listDays', () => {
  it('Feiertage ohne Termin stehen nur zwischen dem ersten und letzten Eintrag', () => {
    const rows = [o('a', '2026-12-23T18:00:00.000Z'), o('b', '2026-12-28T18:00:00.000Z')];
    const also = (k: string) => ['2026-12-25', '2027-01-01'].includes(k);
    expect(listDays(rows, [], null, also).map((d) => d.key)).toEqual(['2026-12-23', '2026-12-25', '2026-12-28']);
    expect(listDays([], [], null, also)).toEqual([]);
  });

  it('lässt leere Tage weg und ordnet Vorschauen nach der Uhrzeit ein', () => {
    const days = listDays(
      [o('rad', '2026-12-26T08:00:00.000Z'), o('lauf', '2026-12-28T06:00:00.000Z')],
      [p('see', '2026-12-26T07:00:00.000Z'), p('spaet', '2026-12-26T18:00:00.000Z')],
    );
    expect(days.map((d) => d.key)).toEqual(['2026-12-26', '2026-12-28']);
    expect(ids(days[0].entries)).toEqual(['see', 'rad', 'spaet']);
    expect(days[0].entries.map((e) => e.kind)).toEqual(['preview', 'occurrence', 'preview']);
  });

  it('ein Tag nur mit Vorschauen steht da', () => {
    expect(listDays([], [p('see', '2026-12-26T07:00:00.000Z')]).map((d) => d.key)).toEqual(['2026-12-26']);
  });

  it('der angetippte Tag steht auch leer an seiner Stelle, aber nicht allein', () => {
    const rows = [o('a', '2026-12-26T08:00:00.000Z'), o('b', '2026-12-29T08:00:00.000Z')];
    const days = listDays(rows, [], '2026-12-27');
    expect(days.map((d) => [d.key, d.entries.length])).toEqual([['2026-12-26', 1], ['2026-12-27', 0], ['2026-12-29', 1]]);
    expect(listDays(rows, [], '2026-12-26')).toHaveLength(2);
    expect(listDays([], [], '2026-12-27')).toEqual([]);
  });

  it('zählt den Tag in Vereinszeit', () => {
    expect(listDays([o('spaet', '2026-12-26T23:30:00.000Z')], []).map((d) => d.key)).toEqual(['2026-12-27']);
  });
});

describe('dayEntries', () => {
  it('ganztägig zuerst; bei gleicher Zeit der eigene Termin vor der Vorschau', () => {
    const e = dayEntries([o('eigen', '2026-12-26T08:00:00.000Z')], [p('vorschau', '2026-12-26T08:00:00.000Z'), p('tag', '2026-12-26T22:00:00.000Z', 1)]);
    expect(ids(e)).toEqual(['tag', 'eigen', 'vorschau']);
  });

  it('vergleicht Zeiten, nicht Zeichen', () => {
    expect(ids(dayEntries([o('b', '2026-12-26T08:00:00.500Z'), o('a', '2026-12-26T08:00:00Z')], []))).toEqual(['a', 'b']);
  });
});

describe('weekBlocks', () => {
  it('zwei Wochen ab Montag, über den Jahreswechsel und die Zeitumstellung', () => {
    const [a, b] = weekBlocks('2026-12-21', 2);
    expect([a[0], a[6], b[0], b[6]]).toEqual(['2026-12-21', '2026-12-27', '2026-12-28', '2027-01-03']);
    expect(new Set(weekBlocks('2026-10-19', 2).flat()).size).toBe(14);
    expect(weekBlocks('2026-12-21', 1)).toHaveLength(1);
  });
});

describe('answerWord', () => {
  const now = '2026-12-25T10:00:00.000Z';
  const row = {
    my_status: null as string | null,
    cancelled_at: null as string | null,
    start_at: '2026-12-26T08:00:00.000Z',
    end_at: '2026-12-26T10:00:00.000Z',
    capacity: null as number | null,
    going: 0,
    guests: 0,
    waitlist_on: 0,
    rsvp_deadline_min: 0,
  };
  const word = (over: Partial<typeof row>) => answerWord({ ...row, ...over } as never, now);

  it('nennt die eigene Antwort, auch nach dem Termin', () => {
    for (const s of ['going', 'maybe', 'declined', 'waitlist'] as const) expect(word({ my_status: s, start_at: '2026-12-20T08:00:00.000Z' })).toBe(s);
  });

  it('„open“ nur, solange eine Antwort möglich ist', () => {
    expect(word({})).toBe('open');
    expect(word({ start_at: '2026-12-25T09:00:00.000Z' })).toBe('none');
    expect(word({ cancelled_at: now })).toBe('none');
    expect(word({ capacity: 2, going: 2 })).toBe('none');
    expect(word({ capacity: 2, going: 2, waitlist_on: 1 })).toBe('open');
  });
});

describe('Absagen eines Tages', () => {
  const e = (id: string, cancelled: boolean, my_status: string | null = null) => ({ row: { id, cancelled_at: cancelled ? '2026-06-10T10:00:00.000Z' : null, my_status } });
  const ids = (xs: { row: { id: string } }[]) => xs.map((x) => x.row.id);

  it('erst ab zwei zusammen, was stattfindet nie', () => {
    expect(foldedCancelled([e('a', true), e('b', false)])).toEqual([]);
    expect(ids(foldedCancelled([e('a', true), e('b', false), e('c', true, 'declined')]))).toEqual(['a', 'c']);
  });

  it('Absagen mit eigener Zusage bleiben einzeln', () => {
    for (const s of ['going', 'maybe', 'waitlist']) expect(ids(foldedCancelled([e('a', true, s), e('b', true), e('c', true)]))).toEqual(['b', 'c']);
    expect(foldedCancelled([e('a', true, 'going'), e('b', true)])).toEqual([]);
  });
});
