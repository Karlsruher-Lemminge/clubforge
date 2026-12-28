/**
 * Aus anderen Apps geteilt (F-CHAT-12): Übergabe von der Seite /share an den Chat. Nur im Speicher, der Inhalt selbst liegt in
 * der Ablage der Plattform (`share-inbox`) und verlässt das Gerät erst mit dem Senden.
 */
import { SHARE_PATH, type ShareMetaFile } from '@clubforge/core';

import type { PickedFile } from './files';
import { discardShare, settleShare } from './share-inbox';

export interface SharedFile extends ShareMetaFile {
  /** null: nicht übernommen (`stored: false`) */
  picked: PickedFile | null;
}

export interface SharedContent {
  id: string;
  text: string;
  files: SharedFile[];
}

let handover: { chat: string; id: string; text: string; files: PickedFile[]; taken: boolean } | null = null;
/** Inhalt, den die Seite gerade zeigt */
let shown: string | null = null;

export function setShownShare(id: string | null): void {
  if (shown && shown !== id && shown !== handover?.id) discardShare(shown); // etwas Neues ist angekommen
  shown = id;
}

/** Der Chat holt den Inhalt ab, sobald sein Entwurf geladen ist. */
export function handOver(chat: string, id: string, text: string, files: PickedFile[]): void {
  if (handover) discardShare(handover.id);
  handover = { chat, id, text, files, taken: false };
}

export function takeHandover(chat: string): { text: string; files: PickedFile[] } | null {
  if (handover?.chat !== chat || handover.taken) return null;
  handover.taken = true;
  settleShare(handover.id);
  return handover;
}

/** Gesendet oder Chat verlassen: Die abgelegten Dateien braucht niemand mehr. */
export function dropHandover(chat: string): void {
  if (handover?.chat !== chat || !handover.taken) return;
  discardShare(handover.id);
  handover = null;
}

/** Text aus der App selbst (eine Vereins-App teilen), für dieselbe Auswahl. Nur im Speicher: Nach einem Neuladen ist er weg. */
let own: SharedContent | null = null;
let count = 0;
export function offerText(text: string): string {
  own = { id: `app-${++count}`, text, files: [] };
  return own.id;
}
export const ownShare = (id: string): SharedContent | null => (own?.id === id ? own : null);

/** Schon gezeigt oder im Chat: nicht noch einmal anbieten. */
export const isShareInUse = (id: string): boolean => id === shown || id === handover?.id;

/** Regeln bestätigen und zurück: Der Inhalt wartet so lange. */
const STAYS = [SHARE_PATH, '/profile/rules'];

/** Wer die Seite verlässt, ohne einen Chat zu wählen, verwirft den Inhalt. */
export function leftSharePage(path: string): void {
  if (!STAYS.includes(path)) setShownShare(null);
}
