/**
 * Schreiben über die Command-Queue (SPEC-v2 § 2.5): Eine lokale Transaktion schreibt die optimistische Änderung
 * und genau einen Command. Der Connector schickt nur den Command an den Server.
 */
import type { AbstractPowerSyncDatabase, Transaction } from '@powersync/common';

import { stableId, uuid7 } from './ids';

export type CommitmentStatus = 'going' | 'maybe' | 'declined';
export type RudelVisibility = 'open' | 'request' | 'private';
export type RudelRole = 'member' | 'admin';
export const CAPABILITIES = ['EVENT_CREATE', 'TOPIC_CREATE', 'CHANNEL_POST', 'POLL_CREATE', 'NEWS_POST', 'MENTION_ALL'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type CapabilitySubject = { type: 'all_members' | 'admins' } | { type: 'role' | 'member'; id: string };

export interface CommandPayloads {
  'commitment.set': { occurrence_id: string; status: CommitmentStatus; comment?: string | null; member_id?: string };
  'message.send': { id: string; conversation_id: string; body: string; reply_to_id?: string | null };
  'reaction.set': { message_id: string; emoji: string; on: boolean };
  'rudel.create': {
    id: string;
    name: string;
    description?: string | null;
    department_id?: string | null;
    icon: string;
    color: string;
    visibility: RudelVisibility;
    kind?: 'normal' | 'department_auto';
  };
  'rudel.update': {
    rudel_id: string;
    name?: string;
    description?: string | null;
    icon?: string;
    color?: string;
    visibility?: RudelVisibility;
    department_id?: string | null;
  };
  'rudel.archive': { rudel_id: string };
  'rudel.join': { rudel_id: string };
  'rudel.leave': { rudel_id: string };
  'rudel.hide': { rudel_id: string; hidden: boolean };
  'rudel.decide_join_request': { request_id: string; approve: boolean };
  'rudel.add_member': { rudel_id: string; member_id: string; role?: RudelRole };
  'rudel.remove_member': { rudel_id: string; member_id: string };
  'rudel.set_role': { rudel_id: string; member_id: string; role: RudelRole };
  'rudel.set_capabilities': { rudel_id: string; capability: Capability; subjects: CapabilitySubject[] };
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

// ---------------------------------------------------------------- Rudel (F-RUD)

/** Nur der Command, ohne lokale Änderung: der Serverstand kommt über den Sync. */
function plain<N extends CommandName>(db: AbstractPowerSyncDatabase, name: N, payload: CommandPayloads[N], targetId: string) {
  return db.writeTransaction((tx) => enqueue(tx, name, payload, targetId));
}

/**
 * Beitreten: bei „offen“ erscheint die Mitgliedschaft sofort (optimistisch), bei „auf Anfrage“ eine offene Anfrage.
 * Kanal und Rudel-Termine kommen danach über den Sync.
 */
export async function joinRudel(db: AbstractPowerSyncDatabase, me: string, rudelId: string, visibility: RudelVisibility) {
  return db.writeTransaction(async (tx) => {
    if (visibility === 'open') {
      const id = stableId('rudel_membership', rudelId, me);
      const exists = await tx.getOptional('SELECT id FROM rudel_membership WHERE id = ?', [id]);
      if (!exists) {
        await tx.execute('INSERT INTO rudel_membership (id, rudel_id, member_id, role, source, hidden) VALUES (?, ?, ?, ?, ?, ?)', [
          id,
          rudelId,
          me,
          'member',
          'manual',
          0,
        ]);
      }
    } else if (visibility === 'request') {
      const id = stableId('rudel_join_request', rudelId, me);
      const exists = await tx.getOptional('SELECT id FROM rudel_join_request WHERE id = ?', [id]);
      if (exists) await tx.execute("UPDATE rudel_join_request SET status = 'pending' WHERE id = ?", [id]);
      else
        await tx.execute('INSERT INTO rudel_join_request (id, rudel_id, member_id, status, created_at) VALUES (?, ?, ?, ?, ?)', [
          id,
          rudelId,
          me,
          'pending',
          nowIso(),
        ]);
    }
    return enqueue(tx, 'rudel.join', { rudel_id: rudelId }, rudelId);
  });
}

export async function leaveRudel(db: AbstractPowerSyncDatabase, me: string, rudelId: string) {
  return db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM rudel_membership WHERE id = ?', [stableId('rudel_membership', rudelId, me)]);
    return enqueue(tx, 'rudel.leave', { rudel_id: rudelId }, rudelId);
  });
}

export async function hideRudel(db: AbstractPowerSyncDatabase, me: string, rudelId: string, hidden: boolean) {
  return db.writeTransaction(async (tx) => {
    await tx.execute('UPDATE rudel_membership SET hidden = ? WHERE id = ?', [hidden ? 1 : 0, stableId('rudel_membership', rudelId, me)]);
    return enqueue(tx, 'rudel.hide', { rudel_id: rudelId, hidden }, rudelId);
  });
}

/** Legt das Rudel an; die ID erzeugt das Gerät, der Server legt Kanal und Standard-Capabilities dazu. */
export async function createRudel(db: AbstractPowerSyncDatabase, payload: Omit<CommandPayloads['rudel.create'], 'id'>) {
  const id = uuid7();
  await plain(db, 'rudel.create', { id, ...payload }, id);
  return id;
}

export const updateRudel = (db: AbstractPowerSyncDatabase, payload: CommandPayloads['rudel.update']) =>
  plain(db, 'rudel.update', payload, payload.rudel_id);

export const archiveRudel = (db: AbstractPowerSyncDatabase, rudelId: string) =>
  plain(db, 'rudel.archive', { rudel_id: rudelId }, rudelId);

export async function decideJoinRequest(db: AbstractPowerSyncDatabase, requestId: string, approve: boolean) {
  return db.writeTransaction(async (tx) => {
    await tx.execute('UPDATE rudel_join_request SET status = ? WHERE id = ?', [approve ? 'approved' : 'rejected', requestId]);
    return enqueue(tx, 'rudel.decide_join_request', { request_id: requestId, approve }, requestId);
  });
}

export const addRudelMember = (db: AbstractPowerSyncDatabase, rudelId: string, memberId: string) =>
  plain(db, 'rudel.add_member', { rudel_id: rudelId, member_id: memberId }, rudelId);

export const removeRudelMember = (db: AbstractPowerSyncDatabase, rudelId: string, memberId: string) =>
  plain(db, 'rudel.remove_member', { rudel_id: rudelId, member_id: memberId }, rudelId);

export const setRudelRole = (db: AbstractPowerSyncDatabase, rudelId: string, memberId: string, role: RudelRole) =>
  plain(db, 'rudel.set_role', { rudel_id: rudelId, member_id: memberId, role }, rudelId);

export const setRudelCapabilities = (db: AbstractPowerSyncDatabase, rudelId: string, capability: Capability, subjects: CapabilitySubject[]) =>
  plain(db, 'rudel.set_capabilities', { rudel_id: rudelId, capability, subjects }, rudelId);
