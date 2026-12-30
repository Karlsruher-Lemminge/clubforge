/**
 * Domänen-Hooks: Bildschirme lesen nur hierüber aus der lokalen Datenbank (SPEC-v2 § 13.2 Punkt 5).
 * Alle Abfragen sind live: Änderungen aus dem Sync oder aus eigenen Commands erscheinen sofort.
 */
import {
  Q_ACCEPTED_SERIES,
  Q_ADDABLE_MEMBERS,
  Q_AM_CLUB_ADMIN,
  Q_ATTENDANCE,
  Q_ANSWER_FOR,
  Q_ATTENDANCE_CANDIDATES,
  Q_CAPABILITY_GRANTS,
  Q_CAN_CREATE_EVENT,
  Q_CHAT_WRITE,
  Q_CHATS,
  Q_CHATS_ARCHIVED,
  Q_CHATS_ARCHIVED_COUNT,
  Q_CLUB_ROLES,
  Q_CONVERSATION,
  Q_EVENT_CHAT_PREVIEW,
  Q_EVENT_NOTIFICATION_PREF,
  Q_MEMBER_NAMES,
  Q_MEMBER_SEARCH,
  Q_MENTION_CANDIDATES,
  Q_MY_ATTENDANCE,
  Q_MY_BLOCKS,
  Q_MY_CONSENT_LOG,
  Q_MY_PROFILE_FIELDS,
  Q_DEPARTMENTS,
  Q_CLUB_COUNTS,
  Q_DIRECTORY,
  Q_RUDEL_NEXT,
  Q_RUDEL_NEXT_EVENT,
  Q_TOPIC_GROUPS,
  Q_DIRECTORY_RUDEL,
  Q_DISCOVER_RUDEL,
  Q_JOIN_REQUESTS,
  Q_MESSAGES,
  Q_MY_RUDEL,
  Q_RECENT_RUDEL,
  Q_NOTIFICATION_PREFS,
  Q_NOTIFICATIONS,
  Q_OCCURRENCE,
  Q_PARTICIPANTS,
  Q_CAN_CREATE_POLL,
  Q_OPEN_POLLS,
  Q_MY_DISMISSED_HINTS,
  parseDismissedHints,
  OPEN_POLLS_SOON_DAYS,
  OPEN_POLLS_STALE_DAYS,
  Q_POLL,
  Q_POLL_OPTIONS,
  Q_POLL_VOTES,
  Q_POLLS,
  Q_PLACES,
  Q_PROFILE,
  Q_PROFILE_RUDEL,
  Q_PROFILE_RUDEL_FIELDS,
  Q_PROFILE_ROLES,
  Q_QUIET_HOURS,
  Q_RIDES,
  Q_RUDEL,
  Q_RUDEL_NOTIFICATION_PREF,
  Q_RUDEL_MEMBERS,
  Q_TOPICS,
  Q_UNREAD_NOTIFICATIONS,
  Q_UNREAD_TOTAL,
  Q_UPCOMING,
  Q_SEARCH_ATTACHMENTS,
  Q_SEARCH_CONVERSATIONS,
  Q_SEARCH_OCCURRENCES,
  Q_SEARCH_RIDES,
  mergeFields,
  notYetOpen,
  type ChatWrite,
  type PollAnswer,
  type PollKind,
  type PrefRow,
  type AnyProfileField,
  type ProfileValues,
  type ProfileVisibility,
  type RideSummary,
  Q_MY_REPORTED_TARGETS,
  Q_MY_REPORTS,
  Q_MY_SANCTIONS,
  Q_RULES,
  type ReportTargetType,
} from '@clubforge/core';
import {
  type GuestRow,
  type MaintenanceWindow,
  Q_GUESTS,
  Q_LOCAL_SEARCH_MESSAGES,
  Q_LOCAL_SEARCH_NEWS,
  Q_LOCAL_SEARCH_OCCURRENCES,
  rangeIso,
  type SearchFilters,
  type SystemNotice,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useMemo, useState } from 'react';

import type { AttachmentRow } from './attachments';
import { useModules } from './club-config';
import { useMe } from './session';

export interface UpcomingRow extends RideSummary {
  id: string;
  start_at: string;
  end_at: string;
  cancelled_at: string | null;
  title: string;
  location: string | null;
  /** Videotreffen als JSON; lesen über `meetingAndPlace` */
  meeting?: string | null;
  capacity: number | null;
  event_id: string;
  visibility: string;
  rrule: string | null;
  my_status: string | null;
  my_waitlist_pos: number | null;
  going: number | null;
  maybe: number | null;
  waitlist: number | null;
  pending: number;
  color: string | null;
  /** JSON `[{id, name, color}]`: Rudel/Gruppen, für die der Termin gilt (leer bei Verein/privat) */
  groups: string | null;
  /** JSON `{distance_m, ascent_m, is_loop, has_profile}` der Strecke des Termins (nur in der Liste) */
  route_badge?: string | null;
  /** Gäste der Zusagen „Dabei“ (F-RSVP-04) */
  guests: number | null;
  /** Ab so vielen Zusagen findet der Termin statt (Hinweis) */
  min_participants?: number | null;
  /** Warteliste erlaubt, Anmeldeschluss und Verantwortliche: für offene Antworten (core `open-answers.ts`) */
  waitlist_on?: number | null;
  rsvp_deadline_min?: number | null;
  rsvp_opens_at?: string | null;
  source_name?: string | null;
  responsible_ids?: string | null;
  created_by?: string | null;
  /** online nachgeladen, älter als das Sync-Fenster (archive.ts): nur lesen, ohne Zahlen */
  archived?: boolean;
}

/**
 * Zusagen für diesen Termin sind noch nicht möglich. Rechnet zum Zeitpunkt selbst neu: Wer auf „Sonntag 20:00“ wartet, hat
 * die Seite schon offen.
 */
export function useNotYetOpen(opensAt: string | null | undefined): boolean {
  const [now, setNow] = useState(() => Date.now());
  const early = notYetOpen({ rsvp_opens_at: opensAt }, now);
  useEffect(() => {
    if (!early || !opensAt) return;
    // längere Zeiten kann setTimeout nicht; spätestens nach zwölf Stunden noch einmal
    const id = setTimeout(() => setNow(Date.now()), Math.min(Math.max(Date.parse(opensAt) - Date.now(), 0) + 50, 12 * 3_600_000));
    return () => clearTimeout(id);
  }, [early, opensAt, now]);
  return early;
}

export interface EventGroup {
  id: string;
  name: string;
  color: string | null;
}

/** Gruppen eines Termins aus der Abfragespalte `groups`. */
export function eventGroups(row: { groups: string | null }): EventGroup[] {
  try {
    const v: unknown = row.groups ? JSON.parse(row.groups) : [];
    return Array.isArray(v) ? (v as EventGroup[]) : [];
  } catch {
    return [];
  }
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Angezeigte Farbe einer Gruppe, siehe `group-tones.tsx`. */
export type ToneOf = (id: string | null | undefined, color: string | null | undefined) => string | null;

/**
 * Farben eines Termins für Punkte und Streifen im Kalender: die seiner Gruppen (so wie die Legende), sonst die eigene
 * des Termins; ohne gültige Farbe leer (die Aufrufer nehmen dann ein Grau). `tone` ist `useGroupTone()`.
 */
export function occurrenceColors(o: { groups: string | null; color: string | null }, tone: ToneOf): string[] {
  const groups = eventGroups(o)
    .map((g) => tone(g.id, g.color) ?? '')
    .filter((c) => HEX_COLOR.test(c));
  if (groups.length) return [...new Set(groups)];
  return HEX_COLOR.test(o.color ?? '') ? [o.color as string] : [];
}

/** Punkte eines Tages: die Farben aller Termine, jede einmal, höchstens `max`. */
export function dayColors(rows: { groups: string | null; color: string | null }[], tone: ToneOf, fallback: string, max: number): string[] {
  const all = rows.flatMap((o) => {
    const c = occurrenceColors(o, tone);
    return c.length ? c : [fallback];
  });
  return [...new Set(all)].slice(0, max);
}

export interface OccurrenceRow extends UpcomingRow {
  all_day: number | null;
  description: string | null;
  allow_maybe: number;
  rsvp_deadline_min: number;
  participants_visibility: string;
  declined: number | null;
  cancel_reason: string | null;
  i_am_responsible: number;
  /** JSON-Array der Verantwortlichen dieses Termins */
  responsible_ids: string | null;
  may_edit: number;
  min_participants: number | null;
  /** Gäste: wirksam, Termin vor Event (A4) */
  allow_guests: number | null;
  max_guests: number | null;
  /** Abweichungen des Termins; leer heißt: Wert des Events */
  location_override: string | null;
  description_override: string | null;
  meeting_override: string | null;
  capacity_override: number | null;
  allow_guests_override: number | null;
  max_guests_override: number | null;
  occ_responsible_ids: string | null;
  /** Vereinsort des Events (F-EVT-09); Koordinaten nur, wenn gepflegt */
  place_name: string | null;
  place_address: string | null;
  place_lat: number | null;
  place_lon: number | null;
}

export interface RidePassenger {
  id: string;
  name: string | null;
  color: string | null;
}

export interface RideRow {
  id: string;
  driver_id: string;
  depart_at: string;
  meeting_point: string;
  place_id: string | null;
  place_name: string | null;
  place_lat: number | null;
  place_lon: number | null;
  seats: number;
  note: string | null;
  return_at: string | null;
  status: 'active' | 'cancelled' | 'event_cancelled';
  cancel_reason: string | null;
  driver_name: string | null;
  driver_color: string | null;
  taken: number;
  /** JSON `[{id, name, color}]` */
  passengers: string;
  i_ride: number;
  pending: number;
}

/** Mitfahrende einer Fahrt aus der Abfragespalte `passengers`. */
export function ridePassengers(r: Pick<RideRow, 'passengers'>): RidePassenger[] {
  try {
    const v: unknown = JSON.parse(r.passengers || '[]');
    return Array.isArray(v) ? (v as RidePassenger[]) : [];
  } catch {
    return [];
  }
}

export interface ParticipantRow {
  id: string;
  member_id: string;
  status: string;
  waitlist_pos: number | null;
  comment: string | null;
  display_name: string | null;
  avatar_color: string | null;
  /** nur, wenn jemand anderes geantwortet hat (F-RSVP-05 AK1) */
  set_by_name: string | null;
}

export interface RudelRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  visibility: 'open' | 'request' | 'private';
  kind: 'normal' | 'department_auto' | 'all_members';
  archived_at: string | null;
  department_id: string | null;
  department_name: string | null;
  department_sort: number | null;
  member_count: number;
  /** Terminvorschau für Nicht-Mitglieder (Migration 0032) */
  preview_events: number | null;
  conversation_id: string | null;
  last_message_at: string | null;
  my_role: 'member' | 'admin' | null;
  hidden: number | null;
  /** Kanal stumm; nur in „Meine“ */
  muted?: number;
  my_source: string | null;
  request_id: string | null;
  request_status: string | null;
}

export interface RudelMemberRow {
  id: string;
  member_id: string;
  role: 'member' | 'admin';
  source: string;
  display_name: string | null;
  last_name: string | null;
  avatar_color: string | null;
}

export interface JoinRequestRow {
  id: string;
  member_id: string;
  created_at: string;
  display_name: string | null;
  avatar_color: string | null;
  pending: number;
}

export interface GrantRow {
  id: string;
  capability: string;
  subject_type: 'all_members' | 'admins' | 'role' | 'member';
  subject_id: string | null;
  role_name: string | null;
  member_name: string | null;
}

export interface MessageRow {
  id: string;
  /** leer bei Nachrichten eines Plugins, dann steht sein Name in `source_name` */
  author_id: string | null;
  source_name: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  moderation_state: string;
  reply_to_id: string | null;
  mention_ids: string | null;
  display_name: string | null;
  avatar_color: string | null;
  reply_body: string | null;
  reply_deleted_at: string | null;
  reply_gone: number;
  expires_at: string | null;
  system_type: string | null;
  /** JSON, siehe `parseLinkPreview` */
  link_preview: string | null;
  reply_author: string | null;
  reply_blocked: number;
  pending: number;
  blocked: number;
  reactions: string;
  /** Umfrage in der Nachricht (F-POLL): choice | scheduling, sonst null */
  poll_kind: string | null;
}

export type ChatKind = 'channel' | 'topic' | 'event' | 'dm' | 'ride' | 'news';

export interface ChatRow {
  id: string;
  kind: ChatKind;
  rudel_id: string | null;
  occurrence_id: string | null;
  ride_id: string | null;
  subject: string | null;
  participant_ids: string | null;
  locked: number | null;
  last_message_at: string | null;
  created_at: string | null;
  rudel_name: string | null;
  rudel_color: string | null;
  rudel_archived_at: string | null;
  rudel_visibility: RudelRow['visibility'] | null;
  admins_write: number;
  /** Selbstlöschende Nachrichten: Frist, null = aus */
  message_ttl: string | null;
  /** Gruppen-Direktnachricht: die anderen als JSON (`id`, `name`, `color`) */
  dm_people: string | null;
  event_title: string | null;
  event_start: string | null;
  dm_names: string | null;
  /** gewählte Farbe der anderen Person einer Direktnachricht */
  dm_color: string | null;
  muted: number;
  notify_level: 'all' | 'mentions' | 'muted' | null;
  archived: number;
  last_read_at: string | null;
  unread: number;
  mentioned: number;
  last_body: string | null;
  last_system_type: string | null;
  last_at: string | null;
  last_deleted_at: string | null;
  last_author_id: string | null;
  last_author: string | null;
  last_blocked: number;
  /** jüngste ungelesene Nachricht, die mich erwähnt */
  mention_body: string | null;
  mention_author: string | null;
  mention_blocked: number;
  /** Arten der Anhänge der letzten Nachricht (Komma-Liste), für die Vorschau ohne Text */
  last_attachment_kinds: string | null;
  /** Kommentare zu einer Neuigkeit: deren Titel */
  news_title?: string | null;
}

export interface ConversationRow {
  id: string;
  kind: ChatKind;
  rudel_id: string | null;
  occurrence_id: string | null;
  ride_id: string | null;
  /** Fahrt-Chat: ich fahre (noch) mit bzw. selbst */
  in_ride: number | null;
  /** Fahrt-Chat: Fahrer:in und aktuelle Mitfahrende (null ohne die Fahrt auf dem Gerät) */
  ride_people: number | null;
  subject: string | null;
  participant_ids: string | null;
  participant_count: number;
  may_set_ttl: number;
  locked: number | null;
  admins_only_post: number | null;
  created_by: string | null;
  message_ttl: string | null;
  rudel_name: string | null;
  rudel_archived_at: string | null;
  my_role: 'member' | 'admin' | null;
  club_admin: number;
  event_title: string | null;
  event_start: string | null;
  dm_names: string | null;
  dm_color: string | null;
  channel_post: number;
  mention_all: number;
  muted: number;
  notify_level: 'all' | 'mentions' | 'muted' | null;
  archived: number;
  last_read_at: string | null;
  draft: string | null;
  news_title?: string | null;
  /** Kommentare erlaubt (nur kind = news) */
  news_comments?: number | null;
}

export interface TopicRow {
  id: string;
  subject: string | null;
  locked: number | null;
  admins_only_post: number | null;
  last_message_at: string | null;
  unread: number;
}

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  target_url: string | null;
  read_at: string | null;
  created_at: string;
}

export function useUpcoming(fromIso: string, toIso: string) {
  const me = useMe();
  return useQuery<UpcomingRow>(Q_UPCOMING, [me, fromIso, toIso]);
}

/** Serien mit eigener Zusage seit `fromIso`: Event → Beginn des letzten solchen Termins (offene Antworten auf „Heute“). */
export function useAcceptedSeries(fromIso: string): { map: ReadonlyMap<string, string>; isLoading: boolean } {
  const { data, isLoading } = useQuery<{ event_id: string; last_start: string }>(Q_ACCEPTED_SERIES, [useMe(), fromIso]);
  return { map: useMemo(() => new Map(data.map((r) => [r.event_id, r.last_start])), [data]), isLoading };
}

export function useOccurrence(id: string) {
  const me = useMe();
  const q = useQuery<OccurrenceRow>(Q_OCCURRENCE, [id, me]);
  return { ...q, occurrence: q.data[0] };
}

export interface AttendanceRow {
  member_id: string;
  /** Status der Zusage; NULL = ohne Zusage ergänzt */
  status: string | null;
  present: number | null;
  display_name: string | null;
  avatar_color: string | null;
}

/** Anwesenheit (F-RSVP-06): Liste zum Abhaken, Vorschläge zum Ergänzen und der eigene Eintrag. */
export const useAttendance = (occurrenceId: string) => useQuery<AttendanceRow>(Q_ATTENDANCE, [occurrenceId]);
export function useAttendanceCandidates(occurrenceId: string, search: string) {
  const me = useMe();
  return useQuery<{ id: string; display_name: string }>(Q_ATTENDANCE_CANDIDATES, [occurrenceId, search, me]);
}
/** Für wen Verantwortliche antworten können, mit der bisherigen Antwort */
export function useAnswerFor(occurrenceId: string, search: string) {
  const me = useMe();
  return useQuery<{ id: string; display_name: string; avatar_color: string | null; status: string | null; waitlist_pos: number | null }>(Q_ANSWER_FOR, [occurrenceId, search, me]);
}
export function useMyAttendance(occurrenceId: string) {
  const me = useMe();
  return useQuery<{ present: number }>(Q_MY_ATTENDANCE, [occurrenceId, me]);
}

export const useParticipants = (occurrenceId: string) => useQuery<ParticipantRow>(Q_PARTICIPANTS, [occurrenceId]);

export function useRides(occurrenceId: string) {
  const me = useMe();
  return useQuery<RideRow>(Q_RIDES, [occurrenceId, me]);
}

export const usePlaces = () => useQuery<{ id: string; name: string; address: string | null }>(Q_PLACES);

export function useMyRudel() {
  const me = useMe();
  return useQuery<RudelRow>(Q_MY_RUDEL, [me]);
}

/** IDs der Gruppen, für die ich zuletzt Termine angelegt habe */
export function useRecentRudel(): string[] {
  const me = useMe();
  const { data } = useQuery<{ id: string }>(Q_RECENT_RUDEL, [me]);
  return useMemo(() => data.map((r) => r.id), [data]);
}

export interface NextStart {
  start_at: string;
  all_day: number | null;
}

/** Nächster Termin je Gruppe (ID → Beginn), minutengenau genug für „Verein“ und die Gruppenliste */
export function useRudelNext(): ReadonlyMap<string, NextStart> {
  const { data } = useQuery<NextStart & { rudel_id: string }>(Q_RUDEL_NEXT, [useNowIso(60_000)]);
  return useMemo(() => new Map(data.map((r) => [r.rudel_id, r])), [data]);
}

export interface NextEventRow extends NextStart {
  id: string;
  title: string;
  location: string | null;
  meeting: string | null;
  capacity: number | null;
  min_participants: number | null;
  going: number | null;
  guests: number | null;
  waitlist: number | null;
}

/** Der nächste Termin einer Gruppe, über ihrem Kanal */
export const useRudelNextEvent = (rudelId: string): NextEventRow | undefined => useQuery<NextEventRow>(Q_RUDEL_NEXT_EVENT, [rudelId, useNowIso(60_000)]).data[0];

export const useClubCounts = () => useQuery<{ members: number; unread_news: number; last_news: string | null }>(Q_CLUB_COUNTS).data[0];

export function useDiscoverRudel() {
  const me = useMe();
  return useQuery<RudelRow>(Q_DISCOVER_RUDEL, [me]);
}

export function useRudel(id: string) {
  const me = useMe();
  const q = useQuery<RudelRow>(Q_RUDEL, [id, me]);
  return { ...q, rudel: q.data[0] };
}

export const useRudelMembers = (id: string) => useQuery<RudelMemberRow>(Q_RUDEL_MEMBERS, [id]);
export const useJoinRequests = (id: string) => useQuery<JoinRequestRow>(Q_JOIN_REQUESTS, [id]);
export const useCapabilityGrants = (id: string) => useQuery<GrantRow>(Q_CAPABILITY_GRANTS, [id]);
export const useDepartments = () => useQuery<{ id: string; name: string; sort: number }>(Q_DEPARTMENTS);
export const useClubRoles = () => useQuery<{ id: string; name: string }>(Q_CLUB_ROLES);
export const useAddableMembers = (rudelId: string, search: string) =>
  useQuery<{ id: string; display_name: string; avatar_color: string | null }>(Q_ADDABLE_MEMBERS, [rudelId, search]);

/** Vereins-Admin (Anzeige: Rudel anlegen, Rudel verwalten). Der Server prüft das Recht selbst. */
export const useIsClubAdmin = () => useClubAdminState() === true;

/** `null`: noch nicht bekannt, weil die eigene Zeile nicht auf dem Gerät ist (vor dem ersten Abgleich). */
export function useClubAdminState(): boolean | null {
  const me = useMe();
  const { data } = useQuery<{ is_club_admin: number | null }>(Q_AM_CLUB_ADMIN, [me]);
  return data.length ? data[0].is_club_admin === 1 : null;
}

/**
 * „Jetzt“ als ISO-Text, alle 30 s neu: Abfragen, die abgelaufene Nachrichten ausblenden (F-CHAT-09 AK5), laufen damit
 * auch ohne Sync-Änderung erneut. Der Wert gehört als Parameter in die Abfrage.
 */
export function useNowIso(everyMs = 30_000): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().toISOString()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** Rohzeilen: Reaktionen bleiben JSON-Text, damit sich Zeilen ohne Änderung als gleich erkennen lassen (siehe MessageItem). */
export function useMessages(conversationId: string | null | undefined, limit = 60) {
  const me = useMe();
  const now = useNowIso();
  const q = useQuery<MessageRow>(Q_MESSAGES, [conversationId ?? '', limit, me, now]);
  return { ...q, messages: q.data };
}

export const useNotifications = () => useQuery<NotificationRow>(Q_NOTIFICATIONS);

/** Ungelesene Einträge der Glocke (Zeichen am Tab). */
export const useUnreadNotifications = (): number => useQuery<{ n: number }>(Q_UNREAD_NOTIFICATIONS).data[0]?.n ?? 0;

/** Eigene Abweichungen von der Regel-Matrix (F-NOT-02 AK1). */
export function useNotificationPrefs() {
  const me = useMe();
  return useQuery<PrefRow>(Q_NOTIFICATION_PREFS, [me]);
}

export function useQuietHours(): { enabled: boolean; start: string; end: string } {
  const me = useMe();
  const r = useQuery<{ quiet_enabled: number; quiet_from: string; quiet_to: string }>(Q_QUIET_HOURS, [me]).data[0];
  return r ? { enabled: r.quiet_enabled === 1, start: r.quiet_from, end: r.quiet_to } : { enabled: true, start: '22:00', end: '07:00' };
}

export function useRudelSubscribeNewTopics(rudelId: string): boolean {
  const me = useMe();
  return useQuery<{ subscribe_new_topics: number }>(Q_RUDEL_NOTIFICATION_PREF, [me, rudelId]).data[0]?.subscribe_new_topics === 1;
}

/** Termin-Einstellungen: Serie verfolgen, Erinnerungsvorlauf (null = Standard). */
export function useEventNotificationPref(eventId: string): { notifyNew: boolean; reminderMin: number | null } {
  const me = useMe();
  const r = useQuery<{ notify_new_occurrences: number; reminder_min: number | null }>(Q_EVENT_NOTIFICATION_PREF, [me, eventId]).data[0];
  return { notifyNew: r?.notify_new_occurrences === 1, reminderMin: r?.reminder_min ?? null };
}

export function useCanCreateEvent() {
  const me = useMe();
  return !!useQuery<{ can_create: number }>(Q_CAN_CREATE_EVENT, [me]).data[0]?.can_create;
}

// Grenze fest beim ersten Rendern, sonst startet die Abfrage bei jedem Rendern neu
const useOldChatsCutoff = () => useMemo(() => new Date(Date.now() - 7 * 86_400_000).toISOString(), []);

export function useChats(archived = false) {
  const me = useMe();
  return useQuery<ChatRow>(archived ? Q_CHATS_ARCHIVED : Q_CHATS, [me, useOldChatsCutoff(), useNowIso()]);
}

/** Schreibrechte meiner Unterhaltungen als Hinweis, je ID. */
export function useChatWrite() {
  const { data, isLoading } = useQuery<ChatWrite & { id: string }>(Q_CHAT_WRITE, [useMe()]);
  return { byId: useMemo(() => new Map(data.map((c) => [c.id, c])), [data]), isLoading };
}

export function useArchivedChatCount(): number {
  const me = useMe();
  return useQuery<{ n: number }>(Q_CHATS_ARCHIVED_COUNT, [me, useOldChatsCutoff()]).data[0]?.n ?? 0;
}

export function useConversation(id: string) {
  const me = useMe();
  const q = useQuery<ConversationRow>(Q_CONVERSATION, [id, me]);
  return { ...q, conversation: q.data[0] };
}

export const useTopics = (rudelId: string) => {
  const me = useMe();
  return useQuery<TopicRow>(Q_TOPICS, [rudelId, me, useNowIso()]);
};

export function useUnreadTotal(): number {
  const me = useMe();
  return useQuery<{ n: number }>(Q_UNREAD_TOTAL, [me, useNowIso()]).data[0]?.n ?? 0;
}

export function useMentionCandidates(conversationId: string, search: string | null) {
  const me = useMe();
  const q = useQuery<{ id: string; display_name: string; avatar_color: string | null }>(Q_MENTION_CANDIDATES, [conversationId, search ?? '', me]);
  return search === null ? [] : q.data;
}

export function useMemberSearch(search: string) {
  const me = useMe();
  return useQuery<{ id: string; display_name: string; avatar_color: string | null; blocked: number }>(Q_MEMBER_SEARCH, [me, search]);
}

export const useMemberNames = (ids: string[]) =>
  useQuery<{ id: string; display_name: string; avatar_color: string | null }>(Q_MEMBER_NAMES, [JSON.stringify(ids)]);

export function useMyBlocks() {
  const me = useMe();
  return useQuery<{ member_id: string; display_name: string | null }>(Q_MY_BLOCKS, [me]);
}

export const useEventChatPreview = (conversationId: string) =>
  useQuery<{ id: string; body: string; created_at: string; deleted_at: string | null; author_id: string | null; display_name: string | null; avatar_color: string | null; blocked: number }>(Q_EVENT_CHAT_PREVIEW, [conversationId, useNowIso(), useMe()]);

// ---------------------------------------------------------------- Verzeichnis und Profil (F-MEM)

export interface DirectoryRow {
  id: string;
  display_name: string;
  first_name: string;
  last_name: string;
  avatar_color: string | null;
  joined_year: number | null;
  departments: string | null;
  roles: string | null;
  is_club_admin: number;
}

export interface ProfileRow extends DirectoryRow {
  role_ids: string | null;
  fields: string | null;
}

export interface ProfileRudelRow {
  id: string;
  name: string;
  color: string | null;
  visibility: 'open' | 'request' | 'private';
  role: 'member' | 'admin' | null;
}

export interface MyFieldRow {
  field: AnyProfileField;
  value: string;
  visibility: ProfileVisibility;
  /** `source`: aus der Mitgliederverwaltung übernommen, nur die Freigabe lässt sich ändern */
  origin: string | null;
  updated_at: string | null;
}

export interface ConsentRow {
  id: string;
  field: string;
  old_visibility: ProfileVisibility;
  new_visibility: ProfileVisibility;
  at: string;
}

/** Filter ''= alle. Mehr als 200 Treffer zeigt die Liste nicht; die Suche grenzt weiter ein. */
export const useDirectory = (search: string, rudel: string, department: string, role: string) =>
  useQuery<DirectoryRow>(Q_DIRECTORY, [search, rudel, department, role]);
export const useDirectoryRudel = () => useQuery<{ id: string; name: string }>(Q_DIRECTORY_RUDEL);
export const useProfileRoles = () => useQuery<{ id: string; name: string }>(Q_PROFILE_ROLES);

/** Profil einer anderen Person: Kopf, Rudel und die Felder, die ich sehen darf (alle Mitglieder + gemeinsame Rudel). */
export function useProfile(id: string) {
  const me = useMe();
  const head = useQuery<ProfileRow>(Q_PROFILE, [id]);
  const rudelFields = useQuery<{ rudel_id: string; fields: string }>(Q_PROFILE_RUDEL_FIELDS, [id]);
  const rudel = useQuery<ProfileRudelRow>(Q_PROFILE_RUDEL, [id, me]);
  const row = head.data[0];
  const fields = useMemo<ProfileValues>(
    () => mergeFields(row?.fields, rudelFields.data.map((r) => r.fields)),
    [row?.fields, rudelFields.data],
  );
  return { row, isLoading: head.isLoading || rudelFields.isLoading || rudel.isLoading, fields, rudel: rudel.data };
}

export function useMyProfileFields() {
  const me = useMe();
  return useQuery<MyFieldRow>(Q_MY_PROFILE_FIELDS, [me]);
}

export function useMyConsentLog() {
  const me = useMe();
  return useQuery<ConsentRow>(Q_MY_CONSENT_LOG, [me]);
}

// ---------------------------------------------------------------- Gäste, Wartung und Systemhinweise (F-RSVP-04, F-ADM-10)

export const useGuests = (occurrenceId: string) => useQuery<GuestRow>(Q_GUESTS, [occurrenceId]);

export const useMaintenanceWindows = () =>
  useQuery<MaintenanceWindow & { created_at: string | null }>('SELECT id, starts_at, ends_at, message, cancelled_at, created_at FROM maintenance_window ORDER BY starts_at DESC');

export const useSystemNotices = () =>
  useQuery<SystemNotice & { created_at: string | null }>('SELECT id, message, level, expires_at, cancelled_at, created_at FROM system_notice ORDER BY created_at DESC');

/** Weggeklickte Hinweise (lokal) */
export function useDismissed(): Set<string> {
  const { data } = useQuery<{ id: string }>('SELECT id FROM dismissed_banner');
  return useMemo(() => new Set(data.map((d) => d.id)), [data]);
}

/** Je Person dauerhaft weggeklickte Hinweise (alle Geräte, übersteht das Abmelden); siehe `dismissHint`. */
export function useDismissedHints(): Set<string> {
  const { data } = useQuery<{ dismissed_hints: string | null }>(Q_MY_DISMISSED_HINTS, [useMe()]);
  const raw = data[0]?.dismissed_hints;
  return useMemo(() => new Set(parseDismissedHints(raw)), [raw]);
}

// ------------------------------------------------------------------ Umfragen (F-POLL)

export interface PollRow {
  id: string;
  conversation_id: string;
  created_by: string;
  kind: PollKind;
  question: string;
  multi: number;
  allow_add_options: number;
  anonymous: number;
  results_visibility: string;
  deadline: string | null;
  closed_at: string | null;
  remind_before_deadline: number;
  secret: number | null;
  /** null, solange das Ergebnis nicht freigegeben ist („nach Ende“) */
  counts: string | null;
  voters: number | null;
  conv_kind: ChatKind | null;
  rudel_id: string | null;
  my_votes: number;
  my_ballot: number;
  option_count: number;
  pending: number;
}

export interface PollOptionRow {
  id: string;
  label: string | null;
  starts_at: string | null;
  ends_at: string | null;
  all_day: number | null;
  sort: number;
}

export interface PollVoteRow {
  id: string;
  option_id: string;
  member_id: string;
  answer: PollAnswer;
  display_name: string | null;
  avatar_color: string | null;
}

export interface OpenPollRow {
  id: string;
  question: string;
  kind: PollKind;
  deadline: string | null;
  conversation_id: string;
  conv_kind: ChatKind;
  subject: string | null;
  rudel_name: string | null;
  event_title: string | null;
  dm_names: string | null;
  author: string | null;
}

export interface PollListRow extends OpenPollRow {
  secret: number | null;
  open: number;
  /** beendet oder Frist abgelaufen */
  ended_at: string | null;
  voted: number;
}

/** Alle Umfragen auf dem Gerät (F-POLL-04). */
export function usePolls() {
  return useQuery<PollListRow>(Q_POLLS, [useMe(), useNowIso(60_000)]);
}

export function usePoll(id: string) {
  const me = useMe();
  const q = useQuery<PollRow>(Q_POLL, [id, me]);
  return { ...q, poll: q.data[0] };
}

export const usePollOptions = (id: string) => useQuery<PollOptionRow>(Q_POLL_OPTIONS, [id]);
export const usePollVotes = (id: string) => useQuery<PollVoteRow>(Q_POLL_VOTES, [id]);

/** Startseite (F-HOME AK5): offene Umfragen ohne eigene Stimme. */
export function useOpenPolls() {
  const me = useMe();
  const now = useNowIso(60_000);
  const at = (days: number) => new Date(Date.parse(now) + days * 86_400_000).toISOString();
  return useQuery<OpenPollRow>(Q_OPEN_POLLS, [me, now, at(-OPEN_POLLS_STALE_DAYS), at(OPEN_POLLS_SOON_DAYS)]);
}

/** Hinweis für Kanal und Thema: `POLL_CREATE` im Rudel (Rudel-Admins immer). */
export function useCanCreatePoll(rudelId: string | null | undefined): boolean {
  const me = useMe();
  return !!useQuery<{ allowed: number }>(Q_CAN_CREATE_POLL, [rudelId ?? '', me]).data[0]?.allowed;
}

/** Eigene Gruppen, in denen ich Themen anlegen darf */
export function useTopicGroups(): { ids: ReadonlySet<string>; loading: boolean } {
  const { data, isLoading } = useQuery<{ rudel_id: string }>(Q_TOPIC_GROUPS, [useMe()]);
  return useMemo(() => ({ ids: new Set(data.map((r) => r.rudel_id)), loading: isLoading }), [data, isLoading]);
}

// ---- Moderation (F-CHAT-08)

export interface MyReportRow {
  id: string;
  target_type: string;
  target_id: string;
  reason: string;
  status: string;
  outcome: string | null;
  /** 0: gerade kann niemand außer der gemeldeten Person entscheiden */
  decidable: number | null;
  created_at: string;
  decided_at: string | null;
  target_text: string | null;
}

export function useMyReports() {
  return useQuery<MyReportRow>(Q_MY_REPORTS, [useMe()]);
}

/** Inhalte eines Typs, die ich gemeldet habe (für mich zugeklappt, AK2). */
export function useReportedTargets(targetType: ReportTargetType): Set<string> {
  const { data } = useQuery<{ target_id: string }>(Q_MY_REPORTED_TARGETS, [useMe(), targetType]);
  return useMemo(() => new Set(data.map((r) => r.target_id)), [data]);
}

export interface RulesRow {
  version: number;
  body: string;
  contact: string | null;
  updated_at: string;
  accepted: number;
}

/** Verhaltensregeln; `needsAcceptance`, solange es Regeln gibt und die aktuelle Version nicht bestätigt ist (AK10). */
export function useRules() {
  const { data, isLoading } = useQuery<RulesRow>(Q_RULES, [useMe()]);
  const rules = data[0] ?? null;
  return { rules, isLoading, needsAcceptance: !!rules && !rules.accepted };
}

export interface SanctionRow {
  id: string;
  kind: string;
  rudel_id: string | null;
  until: string | null;
  reason: string;
  created_at: string;
}

export function useMySanctions() {
  return useQuery<SanctionRow>(Q_MY_SANCTIONS, [useMe()]).data;
}

// ------------------------------------------------------------------------------------------------- Suche

/** Einzeltermin eines Suchtreffers: wie in der Terminliste, dazu Antwortregeln und Linie der Strecke. */
export interface SearchOccurrenceRow extends Omit<UpcomingRow, 'visibility' | 'rrule'> {
  allow_maybe: number;
  rsvp_deadline_min: number;
  route_line: string | null;
}

export interface SearchConversationRow {
  id: string;
  kind: string;
  subject: string | null;
  rudel_name: string | null;
  rudel_color: string | null;
  event_title: string | null;
  event_start: string | null;
  news_title: string | null;
  dm_names: string | null;
}

export interface SearchRideRow {
  id: string;
  driver_id: string;
  driver: string | null;
  depart_at: string;
  meeting_point: string | null;
  seats: number;
  taken: number;
}

const byId = <T extends { id: string }>(rows: T[]): Map<string, T> => new Map(rows.map((r) => [r.id, r]));

export interface LocalOccurrenceHit {
  occurrence_id: string;
  event_id: string;
  title: string;
  description: string;
  location: string;
  start_at: string;
}
export interface LocalMessageHit {
  id: string;
  conversation_id: string;
  body: string;
  author_id: string | null;
  source_name: string | null;
  created_at: string;
}
export interface LocalNewsHit {
  id: string;
  title: string;
  body: string;
  author_id: string | null;
  published_at: string | null;
}

/**
 * Suche auf dem Gerät (Entwurf „Suche verfeinern“, A1): Termine, Nachrichten und Neuigkeiten aus dem Sync, sofort beim
 * Tippen und offline. `groups` sind die Suchwörter mit ihren Synonymen (`useWordGroups`). Ohne Wörter ein Wert, der nie passt (sonst hielte die Abfrage alles beobachtet).
 */
export function useLocalSearch(groups: string[][], f: SearchFilters) {
  const me = useMe();
  const nowIso = useNowIso(60_000);
  const { since, until } = rangeIso(f);
  // Ohne Wörter nur, wenn ein Filter gesetzt ist („alles von Nora“)
  const w = JSON.stringify(groups.length || f.author || f.rudel || f.from || f.to ? groups : [['\u0000']]);
  const params = [w, since, until, f.author ?? null, f.rudel ?? null, nowIso];
  const occurrences = useQuery<LocalOccurrenceHit>(Q_LOCAL_SEARCH_OCCURRENCES, params);
  const messages = useQuery<LocalMessageHit>(Q_LOCAL_SEARCH_MESSAGES, params);
  // Abgeschaltetes Modul: Die Daten bleiben auf dem Gerät, der Server sucht sie nicht mehr
  const on = useModules().news;
  const news = useQuery<LocalNewsHit>(Q_LOCAL_SEARCH_NEWS, [...params, me]);
  // Bis zur Antwort auf den neuen Begriff stehen noch die Zeilen des vorigen da
  const fetching = occurrences.isFetching || messages.isFetching || news.isFetching;
  return useMemo(
    () => ({ occurrences: occurrences.data, messages: messages.data, news: on ? news.data : [], fetching }),
    [occurrences.data, messages.data, news.data, on, fetching],
  );
}

/**
 * Was das Gerät zu den Server-Treffern weiß (Suche): je Art eine Abfrage über alle IDs, nicht eine je Zeile. Fehlt eine
 * Zeile, bleibt der Treffer schlicht.
 */
export function useSearchContext(ids: { occurrences: string[]; conversations: string[]; rides: string[]; files: string[]; members: string[] }) {
  const me = useMe();
  const occ = useQuery<SearchOccurrenceRow>(Q_SEARCH_OCCURRENCES, [me, JSON.stringify(ids.occurrences)]).data;
  const convs = useQuery<SearchConversationRow>(Q_SEARCH_CONVERSATIONS, [me, JSON.stringify(ids.conversations)]);
  const conv = convs.data;
  const rides = useQuery<SearchRideRow>(Q_SEARCH_RIDES, [JSON.stringify(ids.rides)]).data;
  const files = useQuery<AttachmentRow>(Q_SEARCH_ATTACHMENTS, [JSON.stringify(ids.files)]).data;
  const names = useMemberNames(ids.members);
  const members = names.data;
  // Bis Name und Unterhaltung da sind, zeigt die Zeile einen Platzhalter statt „Nachricht“
  const pending = convs.isFetching || names.isFetching;
  const blocks = useMyBlocks().data;
  const reported = useReportedTargets('message');
  return useMemo(
    () => ({ occurrences: byId(occ), conversations: byId(conv), rides: byId(rides), files: byId(files), members: byId(members), blocked: new Set(blocks.map((b) => b.member_id)), reported, pending }),
    [occ, conv, rides, files, members, blocks, reported, pending],
  );
}
