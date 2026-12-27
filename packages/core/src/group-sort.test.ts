import { describe, expect, it } from 'vitest';

import { groupSortFor, groupSorts, sortGroups } from './group-sort';

const g = (name: string, member_count: number, next_at: string | null = null, department_id: string | null = null) => ({ name, member_count, next_at, department_id });
const rows = [g('Übung', 5), g('laufen', 9, '2026-12-01T10:00:00.000Z'), g('Rad', 9, '2026-12-20T10:00:00.000Z'), g('Athletik', 2)];
const names = (sort: Parameters<typeof sortGroups>[1]) => sortGroups(rows, sort, 'de-DE').map((r) => r.name);

describe('Reihenfolge der Gruppen', () => {
  it('sortiert nach nächstem Termin, ohne Termin am Ende nach Name', () => expect(names('next')).toEqual(['laufen', 'Rad', 'Athletik', 'Übung']));
  it('sortiert nach Name ohne Rücksicht auf Groß- und Kleinschreibung', () => expect(names('name')).toEqual(['Athletik', 'laufen', 'Rad', 'Übung']));
  it('sortiert nach Größe, gleich große nach Name', () => expect(names('members')).toEqual(['laufen', 'Rad', 'Übung', 'Athletik']));
  it('lässt bei Abteilungen die Reihenfolge stehen', () => expect(names('department')).toEqual(['Übung', 'laufen', 'Rad', 'Athletik']));

  it('bietet nur an, was hier etwas bewirkt', () => {
    expect(groupSorts(rows)).toEqual(['next', 'name', 'members']);
    expect(groupSorts([g('Rad', 9), g('Ski', 1, null, 'd1')])).toEqual(['name', 'members', 'department']);
  });

  it('fällt auf den passenden Standard zurück', () => {
    expect(groupSortFor(rows, null)).toBe('name');
    expect(groupSortFor([g('Rad', 9)], 'next')).toBe('name');
    expect(groupSortFor([g('Ski', 1, null, 'd1')], null)).toBe('department');
    expect(groupSortFor([g('Ski', 1, null, 'd1')], 'members')).toBe('members');
  });
});
