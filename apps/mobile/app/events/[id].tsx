/**
 * Termin-Detail mit Zusage und Teilnehmerliste (F-RSVP-01…03): Titel und Zeit im Kopf, die Antwort fest am unteren Rand,
 * dazwischen die Beschreibung und eine Karte mit Ort, „Wer kommt“, Chat und Erinnerung, danach Strecke und Anhänge. Was
 * selten gebraucht wird, steht im Menü „…“ (`OccurrenceMenu`). Am Desktop steht die Karte in einer zweiten Spalte.
 */
import {
  effectiveChannel,
  eventChatId,
  eventDefaultsOf,
  fmtTerms,
  markdownToPlain,
  meetingAndPlace,
  REMINDER_OPTIONS,
  setEventNotificationPref,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import {
  eventGroups,
  type OccurrenceRow,
  useChats,
  useEventChatPreview,
  useEventNotificationPref,
  useMemberNames,
  useNotificationPrefs,
  useNowIso,
  useOccurrence,
  useRides,
} from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useNotificationMatrix } from '../../src/notification-summary';
import { usePushHere } from '../../src/push-here';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Bell, Check, MessageCircle, Repeat } from '../../src/ui/icons';
import { Badge, Button, Group, GroupChips, Loading, NavyHeader, Screen, StatusPill, SwitchRow, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { AttendanceSection, MyAttendance } from '../../src/ui/attendance';
import { AttachmentsInProgress, OccurrenceAttachments, type OccurrenceFiles, OccurrenceMaps, useOccurrenceFiles } from '../../src/ui/occurrence-attachments';
import { RideOffer, RidesSection } from '../../src/ui/rides';
import { ArchivedOccurrenceView } from '../../src/ui/archived-occurrence';
import { ShareOccurrence } from '../../src/ui/export';
import { ExtSections } from '../../src/ui/extensions';
import { MyGuests, useMyGuests } from '../../src/ui/guests';
import { OccurrenceAnswer, useStickyAnswer } from '../../src/ui/occurrence/answer';
import { OccurrenceWhen, useSeriesText } from '../../src/ui/occurrence/hero';
import { OccurrenceMenu } from '../../src/ui/occurrence/menu';
import { PeopleSection, responsibleIds } from '../../src/ui/occurrence/people';
import { CardRow, hasMeeting, hasPlace, MeetingRow, PlaceRow } from '../../src/ui/occurrence/rows';
import { useDetailWidth } from '../../src/ui/split';
import { focusRing, useTheme } from '../../src/ui/theme';

const back = () => (router.canGoBack() ? router.back() : router.replace('/calendar'));

export default function OccurrenceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr } = useI18n();
  const { occurrence: o, isLoading } = useOccurrence(id);

  if (isLoading || !o)
    return (
      <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
        {/* Nicht auf dem Gerät: älter als das Sync-Fenster oder nicht sichtbar; online nachlesen (archive.ts) */}
        {isLoading ? (
          <>
            <NavyHeader onBack={back} backLabel={tr('common.back')} />
            <Loading label={tr('common.loading')} />
          </>
        ) : (
          <ArchivedOccurrenceView id={id} onBack={back} />
        )}
      </View>
    );

  return <Loaded key={o.id} o={o} />;
}

function Loaded({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const canEdit = !!(o.may_edit || o.i_am_responsible);
  const files = useOccurrenceFiles({ occurrenceId: o.id, eventId: o.event_id, canEdit });
  return (
    <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        onBack={back}
        backLabel={tr('common.back')}
        title={o.title}
        titleStyle={o.cancelled_at ? { textDecorationLine: 'line-through' } : undefined}
        subtitle={<OccurrenceWhen o={o} />}
        actions={
          <>
            <ShareOccurrence o={o} onNavy />
            {canEdit ? <OccurrenceMenu o={o} files={files} /> : null}
          </>
        }
      />
      <Detail o={o} canEdit={canEdit} files={files} />
    </View>
  );
}

function Detail({ o, canEdit, files }: { o: OccurrenceRow; canEdit: boolean; files: OccurrenceFiles }) {
  const modules = useModules();
  const wide = useDetailWidth() >= 1000;
  const sticky = useStickyAnswer(o);
  const answer = <OccurrenceAnswer o={o} sticky={sticky} />;
  const place = useMemo(
    () => (o.place_lat !== null && o.place_lon !== null ? { name: o.place_name || meetingAndPlace(o).place || o.title, at: [o.place_lon, o.place_lat] as [number, number] } : null),
    [o.place_lat, o.place_lon, o.place_name, o.location, o.meeting, o.title],
  );
  const facts = (
    <>
      <Meta o={o} />
      {sticky ? null : answer}
      <AttachmentsInProgress f={files} />
      {modules.attendance ? <MyAttendance occurrenceId={o.id} /> : null}
    </>
  );
  const guests = useMyGuests(o);
  const where = (
    <>
      {hasMeeting(o) ? <MeetingRow o={o} /> : null}
      {hasPlace(o) ? <PlaceRow o={o} /> : null}
    </>
  );
  const rides = useRides(o.id);
  const hasRides = modules.rides && rides.data.length > 0;
  // Wer gerade die erste Fahrt anbietet, sieht sie danach aufgeklappt
  const [offered, setOffered] = useState(false);
  const people = (
    <>
      <PeopleSection key={`people-${wide}`} o={o} open={wide} />
      {guests.mine.length ? <MyGuests guests={guests} /> : null}
      {hasRides ? <RidesSection key={`rides-${wide}`} o={o} open={wide || offered} /> : null}
      <EventChat o={o} />
      <Reminders o={o} />
    </>
  );
  const offer = modules.rides && !hasRides && !rides.isLoading ? <RideOffer o={o} onOffered={() => setOffered(true)} /> : null;
  const content = (
    <>
      {modules.attendance ? <AttendanceSection o={o} /> : null}
      <OccurrenceMaps occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} place={place} />
      {modules.integrations ? <ExtSections occurrenceId={o.id} eventId={o.event_id} /> : null}
    </>
  );
  return (
    <>
      <Screen>
        {wide ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 28 }}>
            <View style={{ flex: 3, minWidth: 0, gap: 16 }}>
              {facts}
              <About o={o} />
              {hasMeeting(o) || hasPlace(o) ? <Group>{where}</Group> : null}
              {content}
            </View>
            <View style={{ flex: 2, minWidth: 0, gap: 16 }}>
              <Group>{people}</Group>
              {offer}
              <OccurrenceAttachments f={files} />
            </View>
          </View>
        ) : (
          <>
            {facts}
            <About o={o} />
            <Group>
              {where}
              {people}
            </Group>
            {offer}
            {content}
            <OccurrenceAttachments f={files} />
          </>
        )}
      </Screen>
      {sticky ? answer : null}
    </>
  );
}

/** Gruppen, „Teil einer Terminserie“ und eine Absage samt Grund. */
function Meta({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const series = useSeriesText(o);
  const groups = eventGroups(o);
  if (!groups.length && !o.rrule && !o.cancelled_at) return null;
  return (
    <View style={{ gap: 8 }}>
      {o.cancelled_at ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <StatusPill label={o.cancel_reason ? tr('calendar.cancelledReason', { reason: o.cancel_reason }) : tr('calendar.cancelled')} color={t.danger} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 4 }}>
        <GroupChips testID="occ-groups" groups={groups} />
        {o.rrule ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Repeat size={15} color={t.muted} strokeWidth={2} />
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{series}</Text>
          </View>
        ) : null}
        {o.source_name ? <Text testID="occ-source" style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.viaSource', { name: o.source_name })}</Text> : null}
      </View>
    </View>
  );
}

/** Beschreibung und Verantwortliche. */
function About({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const ids = useMemo(() => responsibleIds(o), [o]);
  const { data: people } = useMemberNames(ids);
  const names = ids
    .map((id) => {
      const name = people.find((p) => p.id === id)?.display_name;
      return name && id === me ? tr('calendar.detail.you', { name }) : name;
    })
    .filter((n): n is string => !!n);
  if (!o.description && !names.length) return null;
  return (
    <View style={{ gap: 8 }}>
      {/* Markdown-light wie bei Neuigkeiten: Links (auch nackte Adressen) sind anklickbar, Zeilenumbrüche bleiben */}
      {o.description ? <Markdown testID="occ-description" source={o.description} /> : null}
      {names.length ? (
        <Text testID="occ-responsible" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('calendar.detail.responsible', { count: names.length, names: names.join(', ') })}
        </Text>
      ) : null}
    </View>
  );
}

/** Chat zum Termin: letzte Nachricht, Zahl der ungelesenen. */
function EventChat({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  const chatId = eventChatId(o.id);
  const preview = useEventChatPreview(chatId);
  const unread = useChats().data.find((c) => c.id === chatId)?.unread ?? 0;
  const last = preview.data[0]; // neueste zuerst
  return (
    <CardRow
      testID="event-chat"
      icon={MessageCircle}
      title={fmtTerms(tr('calendar.eventChat'), E)}
      subtitle={
        last ? (
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
            {last.blocked ? tr('content.blockedMessage') : `${last.display_name}: ${last.deleted_at ? tr('calendar.messageDeleted') : markdownToPlain(last.body, { chat: true })}`}
          </Text>
        ) : (
          tr('calendar.writeFirst')
        )
      }
      trailing={
        unread > 0 ? (
          <View accessible accessibilityLabel={tr('calendar.detail.unread', { count: unread })}>
            <Badge testID="event-chat-unread" count={unread} />
          </View>
        ) : null
      }
      onPress={() => router.push(`/chats/${chatId}?occ=${o.id}`)}
    />
  );
}

/** Erinnerung (F-NOT-04) in einer Zeile; aufgeklappt die Vorlaufzeit und, bei Serien, neue Termine verfolgen. */
function Reminders({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const E = useAllTerms().event;
  const [open, setOpen] = useState(false);
  const reminderDefault = eventDefaultsOf(useClubConfig()).reminder_min;
  const now = useNowIso(60_000);
  const pref = useEventNotificationPref(o.event_id);
  const value = pref.reminderMin ?? reminderDefault;
  const divider = { borderTopWidth: 1, borderTopColor: t.divider };
  // Erinnerungen kommen im Standard nur als Push: Ist er aus, verspräche die Zeile etwas, das nie kommt
  const here = usePushHere();
  const { matrix } = useNotificationMatrix();
  const prefs = useNotificationPrefs();
  const rule = matrix.find((r) => r.key === 'reminder');
  const channel = (c: 'push' | 'mail' | 'bell') => !!rule && effectiveChannel(rule, prefs.data.find((p) => p.event_type === 'reminder'), c);
  const silent = value === 0 || o.end_at <= now || prefs.isLoading || !rule || channel('mail') || channel('bell') ? null : !channel('push') ? 'rule' : here === 'off' || here === 'unsupported' ? 'device' : null;
  return (
    <View testID="event-notify">
      <CardRow testID="event-reminder" icon={Bell} title={tr('calendar.detail.reminderIs', { when: tr(`calendar.reminder.${value}`) })} subtitle={silent ? <Text testID="event-reminder-silent" style={{ fontSize: FS.sm, color: t.muted }}>{tr(silent === 'rule' ? 'calendar.detail.reminderNoPushRule' : 'calendar.detail.reminderNoPush')}</Text> : undefined} expanded={open} onPress={() => setOpen(!open)} />
      {open ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={tr('calendar.detail.reminder')} style={{ paddingLeft: 50, paddingRight: 14, paddingBottom: 8 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted, paddingBottom: 6 }}>{tr('calendar.detail.reminderHelp')}</Text>
          {silent ? (
            <View style={{ alignSelf: 'flex-start', paddingBottom: 8 }}>
              <Button testID="event-reminder-push" kind="secondary" label={tr(silent === 'rule' ? 'calendar.detail.reminderSettingsOpen' : here === 'off' ? 'calendar.detail.reminderPushOpen' : 'notify.pushHere.openDevices')} onPress={() => router.push(silent === 'rule' ? '/profile/notifications' : '/profile/devices')} />
            </View>
          ) : null}
          {REMINDER_OPTIONS.map((r) => {
            const on = r.min === value;
            const text = tr(`calendar.reminder.${r.min}`);
            return (
              <Pressable
                key={r.min}
                testID={`event-reminder-${r.min}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, selected: on }}
                onPress={() => {
                  void setEventNotificationPref(db, me, o.event_id, { reminderMin: r.min === reminderDefault ? null : r.min });
                  setOpen(false);
                }}
                style={(s) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }, divider, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
              >
                <Text style={{ flex: 1, fontSize: FS.md, fontWeight: on ? '700' : '400', color: t.text }}>{r.min === reminderDefault ? tr('calendar.reminderDefault', { label: text }) : text}</Text>
                {on ? <Check size={16} color={t.text} strokeWidth={3} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {open && o.rrule ? (
        <View style={divider}>
          <SwitchRow
            testID="event-notify-new"
            label={tr('calendar.notifyNew', { other: E.other })}
            value={pref.notifyNew}
            onChange={(on) => void setEventNotificationPref(db, me, o.event_id, { notifyNewOccurrences: on })}
          />
        </View>
      ) : null}
    </View>
  );
}
