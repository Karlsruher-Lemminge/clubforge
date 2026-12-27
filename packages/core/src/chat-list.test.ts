import { describe, expect, it } from 'vitest';

import { lastReadChat, placeChats, quietGroups, sortChats } from './chat-list';

const c = (id: string, unread = 0) => ({ id, unread });

describe('placeChats', () => {
  it('teilt nach Ungelesenem, je in der Reihenfolge der Abfrage', () => {
    expect(placeChats(null, [c('a', 2), c('b'), c('c', 1), c('d')], false)).toEqual({ unread: ['a', 'c'], read: ['b', 'd'] });
  });

  it('gerade Gelesenes bleibt oben, solange eine Unterhaltung offen ist', () => {
    const first = placeChats(null, [c('a', 2), c('b', 1), c('x'), c('y')], false);
    // a gelesen: die Abfrage sortiert es nach unten
    const reading = placeChats(first, [c('b', 1), c('a'), c('x'), c('y')], true, 'a');
    expect(reading).toEqual(first);
    // weiter zu b: auch a bleibt
    expect(placeChats(reading, [c('b'), c('a'), c('x'), c('y')], true, 'b')).toEqual(first);
    // Liste neu geöffnet
    expect(placeChats(null, [c('b'), c('a'), c('x'), c('y')], false)).toEqual({ unread: [], read: ['b', 'a', 'x', 'y'] });
  });

  it('eigene Nachricht in der offenen Unterhaltung verschiebt nichts', () => {
    const first = placeChats(null, [c('x'), c('y'), c('z')], false);
    expect(placeChats(first, [c('z'), c('x'), c('y')], true, 'z')).toEqual(first);
  });

  it('eine neue Nachricht in der offenen Unterhaltung holt sie nicht nach oben, in einer anderen schon', () => {
    const first = placeChats(null, [c('a', 1), c('x'), c('y')], false);
    expect(placeChats(first, [c('x', 1), c('a', 1), c('y')], true, 'x')).toEqual(first);
    expect(placeChats(first, [c('y', 1), c('a', 1), c('x')], true, 'x')).toEqual({ unread: ['y', 'a'], read: ['x'] });
  });

  it('eine nur gezeigte, noch nicht gelesene Unterhaltung wird mit neuen Nachrichten ungelesen wie jede andere', () => {
    const first = placeChats(null, [c('x'), c('y')], false);
    expect(placeChats(first, [c('y', 1), c('x')], true)).toEqual({ unread: ['y'], read: ['x'] });
  });

  it('neue Unterhaltungen stehen oben, verschwundene fehlen', () => {
    const first = placeChats(null, [c('a', 1), c('x'), c('y')], false);
    expect(placeChats(first, [c('n'), c('m', 1), c('a', 1), c('y')], true, 'n')).toEqual({ unread: ['m', 'a'], read: ['n', 'y'] });
  });

  it('ist wiederholbar', () => {
    const rows = [c('b', 1), c('a'), c('n', 3)];
    const once = placeChats({ unread: ['a'], read: ['b'] }, rows, true, 'a');
    expect(placeChats(once, rows, true, 'a')).toEqual(once);
  });
});

describe('sortChats', () => {
  const r = (n: string, last_message_at: string | null = null) => ({ n, last_message_at });
  const rows = [r('Rad', '2026-12-27'), r('Vorstand'), r('Laufen', '2026-12-20'), r('übung'), r('Athletik')];
  const names = (sort: 'activity' | 'name') => sortChats(rows, sort, (x) => x.n, 'de').map((x) => x.n);

  it('letzte Nachricht zuerst, Stille danach von A bis Z', () => expect(names('activity')).toEqual(['Rad', 'Laufen', 'Athletik', 'übung', 'Vorstand']));
  it('nach Name ohne Rücksicht auf Nachrichten', () => expect(names('name')).toEqual(['Athletik', 'Laufen', 'Rad', 'übung', 'Vorstand']));
});

describe('lastReadChat', () => {
  const r = (id: string, last_read_at: string | null, last_message_at: string | null = '2026-12-01T09:00:00.000Z') => ({ id, last_read_at, last_message_at });
  const rows = [r('neu', null), r('alt', '2026-12-01T10:00:00.000Z'), r('jung', '2026-12-24T10:00:00.000Z')];

  it('nimmt den jüngsten Lesestand', () => {
    expect(lastReadChat(rows)).toBe('jung');
  });

  it('die in dieser Sitzung geöffnete geht vor, wenn es sie noch gibt', () => {
    expect(lastReadChat(rows, 'alt')).toBe('alt');
    expect(lastReadChat(rows, 'weg')).toBe('jung');
  });

  it('nie eine leere, auch wenn der Beitritt jünger ist', () => {
    expect(lastReadChat([...rows, r('leer', '2026-12-25T10:00:00.000Z', null)])).toBe('jung');
  });

  it('nie eine nie gelesene Unterhaltung', () => {
    expect(lastReadChat([r('neu', null)])).toBeNull();
    expect(lastReadChat([])).toBeNull();
  });
});

describe('quietGroups', () => {
  const NOW = new Date('2026-12-27T12:00:00.000Z');
  const OLD = '2026-08-01T10:00:00.000Z';
  const NEW = '2026-12-01T10:00:00.000Z';
  const g = (id: string, more: Partial<Parameters<typeof quietGroups>[0][number]> = {}) => ({ id, kind: 'channel', unread: 0, last_message_at: OLD, created_at: OLD, last_read_at: OLD, ...more });
  const base = [g('a'), g('b'), g('c')];
  const quiet = (...more: ReturnType<typeof g>[]) => [...quietGroups([...base, ...more], NOW)].join('');

  it('klappt Kanäle ohne Nachricht seit drei Monaten zusammen, aber erst ab dreien', () => {
    expect(quiet(g('x', { last_message_at: NEW }))).toBe('abc');
    expect(quietGroups([g('a'), g('b'), g('x', { last_message_at: NEW })], NOW).size).toBe(0);
  });

  it('zählt genau 92 Tage', () => {
    expect(quiet(g('x', { last_message_at: '2026-09-26T12:00:00.000Z' }))).toBe('abc');
    expect(quiet(g('x', { last_message_at: '2026-09-26T11:59:59.999Z' }))).toBe('abcx');
  });

  it('nie eine Nachricht: ab dem späteren Zeitpunkt aus Anlegen und Beitritt', () => {
    expect(quiet(g('x', { last_message_at: null }))).toBe('abcx');
    expect(quiet(g('x', { last_message_at: null, created_at: NEW }))).toBe('abc');
    expect(quiet(g('x', { last_message_at: null, last_read_at: NEW }))).toBe('abc');
    expect(quiet(g('x', { last_message_at: null, last_read_at: null }))).toBe('abc');
  });

  it('ein frischer Beitritt hält auch eine lange stille Gruppe sichtbar, Lesen nicht', () => {
    expect(quiet(g('x', { last_read_at: NEW }))).toBe('abc'); // beigetreten nach der letzten Nachricht
    expect(quiet(g('x', { created_at: '2026-01-01T10:00:00.000Z', last_read_at: OLD }))).toBe('abcx'); // gelesen: Zeit der Nachricht
    expect(quiet(g('x', { last_read_at: null }))).toBe('abcx');
  });

  it('nie Ungelesenes und nie Themen, Direktnachrichten oder Termin-Chats', () => {
    expect(quiet(g('x', { unread: 1 }), ...['topic', 'dm', 'event', 'ride'].map((kind) => g(kind, { kind })))).toBe('abc');
  });

  it('eine neue Nachricht holt die Gruppe zurück, auch eine eigene', () => {
    expect(quietGroups([g('a'), g('b'), g('c'), g('d', { last_message_at: NOW.toISOString() })], NOW).has('d')).toBe(false);
  });
});
