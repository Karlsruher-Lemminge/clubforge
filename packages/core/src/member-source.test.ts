import { describe, expect, it } from 'vitest';

import { emailFieldsFromText, fmtReportValue, identityFieldsFromText, runSummary, sourceStatus, type SyncRun } from './member-source';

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

  it('Kurzstand für die Admin-Übersicht', () => {
    const run = (over: Partial<SyncRun>): SyncRun => ({
      id: 'r', source: 'easyverein', dry_run: false, trigger: 'schedule', status: 'ok', stats: {}, error: null,
      created_at: '2026-10-15T11:58:00Z', started_at: null, finished_at: '2026-10-15T12:00:00Z', can_apply: false, ...over,
    });
    expect(sourceStatus({ kind: 'none', enabled: false, runs: [], open_conflicts: 0 })).toBe('Nicht eingerichtet: Mitglieder werden von Hand angelegt');
    expect(sourceStatus({ kind: 'easyverein', enabled: false, runs: [run({ dry_run: true })], open_conflicts: 0 })).toBe('easyVerein, nicht eingeschaltet · noch kein Abgleich');
    expect(sourceStatus({ kind: 'easyverein', enabled: true, runs: [run({ status: 'running' }), run({})], open_conflicts: 2 })).toBe(
      'easyVerein, stündlich · letzter Abgleich Do., 15.10., 14:00 Uhr · 2 offene Konflikte',
    );
    expect(sourceStatus({ kind: 'csv', enabled: false, runs: [run({ source: 'csv', status: 'failed' })], open_conflicts: 1 })).toBe(
      'CSV-Datei · letzter Abgleich Do., 15.10., 14:00 Uhr (fehlgeschlagen) · 1 offener Konflikt',
    );
  });

  it('liest Zusatzfelder für Adressen und Kennungen zeilenweise', () => {
    expect(emailFieldsFromText('Google Workspace E-Mail = workspace\nAlte Login-E-Mail\n  \nX = unbekannt')).toEqual([
      { field: 'Google Workspace E-Mail', source: 'workspace' },
      { field: 'Alte Login-E-Mail', source: 'other' },
      { field: 'X', source: 'other' },
    ]);
    expect(identityFieldsFromText('Google Workspace ID = google\nOhne Weg\nA=b=c = Böse')).toEqual([{ field: 'Google Workspace ID', provider: 'google' }]);
  });
});
