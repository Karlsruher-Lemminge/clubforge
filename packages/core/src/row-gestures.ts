/**
 * Entscheidungen der Gesten an Terminzeilen, im Monat und an der unteren Leiste, getrennt von `PanResponder`: Zeile
 * wischen (`ui/swipe-row.tsx`), Blatt einer Zeile (`ui/row-answers.tsx`), Monat blättern (`ui/calendar/month-swipe.tsx`).
 * Wege in pt, Tempo in pt/ms. Was sich antworten lässt, entscheidet weiter `answerState`.
 */
import type { CommitmentStatus } from './commands';
import { answerState } from './day-list';
import { type AnswerRow, isFull } from './open-answers';

/** Ab diesem Weg antwortet die Zeile beim Loslassen; vorher ist der Hintergrund blass. */
export const SWIPE_ARM = 88;
/** So lange steht der Hinweis mit „Rückgängig“ (kürzer als `ANSWER_UNDO_MS`, sonst verspräche er zu viel). */
export const SWIPE_UNDO_MS = 5000;
/** So lange liegt der Finger, bis das Blatt aufgeht. */
export const LONG_PRESS_MS = 500;

/** Wie die Zurück-Geste (`isEdgeSwipe`): vor den Scrollflächen von iOS, aber nur bei klar waagrechter Richtung. */
export const isRowSwipe = (dx: number, dy: number): boolean => Math.abs(dx) > 8 && Math.abs(dx) > 1.5 * Math.abs(dy);

/** Weg der Zeile unter dem Finger: gesperrt gibt sie nur leicht nach, hinter der Schwelle wird sie zäh. */
export function rowShift(dx: number, allowed: boolean): number {
  const way = Math.abs(dx);
  const shift = allowed ? Math.min(way, SWIPE_ARM) + Math.max(0, way - SWIPE_ARM) * 0.4 : Math.min(way * 0.12, 24);
  return dx < 0 ? -shift : shift;
}

/** Ohne Schwung: Es zählt nur, was der kräftige Hintergrund gerade zeigt. */
export const swipeArmed = (dx: number, allowed: boolean): boolean => allowed && Math.abs(dx) >= SWIPE_ARM;

type Row = Pick<AnswerRow, 'start_at' | 'cancelled_at' | 'my_status' | 'capacity' | 'going' | 'guests' | 'waitlist_on' | 'rsvp_deadline_min' | 'rsvp_opens_at'> & {
  end_at: string;
  archived?: boolean;
  allow_maybe?: number | boolean | null;
};

export interface RowAnswer {
  /** Was gesendet wird; aus „Dabei“ macht der Server bei vollem Termin die Warteliste */
  status: 'going' | 'maybe' | 'declined';
  /** Was dasteht (`calendar.status.*`) */
  word: 'going' | 'maybe' | 'declined' | 'waitlist';
}

/** Antworten, die an der Zeile gerade etwas ändern würden, in der Reihenfolge der Knöpfe. */
export function rowAnswers(o: Row, now: string): RowAnswer[] {
  if (o.archived || Date.parse(o.end_at) <= Date.parse(now)) return [];
  const s = answerState(o, now);
  const mine = o.my_status === 'waitlist' ? 'going' : o.my_status;
  return s.options.filter((x) => s.enabled.has(x) && x !== mine).map((status) => ({ status, word: status === 'going' && s.waitlist ? 'waitlist' : status }));
}

/** Rechts „Dabei“, links „Nicht dabei“. Nach Anmeldeschluss gar nicht: Die Absage geht dann nur noch bewusst über den Termin. */
export function swipeAnswer(o: Row, now: string, dir: -1 | 1): RowAnswer | null {
  if (answerState(o, now).reason === 'closed') return null;
  return rowAnswers(o, now).find((a) => a.status === (dir > 0 ? 'going' : 'declined')) ?? null;
}

/** Zeile mit einer gehaltenen Antwort (`pending_answer`), die noch nicht als Zusage in den Daten steht. */
export function withHeld<T extends Pick<AnswerRow, 'my_status' | 'capacity' | 'going' | 'guests'> & { my_waitlist_pos?: number | null; pending?: number }>(o: T, held: CommitmentStatus | undefined): T {
  if (!held || held === o.my_status || (held === 'going' && o.my_status === 'waitlist')) return o;
  const said = { ...o, my_waitlist_pos: null, pending: 0 };
  if (held !== 'going') return { ...said, my_status: held, going: o.my_status === 'going' && o.going !== null ? Math.max(0, o.going - 1) : o.going };
  return isFull(o) ? { ...said, my_status: 'waitlist' } : { ...said, my_status: 'going', going: (o.going ?? 0) + 1 };
}

/** Monat blättern: nach links der nächste (1), nach rechts der vorige (−1); 0, wenn es nicht reicht oder zurückgezogen wurde. */
export function pageStep(dx: number, vx: number, width: number): -1 | 0 | 1 {
  const far = Math.abs(dx) > Math.max(48, width * 0.22);
  const flung = Math.abs(dx) > 24 && Math.abs(vx) > 0.4 && Math.sign(vx) === Math.sign(dx);
  const back = Math.abs(vx) > 0.2 && Math.sign(vx) !== Math.sign(dx);
  if (back || (!far && !flung)) return 0;
  return dx < 0 ? 1 : -1;
}

/** Blatt eines Tages im Monat; `weekShown`: Die Woche steht schon da. */
export function dayActions(d: { day: string; today: string; canCreate: boolean; weekShown: boolean }): ('create' | 'week')[] {
  return [...(d.canCreate && d.day >= d.today ? (['create'] as const) : []), ...(d.weekShown ? [] : (['week'] as const))];
}

/** Reiter der unteren Leiste: auf der Übersicht selbst nach oben, von überall sonst dorthin. */
export const tabPress = (path: string, href: string): 'top' | 'open' => (path === href ? 'top' : 'open');
