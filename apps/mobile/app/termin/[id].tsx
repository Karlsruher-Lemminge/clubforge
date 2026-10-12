/** Termin-Detail mit Zusage und Teilnehmerliste (Mockup Bildschirm 3, F-RSVP-01…03). */
import {
  type CommitmentStatus,
  DEFAULT_REMINDER_MIN,
  eventChatId,
  fmtDayLong,
  fmtTime,
  REMINDER_OPTIONS,
  setCommitment,
  setEventNotificationPref,
  STATUS_LABEL,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { useEventChatPreview, useEventNotificationPref, useOccurrence, useParticipants } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Body, Button, Card, Empty, Loading, Muted, Pill, Row, Screen, Title } from '../../src/ui/kit';
import { statusColor, useTheme } from '../../src/ui/theme';

export default function OccurrenceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { occurrence: o, isLoading } = useOccurrence(id);
  const { data: participants } = useParticipants(id);
  const preview = useEventChatPreview(eventChatId(id));
  const notifyPref = useEventNotificationPref(o?.event_id ?? '');

  if (isLoading) return <Loading />;
  if (!o) return <Empty>Diesen Termin gibt es (für dich) nicht.</Empty>;

  const deadline = new Date(new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000);
  const closed = Date.now() >= deadline.getTime();
  const answer = (s: CommitmentStatus) => void setCommitment(db, me, o.id, s);
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];

  return (
    <Screen testID="occurrence">
      <Row style={{ justifyContent: 'space-between' }}>
        <Button kind="secondary" label="‹ Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        {o.may_edit || o.i_am_responsible ? (
          <Button testID="occ-edit" kind="secondary" label="Bearbeiten" onPress={() => router.push(`/termin/bearbeiten/${o.id}`)} />
        ) : null}
      </Row>
      <Title>{o.title}</Title>
      <Muted>
        {fmtDayLong(o.start_at)} · {fmtTime(o.start_at)}–{fmtTime(o.end_at)}
        {o.location ? ` · ${o.location}` : ''}
      </Muted>
      {o.cancelled_at ? <Pill label={`Abgesagt${o.cancel_reason ? `: ${o.cancel_reason}` : ''}`} color={t.danger} /> : null}
      {o.description ? <Body>{o.description}</Body> : null}

      <Card>
        <Row style={{ justifyContent: 'space-between' }}>
          <Body style={{ fontWeight: '700' }}>Deine Antwort</Body>
          {o.pending > 0 ? (
            <Pill testID="pending" label="wird gesendet" color={t.muted} />
          ) : o.my_status ? (
            <Pill
              testID="my-status"
              label={o.my_status === 'waitlist' ? `Warteliste, Platz ${o.my_waitlist_pos}` : STATUS_LABEL[o.my_status]}
              color={statusColor(t, o.my_status)}
            />
          ) : null}
        </Row>
        <Row style={{ flexWrap: 'wrap' }}>
          {options.map((s) => (
            <Button
              key={s}
              testID={`rsvp-${s}`}
              kind="toggle"
              label={STATUS_LABEL[s]}
              color={statusColor(t, s)}
              active={o.my_status === s || (s === 'going' && o.my_status === 'waitlist')}
              disabled={!!o.cancelled_at || (closed && s !== 'declined')}
              onPress={() => answer(s)}
            />
          ))}
        </Row>
        <Muted testID="capacity">
          {o.going ?? 0}
          {o.capacity ? ` von ${o.capacity}` : ''} dabei
          {o.maybe ? ` · ${o.maybe} vielleicht` : ''}
          {o.waitlist ? ` · ${o.waitlist} auf der Warteliste` : ''}
        </Muted>
        {o.min_participants && (o.going ?? 0) < o.min_participants ? (
          <Muted testID="min-participants">{`Noch ${o.min_participants - (o.going ?? 0)} bis zur Mindestzahl (${o.min_participants})`}</Muted>
        ) : null}
        {closed ? <Muted>Die Anmeldefrist ist abgelaufen.</Muted> : null}
      </Card>

      <Card testID="event-chat" onPress={() => router.push(`/chats/${eventChatId(o.id)}?occ=${o.id}`)}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Body style={{ fontWeight: '700' }}>Chat zum Termin</Body>
          <Muted>{preview.data.length ? 'Öffnen ›' : 'Erste Nachricht schreiben ›'}</Muted>
        </Row>
        {[...preview.data].reverse().map((m) => (
          <Muted key={m.id} numberOfLines={1} style={{ fontSize: 13 }}>
            {m.display_name}: {m.deleted_at ? 'Nachricht gelöscht' : m.body}
          </Muted>
        ))}
      </Card>

      <Card testID="event-notify">
        <Body style={{ fontWeight: '700' }}>Benachrichtigungen</Body>
        {o.rrule ? (
          <Button
            testID="event-notify-new"
            kind="toggle"
            label="Über neue Termine dieser Serie benachrichtigen"
            active={notifyPref.notifyNew}
            onPress={() => void setEventNotificationPref(db, me, o.event_id, { notifyNewOccurrences: !notifyPref.notifyNew })}
          />
        ) : null}
        <Muted>Erinnerung vor Terminen, bei denen du dabei bist:</Muted>
        <Row style={{ flexWrap: 'wrap' }}>
          {REMINDER_OPTIONS.map((r) => (
            <Button
              key={r.min}
              testID={`event-reminder-${r.min}`}
              kind="toggle"
              label={r.min === DEFAULT_REMINDER_MIN ? `${r.label} (Standard)` : r.label}
              active={(notifyPref.reminderMin ?? DEFAULT_REMINDER_MIN) === r.min}
              onPress={() => void setEventNotificationPref(db, me, o.event_id, { reminderMin: r.min === DEFAULT_REMINDER_MIN ? null : r.min })}
            />
          ))}
        </Row>
      </Card>

      <Title style={{ fontSize: 18 }}>Teilnehmende</Title>
      {o.participants_visibility === 'responsible' && !o.i_am_responsible ? (
        <Muted>Die Teilnehmerliste sehen nur die Verantwortlichen.</Muted>
      ) : participants.length === 0 ? (
        <Muted>Noch keine Zusagen.</Muted>
      ) : (
        <View testID="participants" style={{ gap: 8 }}>
          {participants.map((p) => (
            <Row key={p.id}>
              <Avatar name={p.display_name} color={p.avatar_color} />
              <Body style={{ flex: 1 }}>{p.display_name ?? 'Ehemaliges Mitglied'}</Body>
              <Pill label={p.status === 'waitlist' ? `Warteliste ${p.waitlist_pos}` : STATUS_LABEL[p.status]} color={statusColor(t, p.status)} />
            </Row>
          ))}
        </View>
      )}
    </Screen>
  );
}
