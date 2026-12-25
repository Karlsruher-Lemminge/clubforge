import { describe, expect, it } from 'vitest';

import { notYetOpen, OPENS_NOW, opensChoice, opensTooLate, opensWall, rsvpOpensOf, toRsvpOpens } from './rsvp-opens';

describe('Zusagebeginn', () => {
  it('vergleicht nur den Zeitpunkt des Servers; ältere Server schicken keinen', () => {
    const at = '2026-06-07T18:00:00.000Z';
    expect(notYetOpen({ rsvp_opens_at: at }, '2026-06-07T17:59:59.999Z')).toBe(true);
    expect(notYetOpen({ rsvp_opens_at: at }, at)).toBe(false);
    expect(notYetOpen({ rsvp_opens_at: null }, at)).toBe(false);
    expect(notYetOpen({}, at)).toBe(false);
  });

  it('kommt aus dem Formular und wieder hinein', () => {
    const c = { ...OPENS_NOW, minutes: 300, days: 2, time: '20:00' };
    expect(toRsvpOpens({ ...c, kind: 'now' }, 90)).toBeNull();
    expect(toRsvpOpens({ ...c, kind: 'week' }, 90)).toEqual({ minutes_before: 10080 });
    expect(toRsvpOpens({ ...c, kind: 'prev' }, 90)).toEqual({ minutes_before: 9990 });
    expect(toRsvpOpens({ ...c, kind: 'hours' }, 90)).toEqual({ minutes_before: 300 });
    expect(toRsvpOpens({ ...c, kind: 'day' }, 90)).toEqual({ days_before: 2, time: '20:00' });
    for (const kind of ['now', 'week', 'prev', 'hours', 'day'] as const) expect(opensChoice(toRsvpOpens({ ...c, kind }, 90), 90, true).kind).toBe(kind);
    // ohne Wochenserie gibt es keinen „Termin der Vorwoche“
    expect(opensChoice({ minutes_before: 9990 }, 90, false)).toMatchObject({ kind: 'hours', minutes: 9990 });
  });

  it('nennt den Beginn als Wandzeit, auch über die Zeitumstellung', () => {
    expect(opensWall({ days_before: 3, time: '20:00' }, '2026-10-28', '19:00')).toEqual({ date: '2026-10-25', time: '20:00' });
    expect(opensWall({ minutes_before: 90 }, '2026-06-10', '01:00')).toEqual({ date: '2026-06-09', time: '23:30' });
    expect(opensWall(null, '2026-06-10', '01:00')).toBeNull();
  });

  it('muss vor dem Anmeldeschluss liegen', () => {
    expect(opensTooLate({ minutes_before: 120 }, '2026-06-10', '19:00', 120)).toBe(true);
    expect(opensTooLate({ minutes_before: 121 }, '2026-06-10', '19:00', 120)).toBe(false);
    expect(opensTooLate({ days_before: 0, time: '20:00' }, '2026-06-10', '19:00', 0)).toBe(true);
    expect(opensTooLate(null, '2026-06-10', '19:00', 120)).toBe(false);
  });

  it('liest die Regel aus den Spalten', () => {
    expect(rsvpOpensOf({ rsvp_open_min: 60 })).toEqual({ minutes_before: 60 });
    expect(rsvpOpensOf({ rsvp_open_min: null, rsvp_open_days: 0, rsvp_open_time: '08:00' })).toEqual({ days_before: 0, time: '08:00' });
    expect(rsvpOpensOf({})).toBeNull();
  });
});
