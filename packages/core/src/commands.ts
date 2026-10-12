/**
 * Schreiben über die Command-Queue (SPEC-v2 § 2.5): Eine lokale Transaktion schreibt die optimistische Änderung
 * und genau einen Command. Der Connector schickt nur den Command an den Server.
 */
import type { AbstractPowerSyncDatabase, Transaction } from '@powersync/common';

import { stableId, uuid7 } from './ids';

export type CommitmentStatus = 'going' | 'maybe' | 'declined';

export interface CommandPayloads {
  'commitment.set': { occurrence_id: string; status: CommitmentStatus; comment?: string | null; member_id?: string };
  'message.send': { id: string; conversation_id: string; body: string; reply_to_id?: string | null };
  'reaction.set': { message_id: string; emoji: string; on: boolean };
}
export type CommandName = keyof CommandPayloads;

const nowIso = () => new Date().toISOString();

async function enqueue<N extends CommandName>(
  tx: Transaction,
  name: N,
  payload: CommandPayloads[N],
  targetId: string,
): Promise<string> {
  const id = uuid7(); // zugleich Idempotency-Key
  await tx.execute('INSERT INTO command_queue (id, name, payload, created_at) VALUES (?, ?, ?, ?)', [
    id,
    name,
    JSON.stringify(payload),
    nowIso(),
  ]);
  await tx.execute('INSERT INTO pending_command (id, name, target_id, created_at) VALUES (?, ?, ?, ?)', [
    id,
    name,
    targetId,
    nowIso(),
  ]);
  return id;
}

export async function setCommitment(
  db: AbstractPowerSyncDatabase,
  me: string,
  occurrenceId: string,
  status: CommitmentStatus,
  forMember?: string,
): Promise<string> {
  const target = forMember ?? me;
  return db.writeTransaction(async (tx) => {
    // Optimistisch: „Dabei“ bleibt „Dabei“, bis der Server ggf. „Warteliste“ daraus macht
    const id = stableId('commitment', occurrenceId, target);
    const existing = await tx.getOptional<{ id: string }>('SELECT id FROM commitment WHERE id = ?', [id]);
    if (existing) {
      await tx.execute('UPDATE commitment SET status = ?, waitlist_pos = NULL, set_by = ?, updated_at = ? WHERE id = ?', [
        status,
        me,
        nowIso(),
        id,
      ]);
    } else {
      await tx.execute(
        'INSERT INTO commitment (id, occurrence_id, member_id, status, set_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, occurrenceId, target, status, me, nowIso()],
      );
    }
    return enqueue(tx, 'commitment.set', { occurrence_id: occurrenceId, status, ...(forMember ? { member_id: forMember } : {}) }, occurrenceId);
  });
}

export async function sendMessage(db: AbstractPowerSyncDatabase, me: string, conversationId: string, body: string, replyTo?: string) {
  const id = uuid7();
  await db.writeTransaction(async (tx) => {
    await tx.execute(
      'INSERT INTO message (id, conversation_id, author_id, body, reply_to_id, moderation_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, conversationId, me, body, replyTo ?? null, 'none', nowIso()],
    );
    await enqueue(tx, 'message.send', { id, conversation_id: conversationId, body, reply_to_id: replyTo ?? null }, id);
  });
  return id;
}

export async function setReaction(db: AbstractPowerSyncDatabase, me: string, messageId: string, emoji: string, on: boolean) {
  const id = stableId('reaction', messageId, me, emoji);
  await db.writeTransaction(async (tx) => {
    // PowerSync-Tabellen sind Views: kein INSERT OR REPLACE, deshalb erst prüfen
    const exists = await tx.getOptional('SELECT id FROM message_reaction WHERE id = ?', [id]);
    if (on && !exists) {
      await tx.execute('INSERT INTO message_reaction (id, message_id, member_id, emoji) VALUES (?, ?, ?, ?)', [
        id,
        messageId,
        me,
        emoji,
      ]);
    } else if (!on) {
      await tx.execute('DELETE FROM message_reaction WHERE id = ?', [id]);
    }
    await enqueue(tx, 'reaction.set', { message_id: messageId, emoji, on }, messageId);
  });
}
