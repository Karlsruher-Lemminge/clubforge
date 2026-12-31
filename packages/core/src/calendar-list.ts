/**
 * Terminliste und Wochenansicht des Kalenders (Entwurf 0.8.3): Tage ohne Eintrag entfallen, Vorschauen anderer Gruppen
 * stehen nach der Uhrzeit zwischen den eigenen Terminen, die eigene Antwort hat an jeder Stelle dieselben Zustände.
 */
import { localDate } from './format';
import { addDays } from './month';
import { type AnswerRow, canAnswer } from './open-answers';

interface Timed {
  id: string;
  start_at: string;
}

export type DayEntry<O, P> = { kind: 'occurrence'; row: O } | { kind: 'preview'; row: P };

export interface CalendarDay<O, P> {
  key: string;
  entries: DayEntry<O, P>[];
}

/** Einträge eines Tages nach der Uhrzeit: ganztägige Vorschauen zuerst, bei gleicher Zeit der eigene Termin vor der Vorschau. */
export function dayEntries<O extends Timed, P extends Timed & { all_day?: number }>(items: readonly O[], previews: readonly P[]): DayEntry<O, P>[] {
  const out: DayEntry<O, P>[] = [...items.map((row) => ({ kind: 'occurrence' as const, row })), ...previews.map((row) => ({ kind: 'preview' as const, row }))];
  const allDay = (e: DayEntry<O, P>) => (e.kind === 'preview' && e.row.all_day ? 0 : 1);
  // sort ist stabil: was gleich früh beginnt, behält die Reihenfolge der Abfrage
  return out.sort((a, b) => allDay(a) - allDay(b) || Date.parse(a.row.start_at) - Date.parse(b.row.start_at));
}

/**
 * Tage mit Einträgen, aufsteigend. `keep`: ein Tag, der auch leer dasteht, weil ihn jemand in der Wochenleiste angetippt
 * hat (die Liste scrollt dorthin und sagt „Nichts geplant“); ganz ohne Einträge bleibt die Liste leer. `also` nennt weitere
 * Tage zwischen dem ersten und letzten Eintrag, die leer dastehen (Feiertage).
 */
export function listDays<O extends Timed, P extends Timed & { all_day?: number }>(items: readonly O[], previews: readonly P[], keep: string | null = null, also?: (day: string) => boolean): CalendarDay<O, P>[] {
  const map = new Map<string, { items: O[]; previews: P[] }>();
  const at = (k: string) => {
    if (!map.has(k)) map.set(k, { items: [], previews: [] });
    return map.get(k)!;
  };
  for (const o of items) at(localDate(o.start_at)).items.push(o);
  for (const p of previews) at(localDate(p.start_at)).previews.push(p);
  if (map.size && also) {
    const keys = [...map.keys()].sort();
    for (let k = keys[0]; k < keys[keys.length - 1]; k = addDays(k, 1)) if (also(k)) at(k);
  }
  if (map.size && keep) at(keep);
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, d]) => ({ key, entries: dayEntries(d.items, d.previews) }));
}

/**
 * Absagen eines Tages, die zusammen in einer Zeile stehen: ab zweien, sonst drängen sie das, was stattfindet, aus dem Bild.
 * Wer zugesagt hatte, sieht seine Absage weiter als eigene Zeile.
 */
export function foldedCancelled<E extends { row: { cancelled_at?: string | null; my_status?: string | null } }>(entries: readonly E[]): E[] {
  const off = entries.filter(({ row }) => row.cancelled_at && !['going', 'maybe', 'waitlist'].includes(row.my_status ?? ''));
  return off.length > 1 ? off : [];
}

/** Die gezeigten Wochen untereinander, je sieben Tage ab Montag. */
export const weekBlocks = (monday: string, count: number): string[][] =>
  Array.from({ length: count }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(monday, w * 7 + d)));

/** `open`: hier fehlt eine Antwort und sie ist noch möglich; `none`: nichts anzuzeigen (vorbei, voll, Anmeldung zu). */
export type AnswerWord = 'going' | 'maybe' | 'declined' | 'waitlist' | 'open' | 'none';

export function answerWord(o: AnswerRow, now: string): AnswerWord {
  const s = o.my_status;
  if (s === 'going' || s === 'maybe' || s === 'declined' || s === 'waitlist') return s;
  return canAnswer(o, now) ? 'open' : 'none';
}
