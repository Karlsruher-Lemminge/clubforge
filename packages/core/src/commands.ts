/**
 * Schreiben über die Command-Queue (SPEC-v2 § 2.5): Eine lokale Transaktion schreibt die optimistische Änderung
 * und genau einen Command (bei mehreren Änderungen auf einmal je Änderung einen). Der Connector schickt nur den Command an den Server.
 */
import type { AbstractPowerSyncDatabase, Transaction } from '@powersync/common';

import type { AttachmentOwner, UploadResult } from './attachments';
import { stableId, uuid7 } from './ids';
import { applyVote, parseCounts, pollVoteId, type PollAnswer, type PollKind, type PollResultsVisibility } from './polls';
import { reportId, type ReportReason, type ReportTargetType, rulesAcceptanceId } from './moderation';
import { type ChannelPref, levelChanges, type NotificationLevel } from './notification-levels';
import type { MatrixRow, PrefRow } from './notification-matrix';
import type { Address, AnyProfileField, FieldInput, ProfileVisibility } from './profile';
import { type FormValues, type PluginOwnerType, readPluginDraft, writePluginDraft } from './plugin-blocks';

/** Erlaubte Fristen für selbstlöschende Nachrichten in Tagen (F-CHAT-09 AK1) */
export type MessageTtlDays = 1 | 7 | 30 | 90 | 365;
export type CommitmentStatus = 'going' | 'maybe' | 'declined';
/** Benachrichtigungsstufe je Unterhaltung; null = Standard der Art (F-NOT-02 AK2) */
export type NotifyLevel = 'all' | 'mentions' | 'muted';
/** Mail-Zusammenfassung: täglich oder montags zwischen 07:00 und 08:00 oder aus; Standard wöchentlich (F-NOT-01) */
export type DigestFrequency = 'off' | 'daily' | 'weekly';
export const DIGEST_DEFAULT: DigestFrequency = 'weekly';
export type RudelVisibility = 'open' | 'request' | 'private';
export type RudelRole = 'member' | 'admin';
export const CAPABILITIES = ['EVENT_CREATE', 'TOPIC_CREATE', 'CHANNEL_POST', 'POLL_CREATE', 'NEWS_POST', 'MENTION_ALL'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type CapabilitySubject = { type: 'all_members' | 'admins' } | { type: 'role' | 'member'; id: string };

export interface CommandPayloads {
  'commitment.set': { occurrence_id: string; status: CommitmentStatus; comment?: string | null; member_id?: string; guests?: GuestInput[] };
  /** Anwesenheit (F-RSVP-06): null nimmt den Eintrag zurück; marked_at ist der Zeitpunkt der Erfassung */
  'attendance.set': { occurrence_id: string; member_id: string; present: boolean | null; marked_at: string };
  'message.send': {
    id: string;
    conversation_id: string;
    body: string;
    reply_to_id?: string | null;
    mention_ids?: string[];
    mention_all?: boolean;
    /** nur beim ersten Beitrag in den Event-Chat: der Server legt die Unterhaltung an */
    occurrence_id?: string;
    /** ebenso für den Fahrt-Chat (F-RIDE-04) */
    ride_id?: string;
    news_post_id?: string;
    /** Anhänge in derselben Transaktion; mit mindestens einem darf `body` leer sein (F-CHAT-03 AK7) */
    attachments?: { id: string; file_id: string }[];
  };
  'message.edit': { id: string; body: string; mention_ids?: string[]; mention_all?: boolean };
  'message.delete': { id: string };
  'message.remove_preview': { id: string };
  'conversation.create_topic': { id: string; rudel_id: string; subject: string; admins_only_post?: boolean };
  'conversation.update': { conversation_id: string; subject?: string; locked?: boolean; admins_only_post?: boolean };
  'conversation.create_dm': { id: string; member_ids: string[]; subject?: string | null };
  'conversation.add_participants': { conversation_id: string; member_ids: string[] };
  'conversation.leave': { conversation_id: string };
  'conversation.mark_read': { conversation_id: string; last_read_message_id: string };
  'conversation.set_notify_level': { conversation_id: string; level: NotifyLevel | null };
  'conversation.archive_for_me': { conversation_id: string; archived: boolean };
  /** Online-only (SPEC-v2 § 4.5): `ttl_days` null = aus; `occurrence_id` nur, wenn der Event-Chat noch nicht existiert */
  'conversation.set_message_ttl': { conversation_id: string; ttl_days: MessageTtlDays | null; occurrence_id?: string; ride_id?: string };
  'member.block': { member_id: string };
  'member.unblock': { member_id: string };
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
    preview_events?: boolean;
  };
  'rudel.archive': { rudel_id: string };
  'rudel.join': { rudel_id: string };
  'rudel.leave': { rudel_id: string };
  'rudel.hide': { rudel_id: string; hidden: boolean };
  'rudel.decide_join_request': { request_id: string; approve: boolean };
  /** Verwaltung, nur online; höchstens 200 Personen je Aufruf */
  'rudel.add_members': { rudel_id: string; member_ids: string[] };
  'rudel.add_member': { rudel_id: string; member_id: string; role?: RudelRole };
  'rudel.remove_member': { rudel_id: string; member_id: string };
  'rudel.set_role': { rudel_id: string; member_id: string; role: RudelRole };
  'rudel.set_capabilities': { rudel_id: string; capability: Capability; subjects: CapabilitySubject[] };
  /** Ohne `value` ändert der Command nur die Freigabe eines vorhandenen Feldes; letzte Änderung gewinnt */
  'profile.set_field': { field: AnyProfileField; value?: unknown; visibility?: ProfileVisibility };
  'profile.clear_field': { field: AnyProfileField };
  'profile.set_display_name': { display_name: string };
  /** Je Kanal true/false oder null = Standard der Regel-Matrix; alles null löscht die Abweichung */
  'notification_pref.set': { event_type: string; push: boolean | null; mail: boolean | null; bell: boolean | null };
  'notification_quiet_hours.set': { enabled: boolean; start: string; end: string };
  /** Mail-Zusammenfassung (F-NOT-01), offline */
  'notification_digest.set': { frequency: DigestFrequency };
  /** Onboarding erledigt oder übersprungen (F-AUTH-04), offline */
  'onboarding.done': Record<string, never>;
  /** Hinweis dauerhaft wegklicken, auf allen Geräten (`member_setting.dismissed_hints`), offline */
  'hint.dismiss': { key: DismissibleHint };
  /** Sprache für Mails, Glocke und die Oberfläche (de | en), offline */
  'member_locale.set': { locale: 'de' | 'en' };
  'rudel_notification_pref.set': { rudel_id: string; subscribe_new_topics: boolean };
  /** `reminder_min`: null = Standard (2 h), 0 = aus */
  'event_notification_pref.set': { event_id: string; notify_new_occurrences: boolean; reminder_min: number | null };
  /** Mitfahrten (F-RIDE): Zeiten als ISO mit Z; `return_at` null = keine Rückfahrt (rein informativ) */
  'ride.offer': {
    id: string;
    occurrence_id: string;
    depart_at: string;
    meeting_point: string;
    place_id?: string | null;
    seats: number;
    note?: string | null;
    return_at?: string | null;
  };
  /** Nur die angegebenen Felder ändern sich */
  'ride.update': { ride_id: string; depart_at?: string; meeting_point?: string; place_id?: string | null; seats?: number; note?: string | null; return_at?: string | null };
  'ride.cancel': { ride_id: string; reason?: string | null };
  'ride.join': { ride_id: string };
  'ride.leave': { ride_id: string };
  'ride.remove_passenger': { ride_id: string; member_id: string };
  'notification.mark_read': { notification_id: string };
  /** `up_to`: Zeitpunkt der neuesten gesehenen Zeile; später eingetroffene bleiben ungelesen */
  'notification.mark_all_read': { up_to?: string };
  /** Hinweise zu Ergebnissen eigener Commands (Toast) gesehen: Push und Mail dazu entfallen (Issue #7), offline */
  'command.seen': { ids: string[] };
  /** Umfrage als Nachricht (F-POLL): `id` ist zugleich die Nachricht; `occurrence_id`/`ride_id` nur für den ersten Beitrag im Event- bzw. Fahrt-Chat */
  'poll.create': {
    id: string;
    conversation_id: string;
    occurrence_id?: string;
    ride_id?: string;
    kind: PollKind;
    question: string;
    options: PollOptionInput[];
    multi: boolean;
    allow_add_options: boolean;
    anonymous: boolean;
    results_visibility: PollResultsVisibility;
    deadline: string | null;
    remind_before_deadline: boolean;
    /** Geheime Wahl; nur mitschicken, wenn an: Server vor 0.8.7 kennen das Feld nicht */
    secret?: true;
  };
  /** Online-only: endgültige Stimme einer geheimen Wahl. Nie in die Warteschlange: Dort stünde die Wahl neben der Person. */
  'poll.ballot': { poll_id: string; option_id: string };
  /** Vollständige Auswahl, ersetzt die bisherige; leer = Stimme zurückziehen */
  'poll.vote': { poll_id: string; choices: { option_id: string; answer: PollAnswer }[] };
  'poll.add_option': { poll_id: string; option: PollOptionInput };
  /** Online-only (SPEC-v2 § 4.5) */
  'poll.close': { poll_id: string };
  'poll.reopen': { poll_id: string };
  /** Online-only: Termin aus einer Option der Terminfindung, `event` wie bei event.create */
  'poll.create_event': { poll_id: string; option_id: string; commit_yes: boolean; event: Record<string, unknown> };
  /** Melden (F-CHAT-08 AK2), offline; eine Meldung je Person und Inhalt, „außerdem blockieren“ macht der Server mit */
  'report.create': { target_type: ReportTargetType; target_id: string; reason: ReportReason; comment?: string | null; block?: boolean };
  /** Online-only: verwerfen oder Maßnahmen, jede mit kurzer Begründung (AK6) */
  'report.decide': {
    report_id: string;
    dismiss?: boolean;
    remove?: { reason: string };
    warn?: { reason: string };
    mute?: { reason: string; days: 1 | 7 | 30; club?: boolean };
    block?: { reason: string };
    note?: string | null;
  };
  'sanction.lift': { sanction_id: string };
  /** Online-only, Vereins-Admins: ein geänderter Text ist eine neue Version (AK10) */
  'rules.update': { body: string; contact?: string | null };
  /** Bestätigung der aktuellen Version, offline */
  'rules.accept': { version: number };
  /** Neuigkeiten (F-NEWS): online-only außer `news.set_reaction`. „Wichtig“ verlangt die bestätigte Empfängerzahl. */
  'news.create': NewsInput & { id: string; publish?: NewsPublishMode; publish_at?: string | null; confirm_recipients?: number | null };
  'news.update': NewsInput & { news_post_id: string; publish?: NewsPublishMode | null; publish_at?: string | null; confirm_recipients?: number | null };
  'news.publish': { news_post_id: string; publish_at?: string | null; confirm_recipients?: number | null };
  'news.delete': { news_post_id: string };
  'news.set_reaction': { news_post_id: string; emoji: string; on: boolean };
  /** Knopf eines Anzeige-Bausteins (SPEC-plattform § 4.4), offline; der Server leitet ihn als Webhook weiter */
  'ext.action': { record_id: string; action: string };
  /** Formular eines Plugins (`ui.form`), offline; nur Sammlungen mit `sync: true`, Vertrauliches geht nie über die Queue */
  'ext.submit': ExtSubmit;
  /** Eigenen Datensatz löschen (`sync: true`); schon weg oder unbekannt ist kein Fehler */
  'ext.delete': { plugin: string; collection: string; id: string };
  /** Anhänge (F-CHAT-03 AK7, F-EVT-10): die Datei ist schon hochgeladen (`file_id`), das Anhängen geht auch offline */
  'attachment.add': { id: string; file_id: string; owner_type: AttachmentOwner; owner_id: string };
  /** Online-only */
  'attachment.remove': { attachment_id: string };
  /** Online-only: Name ändern; `trim_ends` blendet die ersten und letzten 300 m endgültig aus (F-EVT-11) */
  'route.update': { route_id: string; name?: string; trim_ends?: true };
}

export interface ExtSubmit {
  plugin: string;
  collection: string;
  /** vom Gerät vergeben, zugleich Schlüssel des Datensatzes */
  id: string;
  owner_type: PluginOwnerType;
  owner_id: string | null;
  data: Record<string, unknown>;
}

export type NewsPublishMode = 'draft' | 'now' | 'scheduled';
export interface NewsInput {
  title: string;
  body: string;
  audience: 'club' | 'rudel';
  rudel_ids: string[];
  pinned_until: string | null;
  important: boolean;
  /** Bis wann „Wichtig“ oben auf „Heute“ steht; null = 14 Tage ab Veröffentlichung */
  important_until: string | null;
  comments_enabled: boolean;
}

/** Option einer Umfrage; bei Terminfindung `starts_at` (ISO mit Z), optional `ends_at` (Zeitspanne) oder `all_day`. */
export interface PollOptionInput {
  id: string;
  label: string;
  starts_at: string | null;
  ends_at: string | null;
  all_day: boolean;
}
/** Gast zu einer Zusage (F-RSVP-04): Name Pflicht, Notiz optional */
export interface GuestInput {
  name: string;
  note?: string | null;
}
export type CommandName = keyof CommandPayloads;

const nowIso = () => new Date().toISOString();

async function enqueue<N extends CommandName>(
  tx: Transaction,
  name: N,
  payload: CommandPayloads[N],
  targetId: string,
  id = uuid7(), // zugleich Idempotency-Key
): Promise<string> {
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
  return db.writeTransaction((tx) => writeCommitment(tx, me, occurrenceId, status, forMember));
}

const COUNTED = ['going', 'maybe', 'declined', 'waitlist'] as const;

/**
 * Belegung bis zum Sync mitzählen, sonst stünde neben „Dabei“ noch „0 dabei“. Verbindlich zählt der Server
 * (`occurrence_stats`). Ist kein Platz frei, bleibt die Zahl: Er setzt dann auf die Warteliste oder lehnt ab.
 */
async function countAnswer(tx: Transaction, occurrenceId: string, commitmentId: string, before: string | null, after: CommitmentStatus, guests?: number) {
  const s = await tx.getOptional<Record<(typeof COUNTED)[number] | 'guests', number | null>>('SELECT going, maybe, declined, waitlist, guests FROM occurrence_stats WHERE id = ?', [occurrenceId]);
  const had = before === 'going' ? (await tx.getAll('SELECT id FROM commitment_guest WHERE commitment_id = ?', [commitmentId])).length : 0;
  const has = after === 'going' ? (guests ?? had) : 0;
  if (before === after && had === has) return;
  const next = { going: s?.going ?? 0, maybe: s?.maybe ?? 0, declined: s?.declined ?? 0, waitlist: s?.waitlist ?? 0, guests: Math.max(0, (s?.guests ?? 0) - had) + has };
  for (const k of COUNTED) next[k] = Math.max(0, next[k] - (k === before ? 1 : 0)) + (k === after ? 1 : 0);
  if (after === 'going' && (before !== 'going' || has > had)) {
    const cap = (await tx.getOptional<{ n: number | null }>('SELECT coalesce(o.capacity_override, e.capacity) AS n FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = ?', [occurrenceId]))?.n;
    if (cap && next.going + next.guests > cap) return;
  }
  const values = [next.going, next.maybe, next.declined, next.waitlist, next.guests, occurrenceId];
  if (s) await tx.execute('UPDATE occurrence_stats SET going = ?, maybe = ?, declined = ?, waitlist = ?, guests = ? WHERE id = ?', values);
  else await tx.execute('INSERT INTO occurrence_stats (going, maybe, declined, waitlist, guests, id) VALUES (?, ?, ?, ?, ?, ?)', values);
}

async function writeCommitment(tx: Transaction, me: string, occurrenceId: string, status: CommitmentStatus, forMember?: string, commandId?: string | null): Promise<string> {
  const target = forMember ?? me;
  // Optimistisch: „Dabei“ bleibt „Dabei“, bis der Server ggf. „Warteliste“ daraus macht
  const id = stableId('commitment', occurrenceId, target);
  const existing = await tx.getOptional<{ status: string }>('SELECT status FROM commitment WHERE id = ?', [id]);
  await countAnswer(tx, occurrenceId, id, existing?.status ?? null, status);
  if (existing) {
    await tx.execute('UPDATE commitment SET status = ?, waitlist_pos = NULL, set_by = ?, updated_at = ? WHERE id = ?', [status, me, nowIso(), id]);
  } else {
    await tx.execute('INSERT INTO commitment (id, occurrence_id, member_id, status, set_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
      id,
      occurrenceId,
      target,
      status,
      me,
      nowIso(),
    ]);
  }
  return enqueue(tx, 'commitment.set', { occurrence_id: occurrenceId, status, ...(forMember ? { member_id: forMember } : {}) }, occurrenceId, commandId ?? undefined);
}

/** Gehaltene Antwort (`pending_answer`); `id` ist der Termin, `command_id` fehlt in Zeilen älterer Versionen. */
export interface HeldAnswer {
  id: string;
  status: CommitmentStatus;
  created_at: string;
  command_id: string | null;
}

/** So lange lässt sich eine Antwort auf „Heute“ zurücknehmen. */
export const ANSWER_UNDO_MS = 8000;

/**
 * Antwort auf „Heute“, erst nur auf dem Gerät: Der Server kennt kein Zurück auf „keine Antwort“, ein Command in der
 * Warteschlange lässt sich nicht mehr zurückholen. `commitAnswers` macht daraus die Zusage. Als Zeile statt im Speicher
 * übersteht sie auch Neuladen und einen Neustart. Der Schlüssel des Commands steht schon fest: Beim Schließen der Seite
 * geht sie direkt an den Server (`sendHeld`), und die Warteschlange wiederholt sie danach ohne Wirkung.
 */
export async function holdAnswer(db: AbstractPowerSyncDatabase, occurrenceId: string, status: CommitmentStatus) {
  await db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM pending_answer WHERE id = ?', [occurrenceId]);
    await tx.execute('INSERT INTO pending_answer (id, status, created_at, command_id) VALUES (?, ?, ?, ?)', [occurrenceId, status, nowIso(), uuid7()]);
  });
}

export const undoAnswer = (db: AbstractPowerSyncDatabase, occurrenceId: string) => db.execute('DELETE FROM pending_answer WHERE id = ?', [occurrenceId]);

/**
 * Gehaltene Antworten übernehmen, mit `before` nur ältere; liefert ihre Zahl. Eine spätere eigene Antwort auf der
 * Terminseite gewinnt.
 */
export async function commitAnswers(db: AbstractPowerSyncDatabase, me: string, before?: string): Promise<number> {
  return db.writeTransaction(async (tx) => {
    const held = await tx.getAll<HeldAnswer>(
      'SELECT id, status, created_at, command_id FROM pending_answer WHERE created_at <= ? ORDER BY created_at',
      [before ?? '9999'],
    );
    for (const h of held) {
      const later = await tx.getOptional('SELECT id FROM commitment WHERE id = ? AND set_by = ? AND updated_at > ?', [stableId('commitment', h.id, me), me, h.created_at]);
      if (!later) await writeCommitment(tx, me, h.id, h.status, undefined, h.command_id);
      await tx.execute('DELETE FROM pending_answer WHERE id = ?', [h.id]);
    }
    return held.length;
  });
}

/**
 * Vor dem Schließen der Datenbank (Vereinswechsel): offene Antworten übernehmen und senden. Ohne Netz bleiben sie als
 * Commands liegen und gehen beim nächsten Öffnen raus.
 */
export async function settleAnswers(db: AbstractPowerSyncDatabase, me: string, timeoutMs: number): Promise<void> {
  if (await commitAnswers(db, me).catch(() => 0)) await queueSent(db, timeoutMs).catch(() => false);
}

/** Wartet, bis alle Commands beim Server sind (true), höchstens `timeoutMs` (false: Es liegt noch etwas auf dem Gerät). */
export async function queueSent(db: AbstractPowerSyncDatabase, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if ((await db.getUploadQueueStats()).count <= 0) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Zahl der Änderungen, die nur auf dem Gerät liegen, auch gehaltene Antworten. */
export async function unsentCount(db: AbstractPowerSyncDatabase): Promise<number> {
  return (await db.get<{ n: number }>('SELECT (SELECT count(*) FROM pending_command WHERE settled IS NULL) + (SELECT count(*) FROM pending_answer) AS n')).n;
}

export const attendanceId = (occurrenceId: string, memberId: string): string => stableId('attendance', occurrenceId, memberId);

/**
 * Anwesenheit eintragen oder zurücknehmen (`null`), auch offline: Es zählt der Zeitpunkt der Erfassung. Ziel des
 * Commands ist der Eintrag, nicht der Termin: Sonst stünde bei „Deine Antwort“ „Wird gesendet“.
 */
export async function setAttendance(db: AbstractPowerSyncDatabase, me: string, occurrenceId: string, memberId: string, present: boolean | null): Promise<string> {
  const id = attendanceId(occurrenceId, memberId);
  const at = nowIso();
  return db.writeTransaction(async (tx) => {
    if (present === null) await tx.execute('DELETE FROM attendance WHERE id = ?', [id]);
    else if (await tx.getOptional('SELECT id FROM attendance WHERE id = ?', [id]))
      await tx.execute('UPDATE attendance SET present = ?, set_by = ?, marked_at = ? WHERE id = ?', [present ? 1 : 0, me, at, id]);
    else
      await tx.execute('INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at) VALUES (?, ?, ?, ?, ?, ?)', [
        id,
        occurrenceId,
        memberId,
        present ? 1 : 0,
        me,
        at,
      ]);
    return enqueue(tx, 'attendance.set', { occurrence_id: occurrenceId, member_id: memberId, present, marked_at: at }, id);
  });
}

/** Event-Chat eines Termins: deterministische ID, Gerät und Server erzeugen dieselbe (server/clubforge/chats.py). */
export const eventChatId = (occurrenceId: string): string => stableId('event_chat', occurrenceId);

/** Einzelunterhaltung zweier Personen: gleiche ID für beide Seiten (F-CHAT-06 AK2). */
export const dmId = (a: string, b: string): string => stableId('dm', ...[a, b].sort());

export interface SendOptions {
  replyTo?: string | null;
  mentionIds?: string[];
  mentionAll?: boolean;
  /** Termin, wenn `conversationId` der (noch nicht vorhandene) Event-Chat ist */
  occurrenceId?: string;
  /** Fahrt, wenn `conversationId` der (noch nicht vorhandene) Fahrt-Chat ist */
  rideId?: string;
  /** Neuigkeit, wenn `conversationId` die (noch nicht vorhandene) Kommentar-Unterhaltung ist */
  newsPostId?: string;
  /** Hochgeladene Dateien: gehen mit `message.send` in einem Command an den Server; dann darf der Text leer sein */
  attachments?: UploadResult[];
}

export async function sendMessage(db: AbstractPowerSyncDatabase, me: string, conversationId: string, body: string, opts: SendOptions = {}) {
  const id = uuid7();
  const mentions = [...(opts.mentionIds ?? []), ...(opts.mentionAll ? ['*'] : [])];
  await db.writeTransaction(async (tx) => {
    const now = nowIso();
    if (opts.occurrenceId) {
      // Der Event-Chat entsteht auf dem Server mit der ersten Nachricht; lokal sofort, damit er in der Liste steht
      const conv = await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [conversationId]);
      if (!conv) {
        await tx.execute(
          "INSERT INTO conversation (id, kind, occurrence_id, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'event', ?, 0, 0, ?, '[]', ?)",
          [conversationId, opts.occurrenceId, me, now],
        );
      }
    } else if (opts.rideId) {
      const conv = await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [conversationId]);
      if (!conv) {
        await tx.execute(
          "INSERT INTO conversation (id, kind, ride_id, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'ride', ?, 0, 0, ?, ?, ?)",
          [conversationId, opts.rideId, me, JSON.stringify([me]), now],
        );
      }
    }
    if (opts.newsPostId) {
      const conv = await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [conversationId]);
      if (!conv) {
        await tx.execute(
          "INSERT INTO conversation (id, kind, news_post_id, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'news', ?, 0, 0, ?, '[]', ?)",
          [conversationId, opts.newsPostId, me, now],
        );
      }
    }
    await tx.execute(
      'INSERT INTO message (id, conversation_id, author_id, body, reply_to_id, mention_ids, moderation_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, conversationId, me, body, opts.replyTo ?? null, JSON.stringify(mentions), 'none', now],
    );
    await tx.execute('UPDATE conversation SET last_message_at = ? WHERE id = ?', [now, conversationId]);
    const attached = opts.attachments?.length ? await insertAttachments(tx, me, 'message', id, opts.attachments) : [];
    await enqueue(
      tx,
      'message.send',
      {
        id,
        conversation_id: conversationId,
        body,
        reply_to_id: opts.replyTo ?? null,
        ...(opts.mentionIds?.length ? { mention_ids: opts.mentionIds } : {}),
        ...(opts.mentionAll ? { mention_all: true } : {}),
        ...(opts.occurrenceId ? { occurrence_id: opts.occurrenceId } : {}),
        ...(opts.rideId ? { ride_id: opts.rideId } : {}),
        ...(opts.newsPostId ? { news_post_id: opts.newsPostId } : {}),
        ...(attached.length ? { attachments: attached } : {}),
      },
      id,
    );
  });
  return id;
}

/** Ohne `mentionIds`/`mentionAll` bleiben die Erwähnungen der Nachricht unverändert. */
export async function editMessage(db: AbstractPowerSyncDatabase, id: string, body: string, opts: { mentionIds?: string[]; mentionAll?: boolean } = {}) {
  await db.writeTransaction(async (tx) => {
    const touched = opts.mentionIds !== undefined || opts.mentionAll !== undefined;
    if (touched) {
      const mentions = JSON.stringify([...(opts.mentionIds ?? []), ...(opts.mentionAll ? ['*'] : [])]);
      await tx.execute('UPDATE message SET body = ?, edited_at = ?, mention_ids = ? WHERE id = ?', [body, nowIso(), mentions, id]);
    } else {
      await tx.execute('UPDATE message SET body = ?, edited_at = ? WHERE id = ?', [body, nowIso(), id]);
    }
    await enqueue(
      tx,
      'message.edit',
      { id, body, ...(touched ? { mention_ids: opts.mentionIds ?? [], mention_all: !!opts.mentionAll } : {}) },
      id,
    );
  });
}

export async function deleteMessage(db: AbstractPowerSyncDatabase, me: string, id: string) {
  await db.writeTransaction(async (tx) => {
    await tx.execute("UPDATE message SET deleted_at = ?, deleted_by = ?, body = '' WHERE id = ?", [nowIso(), me, id]);
    await enqueue(tx, 'message.delete', { id }, id);
  });
}

/** Linkvorschau der eigenen Nachricht entfernen; der Link bleibt vermerkt, damit sie beim Bearbeiten nicht wiederkommt. */
export async function removeLinkPreview(db: AbstractPowerSyncDatabase, id: string, url: string) {
  await db.writeTransaction(async (tx) => {
    await tx.execute('UPDATE message SET link_preview = ? WHERE id = ?', [JSON.stringify({ url, off: true }), id]);
    await enqueue(tx, 'message.remove_preview', { id }, id);
  });
}

/** Thema anlegen (F-CHAT-01); die ID erzeugt das Gerät, die Unterhaltung erscheint sofort. */
export async function createTopic(db: AbstractPowerSyncDatabase, me: string, rudelId: string, subject: string, adminsOnlyPost = false) {
  const id = uuid7();
  await db.writeTransaction(async (tx) => {
    await tx.execute(
      "INSERT INTO conversation (id, kind, rudel_id, subject, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'topic', ?, ?, 0, ?, ?, '[]', ?)",
      [id, rudelId, subject, adminsOnlyPost ? 1 : 0, me, nowIso()],
    );
    await enqueue(tx, 'conversation.create_topic', { id, rudel_id: rudelId, subject, admins_only_post: adminsOnlyPost }, id);
  });
  return id;
}

export async function updateConversation(db: AbstractPowerSyncDatabase, payload: CommandPayloads['conversation.update']) {
  await db.writeTransaction(async (tx) => {
    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (payload.subject !== undefined) (sets.push('subject = ?'), args.push(payload.subject));
    if (payload.locked !== undefined) (sets.push('locked = ?'), args.push(payload.locked ? 1 : 0));
    if (payload.admins_only_post !== undefined) (sets.push('admins_only_post = ?'), args.push(payload.admins_only_post ? 1 : 0));
    if (sets.length) await tx.execute(`UPDATE conversation SET ${sets.join(', ')} WHERE id = ?`, [...args, payload.conversation_id]);
    await enqueue(tx, 'conversation.update', payload, payload.conversation_id);
  });
}

/**
 * Direktnachricht beginnen (F-CHAT-06). Mit einer Person: die Einzelunterhaltung (gleiche ID auf beiden Seiten, wird
 * wiederverwendet); mit mehreren: eine neue Gruppe. Die Unterhaltung erscheint sofort, auch offline.
 */
export async function startDirect(db: AbstractPowerSyncDatabase, me: string, others: string[], subject?: string) {
  const id = others.length === 1 ? dmId(me, others[0]) : uuid7();
  await db.writeTransaction(async (tx) => {
    const exists = await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [id]);
    if (exists) return;
    const people = JSON.stringify([me, ...others].sort());
    const title = others.length > 1 && subject?.trim() ? subject.trim() : null;
    await tx.execute(
      "INSERT INTO conversation (id, kind, subject, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'dm', ?, 0, 0, ?, ?, ?)",
      [id, title, me, people, nowIso()],
    );
    await enqueue(tx, 'conversation.create_dm', { id, member_ids: others, ...(title ? { subject: title } : {}) }, id);
  });
  return id;
}

export const addParticipants = (db: AbstractPowerSyncDatabase, conversationId: string, memberIds: string[]) =>
  plain(db, 'conversation.add_participants', { conversation_id: conversationId, member_ids: memberIds }, conversationId);

export const leaveConversation = (db: AbstractPowerSyncDatabase, conversationId: string) =>
  plain(db, 'conversation.leave', { conversation_id: conversationId }, conversationId);

/** Die eigene Lesestand-Zeile; lokal können zwei Zeilen mit unterschiedlicher ID nicht entstehen, weil erst gesucht wird. */
async function upsertParticipant(tx: Transaction, me: string, conversationId: string, set: Record<string, string | number | null>) {
  const row = await tx.getOptional<{ id: string }>('SELECT id FROM conversation_participant WHERE conversation_id = ? AND member_id = ?', [conversationId, me]);
  const cols = Object.keys(set);
  if (row) {
    await tx.execute(`UPDATE conversation_participant SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => set[c]), row.id]);
  } else {
    const all = { notify_level: null, archived: 0, ...set };
    const keys = Object.keys(all);
    await tx.execute(
      `INSERT INTO conversation_participant (id, conversation_id, member_id, ${keys.join(', ')}) VALUES (?, ?, ?, ${keys.map(() => '?').join(', ')})`,
      [stableId('conversation_participant', conversationId, me), conversationId, me, ...keys.map((k) => (all as Record<string, string | number | null>)[k])],
    );
  }
}

/**
 * Unterhaltung als gelesen markieren (F-CHAT-04): bis zur neuesten Nachricht. Nur vorwärts und nur, wenn es etwas
 * zu lesen gibt, damit keine Commands ohne Wirkung entstehen. Der Server nimmt das Maximum (idempotent).
 */
export async function markRead(db: AbstractPowerSyncDatabase, me: string, conversationId: string): Promise<boolean> {
  return db.writeTransaction(async (tx) => {
    const last = await tx.getOptional<{ id: string; created_at: string }>(
      'SELECT id, created_at FROM message WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1',
      [conversationId],
    );
    if (!last) return false;
    const cur = await tx.getOptional<{ last_read_at: string | null }>(
      'SELECT last_read_at FROM conversation_participant WHERE conversation_id = ? AND member_id = ?',
      [conversationId, me],
    );
    if (cur?.last_read_at && cur.last_read_at >= last.created_at) return false;
    await upsertParticipant(tx, me, conversationId, { last_read_message_id: last.id, last_read_at: last.created_at });
    await enqueue(tx, 'conversation.mark_read', { conversation_id: conversationId, last_read_message_id: last.id }, conversationId);
    return true;
  });
}

/** Alles / Nur Erwähnungen / Stumm; null = Standard der Art der Unterhaltung (F-NOT-02 AK2). */
export async function setNotifyLevel(db: AbstractPowerSyncDatabase, me: string, conversationId: string, level: NotifyLevel | null) {
  await db.writeTransaction(async (tx) => {
    await upsertParticipant(tx, me, conversationId, { notify_level: level });
    await enqueue(tx, 'conversation.set_notify_level', { conversation_id: conversationId, level }, conversationId);
  });
}

export async function archiveForMe(db: AbstractPowerSyncDatabase, me: string, conversationId: string, archived: boolean) {
  await db.writeTransaction(async (tx) => {
    await upsertParticipant(tx, me, conversationId, { archived: archived ? 1 : 0 });
    await enqueue(tx, 'conversation.archive_for_me', { conversation_id: conversationId, archived }, conversationId);
  });
}

export async function blockMember(db: AbstractPowerSyncDatabase, me: string, memberId: string) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('member_block', me, memberId);
    const exists = await tx.getOptional('SELECT id FROM member_block WHERE id = ?', [id]);
    if (!exists) await tx.execute('INSERT INTO member_block (id, member_id, blocked_member_id, created_at) VALUES (?, ?, ?, ?)', [id, me, memberId, nowIso()]);
    await enqueue(tx, 'member.block', { member_id: memberId }, memberId);
  });
}

export async function unblockMember(db: AbstractPowerSyncDatabase, me: string, memberId: string) {
  await db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM member_block WHERE member_id = ? AND blocked_member_id = ?', [me, memberId]);
    await enqueue(tx, 'member.unblock', { member_id: memberId }, memberId);
  });
}

/** Entwurf je Unterhaltung, nur lokal (F-CHAT-03 AK11). Leerer Text löscht ihn. */
export async function saveDraft(db: AbstractPowerSyncDatabase, conversationId: string, body: string) {
  await db.writeTransaction(async (tx) => {
    const exists = await tx.getOptional('SELECT id FROM draft WHERE id = ?', [conversationId]);
    if (!body) {
      if (exists) await tx.execute('DELETE FROM draft WHERE id = ?', [conversationId]);
    } else if (exists) await tx.execute('UPDATE draft SET body = ?, updated_at = ? WHERE id = ?', [body, nowIso(), conversationId]);
    else await tx.execute('INSERT INTO draft (id, body, updated_at) VALUES (?, ?, ?)', [conversationId, body, nowIso()]);
  });
}

export const RECENT_SEARCHES = 6;

/** Suchbegriff auf dem Gerät merken; die ältesten über `RECENT_SEARCHES` fallen weg. */
export async function noteSearch(db: AbstractPowerSyncDatabase, term: string) {
  const text = term.trim().slice(0, 80);
  if (text.length < 2) return;
  const id = text.toLowerCase();
  await db.writeTransaction(async (tx) => {
    const exists = await tx.getOptional('SELECT id FROM recent_search WHERE id = ?', [id]);
    if (exists) await tx.execute('UPDATE recent_search SET term = ?, searched_at = ? WHERE id = ?', [text, nowIso(), id]);
    else await tx.execute('INSERT INTO recent_search (id, term, searched_at) VALUES (?, ?, ?)', [id, text, nowIso()]);
    await tx.execute('DELETE FROM recent_search WHERE id NOT IN (SELECT id FROM recent_search ORDER BY searched_at DESC LIMIT ?)', [RECENT_SEARCHES]);
  });
}

export const clearSearches = (db: AbstractPowerSyncDatabase) => db.execute('DELETE FROM recent_search');

/** Hinweis lokal wegklicken bzw. Merker setzen (`dismissed_banner`); als View ohne INSERT OR REPLACE. */
export async function dismissBanner(db: AbstractPowerSyncDatabase, id: string, on = true) {
  await db.writeTransaction(async (tx) => {
    const exists = await tx.getOptional('SELECT id FROM dismissed_banner WHERE id = ?', [id]);
    if (!on) {
      if (exists) await tx.execute('DELETE FROM dismissed_banner WHERE id = ?', [id]);
    } else if (exists) await tx.execute('UPDATE dismissed_banner SET dismissed_at = ? WHERE id = ?', [nowIso(), id]);
    else await tx.execute('INSERT INTO dismissed_banner (id, dismissed_at) VALUES (?, ?)', [id, nowIso()]);
  });
}

/** Gesehene Command-Ergebnisse sind nach einer Woche ohne Nutzen; beim Start aufräumen, sonst wächst die Tabelle. */
export const RESULT_RETENTION_MS = 7 * 24 * 3600 * 1000;

export async function pruneCommandResults(db: AbstractPowerSyncDatabase, now = Date.now()) {
  await db.execute('DELETE FROM command_result WHERE seen = 1 AND created_at < ?', [new Date(now - RESULT_RETENTION_MS).toISOString()]);
}

export async function setReaction(db: AbstractPowerSyncDatabase, me: string, messageId: string, emoji: string, on: boolean) {
  const id = stableId('reaction', messageId, me, emoji);
  await db.writeTransaction(async (tx) => {
    // PowerSync-Tabellen sind Views: kein INSERT OR REPLACE, deshalb erst prüfen
    const exists = await tx.getOptional('SELECT id FROM message_reaction WHERE id = ?', [id]);
    // Höchstens eine Reaktion pro Person: die bisherige gleich lokal entfernen, wie der Server (Migration 0031)
    if (on) await tx.execute('DELETE FROM message_reaction WHERE message_id = ? AND member_id = ? AND id <> ?', [messageId, me, id]);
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

// ---------------------------------------------------------------- Mitfahrten (F-RIDE)

export const ridePassengerId = (rideId: string, memberId: string): string => stableId('ride_passenger', rideId, memberId);

export type RideInput = Omit<CommandPayloads['ride.offer'], 'id' | 'occurrence_id'>;

/**
 * Fahrt anbieten (F-RIDE-01), auch offline: Sie erscheint sofort; lehnt der Server ab (z. B. schon eine aktive Fahrt),
 * nimmt der Sync sie zurück. `commit` sagt zugleich „Dabei“ zu (AK3), als eigener Command wie im Termin.
 */
export async function offerRide(db: AbstractPowerSyncDatabase, me: string, occurrenceId: string, input: RideInput, commit = false): Promise<string> {
  const id = uuid7();
  await db.writeTransaction(async (tx) => {
    await tx.execute(
      "INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, place_id, seats, note, return_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)",
      [id, occurrenceId, me, input.depart_at, input.meeting_point, input.place_id ?? null, input.seats, input.note ?? null, input.return_at ?? null, nowIso()],
    );
    await enqueue(tx, 'ride.offer', { id, occurrence_id: occurrenceId, ...input }, id);
  });
  if (commit) await setCommitment(db, me, occurrenceId, 'going');
  return id;
}

/** Fahrt ändern (F-RIDE-03 AK1); weniger Plätze als Mitfahrende lehnt der Server ab. */
export async function updateRide(db: AbstractPowerSyncDatabase, payload: CommandPayloads['ride.update']) {
  await db.writeTransaction(async (tx) => {
    const { ride_id, ...fields } = payload;
    const cols = Object.keys(fields) as (keyof typeof fields)[];
    if (cols.length) await tx.execute(`UPDATE ride SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => fields[c] ?? null), ride_id]);
    await enqueue(tx, 'ride.update', payload, ride_id);
  });
}

/** Fahrt absagen (F-RIDE-03 AK2): bleibt mit „abgesagt“ sichtbar. */
export async function cancelRide(db: AbstractPowerSyncDatabase, rideId: string, reason: string | null) {
  await db.writeTransaction(async (tx) => {
    await tx.execute("UPDATE ride SET status = 'cancelled', cancel_reason = ?, cancelled_at = ? WHERE id = ?", [reason, nowIso(), rideId]);
    await enqueue(tx, 'ride.cancel', { ride_id: rideId, reason }, rideId);
  });
}

/**
 * Mitfahren (F-RIDE-02 AK2): Der Platz erscheint sofort, vergeben wird er nur auf dem Server. Ist die Fahrt inzwischen
 * voll, lehnt er ab, der Sync nimmt den Platz zurück und die App zeigt den Grund.
 */
export async function joinRide(db: AbstractPowerSyncDatabase, me: string, rideId: string) {
  await db.writeTransaction(async (tx) => {
    const id = ridePassengerId(rideId, me);
    if (!(await tx.getOptional('SELECT id FROM ride_passenger WHERE id = ?', [id]))) {
      await tx.execute('INSERT INTO ride_passenger (id, ride_id, member_id, joined_at) VALUES (?, ?, ?, ?)', [id, rideId, me, nowIso()]);
      await tx.execute('UPDATE ride SET taken = taken + 1 WHERE id = ?', [rideId]);
    }
    await enqueue(tx, 'ride.join', { ride_id: rideId }, rideId);
  });
}

export async function leaveRide(db: AbstractPowerSyncDatabase, me: string, rideId: string) {
  await db.writeTransaction(async (tx) => {
    await dropPassenger(tx, rideId, me);
    await enqueue(tx, 'ride.leave', { ride_id: rideId }, rideId);
  });
}

export async function removePassenger(db: AbstractPowerSyncDatabase, rideId: string, memberId: string) {
  await db.writeTransaction(async (tx) => {
    await dropPassenger(tx, rideId, memberId);
    await enqueue(tx, 'ride.remove_passenger', { ride_id: rideId, member_id: memberId }, rideId);
  });
}

/** Mitfahrende:n lokal austragen; die Belegung (`ride.taken`) zählt der Server, bis zum Sync hier mit. */
async function dropPassenger(tx: Transaction, rideId: string, memberId: string) {
  const id = ridePassengerId(rideId, memberId);
  if (!(await tx.getOptional('SELECT id FROM ride_passenger WHERE id = ?', [id]))) return;
  await tx.execute('DELETE FROM ride_passenger WHERE id = ?', [id]);
  await tx.execute('UPDATE ride SET taken = max(taken - 1, 0) WHERE id = ?', [rideId]);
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

/** Terminvorschau der Gruppe an/aus (Migration 0032); lokal sofort, der Server prüft Recht und Sichtbarkeit. */
export async function setRudelPreview(db: AbstractPowerSyncDatabase, rudelId: string, on: boolean) {
  return db.writeTransaction(async (tx) => {
    await tx.execute('UPDATE rudel SET preview_events = ? WHERE id = ?', [on ? 1 : 0, rudelId]);
    return enqueue(tx, 'rudel.update', { rudel_id: rudelId, preview_events: on }, rudelId);
  });
}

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

// ---------------------------------------------------------------- Profil (F-MEM)

/** Wert in der Form, in der er gespeichert wird (Text getrimmt, Instagram ohne @, Link ohne Parameter). */
export function profileValue(field: AnyProfileField, input: FieldInput): unknown {
  if (field === 'address') return Object.fromEntries(Object.entries(input as Address).flatMap(([k, v]) => (v?.trim() ? [[k, v.trim()]] : [])));
  if (typeof input !== 'string') return input;
  const text = input.trim();
  if (field === 'strava') {
    const u = new URL(text.includes('//') ? text : `https://${text}`);
    return `https://www.strava.com${u.pathname.replace(/\/$/, '')}`;
  }
  if (field === 'instagram') {
    const name = text.includes('instagram.com') ? (new URL(text.includes('//') ? text : `https://${text}`).pathname.split('/').filter(Boolean)[0] ?? '') : text;
    return name.replace(/^@/, '');
  }
  return text;
}

/** Eigenes Feld setzen: erscheint sofort lokal, der Server prüft und protokolliert eine geänderte Freigabe. */
export async function setProfileField(
  db: AbstractPowerSyncDatabase,
  me: string,
  field: AnyProfileField,
  input: FieldInput,
  visibility?: ProfileVisibility,
) {
  const value = profileValue(field, input);
  await db.writeTransaction(async (tx) => {
    const id = stableId('profile_field', me, field);
    const row = await tx.getOptional<{ visibility: string }>('SELECT visibility FROM member_profile_field WHERE id = ?', [id]);
    if (row) {
      await tx.execute('UPDATE member_profile_field SET value = ?, visibility = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(value),
        visibility ?? row.visibility,
        nowIso(),
        id,
      ]);
    } else {
      await tx.execute(
        'INSERT INTO member_profile_field (id, member_id, field, value, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, me, field, JSON.stringify(value), visibility ?? 'nobody', nowIso(), nowIso()],
      );
    }
    await enqueue(tx, 'profile.set_field', { field, value, ...(visibility ? { visibility } : {}) }, id);
  });
}

/** Nur die Freigabe eines vorhandenen Feldes ändern. */
export async function setProfileVisibility(db: AbstractPowerSyncDatabase, me: string, field: AnyProfileField, visibility: ProfileVisibility) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('profile_field', me, field);
    await tx.execute('UPDATE member_profile_field SET visibility = ?, updated_at = ? WHERE id = ?', [visibility, nowIso(), id]);
    await enqueue(tx, 'profile.set_field', { field, visibility }, id);
  });
}

export async function clearProfileField(db: AbstractPowerSyncDatabase, me: string, field: AnyProfileField) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('profile_field', me, field);
    await tx.execute('DELETE FROM member_profile_field WHERE id = ?', [id]);
    await enqueue(tx, 'profile.clear_field', { field }, id);
  });
}

export async function setDisplayName(db: AbstractPowerSyncDatabase, me: string, displayName: string) {
  const name = displayName.trim();
  await db.writeTransaction(async (tx) => {
    await tx.execute('UPDATE member SET display_name = ? WHERE id = ?', [name, me]);
    await tx.execute('UPDATE sync_member_public SET display_name = ? WHERE id = ?', [name, me]);
    await enqueue(tx, 'profile.set_display_name', { display_name: name }, me);
  });
}

// ---------------------------------------------------------------- Benachrichtigungen (F-NOT)

const flag = (v: boolean | null): number | null => (v === null ? null : v ? 1 : 0);

/** Schreibt die Zeile je Ereignistyp (nur Abweichungen; alles null = Zeile weg) und den Command dazu. */
async function writeNotificationPref(tx: Transaction, me: string, eventType: string, pref: ChannelPref) {
  const id = stableId('notification_pref', me, eventType);
  if (pref.push === null && pref.mail === null && pref.bell === null) {
    await tx.execute('DELETE FROM notification_pref WHERE id = ?', [id]);
  } else if (await tx.getOptional('SELECT id FROM notification_pref WHERE id = ?', [id])) {
    await tx.execute('UPDATE notification_pref SET push = ?, mail = ?, bell = ?, updated_at = ? WHERE id = ?', [
      flag(pref.push),
      flag(pref.mail),
      flag(pref.bell),
      nowIso(),
      id,
    ]);
  } else {
    await tx.execute(
      'INSERT INTO notification_pref (id, member_id, event_type, push, mail, bell, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, me, eventType, flag(pref.push), flag(pref.mail), flag(pref.bell), nowIso()],
    );
  }
  await enqueue(tx, 'notification_pref.set', { event_type: eventType, ...pref }, id);
}

/** Alle drei Kanäle eines Ereignistyps auf den Standard der Regel-Matrix zurück. */
export const resetNotificationPref = (db: AbstractPowerSyncDatabase, me: string, eventType: string) =>
  db.writeTransaction((tx) => writeNotificationPref(tx, me, eventType, { push: null, mail: null, bell: null }));

/**
 * Einen Kanal umschalten. Der aktuelle Stand wird in der Transaktion gelesen (nicht aus dem letzten Rendern), damit zwei
 * schnelle Klicks nacheinander beide wirken. Entspricht der neue Wert dem Standard, wird die Abweichung gelöscht.
 */
export async function toggleNotificationChannel(
  db: AbstractPowerSyncDatabase,
  me: string,
  rule: { key: string; push: boolean; mail: boolean; bell: boolean },
  channel: 'push' | 'mail' | 'bell',
) {
  await db.writeTransaction(async (tx) => {
    const row = await tx.getOptional<{ push: number | null; mail: number | null; bell: number | null }>(
      'SELECT push, mail, bell FROM notification_pref WHERE id = ?',
      [stableId('notification_pref', me, rule.key)],
    );
    const own = (c: 'push' | 'mail' | 'bell'): boolean | null => (row?.[c] === null || row?.[c] === undefined ? null : row[c] === 1);
    const pref: ChannelPref = { push: own('push'), mail: own('mail'), bell: own('bell') };
    const next = !(pref[channel] ?? rule[channel]);
    pref[channel] = next === rule[channel] ? null : next;
    await writeNotificationPref(tx, me, rule.key, pref);
  });
}

/**
 * Stufe wählen: ersetzt die Abweichungen aller Regeln in `matrix` in einer Transaktion, ein Command je geänderter Regel.
 * Der Stand wird in der Transaktion gelesen, wie bei `toggleNotificationChannel`. Rückgabe: Zahl der Änderungen.
 */
export async function setNotificationLevel(db: AbstractPowerSyncDatabase, me: string, matrix: MatrixRow[], level: NotificationLevel): Promise<number> {
  return db.writeTransaction(async (tx) => {
    const prefs: PrefRow[] = [];
    for (const r of matrix) {
      const row = await tx.getOptional<PrefRow>('SELECT event_type, push, mail, bell FROM notification_pref WHERE id = ?', [stableId('notification_pref', me, r.key)]);
      if (row) prefs.push(row);
    }
    const changes = levelChanges(matrix, prefs, level);
    for (const c of changes) await writeNotificationPref(tx, me, c.key, c.pref);
    return changes.length;
  });
}

/** Ruhezeit (F-NOT-04), Uhrzeiten als HH:MM in der Vereinszeit. */
export async function setQuietHours(db: AbstractPowerSyncDatabase, me: string, enabled: boolean, start: string, end: string) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('member_setting', me);
    if (await tx.getOptional('SELECT id FROM member_setting WHERE id = ?', [id])) {
      await tx.execute('UPDATE member_setting SET quiet_enabled = ?, quiet_from = ?, quiet_to = ?, updated_at = ? WHERE id = ?', [
        enabled ? 1 : 0,
        start,
        end,
        nowIso(),
        id,
      ]);
    } else {
      await tx.execute(
        'INSERT INTO member_setting (id, member_id, quiet_enabled, quiet_from, quiet_to, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, me, enabled ? 1 : 0, start, end, nowIso()],
      );
    }
    await enqueue(tx, 'notification_quiet_hours.set', { enabled, start, end }, id);
  });
}

/** „Neue Themen dieses Rudels abonnieren“ (F-NOT-02 AK3). */
export async function setRudelNotificationPref(db: AbstractPowerSyncDatabase, me: string, rudelId: string, subscribeNewTopics: boolean) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('rudel_notification_pref', me, rudelId);
    if (await tx.getOptional('SELECT id FROM rudel_notification_pref WHERE id = ?', [id])) {
      await tx.execute('UPDATE rudel_notification_pref SET subscribe_new_topics = ?, updated_at = ? WHERE id = ?', [
        subscribeNewTopics ? 1 : 0,
        nowIso(),
        id,
      ]);
    } else {
      await tx.execute(
        'INSERT INTO rudel_notification_pref (id, member_id, rudel_id, subscribe_new_topics, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, me, rudelId, subscribeNewTopics ? 1 : 0, nowIso()],
      );
    }
    await enqueue(tx, 'rudel_notification_pref.set', { rudel_id: rudelId, subscribe_new_topics: subscribeNewTopics }, rudelId);
  });
}

/**
 * Neue Termine der Serie melden und/oder Erinnerungsvorlauf ändern (F-NOT-02 AK4); beides auf Standard = Zeile weg.
 * Was nicht angegeben ist, bleibt wie es lokal gerade steht (in der Transaktion gelesen, siehe toggleNotificationChannel).
 */
export async function setEventNotificationPref(
  db: AbstractPowerSyncDatabase,
  me: string,
  eventId: string,
  patch: { notifyNewOccurrences?: boolean; reminderMin?: number | null },
) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('event_notification_pref', me, eventId);
    const row = await tx.getOptional<{ notify_new_occurrences: number | null; reminder_min: number | null }>(
      'SELECT notify_new_occurrences, reminder_min FROM event_notification_pref WHERE id = ?',
      [id],
    );
    const notifyNew = patch.notifyNewOccurrences ?? row?.notify_new_occurrences === 1;
    const reminderMin = patch.reminderMin !== undefined ? patch.reminderMin : (row?.reminder_min ?? null);
    if (!notifyNew && reminderMin === null) {
      await tx.execute('DELETE FROM event_notification_pref WHERE id = ?', [id]);
    } else if (row) {
      await tx.execute('UPDATE event_notification_pref SET notify_new_occurrences = ?, reminder_min = ?, updated_at = ? WHERE id = ?', [
        notifyNew ? 1 : 0,
        reminderMin,
        nowIso(),
        id,
      ]);
    } else {
      await tx.execute(
        'INSERT INTO event_notification_pref (id, member_id, event_id, notify_new_occurrences, reminder_min, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, me, eventId, notifyNew ? 1 : 0, reminderMin, nowIso()],
      );
    }
    await enqueue(tx, 'event_notification_pref.set', { event_id: eventId, notify_new_occurrences: notifyNew, reminder_min: reminderMin }, eventId);
  });
}

/** Glocken-Einträge (einen oder ein Bündel) als gelesen markieren; schon gelesene bleiben ohne Command. */
export async function markNotificationsRead(db: AbstractPowerSyncDatabase, ids: readonly string[]): Promise<number> {
  return db.writeTransaction(async (tx) => {
    let n = 0;
    for (const id of ids) {
      if (!(await tx.getOptional('SELECT id FROM notification WHERE id = ? AND read_at IS NULL', [id]))) continue;
      await tx.execute('UPDATE notification SET read_at = ? WHERE id = ?', [nowIso(), id]);
      await enqueue(tx, 'notification.mark_read', { notification_id: id }, id);
      n += 1;
    }
    return n;
  });
}

/** „Alle als gelesen markieren“: bis zum neuesten Eintrag, den die Person gesehen hat. */
export async function markAllNotificationsRead(db: AbstractPowerSyncDatabase, me: string): Promise<boolean> {
  return db.writeTransaction(async (tx) => {
    const newest = await tx.getOptional<{ at: string | null }>('SELECT max(created_at) AS at FROM notification WHERE read_at IS NULL');
    if (!newest?.at) return false;
    await tx.execute('UPDATE notification SET read_at = ? WHERE read_at IS NULL', [nowIso()]);
    await enqueue(tx, 'notification.mark_all_read', { up_to: newest.at }, me);
    return true;
  });
}

/**
 * Das Gerät meldet, dass die Person den Hinweis zu diesen Ergebnissen gesehen hat (Toast bei geöffneter App). Der
 * Server schickt dann keinen Push und keine Mail mehr dazu und setzt die Glocke auf gelesen (SEEN_GRACE, Issue #7).
 * Höchstens 50 IDs je Command; ohne IDs passiert nichts.
 */
export async function reportResultsSeen(db: AbstractPowerSyncDatabase, ids: string[]): Promise<boolean> {
  const unique = [...new Set(ids)].slice(0, 50);
  if (!unique.length) return false;
  await db.writeTransaction(async (tx) => {
    await enqueue(tx, 'command.seen', { ids: unique }, unique[0]);
  });
  return true;
}

/** Gast einer Zusage: feste ID je Platz, Gerät und Server erzeugen dieselbe (server/clubforge/commands.py: guest_id). */
export const guestId = (occurrenceId: string, hostId: string, pos: number): string => stableId('commitment_guest', occurrenceId, hostId, String(pos));

/**
 * Gäste zur eigenen Zusage setzen (F-RSVP-04): ersetzt die Liste, mit „Dabei“. Optimistisch lokal; ob Platz ist,
 * entscheidet der Server (sonst bleibt die Zusage ohne die neuen Gäste und ein Hinweis erscheint).
 */
export async function setGuests(db: AbstractPowerSyncDatabase, me: string, occurrenceId: string, guests: GuestInput[]): Promise<string> {
  return db.writeTransaction(async (tx) => {
    const commitmentId = stableId('commitment', occurrenceId, me);
    // Nur zur bestehenden Zusage: Ob die Person selbst dabei ist, ändert sich lokal hier nicht
    const mine = await tx.getOptional<{ status: string }>('SELECT status FROM commitment WHERE id = ?', [commitmentId]);
    if (mine?.status === 'going') await countAnswer(tx, occurrenceId, commitmentId, 'going', 'going', guests.length);
    await tx.execute('DELETE FROM commitment_guest WHERE commitment_id = ?', [commitmentId]);
    for (const [pos, g] of guests.entries()) {
      await tx.execute(
        'INSERT INTO commitment_guest (id, occurrence_id, commitment_id, host_member_id, pos, name, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [guestId(occurrenceId, me, pos), occurrenceId, commitmentId, me, pos, g.name, g.note ?? null],
      );
    }
    return enqueue(tx, 'commitment.set', { occurrence_id: occurrenceId, status: 'going', guests: guests.map((g) => ({ name: g.name, note: g.note ?? null })) }, occurrenceId);
  });
}

// ------------------------------------------------------------------ Umfragen (F-POLL)

export type PollInput = Omit<CommandPayloads['poll.create'], 'id' | 'conversation_id' | 'occurrence_id' | 'options'> & {
  options: Omit<PollOptionInput, 'id'>[];
};

async function insertOption(tx: Transaction, pollId: string, me: string, o: PollOptionInput, sort: number) {
  await tx.execute(
    'INSERT INTO poll_option (id, poll_id, label, starts_at, ends_at, all_day, sort, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [o.id, pollId, o.label, o.starts_at, o.ends_at, o.all_day ? 1 : 0, sort, me, nowIso()],
  );
}

/**
 * Umfrage anlegen (F-POLL-01/02): Nachricht und Umfrage erscheinen sofort, auch offline. Wie bei Nachrichten entsteht ein
 * noch fehlender Event-Chat auf dem Server (`occurrenceId`).
 */
export async function createPoll(db: AbstractPowerSyncDatabase, me: string, conversationId: string, input: PollInput, chat: Pick<SendOptions, 'occurrenceId' | 'rideId'> = {}) {
  const { occurrenceId, rideId } = chat;
  const id = uuid7();
  const options = input.options.map((o) => ({ ...o, id: uuid7() }));
  const question = input.question.trim();
  await db.writeTransaction(async (tx) => {
    const now = nowIso();
    if (occurrenceId && !(await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [conversationId]))) {
      await tx.execute(
        "INSERT INTO conversation (id, kind, occurrence_id, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'event', ?, 0, 0, ?, '[]', ?)",
        [conversationId, occurrenceId, me, now],
      );
    } else if (rideId && !(await tx.getOptional('SELECT id FROM conversation WHERE id = ?', [conversationId]))) {
      await tx.execute(
        "INSERT INTO conversation (id, kind, ride_id, locked, admins_only_post, created_by, participant_ids, created_at) VALUES (?, 'ride', ?, 0, 0, ?, ?, ?)",
        [conversationId, rideId, me, JSON.stringify([me]), now],
      );
    }
    await tx.execute(
      "INSERT INTO message (id, conversation_id, author_id, body, mention_ids, moderation_state, created_at) VALUES (?, ?, ?, ?, '[]', 'none', ?)",
      [id, conversationId, me, question, now],
    );
    await tx.execute('UPDATE conversation SET last_message_at = ? WHERE id = ?', [now, conversationId]);
    await tx.execute(
      'INSERT INTO poll (id, conversation_id, created_by, kind, question, multi, allow_add_options, anonymous, results_visibility, deadline, closed_at, remind_before_deadline, secret, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)',
      [id, conversationId, me, input.kind, question, input.multi ? 1 : 0, input.allow_add_options ? 1 : 0, input.anonymous ? 1 : 0, input.results_visibility, input.deadline, input.remind_before_deadline ? 1 : 0, input.secret ? 1 : 0, now],
    );
    for (const [i, o] of options.entries()) await insertOption(tx, id, me, o, i);
    await enqueue(tx, 'poll.create', { ...input, question, options, id, conversation_id: conversationId, ...(occurrenceId ? { occurrence_id: occurrenceId } : {}), ...(rideId ? { ride_id: rideId } : {}) }, id);
  });
  return id;
}

/**
 * Abstimmen (F-POLL-01 AK4, F-POLL-02 AK2): die vollständige Auswahl ersetzt die eigene bisherige. Optimistisch: eigene
 * Stimmen und, falls auf dem Gerät, die Zahlen; der Server rechnet sie verbindlich neu. Offline möglich.
 */
export async function votePoll(db: AbstractPowerSyncDatabase, me: string, pollId: string, choices: { option_id: string; answer: PollAnswer }[]) {
  await db.writeTransaction(async (tx) => {
    const own = await tx.getAll<{ id: string; option_id: string; answer: PollAnswer }>('SELECT id, option_id, answer FROM poll_vote WHERE poll_id = ? AND member_id = ?', [pollId, me]);
    const before = Object.fromEntries(own.map((v) => [v.option_id, v.answer]));
    const after = Object.fromEntries(choices.map((c) => [c.option_id, c.answer]));
    for (const v of own) if (!(v.option_id in after)) await tx.execute('DELETE FROM poll_vote WHERE id = ?', [v.id]);
    for (const c of choices) {
      if (!(c.option_id in before)) {
        await tx.execute('INSERT INTO poll_vote (id, poll_id, option_id, member_id, answer, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
          pollVoteId(pollId, me, c.option_id),
          pollId,
          c.option_id,
          me,
          c.answer,
          nowIso(),
        ]);
      } else if (before[c.option_id] !== c.answer) {
        await tx.execute('UPDATE poll_vote SET answer = ?, updated_at = ? WHERE id = ?', [c.answer, nowIso(), pollVoteId(pollId, me, c.option_id)]);
      }
    }
    const result = await tx.getOptional<{ counts: string; voters: number }>('SELECT counts, voters FROM poll_result WHERE id = ?', [pollId]);
    if (result) {
      const next = applyVote(parseCounts(result.counts), result.voters, before, after);
      await tx.execute('UPDATE poll_result SET counts = ?, voters = ? WHERE id = ?', [JSON.stringify(next.counts), next.voters, pollId]);
    }
    await enqueue(tx, 'poll.vote', { poll_id: pollId, choices }, pollId);
  });
}

/** Option ergänzen (F-POLL-01 AK1), wenn die Umfrage es erlaubt; erscheint sofort am Ende der Liste. */
export async function addPollOption(db: AbstractPowerSyncDatabase, me: string, pollId: string, option: Omit<PollOptionInput, 'id'>) {
  const full = { ...option, id: uuid7() };
  await db.writeTransaction(async (tx) => {
    const last = await tx.getOptional<{ n: number | null }>('SELECT max(sort) AS n FROM poll_option WHERE poll_id = ?', [pollId]);
    await insertOption(tx, pollId, me, full, (last?.n ?? -1) + 1);
    await enqueue(tx, 'poll.add_option', { poll_id: pollId, option: full }, pollId);
  });
  return full.id;
}

/**
 * Melden (F-CHAT-08 AK2), auch offline: Die eigene Meldung steht sofort lokal und klappt den Inhalt für mich zu; mit
 * „außerdem blockieren“ auch die Blockade. Die Blockade geht als eigenes `member.block`, damit sie auch gilt, wenn der
 * Server die Meldung ablehnt (Tageslimit). Gibt die ID des `report.create` zurück: Der Dialog wartet auf dessen Ergebnis.
 */
export async function reportContent(
  db: AbstractPowerSyncDatabase,
  me: string,
  input: { targetType: ReportTargetType; targetId: string; reason: ReportReason; comment?: string; block?: boolean; authorId?: string | null },
) {
  const id = reportId(input.targetType, input.targetId, me);
  return db.writeTransaction(async (tx) => {
    if (!(await tx.getOptional('SELECT id FROM report WHERE id = ?', [id]))) {
      await tx.execute(
        "INSERT INTO report (id, target_type, target_id, reporter_id, reason, status, outcome, created_at) VALUES (?, ?, ?, ?, ?, 'open', NULL, ?)",
        [id, input.targetType, input.targetId, me, input.reason, nowIso()],
      );
    }
    if (input.block && input.authorId && input.authorId !== me) {
      const bid = stableId('member_block', me, input.authorId);
      if (!(await tx.getOptional('SELECT id FROM member_block WHERE id = ?', [bid])))
        await tx.execute('INSERT INTO member_block (id, member_id, blocked_member_id, created_at) VALUES (?, ?, ?, ?)', [bid, me, input.authorId, nowIso()]);
      await enqueue(tx, 'member.block', { member_id: input.authorId }, input.authorId);
    }
    const comment = input.comment?.trim();
    return enqueue(
      tx,
      'report.create',
      { target_type: input.targetType, target_id: input.targetId, reason: input.reason, ...(comment ? { comment } : {}) },
      id,
    );
  });
}

/** Verhaltensregeln bestätigen (AK10), auch offline. */
export async function acceptRules(db: AbstractPowerSyncDatabase, me: string, version: number) {
  await db.writeTransaction(async (tx) => {
    const id = rulesAcceptanceId(me, version);
    if (!(await tx.getOptional('SELECT id FROM rules_acceptance WHERE id = ?', [id])))
      await tx.execute('INSERT INTO rules_acceptance (id, member_id, rules_version, accepted_at) VALUES (?, ?, ?, ?)', [id, me, version, nowIso()]);
    await enqueue(tx, 'rules.accept', { version }, id);
  });
}

// ---------------------------------------------------------------- Neuigkeiten (F-NEWS)

/** Kommentare zu einer Neuigkeit: deterministische ID wie der Event-Chat (server/clubforge/chats.py). */
export const newsChatId = (newsPostId: string): string => stableId('news_chat', newsPostId);

/** Reaktion auf eine Neuigkeit (offline, F-NEWS-02 AK2); die ID rechnen Gerät und Server gleich. */
export async function setNewsReaction(db: AbstractPowerSyncDatabase, me: string, newsPostId: string, emoji: string, on: boolean) {
  const id = stableId('news_reaction', newsPostId, me, emoji);
  await db.writeTransaction(async (tx) => {
    const exists = await tx.getOptional('SELECT id FROM news_reaction WHERE id = ?', [id]);
    if (on) await tx.execute('DELETE FROM news_reaction WHERE news_post_id = ? AND member_id = ? AND id <> ?', [newsPostId, me, id]);
    if (on && !exists) {
      await tx.execute('INSERT INTO news_reaction (id, news_post_id, member_id, emoji, created_at) VALUES (?, ?, ?, ?, ?)', [
        id,
        newsPostId,
        me,
        emoji,
        nowIso(),
      ]);
    } else if (!on) {
      await tx.execute('DELETE FROM news_reaction WHERE id = ?', [id]);
    }
    await enqueue(tx, 'news.set_reaction', { news_post_id: newsPostId, emoji, on }, newsPostId);
  });
}

// ---------------------------------------------------------------- Mail-Zusammenfassung und Onboarding (F-NOT-01, F-AUTH-04)

async function upsertSetting(tx: Transaction, me: string, column: 'digest' | 'onboarded_at' | 'locale', value: string) {
  const id = stableId('member_setting', me);
  if (await tx.getOptional('SELECT id FROM member_setting WHERE id = ?', [id])) {
    await tx.execute(`UPDATE member_setting SET ${column} = ?, updated_at = ? WHERE id = ?`, [value, nowIso(), id]);
  } else {
    // Standardwerte wie auf dem Server (Ruhezeit 22–7 an, Digest wöchentlich, Sprache ungesetzt)
    await tx.execute(
      `INSERT INTO member_setting (id, member_id, quiet_enabled, quiet_from, quiet_to, digest, onboarded_at, locale, updated_at) VALUES (?, ?, 1, '22:00', '07:00', ?, ?, ?, ?)`,
      [id, me, column === 'digest' ? value : DIGEST_DEFAULT, column === 'onboarded_at' ? value : null, column === 'locale' ? value : null, nowIso()],
    );
  }
}

/** Häufigkeit der Mail-Zusammenfassung setzen, auch offline. */
export async function setDigest(db: AbstractPowerSyncDatabase, me: string, frequency: DigestFrequency) {
  await db.writeTransaction(async (tx) => {
    await upsertSetting(tx, me, 'digest', frequency);
    await enqueue(tx, 'notification_digest.set', { frequency }, stableId('member_setting', me));
  });
}

/** Onboarding als erledigt merken (auch beim Überspringen), auch offline. */
export async function finishOnboarding(db: AbstractPowerSyncDatabase, me: string) {
  await db.writeTransaction(async (tx) => {
    await upsertSetting(tx, me, 'onboarded_at', nowIso());
    await enqueue(tx, 'onboarding.done', {}, stableId('member_setting', me));
  });
}

/** Hinweise, die sich je Person dauerhaft wegklicken lassen (Server: `notify_cmds.DISMISSIBLE_HINTS`). */
export const DISMISSIBLE_HINTS = ['hint:calendar-groups', 'hint:home-nav', 'hint:read-receipts', 'hint:setup'] as const;
/** Wo Kalender, Gruppen und Mitglieder stehen (einmalig auf „Heute“). */
export const HOME_NAV_HINT = 'hint:home-nav' satisfies DismissibleHint;
/** Lesebestätigung ist neu und an (einmalig auf „Heute“). */
export const RECEIPTS_HINT = 'hint:read-receipts' satisfies DismissibleHint;
/** „Heute“: Bild oder Benachrichtigungen fehlen noch */
export const SETUP_HINT = 'hint:setup' satisfies DismissibleHint;
/** Hinweis zum eigenen Profilbild (F-MEM-04 AK4), je Bild; gemerkt wird nur der zum letzten. */
export const photoHint = (attachmentId: string) => `hint:photo:${attachmentId}` as const;
export type DismissibleHint = (typeof DISMISSIBLE_HINTS)[number] | ReturnType<typeof photoHint>;

/** Liste aus `member_setting.dismissed_hints` (JSON-Text); Unlesbares zählt als leer. */
export function parseDismissedHints(raw: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Hinweis dauerhaft wegklicken, auch offline: lokal sofort, der Server merkt es sich für alle Geräte. */
export async function dismissHint(db: AbstractPowerSyncDatabase, me: string, key: DismissibleHint) {
  await db.writeTransaction(async (tx) => {
    const id = stableId('member_setting', me);
    const row = await tx.getOptional<{ dismissed_hints: string | null }>('SELECT dismissed_hints FROM member_setting WHERE id = ?', [id]);
    const hints = parseDismissedHints(row?.dismissed_hints).filter((h) => h === key || !key.startsWith('hint:photo:') || !h.startsWith('hint:photo:'));
    if (!hints.includes(key)) hints.push(key);
    if (row) {
      await tx.execute('UPDATE member_setting SET dismissed_hints = ?, updated_at = ? WHERE id = ?', [JSON.stringify(hints), nowIso(), id]);
    } else {
      // Standardwerte wie auf dem Server (Ruhezeit 22–7 an, Digest wöchentlich, Sprache ungesetzt)
      await tx.execute(
        `INSERT INTO member_setting (id, member_id, quiet_enabled, quiet_from, quiet_to, digest, onboarded_at, locale, dismissed_hints, updated_at) VALUES (?, ?, 1, '22:00', '07:00', ?, NULL, NULL, ?, ?)`,
        [id, me, DIGEST_DEFAULT, JSON.stringify(hints), nowIso()],
      );
    }
    await enqueue(tx, 'hint.dismiss', { key }, id);
  });
}

/** Sprache festlegen, auch offline. NULL gibt es hier nicht: eine Wahl ist immer de oder en. */
export async function setMemberLocale(db: AbstractPowerSyncDatabase, me: string, locale: 'de' | 'en') {
  await db.writeTransaction(async (tx) => {
    await upsertSetting(tx, me, 'locale', locale);
    await enqueue(tx, 'member_locale.set', { locale }, stableId('member_setting', me));
  });
}

// ---------------------------------------------------------------- Integrationen (SPEC-plattform § 4.4)

/** Knopf einer Karte oder eines Abschnitts drücken, auch offline: der Server schickt die Aktion an die Integration. */
export async function extAction(db: AbstractPowerSyncDatabase, recordId: string, action: string): Promise<string> {
  let id = '';
  await db.writeTransaction(async (tx) => {
    id = await enqueue(tx, 'ext.action', { record_id: recordId, action }, recordId);
  });
  return id;
}

/** Entwurf eines Plugin-Formulars merken, nur lokal; ohne Eingaben löschen. Unbeantwortete Einsendungen bleiben liegen. */
export async function savePluginDraft(db: AbstractPowerSyncDatabase, id: string, values: FormValues) {
  await db.writeTransaction(async (tx) => {
    const { sent } = await readPluginDraft(tx, id);
    await writePluginDraft(tx, id, { values: Object.values(values).some((v) => v.trim()) ? values : {}, sent });
  });
}

/**
 * Formular eines Plugins absenden, auch offline. Mit `draft` bleiben die Eingaben bis zur Antwort des Servers liegen, damit
 * sie nach einer Ablehnung nicht verloren sind.
 */
export async function extSubmit(db: AbstractPowerSyncDatabase, input: ExtSubmit, draft?: { id: string; values: FormValues }): Promise<string> {
  return db.writeTransaction(async (tx) => {
    const at = nowIso();
    await tx.execute(
      'INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [input.id, input.plugin, input.collection, input.id, input.owner_type, input.owner_id, JSON.stringify(input.data), at, at],
    );
    // Sofort als eigener erkennbar, auch bevor der Sync ihn bestätigt
    await tx.execute('INSERT INTO extension_record_own (id, created_at) VALUES (?, ?)', [input.id, at]);
    const command = await enqueue(tx, 'ext.submit', input, input.id);
    if (draft) await writePluginDraft(tx, draft.id, { values: {}, sent: [...(await readPluginDraft(tx, draft.id)).sent, { command, values: draft.values }] });
    return command;
  });
}

/**
 * Eigenen Datensatz eines Plugins löschen, auch offline und auch, wenn sein `ext.submit` noch wartet (die Queue hält die
 * Reihenfolge). Lehnt der Server die Einsendung dann ab, kommen ihre Eingaben nicht mehr ins Formular zurück.
 */
export async function extDelete(db: AbstractPowerSyncDatabase, input: CommandPayloads['ext.delete']): Promise<string> {
  return db.writeTransaction(async (tx) => {
    const waiting = await tx.getOptional<{ id: string }>("SELECT id FROM pending_command WHERE name = 'ext.submit' AND target_id = ? AND settled IS NULL", [input.id]);
    if (waiting)
      for (const d of await tx.getAll<{ id: string }>('SELECT id FROM draft WHERE instr(body, ?) > 0', [waiting.id])) {
        const { values, sent } = await readPluginDraft(tx, d.id);
        await writePluginDraft(tx, d.id, { values, sent: sent.filter((s) => s.command !== waiting.id) });
      }
    await tx.execute('DELETE FROM extension_record WHERE id = ?', [input.id]);
    await tx.execute('DELETE FROM extension_record_own WHERE id = ?', [input.id]);
    return enqueue(tx, 'ext.delete', input, input.id);
  });
}

/**
 * Hochgeladene Dateien an einen Besitzer hängen: je Datei ein `attachment.add` in der Reihenfolge der Liste. Wer zuvor
 * eine Nachricht sendet, ruft das danach auf, damit die Queue Nachricht vor Anhang abarbeitet. Lokal erscheinen die
 * Anhänge sofort (ohne Strecke; die kommt mit dem Sync). Ein Profil- oder Gruppenbild (`member`, `rudel`) ersetzt das
 * bisherige.
 */
export async function addAttachments(
  db: AbstractPowerSyncDatabase,
  me: string,
  ownerType: AttachmentOwner,
  ownerId: string,
  files: UploadResult[],
): Promise<string[]> {
  const ids: string[] = [];
  await db.writeTransaction(async (tx) => {
    if ((ownerType === 'member' || ownerType === 'rudel') && files.length) {
      await tx.execute('DELETE FROM attachment WHERE owner_type = ? AND owner_id = ?', [ownerType, ownerId]);
    }
    for (const a of await insertAttachments(tx, me, ownerType, ownerId, files)) {
      await enqueue(tx, 'attachment.add', { id: a.id, file_id: a.file_id, owner_type: ownerType, owner_id: ownerId }, a.id);
      ids.push(a.id);
    }
  });
  return ids;
}

/** Anhang-Zeilen lokal anlegen (ohne Command); liefert IDs und Dateien in der Reihenfolge der Liste. */
async function insertAttachments(
  tx: Transaction,
  me: string,
  ownerType: AttachmentOwner,
  ownerId: string,
  files: UploadResult[],
): Promise<{ id: string; file_id: string }[]> {
  const now = nowIso();
  const existing = await tx.getOptional<{ n: number }>('SELECT count(*) AS n FROM attachment WHERE owner_type = ? AND owner_id = ?', [ownerType, ownerId]);
  let sort = existing?.n ?? 0;
  const out: { id: string; file_id: string }[] = [];
  for (const f of files) {
    const id = uuid7();
    await tx.execute(
      'INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name, width, height, has_preview, sort, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, f.file_id, ownerType, ownerId, f.kind, f.mime, f.size, f.name, f.width, f.height, f.has_preview ? 1 : 0, sort++, me, now],
    );
    out.push({ id, file_id: f.file_id });
  }
  return out;
}

/** Anhang entfernen, auch offline: lokal sofort weg, der Command wartet in der Queue. */
export async function removeAttachment(db: AbstractPowerSyncDatabase, attachmentId: string): Promise<string> {
  return db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM attachment WHERE id = ?', [attachmentId]);
    return enqueue(tx, 'attachment.remove', { attachment_id: attachmentId }, attachmentId);
  });
}

/** Nach `attachment.remove` (online): den Anhang auch lokal entfernen, bis der Sync es bestätigt. */
export async function dropAttachmentLocal(db: AbstractPowerSyncDatabase, attachmentId: string): Promise<void> {
  await db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM route WHERE attachment_id = ?', [attachmentId]);
    await tx.execute('DELETE FROM attachment WHERE id = ?', [attachmentId]);
  });
}
