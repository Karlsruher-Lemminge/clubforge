import { describe, expect, it } from 'vitest';

import { systemMessageText, ttlDays, ttlLabel } from './format';

describe('selbstlöschende Nachrichten (F-CHAT-09)', () => {
  it('liest die Frist aus dem Postgres-Interval', () => {
    expect(ttlDays('7 days')).toBe(7);
    expect(ttlDays('1 day')).toBe(1);
    expect(ttlDays('365 days')).toBe(365);
    expect(ttlDays(null)).toBeNull();
    expect(ttlDays('')).toBeNull();
  });

  it('beschriftet die Fristen', () => {
    expect([1, 7, 30, 90, 365].map(ttlLabel)).toEqual(['1 Tag', '7 Tage', '30 Tage', '90 Tage', '1 Jahr']);
  });

  it('formuliert die Systemnachricht', () => {
    expect(systemMessageText('ttl_changed', '7', 'Ada')).toBe('Ada hat selbstlöschende Nachrichten auf 7 Tage gestellt.');
    expect(systemMessageText('ttl_changed', '0', 'Du')).toBe('Du hast selbstlöschende Nachrichten ausgeschaltet.');
    expect(systemMessageText('ttl_changed', '1', null)).toContain('Jemand hat');
  });
});
