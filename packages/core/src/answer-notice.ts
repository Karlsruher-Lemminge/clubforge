/**
 * Hinweis zu einer eigenen Zusage, die nicht wie gewünscht ankam (Issue #7). Er erscheint oft lange nach dem Antippen und
 * auf einem anderen Bildschirm, nennt deshalb den Termin und was aus der Antwort wurde.
 */
import type { Transaction } from '@powersync/common';

import { dateLocale, fmtDay, fmtTime } from './format';
import { type Locale, translate } from './i18n';

const REJECTION: Record<string, string> = {
  capacity_full: 'errors.answer.full',
  rsvp_closed: 'errors.answer.closed',
  occurrence_cancelled: 'errors.answer.cancelled',
  not_found: 'errors.answer.gone',
  guests_full: 'errors.answer.guestsFull',
  guests_not_allowed: 'errors.answer.guestsLimit',
  maybe_not_allowed: 'errors.answer.maybe',
};

export interface AnswerResultRow {
  ok: number;
  code: string | null;
  result: string | null;
  /** `answerAbout`; leer bei Zusagen für andere und in Zeilen älterer Versionen */
  about: string | null;
}

export interface AnswerAbout {
  id: string;
  /** leer, wenn der Termin beim Eintreffen des Ergebnisses schon nicht mehr auf dem Gerät war */
  title: string | null;
  start_at: string | null;
}

/**
 * Termin für den Hinweis, beim Eintreffen des Ergebnisses gelesen: Solange der Command in der Queue steht, wendet
 * PowerSync keinen neuen Serverstand an. Danach kann der Termin vom Gerät verschwunden sein.
 */
export async function answerAbout(tx: Pick<Transaction, 'getOptional'>, me: string, payload: string): Promise<string | null> {
  const p = JSON.parse(payload) as { occurrence_id?: string; member_id?: string };
  if (!p.occurrence_id || (p.member_id && p.member_id !== me)) return null;
  const o = await tx.getOptional<{ title: string; start_at: string }>(
    'SELECT coalesce(o.title_override, e.title) AS title, o.start_at FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = ?',
    [p.occurrence_id],
  );
  return JSON.stringify({ id: p.occurrence_id, title: o?.title ?? null, start_at: o?.start_at ?? null } satisfies AnswerAbout);
}

export const parseAbout = (about: string | null): AnswerAbout | null => (about ? (JSON.parse(about) as AnswerAbout) : null);

const waitlisted = (row: AnswerResultRow) => (row.ok && row.result ? (JSON.parse(row.result) as { status?: string; waitlist_pos?: number } | null) : null);

/** Text des Hinweises; `eventNom` ist der Vereinsbegriff („Der Termin“), `other` der Text für alle übrigen Ablehnungen. */
export function answerNotice(row: AnswerResultRow, locale: Locale, eventNom: string, other: string): { text: string; error: boolean } | null {
  const about = parseAbout(row.about);
  let text = other;
  if (row.ok) {
    const res = waitlisted(row);
    if (res?.status !== 'waitlist') return null;
    // Ohne `about` steht die Zusage für jemand anderen: „du stehst auf der Warteliste“ wäre falsch
    text = translate(locale, about ? 'errors.waitlist' : 'errors.waitlistOther', { eventNom, pos: res.waitlist_pos ?? '' });
  } else if (about) {
    const key = REJECTION[row.code ?? ''];
    if (key) text = translate(locale, key, { eventNom });
  }
  if (!about?.title || !about.start_at) return { text, error: !row.ok };
  const dl = dateLocale(locale);
  return { text: `${about.title}, ${fmtDay(about.start_at, dl)}, ${fmtTime(about.start_at, dl)}: ${text}`, error: !row.ok };
}

/** Steht dieses Ergebnis auch in der Glocke (`REJECTION_NOTICE` in server/clubforge/commands.py)? Nur dann darf der Hinweis dorthin verweisen. */
const inBell = (row: AnswerResultRow) =>
  !!row.about && (row.ok ? waitlisted(row)?.status === 'waitlist' : !!row.code && (row.code in REJECTION || row.code === 'rsvp_not_open'));

/**
 * Eigene Antworten, die nicht wie gewünscht ankamen, je Termin das letzte Ergebnis mit allen IDs: „Dabei“ und danach ein
 * Gast sind zwei Commands, aber ein Anlass. `rest` sind alle übrigen Zeilen.
 */
export function failedAnswers<T extends AnswerResultRow & { id: string }>(rows: T[]): { answers: { last: T; ids: string[] }[]; rest: T[] } {
  const byEvent = new Map<string, { last: T; ids: string[] }>();
  const rest: T[] = [];
  for (const row of rows) {
    if (!inBell(row)) {
      rest.push(row);
      continue;
    }
    const { id } = parseAbout(row.about)!;
    byEvent.set(id, { last: row, ids: [...(byEvent.get(id)?.ids ?? []), row.id] });
  }
  return { answers: [...byEvent.values()], rest };
}

/** Ein Hinweis statt vieler: „3 Antworten haben nicht geklappt“. */
export function answerSummary(rows: AnswerResultRow[], locale: Locale): { text: string; error: boolean } {
  const waiting = rows.filter((r) => r.ok).length;
  const key = waiting === 0 ? 'manyRejected' : waiting === rows.length ? 'manyWaitlist' : 'manyMixed';
  return { text: translate(locale, `errors.answer.${key}`, { count: rows.length }), error: waiting < rows.length };
}
