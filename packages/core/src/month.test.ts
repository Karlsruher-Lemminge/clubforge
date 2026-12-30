import { describe, expect, it } from 'vitest';

import { addDays, addMonths, fmtMonth, isoWeek, isWeekend, mondayOf, monthGrid, monthsBetween, weekRange, weeksBetween } from './month';

describe('Monatsansicht', () => {
  it('beginnt am Montag und endet am Sonntag', () => {
    const g = monthGrid('2026-10'); // 1. Oktober 2026 ist ein Donnerstag
    expect(g[0]).toBe('2026-09-28');
    expect(g[3]).toBe('2026-10-01');
    expect(g.at(-1)).toBe('2026-11-01');
    expect(g.length).toBe(35);
  });

  it('hat vier bis sechs Wochen', () => {
    expect(monthGrid('2027-02').length).toBe(28); // beginnt am Montag, 28 Tage
    expect(monthGrid('2026-08').length).toBe(42); // beginnt am Samstag, 31 Tage
  });

  it('zählt über die Zeitumstellung jeden Tag genau einmal', () => {
    const g = monthGrid('2026-10');
    expect(new Set(g).size).toBe(g.length);
    expect(g).toContain('2026-10-25');
    expect(g).toContain('2026-10-26');
  });

  it('rechnet Monate über den Jahreswechsel', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-10', 12)).toBe('2027-10');
    expect(monthsBetween('2026-09', '2027-10')).toBe(13);
    expect(monthsBetween('2026-10', '2026-09')).toBe(-1);
  });

  it('beschriftet den Monat', () => {
    expect(fmtMonth('2026-10')).toBe('Oktober 2026');
    expect(fmtMonth('2026-03', 'en')).toBe('March 2026');
  });
});

describe('Wochenwechsel', () => {
  it('rechnet Tage und Wochen über Zeitumstellung und Jahreswechsel', () => {
    expect(addDays('2026-10-24', 2)).toBe('2026-10-26');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(mondayOf('2026-10-23')).toBe('2026-10-19');
    expect(mondayOf('2026-10-25')).toBe('2026-10-19'); // Sonntag gehört zur Woche davor
    expect(mondayOf('2026-10-26')).toBe('2026-10-26');
    expect(weeksBetween('2026-10-19', '2026-11-16')).toBe(4);
    expect(weeksBetween('2026-10-19', '2026-09-21')).toBe(-4);
  });

  it('zählt Kalenderwochen nach ISO 8601', () => {
    expect(isoWeek('2026-10-23')).toEqual({ week: 43, year: 2026 });
    expect(isoWeek('2026-12-31')).toEqual({ week: 53, year: 2026 }); // 2026 hat 53 Wochen
    expect(isoWeek('2027-01-03')).toEqual({ week: 53, year: 2026 });
    expect(isoWeek('2027-01-04')).toEqual({ week: 1, year: 2027 });
    expect(isoWeek('2025-12-29')).toEqual({ week: 1, year: 2026 });
  });

  it('beschriftet den Zeitraum', () => {
    expect(weekRange('2026-10-19')).toBe('19. bis 25. Oktober');
    expect(weekRange('2026-09-28')).toBe('28. September bis 4. Oktober');
    expect(weekRange('2026-12-28')).toBe('28. Dezember bis 3. Januar');
    expect(weekRange('2026-10-19', 'en')).toBe('October 19 – 25');
    expect(weekRange('2026-09-28', 'en')).toBe('September 28 – October 4');
  });
  it('isWeekend: nur Samstag und Sonntag', () => {
    expect(['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'].map(isWeekend)).toEqual([false, true, true, false]);
  });
});
