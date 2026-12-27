/** Formatierung in Europe/Berlin (F-EVT-06) mit Intl; Sprache de bzw. en (NF-I18N-01). */
import { type Locale, translate } from './i18n';

export const TZ = 'Europe/Berlin';

const part = (iso: string, locale: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: TZ }).format(new Date(iso));

/** Kalendertage von `now` bis `iso`, negativ für Vergangenes. */
const daysAway = (iso: string, now: Date) => Math.round((Date.parse(localDate(iso)) - Date.parse(localDate(now.toISOString()))) / 86_400_000);

/** Ab hier steht das Jahr statt des Wochentags: Vorher ist auch über den Jahreswechsel klar, welcher Januar gemeint ist. */
const FAR_DAYS = 300;

/** Tag im Satz („am So., 17. Januar“), weiter weg „17. Januar 2028“. Allein stehend: `fmtNear` und `fmtWhen`. */
export const fmtDay = (iso: string, locale = 'de-DE', now: Date = new Date()) =>
  part(iso, locale, Math.abs(daysAway(iso, now)) > FAR_DAYS ? { day: 'numeric', month: 'long', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'long' });

/** Tag für sich allein: „Heute“, „Gestern“, „Morgen“, in dieser Woche „Di.“, sonst wie `fmtDay`. */
export function fmtNear(iso: string, locale = 'de-DE', now: Date = new Date()): string {
  const days = daysAway(iso, now);
  if (Math.abs(days) <= 1) return translate(locale.startsWith('de') ? 'de' : 'en', days < 0 ? 'calendar.day.yesterday' : days > 0 ? 'calendar.day.tomorrow' : 'calendar.day.today');
  if (Math.abs(days) > 6) return fmtDay(iso, locale, now);
  const weekday = part(iso, locale, { weekday: 'short' });
  return locale.startsWith('de') && !weekday.endsWith('.') ? `${weekday}.` : weekday;
}

/** „Heute, 18:00“, „Di., 18:00“, „So., 17. Januar, 18:00“ */
export const fmtWhen = (iso: string, locale = 'de-DE', now: Date = new Date()) => `${fmtNear(iso, locale, now)}, ${fmtTime(iso, locale)}`;

/** Beginn eines Termins wie `fmtWhen`, ganztägig nur der Tag */
export const fmtStart = (o: { start_at: string; all_day?: number | null }, locale = 'de-DE', now: Date = new Date()) => (o.all_day ? fmtNear : fmtWhen)(o.start_at, locale, now);

/** Schmale Spalte am Ende einer Zeile (Chats, Gruppen, Glocke): heute die Uhrzeit, sonst der Tag, älter „18. Dez.“ */
export function fmtStamp(iso: string, locale = 'de-DE', now: Date = new Date()): string {
  const days = daysAway(iso, now);
  if (days === 0) return fmtTime(iso, locale);
  if (Math.abs(days) <= 6) return fmtNear(iso, locale, now);
  return part(iso, locale, { day: 'numeric', month: 'short', ...(Math.abs(days) > FAR_DAYS ? { year: 'numeric' } : {}) });
}

/**
 * „Sonntag, 9. August“; `year`: `always` mit Jahr, `other` nur, wenn der Tag so weit weg ist, dass er ohne Jahr zu
 * verwechseln wäre (Listen, Suche).
 */
export const fmtDayLong = (iso: string, locale = 'de-DE', year: 'never' | 'other' | 'always' = 'never', now: Date = new Date()) => {
  const withYear = year === 'always' || (year === 'other' && Math.abs(daysAway(iso, now)) > FAR_DAYS);
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: TZ }).format(new Date(iso));
};

export const fmtTime = (iso: string, locale = 'de-DE') =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(iso));

/** Kalendertag in Europe/Berlin als YYYY-MM-DD (für Gruppierung und Wochenansicht). */
export const localDate = (iso: string) =>
  new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ }).format(new Date(iso));

/** `de-DE` bzw. `en` für `fmtDay` und Verwandte. Die Vereinszeit bleibt Europe/Berlin. */
export const dateLocale = (locale: Locale = 'de') => (locale === 'en' ? 'en' : 'de-DE');

/** Zusage-Status (`calendar.status.*`); unbekannte Werte bleiben stehen. */
export const statusLabel = (status: string, locale: Locale = 'de') => translate(locale, `calendar.status.${status}`, undefined, status);

/** Selbstlöschende Nachrichten (F-CHAT-09): erlaubte Fristen in Tagen */
export const TTL_DAYS = [1, 7, 30, 90, 365] as const;

export const ttlLabel = (days: number, locale: Locale = 'de') =>
  days === 365 ? translate(locale, 'chat.ttl.year') : translate(locale, 'chat.ttl.days', { count: days });

/** Tage aus dem Postgres-Interval, das der Sync als Text liefert (`7 days`); null = aus. */
export function ttlDays(interval: string | null | undefined): number | null {
  const m = /^(\d+) days?$/.exec(interval ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * Text einer Systemnachricht; `body` trägt die Tage (`0` = aus), `author` ist, wer sie ausgelöst hat.
 * „Du“ ist der Merker für die eigene Person (die Aufrufer setzen ihn, nicht den Anzeigenamen).
 */
export function systemMessageText(type: string | null, body: string, author: string | null, locale: Locale = 'de'): string {
  if (type !== 'ttl_changed') return body;
  const you = author === 'Du';
  const who = author ?? translate(locale, 'chat.system.someone');
  const days = Number(body);
  const key = `chat.system.${days > 0 ? 'ttlSet' : 'ttlOff'}${you ? 'You' : ''}`;
  return translate(locale, key, { who, label: days > 0 ? ttlLabel(days, locale) : '' });
}

/** Längste Nachricht (F-CHAT-03 AK1), wie `max_length` von `body` in server/clubforge/chats.py. */
export const MESSAGE_MAX = 4000;
/** Ab hier zeigt das Eingabefeld, wie viel noch passt. */
export const MESSAGE_WARN = 3600;
/** Mehr nimmt das Eingabefeld nicht an (in JS-Einheiten): bis hier lässt sich kürzen, Megabytes legen den Chat lahm. */
export const MESSAGE_INPUT_MAX = 20_000;

/** Zeichen, die von der Nachricht zählen: wie Python nach Codepoints (ein Emoji ist in JS zwei Einheiten), ohne Rand. */
export function messageLength(text: string): number {
  return Array.from(text.trim()).length;
}
