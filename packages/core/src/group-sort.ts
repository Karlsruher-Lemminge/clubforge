/** Reihenfolge der Gruppenliste (F-RUD-01), je Gerät gewählt. */
export const GROUP_SORTS = ['next', 'name', 'members', 'department'] as const;
export type GroupSort = (typeof GROUP_SORTS)[number];

export interface SortableGroup {
  name: string;
  member_count: number;
  department_id: string | null;
  /** Beginn des nächsten Termins, soweit bekannt */
  next_at?: string | null;
}

/** Was sich zu wählen lohnt: Abteilungen und nächster Termin nur, wenn es welche gibt. */
export const groupSorts = (rows: readonly SortableGroup[]): GroupSort[] =>
  GROUP_SORTS.filter((s) => (s === 'next' ? rows.some((r) => r.next_at) : s === 'department' ? rows.some((r) => r.department_id) : true));

/** Gewählte Reihenfolge, wenn sie hier geht. Sonst nach Abteilung, ohne Abteilungen nach Name. */
export function groupSortFor(rows: readonly SortableGroup[], wanted: GroupSort | null): GroupSort {
  const possible = groupSorts(rows);
  if (wanted && possible.includes(wanted)) return wanted;
  return possible.includes('department') ? 'department' : 'name';
}

/** „Abteilung“ lässt die Reihenfolge stehen: Überschriften und Namen darunter ordnet die Liste. */
export function sortGroups<T extends SortableGroup>(rows: readonly T[], sort: GroupSort, locale: string): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, locale, { sensitivity: 'base', numeric: true });
  const list = [...rows];
  if (sort === 'name') return list.sort(byName);
  if (sort === 'members') return list.sort((a, b) => b.member_count - a.member_count || byName(a, b));
  if (sort === 'next') return list.sort((a, b) => (Date.parse(a.next_at ?? '') || Infinity) - (Date.parse(b.next_at ?? '') || Infinity) || byName(a, b));
  return list;
}
