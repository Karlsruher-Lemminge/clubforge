import { describe, expect, it } from 'vitest';

import { addMonths, fmtMonth, monthGrid, monthsBetween } from './month';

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
