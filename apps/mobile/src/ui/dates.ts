/** Datumsteile für die „Startnummer“ im Kalender (Europe/Berlin, wie die Formate im Core). */
import { localDate } from '@clubforge/core';

const TZ = 'Europe/Berlin';
const part = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('de-DE', { ...opts, timeZone: TZ }).format(new Date(iso));

export function dayParts(iso: string) {
  return {
    day: part(iso, { day: 'numeric' }),
    weekday: part(iso, { weekday: 'long' }),
    month: part(iso, { month: 'long' }),
    today: localDate(iso) === localDate(new Date().toISOString()),
  };
}
