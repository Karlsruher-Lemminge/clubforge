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

const STATUS_LABEL_EN: Record<string, string> = {
  going: 'Going',
  maybe: 'Maybe',
  declined: 'Not going',
  waitlist: 'Waitlist',
};

/** `de-DE` bzw. `en` für `fmtDay` und Verwandte. Die Vereinszeit bleibt Europe/Berlin. */
export const dateLocale = (locale: 'de' | 'en' = 'de') => (locale === 'en' ? 'en' : 'de-DE');

/** Zusage-Status. Ohne Sprache bleiben die deutschen Bezeichner (`STATUS_LABEL`). */
export const statusLabel = (status: string, locale: 'de' | 'en' = 'de') =>
  (locale === 'en' ? STATUS_LABEL_EN : STATUS_LABEL)[status] ?? status;

/** Selbstlöschende Nachrichten (F-CHAT-09): erlaubte Fristen in Tagen */
export const TTL_DAYS = [1, 7, 30, 90, 365] as const;

export const ttlLabel = (days: number, locale: 'de' | 'en' = 'de') =>
  locale === 'en' ? (days === 1 ? '1 day' : days === 365 ? '1 year' : `${days} days`) : days === 1 ? '1 Tag' : days === 365 ? '1 Jahr' : `${days} Tage`;

/** Tage aus dem Postgres-Interval, das der Sync als Text liefert (`7 days`); null = aus. */
export function ttlDays(interval: string | null | undefined): number | null {
  const m = /^(\d+) days?$/.exec(interval ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * Text einer Systemnachricht; `body` trägt die Tage (`0` = aus), `author` ist, wer sie ausgelöst hat.
 * „Du“ ist der Merker für die eigene Person (die Aufrufer setzen ihn, nicht den Anzeigenamen).
 */
export function systemMessageText(type: string | null, body: string, author: string | null, locale: 'de' | 'en' = 'de'): string {
  if (locale === 'en') {
    const you = author === 'Du';
    const who = you ? 'You' : (author ?? 'Someone');
    const has = you ? 'have' : 'has';
    if (type === 'ttl_changed') {
      const days = Number(body);
      return days > 0
        ? `${who} ${has} set disappearing messages to ${ttlLabel(days, 'en')}.`
        : `${who} ${has} turned off disappearing messages.`;
    }
    return body;
  }
  const who = author ?? 'Jemand';
  const has = who === 'Du' ? 'hast' : 'hat';
  if (type === 'ttl_changed') {
    const days = Number(body);
    return days > 0 ? `${who} ${has} selbstlöschende Nachrichten auf ${ttlLabel(days)} gestellt.` : `${who} ${has} selbstlöschende Nachrichten ausgeschaltet.`;
  }
  return body;
}
