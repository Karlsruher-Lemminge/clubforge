import { describe, expect, it } from 'vitest';

import { berlinToIso, isTime, occupancyLabel, rideHint } from './rides';

describe('Mitfahrten (F-RIDE)', () => {
  it('rechnet Vereinszeit in UTC um, auch über die Zeitumstellung', () => {
    expect(berlinToIso('2026-10-17', '08:30')).toBe('2026-10-17T06:30:00.000Z'); // Sommerzeit
    expect(berlinToIso('2026-12-01', '08:30')).toBe('2026-12-01T07:30:00.000Z'); // Winterzeit
    expect(berlinToIso('2026-10-25', '03:30')).toBe('2026-10-25T02:30:00.000Z'); // nach der Umstellung
  });

  it('beschriftet Belegung und Hinweise', () => {
    expect(occupancyLabel(3, 1)).toBe('2 von 3 frei');
    expect(occupancyLabel(2, 2)).toBe('voll');
    const none = { rides: 0, ride_free: null, my_ride_passengers: null, my_ride: null };
    expect(rideHint(none)).toBeNull();
    expect(rideHint({ ...none, rides: 2, ride_free: 3 })?.text).toBe('Mitfahrt: 3 Plätze frei');
    expect(rideHint({ ...none, rides: 1, ride_free: 0 })?.text).toBe('Mitfahrten voll');
    expect(rideHint({ ...none, rides: 1, my_ride_passengers: 2 })).toEqual({ text: 'Du fährst, 2 Mitfahrende', mine: true });
    const my = JSON.stringify({ driver: 'Jana', depart_at: '2026-10-17T05:00:00.000Z', point: 'Durlach Bf' });
    expect(rideHint({ ...none, rides: 1, ride_free: 1, my_ride: my })?.text).toBe('Du fährst bei Jana mit, 07:00 ab Durlach Bf');
  });

  it('prüft Uhrzeiten', () => {
    expect(isTime('07:05')).toBe(true);
    expect(isTime('24:00')).toBe(false);
    expect(isTime('7:05')).toBe(false);
  });
});
