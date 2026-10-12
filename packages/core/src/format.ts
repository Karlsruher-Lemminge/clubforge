/** Formatierung in Europe/Berlin (F-EVT-06) mit Intl; Sprache de bzw. en (NF-I18N-01). */
const TZ = 'Europe/Berlin';

export const fmtDay = (iso: string, locale = 'de-DE') =>
  new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: TZ }).format(new Date(iso));

export const fmtDayLong = (iso: string, locale = 'de-DE') =>
  new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }).format(new Date(iso));

export const fmtTime = (iso: string, locale = 'de-DE') =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(iso));

/** Kalendertag in Europe/Berlin als YYYY-MM-DD (für Gruppierung und Wochenansicht). */
export const localDate = (iso: string) =>
  new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ }).format(new Date(iso));

export const STATUS_LABEL: Record<string, string> = {
  going: 'Dabei',
  maybe: 'Vielleicht',
  declined: 'Nicht dabei',
  waitlist: 'Warteliste',
};
