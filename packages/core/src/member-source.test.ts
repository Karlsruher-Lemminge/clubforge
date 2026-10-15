import { describe, expect, it } from 'vitest';

import { fmtReportValue, runSummary } from './member-source';

describe('Mitgliederquelle', () => {
  it('fasst einen Lauf kurz zusammen', () => {
    expect(runSummary({ records: 10, new: 1, updated: 2, deactivated: 0, conflicts: 3 })).toBe('1 neu, 2 geändert, 3 Konflikte');
    expect(runSummary({ records: 10, conflicts: 1, reactivated: 1 })).toBe('1 reaktiviert, 1 Konflikt');
    expect(runSummary({ records: 4, unchanged: 4 })).toBe('keine Änderungen');
    expect(runSummary({})).toBe('');
  });

  it('zeigt Werte des Berichts als Text', () => {
    expect(fmtReportValue(['a@example.org', 'b@example.org'])).toBe('a@example.org, b@example.org');
    expect(fmtReportValue([])).toBe('–');
    expect(fmtReportValue(null)).toBe('–');
    expect(fmtReportValue('inactive')).toBe('ausgetreten');
    expect(fmtReportValue(2019)).toBe('2019');
  });
});
