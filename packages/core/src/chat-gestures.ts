/**
 * Entscheidungen der Gesten in den Chats, getrennt von `PanResponder`: Chatzeile nach links wischen (`ui/chat-row-swipe.tsx`)
 * und Nachricht zum Antworten nach rechts ziehen (`ui/reply-drag.tsx`). Wege in pt, Tempo in pt/ms.
 */
import type { NotifyLevel } from './commands';

/** Unter 10 pt, damit die Geste vor den Scrollflächen von iOS entscheidet; deutlich waagrecht, damit Scrollen Scrollen bleibt. */
const sideways = (dx: number, dy: number): boolean => Math.abs(dx) > 8 && Math.abs(dx) > 1.5 * Math.abs(dy);

export const SWIPE_ACTION_WIDTH = 88;

/** Nach links legt frei; nach rechts nur, wenn die Zeile offen ist. */
export const isRowSwipe = (dx: number, dy: number, open: boolean): boolean => sideways(dx, dy) && (dx < 0 || open);

/** Lage der Zeile beim Ziehen: nie weiter als bis zum Ende der Knöpfe. */
export const rowOffset = (from: number, dx: number, width: number): number => Math.min(0, Math.max(-width, from + dx));

/** Bleibt die Zeile nach dem Loslassen offen? Schwung geht vor, sonst zählt, wie viel von den Knöpfen zu sehen ist. */
export function rowStaysOpen(from: number, dx: number, vx: number, width: number): boolean {
  if (Math.abs(vx) > 0.4) return vx < 0;
  return from + dx < -width * 0.4;
}

/** „Laut“ heißt Standard der Unterhaltung: Welche Stufe vor dem Stummschalten galt, ist nicht gespeichert. */
export const muteToggle = (level: NotifyLevel | null): NotifyLevel | null => (level === 'muted' ? null : 'muted');

/** So lange steht „Rückgängig“; mit VoiceOver oder TalkBack länger, der Weg dorthin dauert. */
export const undoMillis = (screenReader: boolean): number => (screenReader ? 20_000 : 5_000);

/** Ab hier ist der Pfeil voll zu sehen, und Loslassen antwortet. */
export const REPLY_AT = 60;

export const isReplyDrag = (dx: number, dy: number): boolean => dx > 0 && sideways(dx, dy);

/** Bis zur Schwelle folgt die Nachricht dem Finger, danach nur noch zäh. */
export const replyShift = (dx: number): number => (dx <= REPLY_AT ? Math.max(0, dx) : Math.min(84, REPLY_AT + (dx - REPLY_AT) * 0.3));

/** Wer vor dem Loslassen zurückzieht, antwortet nicht. */
export const replyCommits = (dx: number, vx: number): boolean => dx >= REPLY_AT && vx > -0.2;

const NO_REPLY_STATES = new Set(['under_review', 'hidden', 'removed']);

/** Lässt sich auf diese Nachricht per Geste antworten? `canWrite`: Die Person darf in der Unterhaltung schreiben. */
export const canDragReply = (m: { system_type: string | null; deleted_at: string | null; moderation_state: string }, canWrite: boolean): boolean =>
  canWrite && !m.system_type && !m.deleted_at && !NO_REPLY_STATES.has(m.moderation_state);
