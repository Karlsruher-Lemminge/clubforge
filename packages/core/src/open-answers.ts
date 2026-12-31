/**
 * Offene Antworten auf „Heute“ (Entwurf Startseite § 4). „Alles ohne Antwort“ wäre in einem Verein mit zehn Trainings je
 * Woche unlesbar; gefragt wird nur, wo die Person vermutlich gemeint ist. Reine Funktionen mit der Uhr als Parameter;
 * die Zeilen liefert `Q_UPCOMING`.
 */
import { localDate } from './format';
import { addDays } from './month';
import { notYetOpen } from './rsvp-opens';

/** So viele Kalendertage voraus wird gefragt. */
export const ANSWER_DAYS = 14;
/** So lange zählt eine frühere Zusage für dieselbe Serie. */
export const SERIES_WEEKS = 8;
/** So viele stehen auf „Heute“; der Rest im Kalender unter „Ohne Antwort“. */
export const HOME_ANSWERS = 3;

const DAY = 86_400_000;

export interface AnswerRow {
  id: string;
  event_id: string;
  start_at: string;
  cancelled_at: string | null;
  visibility: string;
  rrule: string | null;
  my_status: string | null;
  capacity: number | null;
  going: number | null;
  guests: number | null;
  /** Warteliste erlaubt (`event.waitlist`); fehlt bei online nachgeladenen, vergangenen Terminen */
  waitlist_on?: number | null;
  rsvp_deadline_min?: number | null;
  /** Zusagebeginn (`rsvp-opens.ts`): vorher fehlt keine Antwort */
  rsvp_opens_at?: string | null;
  /** JSON-Liste, die des Einzeltermins vor der des Events */
  responsible_ids?: string | null;
  /** JSON `[{id, …}]` */
  groups: string | null;
}

export interface AnswerContext {
  me: string;
  now: string;
  /** eigene Gruppen, ohne ausgeblendete und archivierte */
  myGroups: ReadonlySet<string>;
  /** Event → Beginn des letzten Termins mit eigener Zusage (`Q_ACCEPTED_SERIES`) */
  series: ReadonlyMap<string, string>;
}

const list = (raw: string | null | undefined): unknown[] => {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** Anmeldeschluss; ohne eigenen Schluss der Beginn. */
export const answerDeadline = (o: Pick<AnswerRow, 'start_at' | 'rsvp_deadline_min'>): string =>
  new Date(Date.parse(o.start_at) - (o.rsvp_deadline_min ?? 0) * 60_000).toISOString();

/** Alle Plätze belegt; Gäste zählen mit (wie `commitment_set` auf dem Server). */
export const isFull = (o: Pick<AnswerRow, 'capacity' | 'going' | 'guests'>): boolean => o.capacity !== null && (o.going ?? 0) + (o.guests ?? 0) >= o.capacity;

/** Ohne eigene Antwort und die Anmeldung ist offen. Voll ohne Warteliste gilt als geschlossen. */
export const canAnswer = (o: AnswerRow, now: string): boolean =>
  !o.my_status && !o.cancelled_at && answerDeadline(o) > new Date(now).toISOString() && !notYetOpen(o, now) && (!isFull(o) || !!o.waitlist_on);

function concernsMe(o: AnswerRow, c: AnswerContext): boolean {
  // Private Termine bekommt nur, wer eingeladen oder verantwortlich ist; die Eingeladenen selbst sind nicht im Sync
  if (o.visibility === 'private' || list(o.responsible_ids).includes(c.me)) return true;
  if (o.rrule) {
    const last = c.series.get(o.event_id);
    return !!last && Date.parse(last) >= Date.parse(c.now) - SERIES_WEEKS * 7 * DAY;
  }
  // Einmaliges für den ganzen Verein (Versammlung, Vereinsfest) geht alle an
  if (o.visibility === 'club') return true;
  return list(o.groups).some((g) => c.myGroups.has((g as { id?: string } | null)?.id ?? ''));
}

/** Termine, bei denen eine Antwort der Person fehlt: bald endende Anmeldung zuerst, dann nach Beginn. */
export function openAnswers<T extends AnswerRow>(rows: readonly T[], c: AnswerContext): T[] {
  const last = addDays(localDate(c.now), ANSWER_DAYS);
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return rows
    .filter((o) => canAnswer(o, c.now) && localDate(o.start_at) <= last && concernsMe(o, c))
    .sort((a, b) => cmp(answerDeadline(a), answerDeadline(b)) || cmp(a.start_at, b.start_at));
}
