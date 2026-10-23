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
