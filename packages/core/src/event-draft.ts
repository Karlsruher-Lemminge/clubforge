/**
 * Entwurf eines neuen Termins, nur auf dem Gerät: Android beendet Apps im Hintergrund, das Formular wäre sonst weg.
 * Liegt wie die Entwürfe der Chats in `draft` und damit je Person und Verein; das Abmelden löscht ihn mit der Datenbank.
 */
import type { AbstractPowerSyncDatabase } from '@powersync/common';

import { saveDraft } from './commands';

export const EVENT_DRAFT_ID = 'event-new';
/** Ältere Entwürfe verfallen: Ihr Tag ist meist vorbei, und niemand rechnet mehr mit ihnen. */
export const EVENT_DRAFT_DAYS = 7;

export interface EventDraft<V> {
  /** ID des künftigen Termins: Kam das Anlegen kurz vor dem Ende der App doch an, lehnt der Server ein zweites Mal ab */
  id: string;
  values: V;
  savedAt: string;
}

/** Der Entwurf über den Vorgaben `initial`: Felder, die eine andere App-Version nicht kannte, behalten die Vorgabe. */
export async function loadEventDraft<V extends { date: string; video?: string }>(db: AbstractPowerSyncDatabase, initial: V, today: string, now = Date.now()): Promise<EventDraft<V> | null> {
  const row = await db.getOptional<{ body: string; updated_at: string }>('SELECT body, updated_at FROM draft WHERE id = ?', [EVENT_DRAFT_ID]);
  if (!row) return null;
  try {
    if (now - Date.parse(row.updated_at) > EVENT_DRAFT_DAYS * 86_400_000) throw new Error('abgelaufen');
    const { id, values } = JSON.parse(row.body) as { id: string; values: Partial<V> };
    if (!id || typeof values !== 'object' || !values) throw new Error('unlesbar');
    const merged = { ...initial, ...values };
    if (!(merged.date >= today)) merged.date = initial.date;
    if (initial.video === undefined) delete merged.video; // Server ohne Videotreffen
    return { id, values: merged, savedAt: row.updated_at };
  } catch {
    await clearEventDraft(db);
    return null;
  }
}

export const saveEventDraft = (db: AbstractPowerSyncDatabase, id: string, values: object) => saveDraft(db, EVENT_DRAFT_ID, JSON.stringify({ id, values }));
export const clearEventDraft = (db: AbstractPowerSyncDatabase) => saveDraft(db, EVENT_DRAFT_ID, '');
