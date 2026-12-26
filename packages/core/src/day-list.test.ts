import { describe, expect, it } from 'vitest';

import { answerState, DAY_LIST_MAX, dayList, type DayListContext, type DayRow, daySection, lastDayOf } from './day-list';
import { berlinToIso } from './rides';

// Mittwoch, 10. Juni 2026, 12:00 in Berlin
const NOW = '2026-06-10T10:00:00.000Z';
const HOUR = 3_600_000;
const plus = (iso: string, h: number) => new Date(Date.parse(iso) + h * HOUR).toISOString();

const row = (id: string, start: string, o: Partial<DayRow> = {}): DayRow => ({
  id, event_id: `e-${id}`, start_at: start, end_at: plus(start, 2), cancelled_at: null, visibility: 'rudel', rrule: null, my_status: null, capacity: null,
  going: 0, guests: 0, waitlist_on: 0, rsvp_deadline_min: 0, responsible_ids: '[]', groups: JSON.stringify([{ id: 'g1' }]), ...o,
});
const berlin = (day: string, time: string) => berlinToIso(day, time);
const ctx = (o: Partial<DayListContext> = {}): DayListContext => ({ me: 'ich', now: NOW, myGroups: new Set(['g1']), series: new Map(), ...o });
const going = { my_status: 'going' };
/** Kurzform: Tag → IDs */
const shape = (l: ReturnType<typeof dayList<DayRow>>) => l.sections.map((s) => [s.kind === 'date' ? s.day.slice(5) : s.kind, s.items.map((i) => i.row.id).join(' ')]);
const items = (l: ReturnType<typeof dayList<DayRow>>) => l.sections.flatMap((s) => s.items);
const item = (l: ReturnType<typeof dayList<DayRow>>, id: string) => items(l).find((i) => i.row.id === id)!;

describe('Tagesliste auf „Heute“', () => {
  it('zugesagte und offene Termine gemeinsam nach Beginn, in Abschnitten', () => {
    const l = dayList(
      [
        row('spaeter', berlin('2026-06-22', '18:00')),
        row('naechste', berlin('2026-06-15', '07:00')),
        row('freitag', berlin('2026-06-12', '19:00'), { my_status: 'maybe' }),
        row('morgen', berlin('2026-06-11', '09:00'), going),
        row('heute', berlin('2026-06-10', '18:00')),
      ],
      ctx(),
    );
    expect(shape(l)).toEqual([['today', 'heute'], ['tomorrow', 'morgen'], ['06-12', 'freitag'], ['06-15', 'naechste'], ['06-22', 'spaeter']]);
    expect(items(l).map((i) => i.mark)).toEqual(['open', 'going', 'maybe', 'open', 'open']);
    expect(l).toMatchObject({ open: 3, more: 0 });
  });

  it('Überschrift: heute und morgen in Worten, sonst das Datum; Laufendes von gestern gehört zu heute', () => {
    expect(['2026-06-13', '2026-06-14', '2026-06-15', '2026-06-16'].map((d) => daySection(d, '2026-06-14'))).toEqual(['today', 'today', 'tomorrow', 'date']);
  });

  it('Absagen, Vergangenes und Termine anderer Gruppen fehlen', () => {
    const l = dayList(
      [
        row('nein', berlin('2026-06-10', '18:00'), { my_status: 'declined' }),
        row('vorbei', berlin('2026-06-10', '08:00'), going),
        row('fremd', berlin('2026-06-10', '19:00'), { groups: '[]' }),
      ],
      ctx(),
    );
    expect(l).toEqual({ sections: [], open: 0, more: 0 });
  });

  it('große Uhrzeit beim nächsten Beginn, großes Feld beim nächsten offenen: das kann derselbe sein oder nicht', () => {
    const a = row('a', berlin('2026-06-10', '18:00'));
    const b = row('b', berlin('2026-06-11', '18:00'));
    const same = dayList([a, b], ctx());
    expect(items(same).map((i) => [i.next, i.big])).toEqual([[true, true], [false, false]]);
    const differ = dayList([{ ...a, ...going }, b], ctx());
    expect(items(differ).map((i) => [i.next, i.big])).toEqual([[true, false], [false, true]]);
  });

  it('ein laufender Termin über mehrere Tage steht einmal unter heute und verdrängt den nächsten Beginn nicht', () => {
    const camp = row('lager', berlin('2026-06-09', '10:00'), { ...going, end_at: berlin('2026-06-14', '16:00') });
    const l = dayList([camp, row('abend', berlin('2026-06-10', '18:00'))], ctx());
    expect(shape(l)).toEqual([['today', 'lager abend']]);
    expect(item(l, 'lager')).toMatchObject({ running: true, next: false, lastDay: '2026-06-14' });
    expect(item(l, 'abend')).toMatchObject({ next: true, big: true, lastDay: null });
    expect(item(dayList([camp], ctx()), 'lager').next).toBe(true);
  });

  it('Ende um Mitternacht zählt zum Tag davor', () => {
    expect(lastDayOf({ start_at: berlin('2026-06-10', '20:00'), end_at: berlin('2026-06-11', '00:00') })).toBeNull();
    expect(lastDayOf({ start_at: berlin('2026-06-10', '20:00'), end_at: berlin('2026-06-11', '00:30') })).toBe('2026-06-11');
    const at = berlin('2026-06-10', '20:00');
    expect(lastDayOf({ start_at: at, end_at: at })).toBeNull();
  });

  it('abgesagt: nur mit eigener Antwort, an seiner Stelle, nie groß', () => {
    const off = { cancelled_at: NOW };
    const l = dayList([row('ohne', berlin('2026-06-10', '17:00'), off), row('meiner', berlin('2026-06-10', '18:00'), { ...off, ...going }), row('offen', berlin('2026-06-10', '19:00'))], ctx());
    expect(shape(l)).toEqual([['today', 'meiner offen']]);
    expect(item(l, 'meiner')).toMatchObject({ mark: 'cancelled', next: false, big: false });
    expect(item(l, 'offen')).toMatchObject({ next: true, big: true });
  });

  it('Warteliste ist eine eigene Antwort; voll mit Warteliste fragt weiter, voll ohne nicht', () => {
    const full = { capacity: 1, going: 1 };
    const l = dayList(
      [
        row('platz2', berlin('2026-06-10', '18:00'), { ...full, my_status: 'waitlist' }),
        row('voll', berlin('2026-06-10', '19:00'), full),
        row('liste', berlin('2026-06-10', '20:00'), { ...full, waitlist_on: 1 }),
      ],
      ctx(),
    );
    expect(items(l).map((i) => [i.row.id, i.mark, i.big])).toEqual([['platz2', 'waitlist', false], ['liste', 'open', true]]);
  });

  it('Frist vorbei: fragt nicht mehr, eine Zusage bleibt', () => {
    const late = { rsvp_deadline_min: 24 * 60 };
    const l = dayList([row('zu', berlin('2026-06-11', '09:00'), late), row('ja', berlin('2026-06-11', '10:00'), { ...late, ...going })], ctx());
    expect(shape(l)).toEqual([['tomorrow', 'ja']]);
  });

  it('gehaltene Antwort: Zeile und großes Feld bleiben, auch wenn die Anmeldung inzwischen endet', () => {
    const a = row('a', berlin('2026-06-10', '18:00'));
    const b = row('b', berlin('2026-06-11', '18:00'));
    const held = new Map([['a', 'declined']]);
    const l = dayList([a, b], ctx({ held }));
    expect(item(l, 'a')).toMatchObject({ mark: 'held', big: true });
    expect(item(l, 'b').big).toBe(false);
    const closed = dayList([{ ...a, rsvp_deadline_min: 600 }, b], ctx({ held }));
    expect(item(closed, 'a').mark).toBe('held');
    // Übernommen: Das große Feld geht weiter
    const done = dayList([{ ...a, my_status: 'declined' }, b], ctx());
    expect(item(done, 'b').big).toBe(true);
  });
});

describe('Umfang', () => {
  const many = (n: number, day: string, o: Partial<DayRow> = {}, name = 'x') => Array.from({ length: n }, (_, i) => row(`${name}${i}`, plus(berlin(day, '13:00'), i / 4), o));

  it('kürzt auf die Höchstzahl und nennt den Rest', () => {
    const l = dayList(many(12, '2026-06-12'), ctx());
    expect(items(l)).toHaveLength(DAY_LIST_MAX);
    expect(l).toMatchObject({ open: 12, more: 4 });
  });

  it('eigene Termine von heute und morgen fallen nie weg', () => {
    const l = dayList([...many(5, '2026-06-10', going, 'h'), ...many(5, '2026-06-11', going, 'm'), ...many(3, '2026-06-12', {}, 'o')], ctx());
    expect(items(l).filter((i) => i.mark === 'going')).toHaveLength(10);
    expect(l).toMatchObject({ open: 3, more: 3 });
  });

  it('bald endende Anmeldung geht vor, auch wenn der Termin später liegt', () => {
    const urgent = row('frist', berlin('2026-06-20', '09:00'), { rsvp_deadline_min: 9 * 24 * 60 });
    const l = dayList([...many(10, '2026-06-15', going), urgent], ctx());
    expect(item(l, 'frist')).toMatchObject({ mark: 'open', big: true });
    expect(items(l)).toHaveLength(DAY_LIST_MAX);
  });

  it('nach 14 Tagen nur noch die nächste Zusage, wenn sonst keine da ist', () => {
    const far = [row('fern', berlin('2026-07-20', '09:00'), going), row('ferner', berlin('2026-07-27', '09:00'), going)];
    expect(shape(dayList(far, ctx()))).toEqual([['07-20', 'fern']]);
    expect(shape(dayList([row('nah', berlin('2026-06-12', '09:00'), going), ...far], ctx()))).toEqual([['06-12', 'nah']]);
    expect(shape(dayList([row('aus', berlin('2026-06-12', '09:00'), { ...going, cancelled_at: NOW }), ...far], ctx()))).toEqual([['06-12', 'aus'], ['07-20', 'fern']]);
  });
});

describe('Kalendertage in Europe/Berlin', () => {
  it('23:30 UTC ist in Berlin schon der nächste Tag', () => {
    expect(shape(dayList([row('nacht', '2026-06-10T23:30:00.000Z')], ctx()))).toEqual([['tomorrow', 'nacht']]);
    expect(shape(dayList([row('nacht', '2026-06-10T21:30:00.000Z')], ctx()))).toEqual([['today', 'nacht']]);
  });

  it.each([
    ['Beginn der Sommerzeit (23 Stunden)', '2026-03-29', '2026-03-28T23:30:00.000Z', '2026-03-30'],
    ['Ende der Sommerzeit (25 Stunden)', '2026-10-25', '2026-10-24T22:30:00.000Z', '2026-10-26'],
  ])('%s', (_name, day, now, after) => {
    const l = dayList([row('heute', berlin(day, '23:30')), row('frueh', berlin(after, '00:15')), row('spaet', berlin(after, '23:30'))], ctx({ now }));
    expect(shape(l)).toEqual([['today', 'heute'], ['tomorrow', 'frueh spaet']]);
  });
});

describe('Antwortfeld am Termin', () => {
  const o = { ...row('t', berlin('2026-06-12', '18:00')), allow_maybe: 1 };
  const state = (x: Partial<typeof o>, now = NOW) => {
    const s = answerState({ ...o, ...x }, now);
    return { ...s, enabled: [...s.enabled] };
  };

  it('offen: alle Teile, „Vielleicht“ nur, wenn erlaubt', () => {
    expect(state({})).toEqual({ options: ['going', 'maybe', 'declined'], enabled: ['going', 'maybe', 'declined'], waitlist: false, reason: null });
    expect(state({ allow_maybe: 0 }).options).toEqual(['going', 'declined']);
  });

  it('nach der Frist nur noch absagen, genau zur Frist auch', () => {
    const due = berlin('2026-06-12', '18:00');
    expect(state({}, due)).toMatchObject({ enabled: ['declined'], reason: 'closed' });
    expect(state({ rsvp_deadline_min: 60 }, plus(due, -1))).toMatchObject({ enabled: ['declined'], reason: 'closed' });
    expect(state({ rsvp_deadline_min: 60 }, plus(due, -1.01)).reason).toBeNull();
  });

  it('vor dem Zusagebeginn nur absagen, ab dem Zeitpunkt alles', () => {
    const opens = berlin('2026-06-11', '20:00');
    expect(state({ rsvp_opens_at: opens }, plus(opens, -0.01))).toMatchObject({ enabled: ['declined'], reason: 'early' });
    expect(state({ rsvp_opens_at: opens }, opens).reason).toBeNull();
  });

  it('abgesagt: nichts', () => {
    expect(state({ cancelled_at: NOW })).toMatchObject({ enabled: [], reason: 'cancelled' });
  });

  it('voll: Warteliste, sonst kein „Dabei“; wer einen Platz hat, behält ihn', () => {
    const full = { capacity: 2, going: 1, guests: 1 };
    expect(state({ ...full, waitlist_on: 1 })).toMatchObject({ waitlist: true, enabled: ['going', 'maybe', 'declined'], reason: null });
    expect(state({ ...full, waitlist_on: 0 })).toMatchObject({ waitlist: false, enabled: ['maybe', 'declined'], reason: 'full' });
    expect(state({ ...full, waitlist_on: 0, my_status: 'going' })).toMatchObject({ waitlist: false, reason: null });
    expect(state({ ...full, waitlist_on: 1, my_status: 'waitlist' })).toMatchObject({ waitlist: true, reason: null });
    // Unbekannt (online nachgeladen): der Server entscheidet
    expect(state({ ...full, waitlist_on: undefined })).toMatchObject({ enabled: ['going', 'maybe', 'declined'], reason: null });
  });
});
