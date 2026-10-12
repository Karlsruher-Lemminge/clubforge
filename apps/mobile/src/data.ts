/**
 * Domänen-Hooks: Bildschirme lesen nur hierüber aus der lokalen Datenbank (SPEC-v2 § 13.2 Punkt 5).
 * Alle Abfragen sind live: Änderungen aus dem Sync oder aus eigenen Commands erscheinen sofort.
 */
import {
  Q_ADDABLE_MEMBERS,
  Q_AM_CLUB_ADMIN,
  Q_CAPABILITY_GRANTS,
  Q_CAN_CREATE_EVENT,
  Q_CLUB_ROLES,
  Q_DEPARTMENTS,
  Q_DISCOVER_RUDEL,
  Q_JOIN_REQUESTS,
  Q_MESSAGES,
  Q_MY_RUDEL,
  Q_NOTIFICATIONS,
  Q_OCCURRENCE,
  Q_PARTICIPANTS,
  Q_RUDEL,
  Q_RUDEL_MEMBERS,
  Q_UPCOMING,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useMemo } from 'react';

import { useMe } from './session';

export interface UpcomingRow {
  id: string;
  start_at: string;
  end_at: string;
  cancelled_at: string | null;
  title: string;
  location: string | null;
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
}

export interface OccurrenceRow extends UpcomingRow {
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
}

export interface ParticipantRow {
  id: string;
  member_id: string;
  status: string;
  waitlist_pos: number | null;
  comment: string | null;
  display_name: string | null;
  avatar_color: string | null;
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
  conversation_id: string | null;
  last_message_at: string | null;
  my_role: 'member' | 'admin' | null;
  hidden: number | null;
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
  author_id: string;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  moderation_state: string;
  display_name: string | null;
  avatar_color: string | null;
  pending: number;
  reactions: string;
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

export function useOccurrence(id: string) {
  const me = useMe();
  const q = useQuery<OccurrenceRow>(Q_OCCURRENCE, [id, me]);
  return { ...q, occurrence: q.data[0] };
}

export const useParticipants = (occurrenceId: string) => useQuery<ParticipantRow>(Q_PARTICIPANTS, [occurrenceId]);

export function useMyRudel() {
  const me = useMe();
  return useQuery<RudelRow>(Q_MY_RUDEL, [me]);
}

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
export function useIsClubAdmin() {
  const me = useMe();
  const { data } = useQuery<{ is_club_admin: number | null }>(Q_AM_CLUB_ADMIN, [me]);
  return data[0]?.is_club_admin === 1;
}

export function useMessages(conversationId: string | null | undefined, limit = 60) {
  const q = useQuery<MessageRow>(Q_MESSAGES, [conversationId ?? '', limit]);
  const messages = useMemo(
    () =>
      q.data.map((m) => ({
        ...m,
        reactions: JSON.parse(m.reactions || '[]') as { emoji: string; member_id: string }[],
      })),
    [q.data],
  );
  return { ...q, messages };
}

export const useNotifications = () => useQuery<NotificationRow>(Q_NOTIFICATIONS);

export function useCanCreateEvent() {
  const me = useMe();
  return !!useQuery<{ can_create: number }>(Q_CAN_CREATE_EVENT, [me]).data[0]?.can_create;
}
