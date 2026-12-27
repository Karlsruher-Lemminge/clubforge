import { describe, expect, it } from 'vitest';

import { ANSWER_UNDO_MS } from './commands';
import { isEdgeSwipe } from './gestures';
import { dayActions, isRowSwipe, pageStep, rowAnswers, rowShift, SWIPE_ARM, SWIPE_UNDO_MS, swipeAnswer, swipeArmed, tabPress, withHeld } from './row-gestures';

const NOW = '2026-10-20T10:00:00.000Z';
const row = (over: object = {}) => ({
  start_at: '2026-10-20T18:00:00.000Z',
  end_at: '2026-10-20T19:00:00.000Z',
  cancelled_at: null,
  my_status: null as string | null,
  capacity: null as number | null,
  going: 3 as number | null,
  guests: 0 as number | null,
  waitlist_on: 1,
  rsvp_deadline_min: 0,
  rsvp_opens_at: null as string | null,
  pending: 0,
  ...over,
});
const swipes = (over: object) => ([1, -1] as const).map((d) => swipeAnswer(row(over), NOW, d)?.word ?? null);

describe('Zeile wischen', () => {
  it('beginnt nur bei klar waagrechter Richtung', () => {
    expect(isRowSwipe(6, 0)).toBe(false);
    expect(isRowSwipe(20, 18)).toBe(false);
    expect(isRowSwipe(0, 40)).toBe(false);
    expect(isRowSwipe(20, 5)).toBe(true);
    expect(isRowSwipe(-20, 5)).toBe(true);
  });

  it('nie vor der Zurück-Geste vom Rand', () => {
    for (let dx = 0; dx <= 30; dx++) for (let dy = -20; dy <= 20; dy++) if (isRowSwipe(dx, dy)) expect(isEdgeSwipe(dx, dy)).toBe(true);
  });

  it('löst erst ab der Schwelle aus, gesperrt nie', () => {
    expect(swipeArmed(SWIPE_ARM - 1, true)).toBe(false);
    expect(swipeArmed(-SWIPE_ARM, true)).toBe(true);
    expect(swipeArmed(300, false)).toBe(false);
  });

  it('folgt dem Finger bis zur Schwelle und gibt gesperrt nur leicht nach', () => {
    expect(rowShift(50, true)).toBe(50);
    expect(rowShift(-SWIPE_ARM - 10, true)).toBeCloseTo(-SWIPE_ARM - 4);
    expect(rowShift(100, false)).toBeCloseTo(12);
    expect(rowShift(-900, false)).toBe(-24);
  });

  it('der Hinweis verschwindet, bevor die Antwort gesendet wird', () => expect(SWIPE_UNDO_MS).toBeLessThan(ANSWER_UNDO_MS));
});

describe('Antworten an der Zeile', () => {
  it('offen, voll, voll ohne Warteliste', () => {
    expect(swipes({})).toEqual(['going', 'declined']);
    expect(swipes({ capacity: 3 })).toEqual(['waitlist', 'declined']);
    expect(swipes({ capacity: 3, waitlist_on: 0 })).toEqual([null, 'declined']);
  });

  it('die eigene Antwort noch einmal geht nicht', () => {
    expect(swipes({ my_status: 'going' })).toEqual([null, 'declined']);
    expect(swipes({ my_status: 'waitlist' })).toEqual([null, 'declined']);
    expect(swipes({ my_status: 'declined' })).toEqual(['going', null]);
  });

  it('abgesagt, vorbei, Archiv und nach Anmeldeschluss: nichts', () => {
    expect(swipes({ cancelled_at: NOW })).toEqual([null, null]);
    expect(swipes({ start_at: '2026-10-20T07:00:00.000Z', end_at: '2026-10-20T08:00:00.000Z' })).toEqual([null, null]);
    expect(swipes({ archived: true })).toEqual([null, null]);
    expect(swipes({ rsvp_deadline_min: 24 * 60 })).toEqual([null, null]);
  });

  it('vor dem Zusagebeginn nur die Absage', () => expect(swipes({ rsvp_opens_at: '2026-10-20T12:00:00.000Z' })).toEqual([null, 'declined']));

  it('das Blatt kennt auch „Vielleicht“ und die späte Absage', () => {
    expect(rowAnswers(row({ allow_maybe: 1 }), NOW).map((a) => a.word)).toEqual(['going', 'maybe', 'declined']);
    expect(rowAnswers(row({ rsvp_deadline_min: 24 * 60, my_status: 'going' }), NOW).map((a) => a.word)).toEqual(['declined']);
    expect(rowAnswers(row({ cancelled_at: NOW }), NOW)).toEqual([]);
  });
});

describe('Zeile mit gehaltener Antwort', () => {
  it('zeigt die neue Antwort und zählt mit', () => {
    expect(withHeld(row({ pending: 1 }), 'going')).toMatchObject({ my_status: 'going', going: 4, pending: 0 });
    expect(withHeld(row({ my_status: 'going' }), 'declined')).toMatchObject({ my_status: 'declined', going: 2 });
    expect(withHeld(row(), 'maybe')).toMatchObject({ my_status: 'maybe', going: 3 });
  });

  it('voll: Warteliste, ohne die Zahl zu ändern', () => expect(withHeld(row({ capacity: 3 }), 'going')).toMatchObject({ my_status: 'waitlist', going: 3 }));

  it('ohne oder mit derselben Antwort bleibt die Zeile dieselbe', () => {
    const o = row({ my_status: 'waitlist' });
    expect(withHeld(o, undefined)).toBe(o);
    expect(withHeld(o, 'going')).toBe(o);
    const going = row({ my_status: 'going' });
    expect(withHeld(going, 'going')).toBe(going);
  });
});

describe('Monat und Reiter', () => {
  it('blättert weit genug oder mit Schwung, nicht beim Zurückziehen', () => {
    expect(pageStep(-120, 0, 390)).toBe(1);
    expect(pageStep(120, 0, 390)).toBe(-1);
    expect(pageStep(-40, 0, 390)).toBe(0);
    expect(pageStep(-40, -0.8, 390)).toBe(1);
    expect(pageStep(-120, 0.5, 390)).toBe(0);
  });

  it('Tag: anlegen nur mit Recht und nicht rückwirkend', () => {
    const d = { day: '2026-10-21', today: '2026-10-20', canCreate: true, weekShown: false };
    expect(dayActions(d)).toEqual(['create', 'week']);
    expect(dayActions({ ...d, canCreate: false })).toEqual(['week']);
    expect(dayActions({ ...d, day: '2026-10-19' })).toEqual(['week']);
    expect(dayActions({ ...d, canCreate: false, weekShown: true })).toEqual([]);
  });

  it('Reiter: nur auf der Übersicht selbst nach oben', () => {
    expect(tabPress('/calendar', '/calendar')).toBe('top');
    expect(tabPress('/events/x', '/calendar')).toBe('open');
    expect(tabPress('/chats/x', '/chats')).toBe('open');
  });
});
