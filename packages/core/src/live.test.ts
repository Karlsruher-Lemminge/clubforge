import { describe, expect, it } from 'vitest';

import { haversine, type LonLat } from './attachments';
import { LIVE_SEND_MS, liveBounds, minutesLeft, pointAge, sendIn } from './live';

const A: LonLat = [8.4, 49.0];
const NEAR: LonLat = [8.40005, 49.0]; // ~4 m
const FAR: LonLat = [8.401, 49.0]; // ~73 m
const NOW = Date.parse('2026-10-12T10:00:00.000Z');

describe('Live-Standort', () => {
  it('sendet den ersten Punkt sofort, dann nur bei Bewegung und höchstens alle 15 s', () => {
    expect(sendIn(null, A, NOW)).toBe(0);
    const last = { at: A, time: NOW };
    expect(sendIn(last, NEAR, NOW + 600_000)).toBeNull();
    expect(sendIn(last, FAR, NOW + 5_000)).toBe(LIVE_SEND_MS - 5_000);
    expect(sendIn(last, FAR, NOW + 60_000)).toBe(0);
  });

  it('nennt Restzeit und Alter in Minuten', () => {
    expect(minutesLeft('2026-10-12T10:41:01.000Z', NOW)).toBe(42);
    expect(minutesLeft('2026-10-12T10:00:20.000Z', NOW)).toBe(1);
    expect(minutesLeft('2026-10-12T09:59:00.000Z', NOW)).toBe(0);
    expect(pointAge(null, NOW)).toBeNull();
    expect(pointAge('2026-10-12T09:59:00.000Z', NOW)).toBe(0);
    expect(pointAge('2026-10-12T09:53:00.000Z', NOW)).toBe(7);
  });

  it('zeigt um einen einzelnen Punkt noch Umgebung', () => {
    expect(liveBounds([])).toBeNull();
    const [w, s, e, n] = liveBounds([A])!;
    expect(haversine([w, 49], [e, 49])).toBeGreaterThan(500);
    expect(haversine([8.4, s], [8.4, n])).toBeGreaterThan(500);
    expect(liveBounds([A, [8.6, 49.1]])).toEqual([8.4, 49.0, 8.6, 49.1]);
  });
});
