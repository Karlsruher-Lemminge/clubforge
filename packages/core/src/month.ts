/**
 * Monatsansicht im Kalender (SPEC-darstellung § 9, früher Paket D4): Raster aus Kalendertagen (YYYY-MM-DD), Montag
 * zuerst. Gerechnet wird mit UTC-Mitternacht auf den Tagen selbst, damit Zeitumstellung und Gerätezeit keine Rolle
 * spielen; welche Termine an einem Tag liegen, entscheidet `localDate` (Europe/Berlin).
 */

const DAY = 86_400_000;

const parse = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return { y, m };
};

/** Monat als `YYYY-MM`, `n` Monate weiter (negativ zurück). */
export function addMonths(ym: string, n: number): string {
  const { y, m } = parse(ym);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** Monate von `from` bis `to` (beide `YYYY-MM`). */
export function monthsBetween(from: string, to: string): number {
  const a = parse(from);
  const b = parse(to);
  return (b.y - a.y) * 12 + (b.m - a.m);
}

/**
 * Die Tage des Rasters: vom Montag vor dem Ersten bis zum Sonntag nach dem Letzten, also vier bis sechs volle Wochen.
 * Tage der Nachbarmonate stehen mit drin; die Ansicht zeigt sie leiser.
 */
export function monthGrid(ym: string): string[] {
  const { y, m } = parse(ym);
  const first = Date.UTC(y, m - 1, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const weeks = Math.ceil((lead + days) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => new Date(first + (i - lead) * DAY).toISOString().slice(0, 10));
}

/** „Oktober 2026“ bzw. „October 2026“. */
export const fmtMonth = (ym: string, locale = 'de-DE') => {
  const { y, m } = parse(ym);
  return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)));
};

// ------------------------------------------------------------------------------------------------- Wochen

const utc = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));

/** Kalendertag (`YYYY-MM-DD`) `n` Tage weiter. */
export const addDays = (key: string, n: number): string => new Date(utc(key) + n * DAY).toISOString().slice(0, 10);

/** Montag der Woche des Tages. */
export const mondayOf = (key: string): string => addDays(key, -((new Date(utc(key)).getUTCDay() + 6) % 7));

/** Samstag oder Sonntag */
export const isWeekend = (key: string): boolean => new Date(utc(key)).getUTCDay() % 6 === 0;

/** Ganze Wochen zwischen zwei Montagen (negativ zurück). */
export const weeksBetween = (fromMonday: string, toMonday: string): number => Math.round((utc(toMonday) - utc(fromMonday)) / (7 * DAY));

/** Kalenderwoche nach ISO 8601: Die Woche mit dem ersten Donnerstag des Jahres ist KW 1. */
export function isoWeek(key: string): { week: number; year: number } {
  const thursday = utc(addDays(mondayOf(key), 3));
  const year = new Date(thursday).getUTCFullYear();
  return { week: Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * DAY)) + 1, year };
}

/**
 * Zeitraum einer Woche als Titel: „19. bis 25. Oktober“, über die Monatsgrenze „28. September bis 4. Oktober“; englisch
 * „October 19 – 25“. Ohne Jahr, das steht daneben bei der Kalenderwoche. Ohne `formatRange`, das Hermes nicht kennt.
 */
export function weekRange(monday: string, locale = 'de-DE'): string {
  const sunday = addDays(monday, 6);
  const de = locale.startsWith('de');
  const fmt = (k: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: 'UTC' }).format(new Date(utc(k) + DAY / 2));
  const long: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
  if (monday.slice(0, 7) === sunday.slice(0, 7))
    return de ? `${fmt(monday, { day: 'numeric' })}. bis ${fmt(sunday, long)}` : `${fmt(monday, long)} – ${fmt(sunday, { day: 'numeric' })}`;
  return `${fmt(monday, long)} ${de ? 'bis' : '–'} ${fmt(sunday, long)}`;
}
