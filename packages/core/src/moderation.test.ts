import { describe, expect, it } from 'vitest';

import { activeMute, hasSingleAdmin, reportId, reportResult, reportStatusText } from './moderation';

describe('Moderation', () => {
  it('Meldung hat dieselbe ID wie auf dem Server (moderation.report_id)', () => {
    expect(reportId('message', '0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000002')).toBe('a66f90c6-b72c-577e-94e5-b60887206ebe');
  });

  it('Ergebnis einer Meldung aus der Antwort des Servers', () => {
    const row = (ok: number, code: string | null = null, detail: string | null = null, result: unknown = null) => ({ ok, code, detail, result: JSON.stringify(result) });
    expect(reportResult(row(1, null, null, { id: 'r1' }))).toEqual({ kind: 'thanks' });
    // Der Server meldet ein Duplikat als Erfolg (202 mit duplicate)
    expect(reportResult(row(1, null, null, { id: 'r1', duplicate: true }))).toEqual({ kind: 'duplicate' });
    // Niemand außer der gemeldeten Person könnte entscheiden (V1): nicht „wird geprüft“ versprechen
    expect(reportResult(row(1, null, null, { id: 'r1', no_reviewer: true }))).toEqual({ kind: 'noReviewer' });
    expect(reportResult(row(0, 'report_limit', 'Du kannst höchstens 10 Meldungen am Tag abschicken'))).toEqual({
      kind: 'rejected',
      text: 'Heute sind keine weiteren Meldungen möglich (Tageslimit). Morgen geht es wieder.',
    });
    expect(reportResult(row(0, 'not_found'))).toEqual({ kind: 'rejected', text: 'Den Inhalt gibt es nicht mehr.' });
    // Unbekannte Codes: der deutsche Text des Servers, sonst ein allgemeiner
    expect(reportResult(row(0, 'invalid_command', 'Eigene Inhalte lassen sich nicht melden'))).toEqual({ kind: 'rejected', text: 'Eigene Inhalte lassen sich nicht melden' });
    expect(reportResult(row(0, '500'))).toEqual({ kind: 'rejected', text: 'Die Meldung hat nicht geklappt.' });
    expect(reportResult({ ok: 1, code: null, detail: null, result: null })).toEqual({ kind: 'thanks' });
  });

  it('Status einer eigenen Meldung', () => {
    expect(reportStatusText('open', null)).toBe('Wird geprüft');
    expect(reportStatusText('escalated', null)).toBe('Wird geprüft');
    expect(reportStatusText('open', null, 'de', 1)).toBe('Wird geprüft');
    expect(reportStatusText('open', null, 'de', null)).toBe('Wird geprüft'); // nur lokal, noch nicht beim Server
    expect(reportStatusText('open', null, 'de', 0)).toBe('Noch niemand zuständig');
    expect(reportStatusText('dismissed', 'no_violation', 'de', 0)).toBe('Kein Verstoß festgestellt');
    expect(reportStatusText('actioned', 'removed')).toBe('Inhalt entfernt');
    expect(reportStatusText('dismissed', 'no_violation')).toBe('Kein Verstoß festgestellt');
  });

  it('Schreibsperre im Rudel oder vereinsweit, nur solange sie läuft', () => {
    const now = '2026-10-15T10:00:00.000Z';
    const rudel = { kind: 'mute', rudel_id: 'r1', until: '2026-10-16T10:00:00.000Z' };
    const old = { kind: 'mute', rudel_id: null, until: '2026-10-14T10:00:00.000Z' };
    const warning = { kind: 'warning', rudel_id: null, until: null };
    expect(activeMute([rudel, old, warning], 'r1', now)).toBe(rudel);
    expect(activeMute([rudel, old, warning], 'r2', now)).toBeNull();
    expect(activeMute([{ ...old, until: '2026-10-20T00:00:00.000Z' }], null, now)).not.toBeNull();
  });

  it('warnt nur bei genau einer Vereins-Admin-Person', () => {
    expect(hasSingleAdmin(1)).toBe(true);
    for (const n of [0, 2, 5, null, undefined]) expect(hasSingleAdmin(n)).toBe(false);
  });
});
