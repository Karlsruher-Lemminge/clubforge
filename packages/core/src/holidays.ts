/**
 * Gesetzliche Feiertage der 16 Bundesländer, auf dem Gerät gerechnet: ohne Internet, ohne Datenbank, als reine Funktion.
 * Das Land wählt der Verein (`calendar.holidays`, Standard: keins). Gerechnet wird mit Kalendertagen (`YYYY-MM-DD`).
 *
 * Sonderfälle (docs/betrieb/feiertage.md):
 * - Buß- und Bettag nur in Sachsen: Mittwoch vor dem 23. November.
 * - Drei Feiertage gelten nur in einem Teil des Landes und kommen erst dazu, wenn der Verein sie wählt (`LOCAL_HOLIDAYS`):
 *   Mariä Himmelfahrt in Bayern (Gemeinden mit überwiegend katholischer Bevölkerung), das Friedensfest in der Stadt
 *   Augsburg und Fronleichnam in einzelnen Gemeinden in Sachsen und Thüringen.
 * - Oster- und Pfingstsonntag sind nur in Brandenburg ausdrücklich gesetzliche Feiertage.
 * - Ab wann ein Land einen Tag eingeführt hat, steht als Jahr in den Regeln (`from`); einmalige Tage in `ONCE`.
 *   Vor 1995 stimmt der Buß- und Bettag nicht (damals bundesweit); so weit zurück reicht kein Kalender.
 */
import { addDays } from './month';

export const HOLIDAY_REGIONS = ['DE-BW', 'DE-BY', 'DE-BE', 'DE-BB', 'DE-HB', 'DE-HH', 'DE-HE', 'DE-MV', 'DE-NI', 'DE-NW', 'DE-RP', 'DE-SL', 'DE-SN', 'DE-ST', 'DE-SH', 'DE-TH'] as const;
export type HolidayRegion = (typeof HOLIDAY_REGIONS)[number];

export const HOLIDAYS = [
  'new_year', 'epiphany', 'womens_day', 'good_friday', 'easter_sunday', 'easter_monday', 'labour_day', 'liberation_day', 'ascension', 'whit_sunday', 'whit_monday',
  'corpus_christi', 'uprising_1953', 'peace_festival', 'assumption', 'childrens_day', 'german_unity', 'reformation', 'all_saints', 'repentance', 'christmas', 'boxing_day',
] as const;
export type Holiday = (typeof HOLIDAYS)[number];

/** Was nur in einem Teil des Landes gilt; der Verein wählt es dazu. */
export const LOCAL_HOLIDAYS: Partial<Record<HolidayRegion, Holiday[]>> = {
  'DE-BY': ['assumption', 'peace_festival'],
  'DE-SN': ['corpus_christi'],
  'DE-TH': ['corpus_christi'],
};

/** Festes Datum (`MM-DD`), Abstand zum Ostersonntag in Tagen oder Mittwoch vor dem 23. November. */
type When = string | number | 'repentance';

interface Rule {
  key: Holiday;
  when: When;
  /** Länder mit dem Jahr der Einführung (0: schon immer); ohne Angabe bundesweit */
  in?: Partial<Record<HolidayRegion, number>>;
}

const always = (...codes: string[]) => Object.fromEntries(codes.map((c) => [`DE-${c}`, 0])) as Partial<Record<HolidayRegion, number>>;

const RULES: Rule[] = [
  { key: 'new_year', when: '01-01' },
  { key: 'epiphany', when: '01-06', in: always('BW', 'BY', 'ST') },
  { key: 'womens_day', when: '03-08', in: { 'DE-BE': 2019, 'DE-MV': 2023 } },
  { key: 'good_friday', when: -2 },
  { key: 'easter_sunday', when: 0, in: always('BB') },
  { key: 'easter_monday', when: 1 },
  { key: 'labour_day', when: '05-01' },
  { key: 'ascension', when: 39 },
  { key: 'whit_sunday', when: 49, in: always('BB') },
  { key: 'whit_monday', when: 50 },
  { key: 'corpus_christi', when: 60, in: always('BW', 'BY', 'HE', 'NW', 'RP', 'SL') },
  { key: 'peace_festival', when: '08-08', in: {} },
  { key: 'assumption', when: '08-15', in: always('SL') },
  { key: 'childrens_day', when: '09-20', in: { 'DE-TH': 2019 } },
  { key: 'german_unity', when: '10-03' },
  { key: 'reformation', when: '10-31', in: { ...always('BB', 'MV', 'SN', 'ST', 'TH'), 'DE-HB': 2018, 'DE-HH': 2018, 'DE-NI': 2018, 'DE-SH': 2018 } },
  { key: 'all_saints', when: '11-01', in: always('BW', 'BY', 'NW', 'RP', 'SL') },
  { key: 'repentance', when: 'repentance', in: always('SN') },
  { key: 'christmas', when: '12-25' },
  { key: 'boxing_day', when: '12-26' },
];

/** Einmalige Feiertage; ohne Land bundesweit. */
const ONCE: { day: string; key: Holiday; in?: HolidayRegion }[] = [
  { day: '2017-10-31', key: 'reformation' }, // 500 Jahre Reformation
  { day: '2020-05-08', key: 'liberation_day', in: 'DE-BE' },
  { day: '2025-05-08', key: 'liberation_day', in: 'DE-BE' },
  { day: '2028-06-17', key: 'uprising_1953', in: 'DE-BE' },
];

/** Ostersonntag im gregorianischen Kalender (Verfahren von Meeus, Jones und Butcher). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
}

/** Mittwoch vor dem 23. November: der letzte vor dem Ewigkeitssonntag, immer der 16. bis 22. */
function repentanceDay(year: number): string {
  const weekday = new Date(Date.UTC(year, 10, 23)).getUTCDay();
  return addDays(`${year}-11-23`, -((weekday + 4) % 7 || 7));
}

export const isHolidayRegion = (v: unknown): v is HolidayRegion => (HOLIDAY_REGIONS as readonly unknown[]).includes(v);

/** Feiertage eines Jahres, aufsteigend: Tag → Feiertage (selten zwei, etwa Himmelfahrt am 1. Mai 2008). */
export function publicHolidays(year: number, region: HolidayRegion, local: readonly string[] = []): Map<string, Holiday[]> {
  const extra = (LOCAL_HOLIDAYS[region] ?? []).filter((k) => local.includes(k));
  const easter = easterSunday(year);
  const days: [string, Holiday][] = [];
  for (const r of RULES) {
    const from = r.in ? r.in[region] : 0;
    if (!extra.includes(r.key) && (from === undefined || year < from)) continue;
    days.push([typeof r.when === 'number' ? addDays(easter, r.when) : r.when === 'repentance' ? repentanceDay(year) : `${year}-${r.when}`, r.key]);
  }
  for (const o of ONCE)
    if (o.day.startsWith(`${year}-`) && (!o.in || o.in === region) && !days.some(([d, k]) => d === o.day && k === o.key)) days.push([o.day, o.key]);
  const out = new Map<string, Holiday[]>();
  for (const [day, key] of days.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) out.set(day, [...(out.get(day) ?? []), key]);
  return out;
}

export type HolidaysOn = (day: string) => Holiday[];
const NONE: Holiday[] = [];

/** Nachschlagen je Tag, jedes Jahr nur einmal gerechnet; ohne Land nie etwas. */
export function holidayLookup(region: HolidayRegion | null, local: readonly string[] = []): HolidaysOn {
  if (!region) return () => NONE;
  const years = new Map<number, Map<string, Holiday[]>>();
  return (day) => {
    const year = Number(day.slice(0, 4));
    let known = years.get(year);
    if (!known) years.set(year, (known = publicHolidays(year, region, local)));
    return known.get(day) ?? NONE;
  };
}
