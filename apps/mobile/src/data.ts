/**
 * Domänen-Hooks: Bildschirme lesen nur hierüber aus der lokalen Datenbank (SPEC-v2 § 13.2 Punkt 5).
 * Alle Abfragen sind live: Änderungen aus dem Sync oder aus eigenen Commands erscheinen sofort.
 */
import {
  Q_MESSAGES,
  Q_MY_RUDEL,
  Q_NOTIFICATIONS,
  Q_OCCURRENCE,
  Q_PARTICIPANTS,
  Q_RUDEL,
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
  color: string | null;
  icon: string | null;
  visibility: string;
  conversation_id: string | null;
  last_message_at: string | null;
  members: number;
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

export function useRudel(id: string) {
  const q = useQuery<RudelRow>(Q_RUDEL, [id]);
  return { ...q, rudel: q.data[0] };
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
