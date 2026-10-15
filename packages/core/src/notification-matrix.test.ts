import { describe, expect, it } from 'vitest';

import { effectiveChannel, HM, isCustom, NOTIFICATION_MATRIX, REMINDER_OPTIONS } from './notification-matrix';

describe('notification matrix', () => {
  it('has unique keys', () => {
    const keys = NOTIFICATION_MATRIX.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('uses own choice over default', () => {
    const r = NOTIFICATION_MATRIX.find((x) => x.key === 'event_created')!;
    expect(effectiveChannel(r, undefined, 'bell')).toBe(true);
    expect(effectiveChannel(r, { event_type: r.key, push: null, mail: null, bell: 0 }, 'bell')).toBe(false);
    expect(effectiveChannel(r, { event_type: r.key, push: 1, mail: null, bell: null }, 'push')).toBe(true);
    expect(isCustom({ event_type: r.key, push: 1, mail: null, bell: null }, 'mail')).toBe(false);
  });

  it('keeps a forced channel on', () => {
    const r = NOTIFICATION_MATRIX.find((x) => x.key === 'news_important')!;
    expect(r.forced).toBe('mail');
    expect(effectiveChannel(r, { event_type: r.key, push: null, mail: 0, bell: null }, 'mail')).toBe(true);
    expect(effectiveChannel(r, { event_type: r.key, push: 0, mail: null, bell: null }, 'push')).toBe(false);
  });

  it('accepts HH:MM only', () => {
    expect(HM.test('22:00')).toBe(true);
    expect(HM.test('24:00')).toBe(false);
    expect(REMINDER_OPTIONS.some((o) => o.min === 120)).toBe(true);
  });
});
