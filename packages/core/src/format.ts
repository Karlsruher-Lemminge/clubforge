/** Formatierung in Europe/Berlin (F-EVT-06) mit Intl; Sprache de bzw. en (NF-I18N-01). */
import { type Locale, translate } from './i18n';

export const TZ = 'Europe/Berlin';

export const fmtDay = (iso: string, locale = 'de-DE') =>
  new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: TZ }).format(new Date(iso));

/**
 * „Sonntag, 9. August“; `year`: `always` mit Jahr (Termindetail), `other` nur außerhalb des laufenden Jahres (Listen,
 * Suche), damit ein Termin aus dem Vorjahr nicht wie einer von diesem aussieht.
 */
export const fmtDayLong = (iso: string, locale = 'de-DE', year: 'never' | 'other' | 'always' = 'never', now: Date = new Date()) => {
  const withYear = year === 'always' || (year === 'other' && localDate(iso).slice(0, 4) !== localDate(now.toISOString()).slice(0, 4));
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
