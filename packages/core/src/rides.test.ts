import { describe, expect, it } from 'vitest';

import { berlinToIso, isTime, occupancyLabel, rideFormTimes, rideHint } from './rides';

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

  it('setzt Abfahrt und Rückfahrt als Zeitpunkt, nicht am Tag des Terminbeginns', () => {
    // Termin 00:30–02:00 (Sommerzeit): Abfahrt am Vortag 23:30, Rückfahrt am Tag des Endes
    expect(rideFormTimes({ start_at: '2026-10-16T22:30:00.000Z', end_at: '2026-10-17T00:00:00.000Z' })).toEqual({
      departDay: '2026-10-16',
      departTime: '23:30',
      returnDay: '2026-10-17',
      returnTime: '03:00',
    });
    // über Mitternacht: Beginn 22:00, Ende 01:00 am nächsten Tag
    expect(rideFormTimes({ start_at: '2026-12-04T21:00:00.000Z', end_at: '2026-12-05T00:00:00.000Z' })).toMatchObject({
      departDay: '2026-12-04',
      departTime: '21:00',
      returnDay: '2026-12-05',
      returnTime: '02:00',
    });
    // Zeitumstellung: Beginn 03:30 Winterzeit am 25.10., Abfahrt eine Stunde vorher ist 02:30 Winterzeit
    expect(rideFormTimes({ start_at: '2026-10-25T02:30:00.000Z', end_at: '2026-10-25T04:00:00.000Z' }).departTime).toBe('02:30');
  });

  it('behält beim Bearbeiten den gespeicherten Tag', () => {
    const o = { start_at: '2026-10-17T08:00:00.000Z', end_at: '2026-10-17T10:00:00.000Z' };
    const ride = { depart_at: '2026-10-16T16:00:00.000Z', return_at: '2026-10-18T15:00:00.000Z' };
    expect(rideFormTimes(o, ride)).toEqual({ departDay: '2026-10-16', departTime: '18:00', returnDay: '2026-10-18', returnTime: '17:00' });
    const t = rideFormTimes(o, ride);
    expect(berlinToIso(t.departDay, '17:15')).toBe('2026-10-16T15:15:00.000Z');
    // ohne gespeicherte Rückfahrt: Standard „Ende + 1 h“
    expect(rideFormTimes(o, { ...ride, return_at: null })).toMatchObject({ returnDay: '2026-10-17', returnTime: '13:00' });
  });

  it('prüft Uhrzeiten', () => {
    expect(isTime('07:05')).toBe(true);
    expect(isTime('24:00')).toBe(false);
    expect(isTime('7:05')).toBe(false);
  });
});
