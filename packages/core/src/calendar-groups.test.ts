import { describe, expect, it } from 'vitest';

import { calendarGroupsHint, isMyOccurrence } from './calendar-groups';

const base = { myGroups: 3, joinable: 2, upcoming: 12, dismissed: false };

describe('Kalender und Gruppen', () => {
  it('Hinweis, solange es beitretbare Gruppen gibt; weggeklickt bleibt er weg', () => {
    expect(calendarGroupsHint(base)).toBe('hint');
    expect(calendarGroupsHint({ ...base, dismissed: true })).toBe('none');
  });

  it('ohne beitretbare Gruppen nie ein Hinweis, auch nicht im leeren Kalender', () => {
    expect(calendarGroupsHint({ ...base, joinable: 0 })).toBe('none');
    expect(calendarGroupsHint({ ...base, joinable: 0, myGroups: 0, upcoming: 0 })).toBe('none');
  });

  it('ohne eigene Gruppen oder mit wenigen Terminen bleibt die Erklärung stehen, auch weggeklickt', () => {
    expect(calendarGroupsHint({ ...base, myGroups: 0, dismissed: true })).toBe('explain');
    expect(calendarGroupsHint({ ...base, upcoming: 2, dismissed: true })).toBe('explain');
    expect(calendarGroupsHint({ ...base, upcoming: 0 })).toBe('explain');
    expect(calendarGroupsHint({ ...base, upcoming: 3 })).toBe('hint');
  });

  it('Wochenansicht ohne Terminzahl: nur der dezente Hinweis', () => {
    expect(calendarGroupsHint({ ...base, upcoming: null })).toBe('hint');
  });
});

describe('isMyOccurrence', () => {
  it('zählt Zusagen und Fahrten, nicht Absagen oder fehlende Antwort', () => {
    expect(isMyOccurrence({ my_status: 'going' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: 'maybe' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: 'waitlist' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: 'declined' }, 'ich')).toBe(false);
    expect(isMyOccurrence({ my_status: null }, 'ich')).toBe(false);
    expect(isMyOccurrence({ my_status: null, my_ride: 'r1' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: 'declined', my_ride: 'r1' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: null, my_ride_passengers: 0 }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: null, my_ride_passengers: null }, 'ich')).toBe(false);
  });

  it('zählt Termine, für die ich verantwortlich bin; ohne Verantwortliche die selbst angelegten', () => {
    expect(isMyOccurrence({ responsible_ids: '["ich"]', created_by: 'x' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ my_status: 'declined', responsible_ids: '["ich"]' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ responsible_ids: '["x"]', created_by: 'ich' }, 'ich')).toBe(false);
    expect(isMyOccurrence({ responsible_ids: '[]', created_by: 'ich' }, 'ich')).toBe(true);
    expect(isMyOccurrence({ responsible_ids: null, created_by: 'x' }, 'ich')).toBe(false);
    expect(isMyOccurrence({ created_by: null }, 'ich')).toBe(false);
  });
});
