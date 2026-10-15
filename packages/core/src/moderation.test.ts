import { describe, expect, it } from 'vitest';

import { activeMute, reportId, reportStatusText, SINGLE_ADMIN_WARNING, singleAdminWarning } from './moderation';

describe('Moderation', () => {
  it('Meldung hat dieselbe ID wie auf dem Server (moderation.report_id)', () => {
    expect(reportId('message', '0a000000-0000-4000-8000-000000000001', '0b000000-0000-4000-8000-000000000002')).toBe('a66f90c6-b72c-577e-94e5-b60887206ebe');
  });

  it('Status einer eigenen Meldung', () => {
    expect(reportStatusText('open', null)).toBe('Wird geprüft');
    expect(reportStatusText('escalated', null)).toBe('Wird geprüft');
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
    expect(singleAdminWarning(1)).toBe(SINGLE_ADMIN_WARNING);
    expect(SINGLE_ADMIN_WARNING).toContain('mindestens zwei Vereins-Admins');
    for (const n of [0, 2, 5, null, undefined]) expect(singleAdminWarning(n)).toBeNull();
  });
});
