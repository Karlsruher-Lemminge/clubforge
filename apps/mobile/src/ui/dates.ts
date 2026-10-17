/** Datumsteile für die „Startnummer“ im Kalender (Europe/Berlin, wie die Formate im Core). */
import { localDate } from '@clubforge/core';

const TZ = 'Europe/Berlin';

export function dayParts(iso: string, locale = 'de-DE') {
  const part = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...opts, timeZone: TZ }).format(new Date(iso));
  return {
    day: part({ day: 'numeric' }),
    weekday: part({ weekday: 'long' }),
    month: part({ month: 'long' }),
    today: localDate(iso) === localDate(new Date().toISOString()),
  };
}
