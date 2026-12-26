/** Zusagen, Plätze und Mindestzahl eines Termins: was davon gerade zählt, als Balken und Text (Listen, „Heute“, Termin). */
import { type Locale, translate } from './i18n';

export interface SeatsRow {
  going?: number | null;
  guests?: number | null;
  waitlist?: number | null;
  capacity?: number | null;
  min_participants?: number | null;
}

export interface Seats {
  /** `short`: Mindestzahl fehlt noch, `full`: kein Platz frei */
  tone: 'plain' | 'short' | 'full';
  text: string;
  /** Balken nur mit Plätzen oder offener Mindestzahl; Anteile 0–1, `mark` = Mindestzahl innerhalb der Plätze */
  bar: { fill: number; mark: number | null } | null;
}

/** Ab so wenigen freien Plätzen nennt der Text sie. */
const FEW = 3;

/** Ohne Zusagen und ohne Grenzen null: „0 dabei“ sagt niemandem etwas. Die Mindestzahl zählt Mitglieder, nicht Gäste (wie `notify.py`). */
export function seats(o: SeatsRow, locale: Locale = 'de'): Seats | null {
  const going = o.going ?? 0;
  const count = going + (o.guests ?? 0);
  const capacity = o.capacity || null;
  const min = o.min_participants || 0;
  const missing = Math.max(0, min - going);
  const free = capacity === null ? null : Math.max(0, capacity - count);
  const say = (key: string, vars: Record<string, number | string>) => translate(locale, `calendar.seats.${key}`, vars);
  const waiting = o.waitlist ? say('waiting', { count: o.waitlist }) : '';
  const bar = capacity ? { fill: Math.min(1, count / capacity), mark: missing && min < capacity ? min / capacity : null } : missing ? { fill: going / min, mark: null } : null;
  if (free === 0) return { tone: 'full', text: say('full', {}) + waiting, bar };
  if (missing) return { tone: count ? 'short' : 'plain', text: (count ? say('short', { count, missing }) : say('from', { count: min })) + waiting, bar };
  if (capacity === null || free === null) return count ? { tone: 'plain', text: translate(locale, 'calendar.goingCount', { count }) + waiting, bar } : null;
  const text = !count ? say('free', { count: free }) : free <= FEW ? say('few', { count, capacity, free }) : say('of', { count, capacity });
  return { tone: 'plain', text: text + waiting, bar };
}
