import { describe, expect, it } from 'vitest';

import { calendarGroupsHint } from './calendar-groups';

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
