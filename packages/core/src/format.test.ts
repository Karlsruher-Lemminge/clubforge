import { describe, expect, it } from 'vitest';

import { dateLocale, fmtDayLong, MESSAGE_MAX, messageLength, statusLabel, systemMessageText, ttlDays, ttlLabel } from './format';

describe('selbstlöschende Nachrichten (F-CHAT-09)', () => {
  it('liest die Frist aus dem Postgres-Interval', () => {
    expect(ttlDays('7 days')).toBe(7);
    expect(ttlDays('1 day')).toBe(1);
    expect(ttlDays('365 days')).toBe(365);
    expect(ttlDays(null)).toBeNull();
    expect(ttlDays('')).toBeNull();
  });

  it('beschriftet die Fristen', () => {
    expect([1, 7, 30, 90, 365].map((d) => ttlLabel(d))).toEqual(['1 Tag', '7 Tage', '30 Tage', '90 Tage', '1 Jahr']);
  });

  it('formuliert die Systemnachricht', () => {
    expect(systemMessageText('ttl_changed', '7', 'Ada')).toBe('Ada hat selbstlöschende Nachrichten auf 7 Tage gestellt.');
    expect(systemMessageText('ttl_changed', '0', 'Du')).toBe('Du hast selbstlöschende Nachrichten ausgeschaltet.');
    expect(systemMessageText('ttl_changed', '1', null)).toContain('Jemand hat');
  });

  it('beschriftet Fristen und Systemnachrichten auf Englisch', () => {
    expect(dateLocale('en')).toBe('en');
    expect(dateLocale()).toBe('de-DE');
    expect(statusLabel('going', 'en')).toBe('Going');
    expect(statusLabel('maybe', 'en')).toBe('Maybe');
    expect(statusLabel('declined', 'en')).toBe('Not going');
    expect(statusLabel('waitlist', 'en')).toBe('Waitlist');
    expect(statusLabel('going')).toBe('Dabei');
    expect([1, 7, 365].map((d) => ttlLabel(d, 'en'))).toEqual(['1 day', '7 days', '1 year']);
    expect(systemMessageText('ttl_changed', '7', 'Du', 'en')).toBe('You have set disappearing messages to 7 days.');
    expect(systemMessageText('ttl_changed', '0', 'Du', 'en')).toBe('You have turned off disappearing messages.');
    expect(systemMessageText('ttl_changed', '7', null, 'en')).toBe('Someone has set disappearing messages to 7 days.');
    expect(systemMessageText('ttl_changed', '7', 'Ada', 'en')).toBe('Ada has set disappearing messages to 7 days.');
  });
});

describe('Tag mit Jahr', () => {
  const now = new Date('2026-10-24T10:00:00.000Z');
  it('nennt das Jahr immer oder nur außerhalb des laufenden', () => {
    expect(fmtDayLong('2026-08-09T07:00:00.000Z', 'de-DE', 'always', now)).toBe('Sonntag, 9. August 2026');
    expect(fmtDayLong('2026-08-09T07:00:00.000Z', 'de-DE', 'other', now)).toBe('Sonntag, 9. August');
    expect(fmtDayLong('2025-10-08T17:30:00.000Z', 'de-DE', 'other', now)).toBe('Mittwoch, 8. Oktober 2025');
    expect(fmtDayLong('2025-10-08T17:30:00.000Z', 'de-DE')).toBe('Mittwoch, 8. Oktober');
  });
});

describe('messageLength', () => {
  it('zählt wie der Server: Codepoints, ohne Leerraum am Rand', () => {
    expect(messageLength('  Hallo\n')).toBe(5);
    expect(messageLength('a\nb')).toBe(3);
    expect(messageLength('👍')).toBe(1);
    expect(messageLength('👍'.repeat(MESSAGE_MAX))).toBe(MESSAGE_MAX);
    expect(messageLength('   ')).toBe(0);
  });
});
