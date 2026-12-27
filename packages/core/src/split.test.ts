import { describe, expect, it } from 'vitest';

import { splitAvailable } from './layout';
import { calendarDetailId, defaultCalendarMode, splitSection, splitWidths } from './split';

describe('Bereich mit Liste links', () => {
  it('Kalender nur in der Ansicht „Liste“', () => {
    expect(splitSection('/calendar', 'list')).toBe('/calendar');
    expect(splitSection('/calendar', 'week')).toBeNull();
    expect(splitSection('/events/t1', 'list')).toBe('/calendar');
    expect(splitSection('/preview/p1', 'list')).toBe('/calendar');
    expect(splitSection('/events/t1', 'week')).toBeNull();
    expect(splitSection('/events/t1', 'month')).toBeNull();
  });

  it('Anlegen, Bearbeiten und Fremdes bleiben ganze Seiten', () => {
    for (const p of ['/', '/events', '/events/new', '/events/edit/t1', '/kalenderblatt', '/search', '/profile']) expect(splitSection(p, 'list')).toBeNull();
  });

  it('Chats, Gruppen und Mitglieder unabhängig von der Kalenderansicht', () => {
    expect(splitSection('/chats/c1', 'week')).toBe('/chats');
    expect(splitSection('/chats/new', 'list')).toBe('/chats');
    expect(splitSection('/groups', 'month')).toBe('/groups');
    expect(splitSection('/members/m1', 'list')).toBe('/members');
    expect(splitSection('/chatsuche', 'list')).toBeNull();
  });

  it('gewählter Termin aus dem Pfad', () => {
    expect(calendarDetailId('/events/t1')).toBe('t1');
    expect(calendarDetailId('/preview/p1')).toBe('p1');
    for (const p of ['/calendar', '/events/new', '/events/edit/t1', '/chats/c1']) expect(calendarDetailId(p)).toBeNull();
  });
});

describe('Ansicht ohne Wahl der Person', () => {
  it('Woche ab Tablet, sonst und in „Minimalistisch“ die Liste', () => {
    expect(defaultCalendarMode(1280)).toBe('week');
    expect(defaultCalendarMode(700)).toBe('week');
    expect(defaultCalendarMode(699)).toBe('list');
  });
});

describe('Spalten', () => {
  it('im Kalender bekommt die Liste den Platz, sonst die Seite', () => {
    expect(splitWidths(1280, '/calendar')).toEqual({ list: 602, detail: 402 });
    expect(splitWidths(768, '/calendar')).toEqual({ list: 398, detail: 370 });
    expect(splitWidths(1920, '/calendar')).toEqual({ list: 1124, detail: 520 });
    expect(splitWidths(1280, '/chats')).toEqual({ list: 380, detail: 624 });
  });

  it('beide Spalten bleiben ab der Schwelle benutzbar', () => {
    for (let w = 700; w <= 2560; w++) {
      if (!splitAvailable(w)) continue;
      const { list, detail } = splitWidths(w, '/calendar');
      expect(list).toBeGreaterThanOrEqual(320);
      expect(detail).toBeGreaterThanOrEqual(370);
      expect(detail).toBeLessThanOrEqual(520);
    }
  });
});
