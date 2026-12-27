/**
 * Mitgliederliste: voller Name, Reihenfolge nach Nachnamen und Abschnitte nach Anfangsbuchstaben. Sortiert wird hier statt in
 * SQLite, weil dort „Ä“ hinter „Z“ stünde.
 */
export interface MemberName {
  id: string;
  display_name: string;
  first_name: string | null;
  last_name: string | null;
}

export interface LetterSection<T> {
  letter: string;
  rows: T[];
}

const collator = new Intl.Collator('de', { sensitivity: 'base' });
const squash = (s: string) => s.trim().replace(/\s+/g, ' ');

/** „Slavica Adler“; `nick`: der Anzeigename, wenn er mehr sagt als Vor- und Nachname. */
export function memberName(m: MemberName): { full: string; nick: string | null } {
  const first = squash(m.first_name ?? '');
  const last = squash(m.last_name ?? '');
  const full = squash(`${first} ${last}`);
  const shown = squash(m.display_name);
  if (!full) return { full: shown, nick: null };
  const known = [full, first, `${last} ${first}`, ...first.split(' ')].some((x) => collator.compare(x, shown) === 0);
  return { full, nick: known ? null : shown };
}

/** Anfangsbuchstabe des Nachnamens ohne Akzente („Özer“ unter O); Ziffern und andere Schriften unter „#“. */
export function letterOf(m: MemberName): string {
  const c = squash(m.last_name || m.display_name).normalize('NFD')[0]?.toUpperCase() ?? '';
  return /[A-Z]/.test(c) ? c : '#';
}

/** Nach Nachnamen, dann Vornamen. */
export const byName = <T extends MemberName>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => collator.compare(a.last_name || a.display_name, b.last_name || b.display_name) || collator.compare(a.first_name ?? '', b.first_name ?? '') || (a.id < b.id ? -1 : 1));

export function memberSections<T extends MemberName>(rows: readonly T[]): LetterSection<T>[] {
  const by = new Map<string, T[]>();
  for (const m of byName(rows)) {
    const k = letterOf(m);
    const list = by.get(k);
    if (list) list.push(m);
    else by.set(k, [m]);
  }
  return [...by].map(([letter, list]) => ({ letter, rows: list })).sort((a, b) => (a.letter === '#' ? 1 : b.letter === '#' ? -1 : a.letter < b.letter ? -1 : 1));
}

/** Die ersten Abschnitte bis zur Zahl der Zeilen; ganze Abschnitte, damit keiner halb dasteht. */
export function firstSections<T>(all: LetterSection<T>[], rows: number): LetterSection<T>[] {
  let n = 0;
  const end = all.findIndex((s) => (n += s.rows.length) >= rows);
  return end < 0 ? all : all.slice(0, end + 1);
}
