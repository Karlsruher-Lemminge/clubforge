import { describe, expect, it } from 'vitest';

import { fmtDateValue, fmtDuration, fmtTimeValue, fmtWall, fmtWallSpan, isDateValue, minutesBetween, nextFullHour, shiftWall, suggestedStart, todayValue, usualTimes } from './wallclock';
import { fmtTime } from './format';

describe('Datum und Uhrzeit in Formularen', () => {
  it('zeigt den Tag mit Wochentag auf Deutsch', () => {
    expect(fmtDateValue('2026-10-17')).toBe('Sa., 17. Okt. 2026');
    expect(fmtDateValue('2026-01-01')).toBe('Do., 1. Jan. 2026');
  });

  it('verschiebt den Wochentag an der Zeitumstellung nicht', () => {
    expect(fmtDateValue('2026-03-29')).toBe('So., 29. März 2026');
    expect(fmtDateValue('2026-10-25')).toBe('So., 25. Okt. 2026');
  });

  it('zeigt die Uhrzeit mit „Uhr“, auch Mitternacht', () => {
    expect(fmtTimeValue('19:30')).toBe('19:30 Uhr');
    expect(fmtTimeValue('00:00')).toBe('00:00 Uhr');
  });

  it('zeigt die Uhrzeit auf Englisch wie fmtTime mit AM/PM', () => {
    expect(fmtWall('18:30')).toBe('18:30');
    expect(fmtWall('24:00', 'en')).toBe('');
    // 2026-10-17T16:30Z = 18:30 in Berlin
    expect(fmtWall('18:30', 'en')).toBe(fmtTime('2026-10-17T16:30:00.000Z', 'en'));
    expect(fmtTimeValue('18:30', 'en')).toMatch(/^06:30\sPM$/);
    expect(fmtTimeValue('00:00', 'en')).toMatch(/^12:00\sAM$/);
  });

  it('lässt Ungültiges leer', () => {
    expect(fmtDateValue('')).toBe('');
    expect(fmtDateValue('2026-02-30')).toBe('');
    expect(fmtTimeValue('24:00')).toBe('');
    expect(isDateValue('2026-02-28')).toBe(true);
    expect(isDateValue('2026-02-29')).toBe(false);
    expect(isDateValue('17.10.2026')).toBe(false);
  });

  it('heute und die nächste volle Stunde in der Vereinszeit', () => {
    expect(todayValue(new Date('2026-10-17T22:30:00Z'))).toBe('2026-10-18'); // 00:30 in Berlin
    expect(nextFullHour(new Date('2026-12-01T10:15:00Z'))).toEqual({ date: '2026-12-01', time: '12:00' });
    expect(nextFullHour(new Date('2026-10-17T21:30:00Z'))).toEqual({ date: '2026-10-18', time: '00:00' }); // 23:30
    expect(nextFullHour(new Date('2026-07-01T16:00:00Z'))).toEqual({ date: '2026-07-01', time: '19:00' }); // genau 18:00
  });

  it('rechnet Ende und Dauer über die Zeitumstellung', () => {
    // in der Nacht zum 25. Oktober hat die Uhr eine Stunde mehr: 23:00 + 5 Stunden ist 03:00
    expect(shiftWall('2026-10-24', '23:00', 300)).toEqual({ date: '2026-10-25', time: '03:00' });
    expect(minutesBetween({ date: '2026-10-24', time: '23:00' }, { date: '2026-10-25', time: '03:00' })).toBe(300);
    expect(minutesBetween({ date: '2026-03-29', time: '01:00' }, { date: '2026-03-29', time: '03:00' })).toBe(60);
    expect(shiftWall('2026-10-17', '18:30', 90)).toEqual({ date: '2026-10-17', time: '20:00' });
    expect(shiftWall('2026-10-17', '23:30', 60)).toEqual({ date: '2026-10-18', time: '00:30' });
  });

  it('beschreibt die Dauer', () => {
    expect(fmtDuration(90)).toBe('1 Std. 30 Min.');
    expect(fmtDuration(60)).toBe('1 Std.');
    expect(fmtDuration(45)).toBe('45 Min.');
    expect(fmtDuration(1500)).toBe('1 Tag 1 Std.');
    expect(fmtDuration(2 * 1440)).toBe('2 Tage');
    expect(fmtDuration(0)).toBe('');
    expect(fmtDuration(1530, 'en')).toBe('1 day 1 h 30 min');
  });
});

describe('suggestedStart', () => {
  it('schlägt tagsüber die nächste volle Stunde vor, nachts den nächsten Abend', () => {
    expect(suggestedStart(new Date('2026-12-01T10:15:00Z'))).toEqual({ date: '2026-12-01', time: '12:00' });
    expect(suggestedStart(new Date('2026-12-01T19:59:00Z'))).toEqual({ date: '2026-12-01', time: '21:00' });
    expect(suggestedStart(new Date('2026-12-31T20:15:00Z'))).toEqual({ date: '2027-01-01', time: '18:00' }); // 21:15
    expect(suggestedStart(new Date('2026-10-17T21:30:00Z'))).toEqual({ date: '2026-10-18', time: '18:00' }); // 23:30
    expect(suggestedStart(new Date('2026-12-02T01:15:00Z'))).toEqual({ date: '2026-12-02', time: '18:00' }); // 02:15
  });
});

describe('fmtWallSpan', () => {
  it('zeigt Beginn und Ende, auch über Mitternacht', () => {
    expect(fmtWallSpan('19:30', 60)).toBe('19:30–20:30');
    expect(fmtWallSpan('07:05', 90)).toBe('07:05–08:35');
    expect(fmtWallSpan('23:00', 120)).toBe('23:00–01:00');
    expect(fmtWallSpan('18:00', 90, 'en')).toMatch(/^06:00\sPM–07:30\sPM$/);
    expect(fmtWallSpan('', 60)).toBe('');
  });
});

describe('usualTimes', () => {
  it('ohne eigene Termine gängige Zeiten', () => {
    expect(usualTimes([]).map((u) => `${u.time}/${u.duration_min}`)).toEqual(['07:00/60', '10:00/120', '18:00/90']);
  });
  it('die häufigsten, nach der Uhrzeit, jede Uhrzeit einmal, Rest aufgefüllt', () => {
    const rows = [
      { time: '19:00', duration_min: 90, n: 3 },
      { time: '18:00', duration_min: 60, n: 9 },
      { time: '18:00', duration_min: 120, n: 5 },
    ];
    expect(usualTimes(rows)).toEqual([{ time: '07:00', duration_min: 60 }, { time: '18:00', duration_min: 60 }, { time: '19:00', duration_min: 90 }]);
  });
  it('Unlesbares und Mehrtägiges zählt nicht', () => {
    expect(usualTimes([{ time: '', duration_min: 60, n: 9 }, { time: '08:00', duration_min: 2880, n: 9 }]).map((u) => u.time)).toEqual(['07:00', '10:00', '18:00']);
  });
});
