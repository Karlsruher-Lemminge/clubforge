import { describe, expect, it } from 'vitest';

import { appRelease, AWAY_MS, FRESH_MS, localDay, maySwitchSilently, newerRelease, parseReleaseNotes } from './app-update';

const cfg = { app_releases: { ios: { version: '0.10.0', url: 'https://apps.example.org/ios' }, android: { version: 'neu', url: 'https://apps.example.org' } } };

describe('neue Fassung einer installierten App', () => {
  it('nur wenn sie neuer ist und brauchbar eingetragen', () => {
    expect(newerRelease(cfg, 'ios', '0.9.1')?.version).toBe('0.10.0');
    expect(newerRelease(cfg, 'ios', '0.10.0')).toBeNull();
    expect(appRelease(cfg, 'android')).toBeNull();
    expect(newerRelease(cfg, 'macos', '0.9.1')).toBeNull();
    expect(newerRelease({}, 'ios', '0.9.1')).toBeNull();
  });
});

describe('stiller Wechsel im Web', () => {
  const s = { now: 10_000_000, openedAt: 10_000_000 - 5_000, touched: false, hiddenAt: null, switchedAt: null };
  it('beim Öffnen, solange niemand etwas getan hat', () => {
    expect(maySwitchSilently(s)).toBe(true);
    expect(maySwitchSilently({ ...s, touched: true })).toBe(false);
    expect(maySwitchSilently({ ...s, openedAt: s.now - FRESH_MS - 1 })).toBe(false);
  });
  it('im Hintergrund erst nach zehn Minuten, auch wenn vorher getippt wurde', () => {
    expect(maySwitchSilently({ ...s, touched: true, hiddenAt: s.now - AWAY_MS })).toBe(true);
    expect(maySwitchSilently({ ...s, hiddenAt: s.now - AWAY_MS + 1 })).toBe(false);
  });
  it('nicht zweimal kurz nacheinander', () => {
    expect(maySwitchSilently({ ...s, switchedAt: s.now - 1000 })).toBe(false);
    expect(maySwitchSilently({ ...s, switchedAt: s.now - AWAY_MS })).toBe(true);
  });
});

it('Tag in Ortszeit und Versionstexte', () => {
  expect(localDay(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05');
  expect(parseReleaseNotes([{ version: '1.0.0', de: ['a', 1], en: null }, 'x', { de: [] }])).toEqual([{ version: '1.0.0', de: ['a'], en: [] }]);
  expect(parseReleaseNotes({ detail: 'x' })).toEqual([]);
});
