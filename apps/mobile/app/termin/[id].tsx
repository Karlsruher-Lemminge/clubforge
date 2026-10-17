/** Termin-Detail mit Zusage und Teilnehmerliste (Mockup Bildschirm 3, F-RSVP-01…03). */
import {
  type CommitmentStatus,
  dateLocale,
  eventDefaultsOf,
  eventChatId,
  fmtDay,
  fmtTerms,
  fmtDayLong,
  fmtTime,
  occupancy,
  REMINDER_OPTIONS,
  setCommitment,
  setEventNotificationPref,
  statusLabel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import { eventGroups, useEventChatPreview, useEventNotificationPref, useOccurrence, useParticipants } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Clock, MapPin, MessageCircle, Pencil, Repeat } from '../../src/ui/icons';
import { Avatar, Body, Chip, Group, GroupChips, IconButton, ListRow, Loading, NavyHeader, RsvpBar, Screen, Section, StatusPill, Text } from '../../src/ui/kit';
import { OccurrenceAttachments } from '../../src/ui/occurrence-attachments';
import { PlaceMap } from '../../src/ui/route-map';
import { RidesSection } from '../../src/ui/rides';
import { NotVisibleEvent } from '../../src/ui/calendar-groups';
import { ExportParticipants } from '../../src/ui/export';
import { ExtSections } from '../../src/ui/extensions';
import { GuestList, MyGuests } from '../../src/ui/guests';
import { statusColor, useTheme } from '../../src/ui/theme';

const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

export default function OccurrenceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const modules = useModules();
  const E = useAllTerms().event;
  const reminderDefault = eventDefaultsOf(useClubConfig()).reminder_min;
  const db = usePowerSync();
  const me = useMe();
  const { occurrence: o, isLoading } = useOccurrence(id);
  const { data: participants } = useParticipants(id);
  const preview = useEventChatPreview(eventChatId(id));
  const notifyPref = useEventNotificationPref(o?.event_id ?? '');

  if (isLoading || !o)
    return (
      <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} backLabel={tr('common.back')} />
        {isLoading ? <Loading label={tr('common.loading')} /> : <NotVisibleEvent />}
      </View>
    );

  const deadline = new Date(new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000);
  const closed = Date.now() >= deadline.getTime();
  const answer = (s: CommitmentStatus) => void setCommitment(db, me, o.id, s);
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  const canEdit = !!(o.may_edit || o.i_am_responsible);
  const hideList = o.participants_visibility === 'responsible' && !o.i_am_responsible;
  const hasPlace = o.place_lat !== null && o.place_lon !== null;

  return (
    <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        onBack={back}
        backLabel={tr('common.back')}
        actions={canEdit ? <IconButton testID="occ-edit" icon={Pencil} label={tr('calendar.editOne', { one: E.one })} onNavy onPress={() => router.push(`/termin/bearbeiten/${o.id}`)} /> : undefined}
      >
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 33, color: t.onNavy }}>
          {o.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 10 }}>
          <Text style={{ fontSize: FS.md, color: t.mutedOnNavy }}>{fmtDayLong(o.start_at, fmtLocale)}</Text>
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.onNavy }}>
            {tr('calendar.timeRange', { start: fmtTime(o.start_at, fmtLocale), end: fmtTime(o.end_at, fmtLocale) })}
          </Text>
        </View>
        <GroupChips testID="occ-groups" groups={eventGroups(o)} onNavy />
        {o.rrule ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Repeat size={15} color={t.mutedOnNavy} strokeWidth={2} />
            <Text style={{ fontSize: FS.sm, color: t.mutedOnNavy }}>{tr('calendar.seriesPart')}</Text>
          </View>
        ) : null}
        {o.cancelled_at ? <StatusPill label={o.cancel_reason ? tr('calendar.cancelledReason', { reason: o.cancel_reason }) : tr('calendar.cancelled')} color={t.danger} /> : null}
      </NavyHeader>

      <Screen>
        {o.location || o.description || hasPlace ? (
          <Group>
            {o.location || o.place_name ? <ListRow icon={MapPin} title={o.location || o.place_name || ''} subtitle={o.place_address && o.place_address !== o.location ? o.place_address : undefined} /> : null}
            {hasPlace ? (
              <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
                <PlaceMap name={o.place_name || o.location || o.title} lat={o.place_lat as number} lon={o.place_lon as number} testID="occurrence-place" />
              </View>
            ) : null}
            {o.description ? (
              <View style={{ padding: 14 }}>
                <Body>{o.description}</Body>
              </View>
            ) : null}
          </Group>
        ) : null}

        <Section
          title={tr('calendar.yourAnswer')}
          action={
            o.pending > 0 ? (
              <StatusPill testID="pending" label={tr('calendar.sending')} color={t.declined} />
            ) : o.my_status ? (
              <StatusPill
                testID="my-status"
                label={o.my_status === 'waitlist' ? tr('calendar.waitlistPlace', { pos: o.my_waitlist_pos ?? '' }) : statusLabel(o.my_status, locale)}
                color={statusColor(t, o.my_status)}
              />
            ) : undefined
          }
        >
          <RsvpBar options={options} value={o.my_status} onSelect={answer} disabled={!!o.cancelled_at} isDisabled={(s) => closed && s !== 'declined'} />
          {modules.guests ? <MyGuests o={o} /> : null}
          <Text testID="capacity" style={{ fontSize: FS.sm, color: t.muted }}>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.text }}>{occupancy(o.going, o.guests).taken}</Text>
            {o.capacity ? tr('calendar.ofCapacity', { capacity: o.capacity }) : ''}
            {tr('calendar.goingWord')}
            {o.guests ? tr('calendar.guestsOf', { count: o.guests }) : ''}
            {o.maybe ? tr('calendar.maybeCount', { count: o.maybe }) : ''}
            {o.waitlist ? tr('calendar.waitlistCount', { count: o.waitlist }) : ''}
          </Text>
          {o.min_participants && (o.going ?? 0) < o.min_participants ? (
            <Text testID="min-participants" style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.minLeft', { left: o.min_participants - (o.going ?? 0), min: o.min_participants })}</Text>
          ) : null}
          {closed ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Clock size={15} color={t.muted} strokeWidth={1.8} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('errors.rsvp_closed')}</Text>
            </View>
          ) : (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>
              {tr('calendar.signupUntil', { day: fmtDay(deadline.toISOString(), fmtLocale), time: fmtTime(deadline.toISOString(), fmtLocale) })}
            </Text>
          )}
        </Section>

        <Group>
          <ListRow
            testID="event-chat"
            icon={MessageCircle}
            onPress={() => router.push(`/chats/${eventChatId(o.id)}?occ=${o.id}`)}
            title={fmtTerms(tr('calendar.eventChat'), E)}
            subtitle={
              preview.data.length ? (
                <View>
                  {[...preview.data].reverse().map((m) => (
                    <Text key={m.id} numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
                      {m.display_name}: {m.deleted_at ? tr('calendar.messageDeleted') : m.body}
                    </Text>
                  ))}
                </View>
              ) : (
                tr('calendar.writeFirst')
              )
            }
          />
        </Group>

        {modules.integrations ? <ExtSections occurrenceId={o.id} /> : null}

        {modules.rides ? <RidesSection o={o} /> : null}

        <OccurrenceAttachments occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} />

        <Section title={tr('nav.notifications')} testID="event-notify">
          {o.rrule ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Chip
                testID="event-notify-new"
                label={tr('calendar.notifyNew', { other: E.other })}
                selected={notifyPref.notifyNew}
                onPress={() => void setEventNotificationPref(db, me, o.event_id, { notifyNewOccurrences: !notifyPref.notifyNew })}
              />
            </View>
          ) : null}
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.reminderHint')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {REMINDER_OPTIONS.map((r) => {
              const label = tr(`calendar.reminder.${r.min}`);
              return (
                <Chip
                  key={r.min}
                  testID={`event-reminder-${r.min}`}
                  label={r.min === reminderDefault ? tr('calendar.reminderDefault', { label }) : label}
                  selected={(notifyPref.reminderMin ?? reminderDefault) === r.min}
                  onPress={() => void setEventNotificationPref(db, me, o.event_id, { reminderMin: r.min === reminderDefault ? null : r.min })}
                />
              );
            })}
          </View>
        </Section>

        <Section title={hideList || participants.length === 0 ? tr('calendar.participants') : tr('calendar.participantsCount', { count: participants.length })}>
          {hideList ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('calendar.listHidden')}</Text>
          ) : participants.length === 0 ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('calendar.noRsvps')}</Text>
          ) : (
            <Group testID="participants">
              {participants.map((p) => (
                <ListRow
                  key={p.id}
                  leading={<Avatar id={p.member_id} name={p.display_name} color={p.avatar_color} />}
                  title={p.display_name ?? tr('calendar.formerMember')}
                  trailing={<StatusPill label={p.status === 'waitlist' ? tr('calendar.waitlistPos', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale)} color={statusColor(t, p.status)} />}
                />
              ))}
            </Group>
          )}
          {hideList ? null : <GuestList occurrenceId={o.id} />}
          <ExportParticipants occurrenceId={o.id} />
        </Section>
      </Screen>
    </View>
  );
}
