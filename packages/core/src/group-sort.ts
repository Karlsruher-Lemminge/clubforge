/** Reihenfolge der Gruppenliste (F-RUD-01), je Gerät gewählt. */
export const GROUP_SORTS = ['activity', 'name', 'members', 'department'] as const;
export type GroupSort = (typeof GROUP_SORTS)[number];

export interface SortableGroup {
  name: string;
  member_count: number;
  department_id: string | null;
  last_message_at?: string | null;
}

/** Was sich zu wählen lohnt: Abteilungen nur, wenn es welche gibt; ohne eigene Mitgliedschaft ist keine Aktivität bekannt. */
export const groupSorts = (rows: readonly SortableGroup[], mine: boolean): GroupSort[] =>
  GROUP_SORTS.filter((s) => (s === 'activity' ? mine : s === 'department' ? rows.some((r) => r.department_id) : true));

/** Gewählte Reihenfolge, wenn sie hier geht. Sonst nach Abteilung, ohne Abteilungen nach Aktivität bzw. Name. */
export function groupSortFor(rows: readonly SortableGroup[], mine: boolean, wanted: GroupSort | null): GroupSort {
  const possible = groupSorts(rows, mine);
  if (wanted && possible.includes(wanted)) return wanted;
  return possible.includes('department') ? 'department' : possible[0];
}

/** „Abteilung“ lässt die Reihenfolge der Abfrage stehen, die Überschriften bildet die Liste. */
export function sortGroups<T extends SortableGroup>(rows: readonly T[], sort: GroupSort, locale: string): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, locale, { sensitivity: 'base', numeric: true });
  const list = [...rows];
  if (sort === 'name') return list.sort(byName);
  if (sort === 'members') return list.sort((a, b) => b.member_count - a.member_count || byName(a, b));
  if (sort === 'activity') return list.sort((a, b) => (Date.parse(b.last_message_at ?? '') || 0) - (Date.parse(a.last_message_at ?? '') || 0) || byName(a, b));
  return list;
}
