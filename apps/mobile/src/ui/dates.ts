/** Datumsteile für Kalender und Wochenleiste (Europe/Berlin, wie die Formate im Core). */
import { localDate } from '@clubforge/core';

const TZ = 'Europe/Berlin';
const DAY = 86_400_000;

export function dayParts(iso: string, locale = 'de-DE') {
  const part = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...opts, timeZone: TZ }).format(new Date(iso));
  const key = localDate(iso);
  return {
    key,
    day: part({ day: 'numeric' }),
    weekday: part({ weekday: 'long' }),
    /** „Mo“, „Di“ (de) bzw. „Mon“ (en); ohne Punkt, wie in der Wochenleiste des Entwurfs. */
    weekdayShort: part({ weekday: 'short' }).replace(/\.$/, ''),
    month: part({ month: 'long' }),
    today: key === localDate(new Date().toISOString()),
  };
}

/** Abstand zweier Kalendertage (YYYY-MM-DD) in Tagen; die Sommerzeit spielt bei UTC-Mitternacht keine Rolle. */
export function daysBetween(fromKey: string, toKey: string): number {
  const utc = (k: string) => Date.UTC(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, Number(k.slice(8, 10)));
  return Math.round((utc(toKey) - utc(fromKey)) / DAY);
}

/**
 * „in 8 Std.“ für die Karte des nächsten Starts. Liefert nur die Art und die Zahl; den Text holt der Bildschirm aus dem
 * Katalog (die Schlüssel sollen dort wörtlich stehen, damit der Abdeckungstest sie findet).
 */
export function untilStart(startIso: string, endIso: string, nowMs = Date.now()): { kind: 'running' | 'minutes' | 'hours' | 'days'; count: number } {
  const start = new Date(startIso).getTime();
  if (start <= nowMs && nowMs < new Date(endIso).getTime()) return { kind: 'running', count: 0 };
  const diff = Math.max(0, start - nowMs);
  if (diff < 3_600_000) return { kind: 'minutes', count: Math.max(1, Math.ceil(diff / 60_000)) };
  if (diff < DAY) return { kind: 'hours', count: Math.floor(diff / 3_600_000) };
  return { kind: 'days', count: Math.max(1, daysBetween(localDate(new Date(nowMs).toISOString()), localDate(startIso))) };
}

/** Montag 00:00 (Gerätezeit) der Woche von `d`, `weeks` Wochen weiter. */
export function startOfWeek(d: Date, weeks = 0) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7) + weeks * 7);
  return x;
}

/**
 * Die sieben Tage ab `monday`, je 12:00: über das Datum gezählt statt mit 24-Stunden-Schritten, sonst rutscht ein Tag
 * nach der Zeitumstellung Ende Oktober auf den Vortag.
 */
export function weekDays(monday: Date): Date[] {
  return Array.from({ length: 7 }, (_, i) => {
    const x = new Date(monday);
    x.setDate(monday.getDate() + i);
    x.setHours(12, 0, 0, 0);
    return x;
  });
}
