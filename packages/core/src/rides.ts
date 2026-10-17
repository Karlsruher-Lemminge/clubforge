/** Mitfahrten (F-RIDE): Texte und Zeiten für Termin-Detail, Kalenderliste und Formular. */
import { dateLocale, fmtTime, localDate } from './format';
import { type Locale, translate } from './i18n';
import { stableId } from './ids';

const TZ = 'Europe/Berlin';
const HOUR = 3_600_000;

/** Fahrt-Chat einer Fahrt: deterministische ID, Gerät und Server erzeugen dieselbe (server/clubforge/chats.py). */
export const rideChatId = (rideId: string): string => stableId('ride_chat', rideId);

/** „1 Platz frei“, „3 Plätze frei“ */

/** Belegung einer Fahrt (F-RIDE-02 AK1): „2 von 3 frei“ bzw. „voll“. */
export const occupancyLabel = (seats: number, taken: number, locale: Locale = 'de'): string =>
  taken >= seats ? translate(locale, 'rides.occupancy.full') : translate(locale, 'rides.occupancy.free', { free: seats - taken, seats });

/** Eigene Mitfahrt aus der Abfragespalte `my_ride` (JSON: driver, depart_at, point). */
export interface MyRide {
  driver: string | null;
  depart_at: string;
  point: string;
}

export interface RideSummary {
  /** Zahl der aktiven Fahrten zum Termin */
  rides: number;
  /** Freie Plätze über alle aktiven Fahrten */
  ride_free: number | null;
  /** Mitfahrende der eigenen aktiven Fahrt; null = ich fahre nicht */
  my_ride_passengers: number | null;
  my_ride: string | null;
}

/**
 * Hinweis in Kalenderliste und Termin (F-RIDE-02 AK5/AK6, F-HOME AK2): eigene Mitfahrt zuerst, dann die eigene Fahrt,
 * sonst freie Plätze. Ohne Fahrten null.
 */
export function rideHint(r: RideSummary, locale: Locale = 'de'): { text: string; mine: boolean } | null {
  const mine = parseMyRide(r.my_ride);
  if (mine) {
    const driver = mine.driver ?? translate(locale, 'rides.hint.someone');
    return { text: translate(locale, 'rides.hint.with', { driver, time: fmtTime(mine.depart_at, dateLocale(locale)), point: mine.point }), mine: true };
  }
  if (r.my_ride_passengers !== null && r.my_ride_passengers !== undefined) {
    const n = r.my_ride_passengers;
    return { text: n === 0 ? translate(locale, 'rides.hint.noneYet') : translate(locale, 'rides.hint.passengers', { count: n }), mine: true };
  }
  if (!r.rides) return null;
  return { text: r.ride_free ? translate(locale, 'rides.hint.free', { count: r.ride_free }) : translate(locale, 'rides.hint.full'), mine: false };
}

export function parseMyRide(raw: string | null | undefined): MyRide | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as MyRide;
    return v && typeof v.depart_at === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** Kalendertag (YYYY-MM-DD) und Uhrzeit (HH:MM) in Europe/Berlin als ISO-Zeitpunkt mit Millisekunden und Z. */
export function berlinToIso(date: string, time: string): string {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Abstand der Vereinszeit zu UTC an diesem Zeitpunkt; zweimal, damit auch Zeiten nahe der Umstellung stimmen
  const offset = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - t;
  };
  const first = guess - offset(guess);
  return new Date(guess - offset(first)).toISOString();
}

export interface RideFormTimes {
  departDay: string;
  departTime: string;
  returnDay: string;
  returnTime: string;
}

/**
 * Tag (YYYY-MM-DD) und Uhrzeit (HH:MM) in Europe/Berlin für das Fahrt-Formular. Eingegeben wird nur die Uhrzeit, der
 * Tag steht fest: beim Anbieten der von „Beginn − 1 h“ (Termin um 00:30 → Vortag 23:30) bzw. für die Rückfahrt der
 * von „Ende + 1 h“, beim Bearbeiten der gespeicherte.
 */
export function rideFormTimes(o: { start_at: string; end_at: string }, ride?: { depart_at: string; return_at: string | null } | null): RideFormTimes {
  const depart = ride?.depart_at ?? new Date(new Date(o.start_at).getTime() - HOUR).toISOString();
  const back = ride?.return_at ?? new Date(new Date(o.end_at).getTime() + HOUR).toISOString();
  return { departDay: localDate(depart), departTime: fmtTime(depart), returnDay: localDate(back), returnTime: fmtTime(back) };
}

/** HH:MM als gültige Uhrzeit? */
export const isTime = (v: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
