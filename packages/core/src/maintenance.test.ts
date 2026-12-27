import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { activeNotices, maintenanceState, maintenanceText, type MaintenanceWindow } from './maintenance';

// Datumsformen hängen vom Abstand zu heute ab
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-24T10:00:00.000Z') }));
afterAll(() => void vi.useRealTimers());

const H = 3_600_000;
// Do., 16.10.2026, 22:00–23:00 Uhr Vereinszeit (Sommerzeit, UTC+2)
const W: MaintenanceWindow = { id: 'w1', starts_at: '2026-10-16T20:00:00.000Z', ends_at: '2026-10-16T21:00:00.000Z', message: null, cancelled_at: null };
const start = Date.parse(W.starts_at);

describe('Wartungszustand (F-ADM-10)', () => {
  it('vorher, während, überzogen, vorbei', () => {
    expect(maintenanceState([W], start - 49 * H, true).kind).toBe('none');
    expect(maintenanceState([W], start - 47 * H, true).kind).toBe('upcoming');
    expect(maintenanceState([W], start, true).kind).toBe('active');
    expect(maintenanceState([W], start + 0.5 * H, false).kind).toBe('active');
    // nach dem geplanten Ende: ohne Verbindung „dauert länger“, mit Verbindung vorbei
    expect(maintenanceState([W], start + 2 * H, false).kind).toBe('overdue');
    expect(maintenanceState([W], start + 2 * H, true).kind).toBe('none');
    expect(maintenanceState([W], start + 14 * H, false).kind).toBe('none');
  });

  it('abgesagte Fenster zählen nicht, laufende gehen vor angekündigten', () => {
    expect(maintenanceState([{ ...W, cancelled_at: '2026-10-15T08:00:00.000Z' }], start, true).kind).toBe('none');
    const next = { ...W, id: 'w2', starts_at: '2026-10-17T20:00:00.000Z', ends_at: '2026-10-17T21:00:00.000Z' };
    expect(maintenanceState([next, W], start + 0.5 * H, true).window?.id).toBe('w1');
    expect(maintenanceState([next, W], start + 2 * H, true).window?.id).toBe('w2');
  });

  it('Texte in Vereinszeit, auch über die Zeitumstellung und Mitternacht', () => {
    expect(maintenanceText(maintenanceState([W], start - H, true), start - H)?.title).toBe('Wartung am Fr., 16. Oktober, 22:00–23:00 Uhr');
    expect(maintenanceText(maintenanceState([W], start, true), start)?.title).toBe('Wartungsarbeiten im Gange, voraussichtlich bis 23:00 Uhr');
    // Nacht der Umstellung auf Winterzeit: 01:30 MESZ bis 03:30 MEZ
    const dst = { ...W, starts_at: '2026-10-24T23:30:00.000Z', ends_at: '2026-10-25T02:30:00.000Z', message: 'Neuer Server' };
    const s = maintenanceState([dst], Date.parse(dst.starts_at) - H, true);
    expect(maintenanceText(s, Date.parse(dst.starts_at) - H)).toEqual({ title: 'Wartung am So., 25. Oktober, 01:30–03:30 Uhr', detail: 'Neuer Server' });
    // über Mitternacht: Ende mit Datum
    const late = { ...W, ends_at: '2026-10-16T23:30:00.000Z' };
    expect(maintenanceText(maintenanceState([late], start - H, true), start - H)?.title).toBe('Wartung am Fr., 16. Oktober, 22:00–Sa., 17. Oktober, 01:30 Uhr');
    expect(maintenanceText(maintenanceState([W], start + 2 * H, false), start + 2 * H)?.title).toBe('Die Wartung dauert länger als geplant');
  });

  it('gültige Systemhinweise', () => {
    const now = start;
    const n = (id: string, extra = {}) => ({ id, message: id, level: 'info', expires_at: null, cancelled_at: null, ...extra });
    const list = activeNotices([n('a'), n('b', { expires_at: '2026-10-16T19:00:00.000Z' }), n('c', { cancelled_at: 'x' }), n('d', { expires_at: '2026-10-17T00:00:00.000Z' })], now);
    expect(list.map((x) => x.id)).toEqual(['d', 'a']);
  });
});
