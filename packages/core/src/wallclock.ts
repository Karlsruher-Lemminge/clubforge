/**
 * Wandzeit-Werte der Formulare (Europe/Berlin): Tag `YYYY-MM-DD`, Uhrzeit `HH:MM`. Formulare, Commands und Prüfung
 * arbeiten mit diesen Werten; angezeigt werden sie mit Wochentag („Sa., 17. Okt. 2026“) und „Uhr“.
 */
import { fmtTime, localDate } from './format';
import { type Locale, translate } from './i18n';
import { berlinToIso, isTime } from './rides';

const HOUR = 3_600_000;

export interface WallTime {
  date: string;
  time: string;
}

/** Gültiger Kalendertag als `YYYY-MM-DD` (kein 30. Februar). */
export function isDateValue(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Tag mit Wochentag, z. B. „Sa., 17. Okt. 2026“; Mittag in UTC, damit weder Zeitzone noch Umstellung den Tag verschieben. */
export const fmtDateValue = (ymd: string, locale = 'de-DE'): string =>
  isDateValue(ymd)
    ? new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`))
    : '';

/** Wandzeit `HH:MM` wie `fmtTime`: „19:30“, auf Englisch „07:30 PM“. */
export const fmtWall = (hhmm: string, locale = 'de-DE'): string =>
  isTime(hhmm) ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`2026-01-01T${hhmm}:00Z`)) : '';

/** Zeitspanne ab `hhmm`: „19:30–20:30“; über Mitternacht steht nur die Uhrzeit des Endes da. */
export function fmtWallSpan(hhmm: string, minutes: number, locale = 'de-DE'): string {
  if (!isTime(hhmm)) return '';
  const end = (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + minutes) % 1440;
  return `${fmtWall(hhmm, locale)}–${fmtWall(`${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`, locale)}`;
}

/** Uhrzeit allein stehend wie „19:30 Uhr“, auf Englisch „07:30 PM“. */
export const fmtTimeValue = (hhmm: string, locale = 'de-DE'): string => (isTime(hhmm) ? `${fmtWall(hhmm, locale)}${locale.startsWith('de') ? ' Uhr' : ''}` : '');

/** Heute in der Vereinszeit. */
export const todayValue = (now: Date = new Date()): string => localDate(now.toISOString());

/** Nächste volle Stunde in der Vereinszeit (Vorgabe für neue Termine); 23:30 → nächster Tag 00:00. */
export function nextFullHour(now: Date = new Date()): WallTime {
  const iso = new Date(Math.floor(now.getTime() / HOUR) * HOUR + HOUR).toISOString();
  return { date: localDate(iso), time: fmtTime(iso) };
}

/** Vorschlag für einen neuen Termin: die nächste volle Stunde, spätabends und nachts der nächste Abend um 18 Uhr. */
export function suggestedStart(now: Date = new Date()): WallTime {
  const soon = nextFullHour(now);
  if (soon.time >= '06:00' && soon.time < '22:00') return soon;
  return { date: soon.time < '06:00' ? soon.date : shiftWall(soon.date, '12:00', 24 * 60).date, time: '18:00' };
}

/** Wandzeit um `minutes` verschieben (als echte Zeitspanne, also auch über die Zeitumstellung). */
export function shiftWall(date: string, time: string, minutes: number): WallTime {
  const iso = new Date(Date.parse(berlinToIso(date, time)) + minutes * 60_000).toISOString();
  return { date: localDate(iso), time: fmtTime(iso) };
}

/** Minuten von `a` bis `b` (negativ, wenn `b` davor liegt). */
export const minutesBetween = (a: WallTime, b: WallTime): number =>
  Math.round((Date.parse(berlinToIso(b.date, b.time)) - Date.parse(berlinToIso(a.date, a.time))) / 60_000);

/** Dauer lesbar: „1 Std. 30 Min.“, „2 Tage“ (englisch „1 h 30 min“); leer bei 0 oder weniger. */
export function fmtDuration(min: number, locale: Locale = 'de'): string {
  if (!(min > 0)) return '';
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  return [
    d ? translate(locale, 'common.duration.days', { count: d }) : '',
    h ? translate(locale, 'common.duration.hours', { count: h }) : '',
    m ? translate(locale, 'common.duration.minutes', { count: m }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Übliche Zeit eines Vereins: so oft (`n`) beginnt dort ein Termin um `time` und dauert `duration_min`. */
export interface UsualTime {
  time: string;
  duration_min: number;
  n?: number;
}

/** Vorschläge, solange der Verein zu wenige eigene Termine hat. */
const COMMON_TIMES: readonly UsualTime[] = [
  { time: '18:00', duration_min: 90 },
  { time: '07:00', duration_min: 60 },
  { time: '10:00', duration_min: 120 },
];

/** Bis zu drei Vorschläge für „Neuer Termin“: die häufigsten Zeiten des Vereins, jede Uhrzeit nur einmal, sonst gängige; nach der Uhrzeit. */
export function usualTimes(rows: readonly UsualTime[], max = 3): UsualTime[] {
  const own = rows.filter((r) => isTime(r.time) && r.duration_min > 0 && r.duration_min < 24 * 60).sort((a, b) => (b.n ?? 0) - (a.n ?? 0) || (a.time < b.time ? -1 : 1));
  const picked = new Map<string, UsualTime>();
  for (const r of [...own, ...COMMON_TIMES]) if (picked.size < max && !picked.has(r.time)) picked.set(r.time, { time: r.time, duration_min: r.duration_min });
  return [...picked.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}
