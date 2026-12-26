/**
 * Umfragen und Terminfindung (F-POLL): reine Hilfen für Anzeige und optimistische Zahlen. Die Zahlen pflegt der Server
 * (`poll_result`, Migration 0015); die App rechnet nur die eigene, noch nicht übertragene Stimme ein.
 */
import { dateLocale, fmtDay, fmtTime, localDate } from './format';
import { stableId } from './ids';

export type PollKind = 'choice' | 'scheduling';
export type PollResultsVisibility = 'immediate' | 'after_vote' | 'after_close';
export type PollAnswer = 'yes' | 'maybe' | 'no';
export type PollCounts = Record<string, Record<PollAnswer, number>>;

export const POLL_MAX_OPTIONS = 20;
export const POLL_QUESTION_MAX = 200;
/** Geheime Wahl: darunter gibt der Server kein Ergebnis heraus (`cf_poll_recount`). */
export const SECRET_MIN_VOTES = 3;

export const RESULTS_VISIBILITY_LABEL: Record<PollResultsVisibility, string> = {
  immediate: 'Sofort',
  after_vote: 'Nach eigener Stimme',
  after_close: 'Nach Ende',
};


/** Stabile ID einer Stimme je (Umfrage, Person, Option), wie `polls.vote_id` auf dem Server. */
export const pollVoteId = (pollId: string, memberId: string, optionId: string): string => stableId('poll_vote', pollId, memberId, optionId);

export function parseCounts(raw: string | null | undefined): PollCounts {
  try {
    return raw ? (JSON.parse(raw) as PollCounts) : {};
  } catch {
    return {};
  }
}

const zero = (): Record<PollAnswer, number> => ({ yes: 0, maybe: 0, no: 0 });

/** Zahlen nach einer eigenen Stimme: alte Auswahl heraus, neue hinein (die vollständige Auswahl ersetzt die alte). */
export function applyVote(
  counts: PollCounts,
  voters: number,
  before: Record<string, PollAnswer>,
  after: Record<string, PollAnswer>,
): { counts: PollCounts; voters: number } {
  const next: PollCounts = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { ...zero(), ...v }]));
  for (const [option, answer] of Object.entries(before)) {
    const c = (next[option] ??= zero());
    c[answer] = Math.max(0, c[answer] - 1);
  }
  for (const [option, answer] of Object.entries(after)) (next[option] ??= zero())[answer] += 1;
  const had = Object.keys(before).length > 0;
  const has = Object.keys(after).length > 0;
  return { counts: next, voters: Math.max(0, voters + (has ? 1 : 0) - (had ? 1 : 0)) };
}

/** Beste Option der Terminfindung (F-POLL-02 AK3): mehr „Ja“, bei Gleichstand mehr „Wenn nötig“. Ohne Ja und
 *  Wenn nötig keine. Bei vollem Gleichstand die frühere Option. */
export function bestOption(optionIds: string[], counts: PollCounts): string | null {
  let best: string | null = null;
  let score: [number, number] = [0, 0];
  for (const id of optionIds) {
    const c = counts[id] ?? zero();
    if (c.yes > score[0] || (c.yes === score[0] && c.maybe > score[1])) {
      best = id;
      score = [c.yes, c.maybe];
    }
  }
  return best;
}

/** Ergebnisse anzeigen (F-POLL-01 AK2)? „Nach eigener Stimme“ setzt nur die App durch: die Daten liegen schon auf dem
 *  Gerät (AGENTS.md). „Nach Ende“ liefert der Server erst nach dem Ende aus. */
export function resultsShown(visibility: string, voted: boolean, closed: boolean): boolean {
  if (closed || visibility === 'immediate') return true;
  return visibility === 'after_vote' && voted;
}

/**
 * Stand nach Gerätezeit: `closing` heißt, die Frist ist vorbei, aber der Worker hat die Umfrage noch nicht beendet (bis
 * 60 s). Sie nimmt dann keine Stimmen mehr an, Ergebnisse „nach Ende“ sind aber noch nicht freigegeben.
 */
export type PollPhase = 'open' | 'closing' | 'closed';

export function pollPhase(p: { closed_at: string | null; deadline: string | null }, nowIso: string): PollPhase {
  if (p.closed_at) return 'closed';
  return p.deadline && p.deadline <= nowIso ? 'closing' : 'open';
}

/** Text einer Option: bei Terminfindung Datum, Datum mit Zeit oder Zeitspanne in Vereinszeit. */
export function optionLabel(
  o: { label: string | null; starts_at: string | null; ends_at: string | null; all_day: number | boolean | null },
  locale: 'de' | 'en' = 'de',
): string {
  // Ohne Sprache bleibt der bisherige deutsche Text, damit bestehende Aufrufe und Tests gleich bleiben.
  if (!o.starts_at) return o.label || (locale === 'en' ? '(text removed)' : '(Text entfernt)');
  const loc = dateLocale(locale);
  let when = fmtDay(o.starts_at, loc);
  if (!o.all_day) when += `, ${fmtTime(o.starts_at, loc)}`;
  if (o.ends_at) when += localDate(o.ends_at) === localDate(o.starts_at) ? `–${fmtTime(o.ends_at, loc)}` : ` – ${fmtDay(o.ends_at, loc)}, ${fmtTime(o.ends_at, loc)}`;
  return o.label ? `${when} · ${o.label}` : when;
}

/** Wandzeit Europe/Berlin (JJJJ-MM-TT, HH:MM) als ISO-Zeitstempel mit Z. */
export function berlinIso(date: string, time = '00:00'): string {
  const guess = new Date(`${date}T${time}:00.000Z`);
  const shown = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(guess);
  const offset = Date.parse(`${shown.replace(' ', 'T')}:00.000Z`) - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString();
}
