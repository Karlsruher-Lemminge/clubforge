/**
 * „Heute“ als Liste nach Tagen: eigene Termine und solche, bei denen die Antwort fehlt, in einer Reihenfolge nach Beginn.
 * Was die Person angeht, entscheidet `openAnswers`; hier geht es um Auswahl, Umfang und Abschnitte. Reine Funktionen mit
 * der Uhr als Parameter, Kalendertage immer in Europe/Berlin (`localDate`), nie in 24-Stunden-Schritten.
 */
import { localDate } from './format';
import { addDays } from './month';
import { ANSWER_DAYS, type AnswerContext, answerDeadline, type AnswerRow, isFull, openAnswers } from './open-answers';
import { notYetOpen } from './rsvp-opens';

/** So viele Termine stehen auf „Heute“; eigene von heute und morgen immer, auch wenn es mehr sind. */
export const DAY_LIST_MAX = 8;
/** So viele davon je Tag; die übrigen klappt der Tag selbst auf, damit ein voller Tag den nächsten nicht verdrängt. */
export const DAY_ROWS = 5;
/** Endet die Anmeldung so bald, geht der offene Termin beim Kürzen vor. */
const URGENT_MS = 3 * 86_400_000;

export interface DayRow extends AnswerRow {
  end_at: string;
}

export interface DayListContext extends AnswerContext {
  /** Gehaltene Antworten („Rückgängig“ noch möglich): Die Zeile bleibt stehen. */
  held?: ReadonlyMap<string, string>;
}

/** `open`: Antwort fehlt; `held`: gerade beantwortet, „Rückgängig“ möglich; sonst die eigene Antwort. */
export type DayMark = 'open' | 'held' | 'going' | 'maybe' | 'waitlist' | 'cancelled';

export interface DayItem<T> {
  row: T;
  mark: DayMark;
  /** Der nächste Beginn (höchstens einer) */
  next: boolean;
  running: boolean;
  /** Erst nach dem Aufklappen des Tags zu sehen */
  folded: boolean;
  /** Letzter Kalendertag, wenn der Termin über Mitternacht hinausgeht */
  lastDay: string | null;
}

/** Überschrift eines Tags: „Heute“, „Morgen, Samstag“, sonst Wochentag und Datum. */
export type DaySectionKind = 'today' | 'tomorrow' | 'date';

export interface DaySection<T> {
  kind: DaySectionKind;
  /** Kalendertag (YYYY-MM-DD); ein laufender Termin von gestern steht unter heute */
  day: string;
  items: DayItem<T>[];
}

export interface DayList<T> {
  sections: DaySection<T>[];
  /** Offene Antworten insgesamt, auch die nicht gezeigten */
  open: number;
  /** Termine an Tagen, die ganz fehlen; was an einem gezeigten Tag fehlt, steht dort eingeklappt */
  more: number;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const MINE = new Set(['going', 'maybe', 'waitlist']);

/** Art der Überschrift eines Kalendertags; ein laufender Termin von gestern gehört zu heute. */
export function daySection(day: string, today: string): DaySectionKind {
  if (day <= today) return 'today';
  return day === addDays(today, 1) ? 'tomorrow' : 'date';
}

/** Letzter Kalendertag, sonst null. Ein Ende genau um Mitternacht zählt zum Tag davor. */
export function lastDayOf(o: Pick<DayRow, 'start_at' | 'end_at'>): string | null {
  const start = localDate(o.start_at);
  const end = localDate(new Date(Math.max(Date.parse(o.start_at), Date.parse(o.end_at) - 1)).toISOString());
  return end > start ? end : null;
}

export function dayList<T extends DayRow>(rows: readonly T[], c: DayListContext, max = DAY_LIST_MAX): DayList<T> {
  const now = new Date(c.now).toISOString();
  const today = localDate(now);
  const last = addDays(today, ANSWER_DAYS);
  const live = rows.filter((o) => o.end_at > now);
  const mine = live.filter((o) => MINE.has(o.my_status ?? '')).sort((a, b) => cmp(a.start_at, b.start_at) || cmp(a.id, b.id));
  // Eine gehaltene Antwort zählt weiter, auch wenn inzwischen die Anmeldung endet
  const asked = new Set(openAnswers(live, c).map((o) => o.id));
  for (const o of live) if (!o.my_status && !o.cancelled_at && c.held?.has(o.id)) asked.add(o.id);
  const near = mine.filter((o) => localDate(o.start_at) <= last);
  // Liegt die nächste Zusage weiter weg, steht wenigstens sie da
  const nextMine = near.some((o) => !o.cancelled_at) ? undefined : mine.find((o) => !o.cancelled_at);
  const own = nextMine && !near.includes(nextMine) ? [...near, nextMine] : near;
  const open = live.filter((o) => asked.has(o.id));

  const all = [...own, ...open].sort((a, b) => cmp(a.start_at, b.start_at) || cmp(a.id, b.id));
  // Ein Lager über mehrere Tage nimmt dem nächsten Beginn nicht den Platz
  const upcoming = all.filter((o) => !o.cancelled_at);
  const next = upcoming.find((o) => o.start_at > now) ?? upcoming[0];

  const tomorrow = addDays(today, 1);
  const must = [...(next ? [next] : []), ...own.filter((o) => localDate(o.start_at) <= tomorrow || o === nextMine), ...open.filter((o) => c.held?.has(o.id))];
  const urgent = open
    .filter((o) => Date.parse(answerDeadline(o)) - Date.parse(now) < URGENT_MS)
    .sort((a, b) => cmp(answerDeadline(a), answerDeadline(b)) || cmp(a.start_at, b.start_at));
  const dayOf = (o: T) => {
    const start = localDate(o.start_at);
    return start < today ? today : start;
  };
  const picked = new Set<T>(must);
  const count = (day: string) => [...picked].filter((o) => dayOf(o) === day).length;
  for (const o of [...urgent, ...all]) {
    if (picked.size >= max) break;
    if (count(dayOf(o)) < DAY_ROWS) picked.add(o);
  }
  const days = new Set([...picked].map(dayOf));
  const shown = all.filter((o) => days.has(dayOf(o)));
  // Statt „1 weiterer“ gleich den Termin
  for (const day of days) {
    const rest = shown.filter((o) => dayOf(o) === day && !picked.has(o));
    if (rest.length === 1) picked.add(rest[0]);
  }
  const sections: DaySection<T>[] = [];
  for (const o of shown) {
    const day = dayOf(o);
    if (sections[sections.length - 1]?.day !== day) sections.push({ kind: daySection(day, today), day, items: [] });
    const mark: DayMark = o.cancelled_at ? 'cancelled' : asked.has(o.id) ? (c.held?.has(o.id) ? 'held' : 'open') : (o.my_status as DayMark);
    sections[sections.length - 1].items.push({ row: o, mark, next: o === next, running: o.start_at <= now, folded: !picked.has(o), lastDay: lastDayOf(o) });
  }
  return { sections, open: open.length, more: all.length - shown.length };
}

export type AnswerStatus = 'going' | 'maybe' | 'declined';

export interface AnswerState {
  options: AnswerStatus[];
  /** Was sich noch wählen lässt; der Server prüft selbst */
  enabled: ReadonlySet<AnswerStatus>;
  /** „Dabei“ heißt hier Warteliste */
  waitlist: boolean;
  /** Warum etwas gesperrt ist */
  reason: 'cancelled' | 'closed' | 'early' | 'full' | null;
}

/**
 * Antwortfeld am Termin: Vor dem Zusagebeginn und nach Anmeldeschluss geht nur die Absage, voll ohne Warteliste kein „Dabei“. Wer schon einen
 * Platz hat, behält ihn. `waitlist_on` fehlt bei online nachgeladenen Terminen, dann entscheidet allein der Server.
 */
export function answerState(
  o: Pick<AnswerRow, 'start_at' | 'cancelled_at' | 'my_status' | 'capacity' | 'going' | 'guests' | 'waitlist_on' | 'rsvp_deadline_min' | 'rsvp_opens_at'> & { allow_maybe?: number | boolean | null },
  now: string,
): AnswerState {
  const options: AnswerStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  const placed = o.my_status === 'going' || o.my_status === 'waitlist';
  const full = !placed && isFull(o);
  const noPlace = full && o.waitlist_on != null && !o.waitlist_on;
  const waitlist = o.my_status === 'waitlist' || (full && !noPlace);
  if (o.cancelled_at) return { options, enabled: new Set(), waitlist, reason: 'cancelled' };
  if (Date.parse(answerDeadline(o)) <= Date.parse(now)) return { options, enabled: new Set(['declined']), waitlist, reason: 'closed' };
  if (notYetOpen(o, now)) return { options, enabled: new Set(['declined']), waitlist, reason: 'early' };
  if (noPlace) return { options, enabled: new Set(options.filter((s) => s !== 'going')), waitlist, reason: 'full' };
  return { options, enabled: new Set(options), waitlist, reason: null };
}
