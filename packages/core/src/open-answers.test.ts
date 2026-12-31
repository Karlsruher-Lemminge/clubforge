import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { type AnswerContext, type AnswerRow, canAnswer, isFull, openAnswers } from './open-answers';
import { Q_ACCEPTED_SERIES, Q_UPCOMING } from './queries';
import { berlinToIso } from './rides';
import { testDb } from './test-db';

const ME = 'ich';
const NOW = '2026-06-10T10:00:00.000Z';
const DAY = 86_400_000;
const at = (days: number, from = NOW) => new Date(Date.parse(from) + days * DAY).toISOString();

const row = (o: Partial<AnswerRow> = {}): AnswerRow => ({
  id: 'o1', event_id: 'e1', start_at: at(3), cancelled_at: null, visibility: 'rudel', rrule: null, my_status: null, capacity: null,
  going: 0, guests: 0, waitlist_on: 0, rsvp_deadline_min: 0, responsible_ids: '[]', groups: JSON.stringify([{ id: 'g1' }]), ...o,
});
const ctx = (o: Partial<AnswerContext> = {}): AnswerContext => ({ me: ME, now: NOW, myGroups: new Set(['g1']), series: new Map(), ...o });
const counts = (o: Partial<AnswerRow>, c: Partial<AnswerContext> = {}) => openAnswers([row(o)], ctx(c)).length === 1;

describe('Offene Antworten (§ 4)', () => {
  // dieselben Fälle prüft server/tests/test_personal_api.py gegen `my_agenda` (Zugriff für Programme)
  const cases: {
    name: string; open: boolean; group?: string; responsible?: boolean; series?: boolean; accepted_days?: number; other_accepted_days?: number;
    answer?: string; cancelled?: boolean; start_days?: number; deadline_min?: number; capacity?: number; going?: number; guests?: number; waitlist?: boolean; opens_min?: number;
  }[] = JSON.parse(readFileSync(fileURLToPath(new URL('../../../server/tests/data/open_answers.json', import.meta.url)), 'utf8'));
  it.each(cases)('wie der Server: $name', (c) => {
    const series = new Map<string, string>();
    if (c.accepted_days !== undefined) series.set('e1', at(c.accepted_days));
    if (c.other_accepted_days !== undefined) series.set('andere', at(c.other_accepted_days));
    const o = {
      start_at: at(c.start_days ?? 3), visibility: c.group === 'club' ? 'club' : 'rudel', groups: c.group === 'club' ? '[]' : JSON.stringify([{ id: c.group ?? 'g1' }]),
      responsible_ids: JSON.stringify(c.responsible ? [ME] : []), rrule: c.series ? 'FREQ=WEEKLY' : null, my_status: c.answer ?? null,
      cancelled_at: c.cancelled ? NOW : null, rsvp_deadline_min: c.deadline_min ?? 0, capacity: c.capacity ?? null, going: c.going ?? 0,
      rsvp_opens_at: c.opens_min === undefined ? null : at((c.start_days ?? 3) - c.opens_min / 1440),
      guests: c.guests ?? 0, waitlist_on: c.waitlist === false ? 0 : 1,
    };
    expect(counts(o, { series })).toBe(c.open);
  });

  it('Einzeltermin zählt in einer eigenen Gruppe und für den ganzen Verein', () => {
    expect(counts({})).toBe(true);
    expect(counts({ groups: JSON.stringify([{ id: 'fremd' }]) })).toBe(false);
    expect(counts({ groups: '[]', visibility: 'club' })).toBe(true);
    expect(counts({ groups: 'kaputt' })).toBe(false);
  });

  it('Serie zählt erst mit einer Zusage der letzten acht Wochen', () => {
    const serie = { rrule: 'FREQ=WEEKLY' };
    expect(counts(serie)).toBe(false);
    expect(counts(serie, { series: new Map([['e1', at(-55)]]) })).toBe(true);
    expect(counts(serie, { series: new Map([['e1', at(-57)]]) })).toBe(false);
    expect(counts(serie, { series: new Map([['andere', at(-7)]]) })).toBe(false);
    // schon für einen kommenden Termin der Serie zugesagt
    expect(counts(serie, { series: new Map([['e1', at(5)]]) })).toBe(true);
  });

  it('persönlich eingeladen oder verantwortlich zählt immer, auch bei Serien und fremden Gruppen', () => {
    expect(counts({ rrule: 'FREQ=WEEKLY', visibility: 'private', groups: '[]' })).toBe(true);
    expect(counts({ rrule: 'FREQ=WEEKLY', responsible_ids: JSON.stringify([ME]), groups: '[]' })).toBe(true);
    expect(counts({ rrule: 'FREQ=WEEKLY', responsible_ids: JSON.stringify(['wer anders']) })).toBe(false);
  });

  it('nicht mit eigener Antwort, abgesagt oder schon begonnen', () => {
    for (const s of ['going', 'maybe', 'declined', 'waitlist']) expect(counts({ my_status: s })).toBe(false);
    expect(counts({ cancelled_at: NOW })).toBe(false);
    expect(counts({ start_at: at(-1) })).toBe(false);
    expect(counts({ start_at: NOW })).toBe(false);
  });

  it('Anmeldeschluss: eine Minute davor offen, genau erreicht zu (wie der Server)', () => {
    const start = at(1);
    expect(canAnswer(row({ start_at: start, rsvp_deadline_min: 24 * 60 + 0 }), NOW)).toBe(false);
    expect(canAnswer(row({ start_at: start, rsvp_deadline_min: 24 * 60 - 1 }), NOW)).toBe(true);
  });

  it('voll: mit Warteliste offen, ohne geschlossen; Gäste belegen Plätze', () => {
    expect(isFull(row({ capacity: 10, going: 9, guests: 0 }))).toBe(false);
    expect(isFull(row({ capacity: 10, going: 8, guests: 2 }))).toBe(true);
    expect(isFull(row({ capacity: null, going: 500 }))).toBe(false);
    expect(counts({ capacity: 10, going: 10, waitlist_on: 1 })).toBe(true);
    expect(counts({ capacity: 10, going: 10, waitlist_on: 0 })).toBe(false);
  });

  it('14 Kalendertage in Vereinszeit, auch über beide Zeitumstellungen', () => {
    for (const [now, last, after] of [
      ['2026-03-20T22:30:00.000Z', berlinToIso('2026-04-03', '23:30'), berlinToIso('2026-04-04', '00:15')],
      ['2026-10-15T21:30:00.000Z', berlinToIso('2026-10-29', '23:45'), berlinToIso('2026-10-30', '00:15')],
    ]) {
      expect(counts({ start_at: last }, { now })).toBe(true);
      expect(counts({ start_at: after }, { now })).toBe(false);
    }
  });

  it('nach Anmeldeschluss, ohne eigenen Schluss nach Beginn', () => {
    const rows = [
      row({ id: 'spaet', start_at: at(2) }),
      row({ id: 'frist', start_at: at(6), rsvp_deadline_min: 5 * 24 * 60 }),
      row({ id: 'frueh', start_at: at(1.5) }),
      row({ id: 'gleich-b', start_at: at(4), rsvp_deadline_min: 24 * 60 }),
      row({ id: 'gleich-a', start_at: at(3) }),
    ];
    expect(openAnswers(rows, ctx()).map((o) => o.id)).toEqual(['frist', 'frueh', 'spaet', 'gleich-a', 'gleich-b']);
  });

  it('aus der lokalen Datenbank: Q_UPCOMING und Q_ACCEPTED_SERIES liefern alles Nötige', () => {
    const { all, insert } = testDb();
    insert('rudel', { id: 'g1', name: 'Gruppe' });
    for (const id of ['serie', 'neu', 'einzeln'])
      insert('event', { id, title: id, visibility: 'rudel', rudel_ids: '["g1"]', responsible_ids: '[]', rrule: id === 'einzeln' ? null : 'FREQ=WEEKLY', waitlist: 1, rsvp_deadline_min: 60, capacity: 12 });
    const occ = (id: string, event_id: string, days: number, responsible_ids = '[]') =>
      insert('occurrence', { id, event_id, start_at: at(days), end_at: at(days + 0.1), responsible_ids });
    occ('alt', 'serie', -20);
    occ('kommt', 'serie', 3);
    occ('neu1', 'neu', 2);
    occ('neu2', 'neu', 9, JSON.stringify([ME]));
    occ('solo', 'einzeln', 4);
    insert('commitment', { id: 'c1', occurrence_id: 'alt', member_id: ME, status: 'going' });
    insert('commitment', { id: 'c2', occurrence_id: 'neu1', member_id: 'wer anders', status: 'going' });
    const series = new Map(all<{ event_id: string; last_start: string }>(Q_ACCEPTED_SERIES, [ME, at(-56)]).map((r) => [r.event_id, r.last_start]));
    expect([...series]).toEqual([['serie', at(-20)]]);
    const rows = all<AnswerRow>(Q_UPCOMING, [ME, NOW, at(90)]);
    expect(rows[0]).toMatchObject({ waitlist_on: 1, rsvp_deadline_min: 60 });
    expect(openAnswers(rows, ctx({ series })).map((o) => o.id)).toEqual(['kommt', 'solo', 'neu2']);
  });
});
