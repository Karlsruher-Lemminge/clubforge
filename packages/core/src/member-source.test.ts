import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { chosenFields, conflictGroups, emailFieldsFromText, fieldConfig, fmtReportValue, groupMapping, identityFieldsFromText, lockedOut, runSummary, sourceFields, type SourceInspection, sourceStatus, type SyncConflict, type SyncRun } from './member-source';

// Datumsformen hängen vom Abstand zu heute ab
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-24T10:00:00.000Z') }));
afterAll(() => void vi.useRealTimers());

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
    const config = { departments: {} };
    expect(sourceStatus({ kind: 'none', enabled: false, config, runs: [], open_conflicts: 0 })).toBe('Nicht eingerichtet: Mitglieder werden von Hand angelegt');
    expect(sourceStatus({ kind: 'easyverein', enabled: false, config, runs: [run({ dry_run: true })], open_conflicts: 0 })).toBe('easyVerein, nicht eingeschaltet · noch kein Abgleich');
    expect(sourceStatus({ kind: 'easyverein', enabled: true, config: { departments: {}, interval_hours: 1 }, runs: [run({ status: 'running' }), run({})], open_conflicts: 2 })).toBe(
      'easyVerein, stündlich · letzter Abgleich Do., 15. Oktober, 14:00 Uhr · 2 offene Konflikte',
    );
    const easy = { kind: 'easyverein' as const, enabled: true, runs: [] as SyncRun[], open_conflicts: 0 };
    expect(sourceStatus({ ...easy, config })).toBe('easyVerein, täglich · noch kein Abgleich');
    expect(sourceStatus({ ...easy, config: { departments: {}, interval_hours: 6 } }, 'en')).toBe('easyVerein, every 6 hours · no sync yet');
    expect(sourceStatus({ kind: 'csv', enabled: false, config, runs: [run({ source: 'csv', status: 'failed' })], open_conflicts: 1 })).toBe(
      'CSV-Datei · letzter Abgleich Do., 15. Oktober, 14:00 Uhr (fehlgeschlagen) · 1 offener Konflikt',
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

  const seen: SourceInspection = {
    members: 10,
    fields: [
      { key: 'primary', field: null, filled: 9, only: 0, suggested: true },
      { key: 'private', field: null, filled: 3, only: 1, suggested: true },
      { key: 'custom', field: 'Workspace E-Mail', filled: 4, only: 0, suggested: true },
      { key: 'custom', field: 'Notfallkontakt', filled: 4, only: 0, suggested: false },
    ],
    groups: [{ name: 'Laufen', count: 5 }, { name: 'Passive', count: 2 }],
  };

  it('schlägt vor der ersten Übernahme Felder vor und behält danach die Auswahl', () => {
    expect([...chosenFields({}, sourceFields({}, seen), true)]).toEqual(['primary', 'private', 'custom:Workspace E-Mail']);
    const config = { workspace_field: 'Leeres Feld', email_fields: [{ field: 'Notfallkontakt', source: 'private' as const }], skip_fields: ['private' as const, 'company' as const] };
    const fields = sourceFields(config, seen);
    expect(fields.at(-1)).toMatchObject({ field: 'Leeres Feld', filled: 0 });
    const chosen = chosenFields(config, fields, false);
    expect([...chosen]).toEqual(['primary', 'custom:Notfallkontakt', 'custom:Leeres Feld']);
    // unverändert gespeichert bleibt alles, auch die Einstellung zu einem Feld, das gerade leer ist
    expect(fieldConfig(config, fields, chosen)).toEqual(config);
    // die Reihenfolge der Anzeige zählt nicht, Neues kommt ans Ende
    const two = { workspace_field: null, email_fields: [{ field: 'Notfallkontakt', source: 'other' as const }, { field: 'Eltern', source: 'other' as const }], skip_fields: [] };
    const shown = [...['Eltern', 'Notfallkontakt', 'Büro'].map((field) => ({ key: 'custom' as const, field, filled: 1, only: 0, suggested: false }))];
    expect(fieldConfig(two, shown, new Set(['custom:Eltern', 'custom:Notfallkontakt'])).email_fields).toEqual(two.email_fields);
    expect(fieldConfig(two, shown, new Set(['custom:Büro', 'custom:Eltern', 'custom:Notfallkontakt'])).email_fields?.map((f) => f.field)).toEqual(['Notfallkontakt', 'Eltern', 'Büro']);
    expect(fieldConfig({}, sourceFields({}, seen), new Set(['primary', 'custom:Workspace E-Mail']))).toEqual({
      workspace_field: null, email_fields: [{ field: 'Workspace E-Mail', source: 'workspace' }], skip_fields: ['private'],
    });
  });

  it('ordnet gleichnamige Gruppen zu und zeigt alte Zuordnungen', () => {
    const departments = [{ id: 'd1', name: 'laufen' }, { id: 'd2', name: 'Rad' }];
    expect(groupMapping({ departments: { RA: 'd2' } }, seen, departments)).toEqual([
      { name: 'Laufen', count: 5, department: 'd1' },
      { name: 'Passive', count: 2, department: null },
      { name: 'RA', count: null, department: 'd2' },
    ]);
  });
});

describe('Aufgaben der Mitgliederquelle', () => {
  const m = (id: string, more = {}) => ({ id, name: id, status: 'active', login_email: null, linked: false, ...more });
  const c = (id: string, kind: SyncConflict['kind'], members: SyncConflict['members'] = [], more = {}): SyncConflict => ({
    id, kind, email: `${id}@example.org`, zitadel_sub: null, detail: null, members, first_seen_at: '', last_seen_at: '', resolved_at: null, resolution: null, resolvable: false, ...more,
  });
  const list = [
    c('ruhig', 'duplicate_email', [m('a', { login_email: 'a@example.org' }), m('b', { linked: true })]),
    c('eilig', 'duplicate_email', [m('a', { login_email: 'a@example.org' }), m('x')]),
    c('auch', 'duplicate_email', [m('x'), m('y'), m('z', { status: 'inactive' })]),
    c('ohne', 'no_email', [m('n')]),
    c('alt', 'duplicate_email', [m('q')], { resolved_at: '2026-01-01' }),
    c('weg', 'login_rejected'),
  ];

  it('gruppiert nach Problem, Dringendes zuerst', () => {
    expect(conflictGroups(list).map((g) => [g.kind, g.items.map((i) => i.id)])).toEqual([
      ['login_rejected', ['weg']],
      ['duplicate_email', ['eilig', 'auch', 'ruhig']],
    ]);
  });

  it('zählt jede ausgesperrte Person einmal', () => expect(lockedOut(list, 3)).toBe(5));
});
