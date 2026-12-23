import { describe, expect, it } from 'vitest';

import { splitAvailable } from './layout';
import { calendarDetailId, defaultCalendarMode, splitSection, splitWidths } from './split';

describe('Bereich mit Liste links', () => {
  it('Kalender nur in der Ansicht „Liste“', () => {
    expect(splitSection('/kalender', 'list')).toBe('/kalender');
    expect(splitSection('/kalender', 'week')).toBeNull();
    expect(splitSection('/termin/t1', 'list')).toBe('/kalender');
    expect(splitSection('/vorschau/p1', 'list')).toBe('/kalender');
    expect(splitSection('/termin/t1', 'week')).toBeNull();
    expect(splitSection('/termin/t1', 'month')).toBeNull();
  });

  it('Anlegen, Bearbeiten und Fremdes bleiben ganze Seiten', () => {
    for (const p of ['/', '/termin', '/termin/neu', '/termin/bearbeiten/t1', '/kalenderblatt', '/suche', '/profil']) expect(splitSection(p, 'list')).toBeNull();
  });

  it('Chats, Gruppen und Mitglieder unabhängig von der Kalenderansicht', () => {
    expect(splitSection('/chats/c1', 'week')).toBe('/chats');
    expect(splitSection('/chats/neu', 'list')).toBe('/chats');
    expect(splitSection('/rudel', 'month')).toBe('/rudel');
    expect(splitSection('/verzeichnis/m1', 'list')).toBe('/verzeichnis');
    expect(splitSection('/chatsuche', 'list')).toBeNull();
  });

  it('gewählter Termin aus dem Pfad', () => {
    expect(calendarDetailId('/termin/t1')).toBe('t1');
    expect(calendarDetailId('/vorschau/p1')).toBe('p1');
    for (const p of ['/kalender', '/termin/neu', '/termin/bearbeiten/t1', '/chats/c1']) expect(calendarDetailId(p)).toBeNull();
  });
});

describe('Ansicht ohne Wahl der Person', () => {
  it('Woche ab Tablet, sonst und in „Minimalistisch“ die Liste', () => {
    expect(defaultCalendarMode(1280, false)).toBe('week');
    expect(defaultCalendarMode(700, false)).toBe('week');
    expect(defaultCalendarMode(699, false)).toBe('list');
    expect(defaultCalendarMode(1280, true)).toBe('list');
  });
});

describe('Spalten', () => {
  it('im Kalender bekommt die Liste den Platz, sonst die Seite', () => {
    expect(splitWidths(1280, '/kalender')).toEqual({ list: 602, detail: 402 });
    expect(splitWidths(768, '/kalender')).toEqual({ list: 398, detail: 370 });
    expect(splitWidths(1920, '/kalender')).toEqual({ list: 1124, detail: 520 });
    expect(splitWidths(1280, '/chats')).toEqual({ list: 380, detail: 624 });
  });

  it('beide Spalten bleiben ab der Schwelle benutzbar', () => {
    for (let w = 700; w <= 2560; w++) {
      if (!splitAvailable(w)) continue;
      const { list, detail } = splitWidths(w, '/kalender');
      expect(list).toBeGreaterThanOrEqual(320);
      expect(detail).toBeGreaterThanOrEqual(370);
      expect(detail).toBeLessThanOrEqual(520);
    }
  });
});
