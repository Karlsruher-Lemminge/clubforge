import { describe, expect, it } from 'vitest';

import { occurrenceIcs } from './ics';
import { Q_OCCURRENCE } from './queries';

const row = { id: 'o', title: 'T', all_day: 1, location: null, description: null, cancelled_at: null };
const times = (start_at: string, end_at: string, all_day = 1) =>
  occurrenceIcs({ ...row, start_at, end_at, all_day }, 'https://example.org/termin/o').split('\r\n').filter((l) => /^DT(START|END)/.test(l));

describe('occurrenceIcs', () => {
  // dieselben Fälle wie test_all_day_as_dates_like_google in server/tests/test_ical.py
  it.each([
    ['Mitternacht in Berlin ist 22 Uhr UTC', '2027-07-09T22:00:00.000Z', '2027-07-10T22:00:00.000Z', '20270710', '20270711'],
    ['Ende um 23:59', '2027-01-09T23:00:00.000Z', '2027-01-10T22:59:00.000Z', '20270110', '20270111'],
    ['drei Tage', '2027-07-09T22:00:00.000Z', '2027-07-12T22:00:00.000Z', '20270710', '20270713'],
    ['Beginn der Sommerzeit', '2027-03-26T23:00:00.000Z', '2027-03-28T22:00:00.000Z', '20270327', '20270329'],
    ['Ende der Sommerzeit', '2027-10-29T22:00:00.000Z', '2027-10-31T23:00:00.000Z', '20271030', '20271101'],
    ['mit Uhrzeit gespeichert', '2027-07-10T16:00:00.000Z', '2027-07-10T17:00:00.000Z', '20270710', '20270711'],
  ])('ganztägig: %s', (_, start, end, first, until) => {
    expect(times(start, end)).toEqual([`DTSTART;VALUE=DATE:${first}`, `DTEND;VALUE=DATE:${until}`]);
  });

  it('mit Uhrzeit bleibt es bei der Uhrzeit', () => {
    expect(times('2027-07-10T16:00:00.000Z', '2027-07-10T17:00:00.000Z', 0)).toEqual(['DTSTART:20270710T160000Z', 'DTEND:20270710T170000Z']);
  });

  it('das Termin-Detail liefert `all_day` mit', () => {
    expect(Q_OCCURRENCE).toContain('e.all_day');
  });
});
