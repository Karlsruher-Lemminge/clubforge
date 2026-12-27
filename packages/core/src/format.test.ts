import { describe, expect, it } from 'vitest';

import { dateLocale, fmtDay, fmtDayLong, fmtNear, fmtStamp, fmtStart, fmtWhen, MESSAGE_MAX, messageLength, statusLabel, systemMessageText, ttlDays, ttlLabel } from './format';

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
  it('schreibt den Tag in vier Formen, je nach Abstand', () => {
    const at = (iso: string) => fmtWhen(iso, 'de-DE', now);
    expect(at('2026-10-24T16:00:00.000Z')).toBe('Heute, 18:00');
    expect(at('2026-10-23T22:30:00.000Z')).toBe('Heute, 00:30');
    expect([at('2026-10-23T16:00:00.000Z'), at('2026-10-25T17:00:00.000Z')]).toEqual(['Gestern, 18:00', 'Morgen, 18:00']);
    expect(at('2026-10-30T17:00:00.000Z')).toBe('Fr., 18:00');
    expect(at('2026-10-31T17:00:00.000Z')).toBe('Sa., 31. Oktober, 18:00');
    expect(fmtNear('2027-01-17T17:00:00.000Z', 'de-DE', now)).toBe('So., 17. Januar');
    expect(fmtNear('2028-01-17T17:00:00.000Z', 'de-DE', now)).toBe('17. Januar 2028');
    expect(fmtNear('2026-10-25T17:00:00.000Z', 'en', now)).toBe('Tomorrow');
    expect(fmtNear('2026-10-27T17:00:00.000Z', 'en', now)).toBe('Tue');
  });

  it('bleibt im Satz beim Tag, ohne „Heute“', () => {
    expect(fmtDay('2026-10-24T16:00:00.000Z', 'de-DE', now)).toBe('Sa., 24. Oktober');
  });

  it('kürzt für die schmale Spalte', () => {
    const at = (iso: string) => fmtStamp(iso, 'de-DE', now);
    expect(['2026-10-24T05:12:00.000Z', '2026-10-23T05:12:00.000Z', '2026-10-20T05:12:00.000Z'].map(at)).toEqual(['07:12', 'Gestern', 'Di.']);
    expect(at('2026-09-18T05:12:00.000Z')).toMatch(/^18\. Sept?\.$/);
    expect(at('2025-08-18T05:12:00.000Z')).toBe('18. Aug. 2025');
  });

  it('nennt das Jahr immer oder nur, wenn der Tag weit weg ist', () => {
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

it('fmtStart: ganztägig nur der Tag, sonst mit Uhrzeit', () => {
  const now = new Date('2026-12-27T12:00:00.000Z');
  expect(fmtStart({ start_at: '2026-12-29T17:00:00.000Z', all_day: 0 }, 'de-DE', now)).toBe('Di., 18:00');
  expect(fmtStart({ start_at: '2026-12-28T23:00:00.000Z', all_day: 1 }, 'de-DE', now)).toBe('Di.');
});
