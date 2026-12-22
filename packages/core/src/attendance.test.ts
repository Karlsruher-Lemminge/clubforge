import { describe, expect, it } from 'vitest';

import { attendanceClosesAt, attendanceCounts, attendancePhase } from './attendance';

const START = '2026-10-20T18:00:00.000Z';
const END = '2026-10-20T19:30:00.000Z';

describe('Anwesenheit', () => {
  it('Fenster wie auf dem Server: 60 Minuten vor Beginn bis 14 Tage nach dem Ende', () => {
    expect(attendancePhase(START, END, '2026-10-20T16:59:59.999Z')).toBe('early');
    expect(attendancePhase(START, END, '2026-10-20T17:00:00.000Z')).toBe('open');
    expect(attendancePhase(START, END, '2026-11-03T19:30:00.000Z')).toBe('open');
    expect(attendancePhase(START, END, '2026-11-03T19:30:00.001Z')).toBe('closed');
    expect(attendanceClosesAt(END)).toBe('2026-11-03T19:30:00.000Z');
  });

  it('ohne Eintrag zählt niemand als bestätigt', () => {
    expect(attendanceCounts([{ present: null }, { present: 1 }, { present: 0 }, { present: null }])).toEqual({ present: 1, absent: 1, open: 2 });
  });
});
