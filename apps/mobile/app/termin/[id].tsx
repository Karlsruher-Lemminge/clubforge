/**
 * Termin-Detail mit Zusage und Teilnehmerliste (F-RSVP-01…03): Titel und Zeit im Kopf, die Antwort fest am unteren Rand,
 * dazwischen Treffpunkt, „Wer kommt“ und „Mitfahren“ als Zeilen, eine Karte für Treffpunkt und Strecke, dann alles
 * Weitere. Am Desktop stehen Personen, Anhänge und Erinnerung in einer zweiten Spalte.
 */
import {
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
import { type ReactNode, useMemo } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import {
  eventGroups,
  type OccurrenceRow,
  useChats,
  useEventChatPreview,
  useEventNotificationPref,
  useMemberNames,
  useOccurrence,
} from '../../src/data';
import { useCalm } from '../../src/display';
import { useGroupTone } from '../../src/group-tones';
import { useI18n } from '../../src/i18n';
import { occurrenceColor } from '../../src/ui/calm';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { MessageCircle, Pencil, Repeat } from '../../src/ui/icons';
import { Badge, Button, GroupChips, IconButton, Loading, NavyHeader, Screen, Segmented, StatusPill, SwitchRow, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { SelectLine } from '../../src/ui/select-line';
import { AttendanceSection, MyAttendance } from '../../src/ui/attendance';
import { OccurrenceAttachments, OccurrenceMaps } from '../../src/ui/occurrence-attachments';
import { RidesSection } from '../../src/ui/rides';
import { ArchivedOccurrenceView } from '../../src/ui/archived-occurrence';
import { ShareOccurrence } from '../../src/ui/export';
import { ExtSections } from '../../src/ui/extensions';
import { MyGuests } from '../../src/ui/guests';
import { OccurrenceAnswer, useStickyAnswer } from '../../src/ui/occurrence/answer';
import { OccurrenceHero } from '../../src/ui/occurrence/hero';
import { PeopleSection, responsibleIds } from '../../src/ui/occurrence/people';
import { MeetingRow, PlaceRow } from '../../src/ui/occurrence/rows';
import { useDetailWidth } from '../../src/ui/split';
import { focusRing, useSectionSurface, useTheme } from '../../src/ui/theme';

const back = () => (router.canGoBack() ? router.back() : router.replace('/kalender'));

export default function OccurrenceScreen() {
  const tone = useGroupTone();
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  const { occurrence: o, isLoading } = useOccurrence(id);
  // Sehr schmal (oder „Gut lesbar“ am kleinen Handy): Bearbeiten nur als Symbol, damit der Kopf in eine Zeile passt
  const narrow = useDetailWidth() < 380;
  // Ansicht „Minimalistisch“: Gruppe, Titel und Zeit im Kopf in der kräftigen Farbe des Termins (F-DAR-04)
  const calm = useCalm();

  if (isLoading || !o)
    return (
      <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader dark onBack={back} backLabel={tr('common.back')} />
        {/* Nicht auf dem Gerät: älter als das Sync-Fenster oder nicht sichtbar; online nachlesen (archive.ts) */}
        {isLoading ? <Loading label={tr('common.loading')} /> : <ArchivedOccurrenceView id={id} />}
      </View>
    );

  const canEdit = !!(o.may_edit || o.i_am_responsible);
  return (
    <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        dark
        onBack={back}
        backLabel={tr('common.back')}
        tint={calm ? occurrenceColor(o, tone) : undefined}
        actions={
          <>
            {canEdit && narrow ? (
              <IconButton testID="occ-edit" icon={Pencil} onNavy label={tr('calendar.editOne', { one: E.one })} onPress={() => router.push(`/termin/bearbeiten/${o.id}`)} />
            ) : canEdit ? (
              <Button
                testID="occ-edit"
                kind="secondary"
                onNavy
                icon={Pencil}
                label={tr('common.edit')}
                a11yLabel={tr('calendar.editOne', { one: E.one })}
                onPress={() => router.push(`/termin/bearbeiten/${o.id}`)}
                style={{ minHeight: 44, paddingHorizontal: 12 }}
              />
            ) : null}
            <ShareOccurrence o={o} onNavy />
          </>
        }
      >
        <OccurrenceHero o={o} />
      </NavyHeader>
      <Detail o={o} canEdit={canEdit} />
    </View>
  );
}

function Detail({ o, canEdit }: { o: OccurrenceRow; canEdit: boolean }) {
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
      {modules.attendance ? <MyAttendance occurrenceId={o.id} /> : null}
    </>
  );
  const people = (
    <View>
      <PeopleSection key={`people-${wide}`} o={o} open={wide} />
      {modules.guests ? <MyGuests o={o} /> : null}
      {modules.rides ? <RidesSection key={`rides-${wide}`} o={o} open={wide} /> : null}
    </View>
  );
  const content = (
    <>
      {modules.attendance ? <AttendanceSection o={o} /> : null}
      <OccurrenceMaps occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} place={place} />
      <About o={o} />
      <EventChat o={o} />
      {modules.integrations ? <ExtSections occurrenceId={o.id} eventId={o.event_id} /> : null}
    </>
  );
  const extras = (
    <>
      <OccurrenceAttachments occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} />
      <Reminders o={o} />
    </>
  );
  return (
    <>
      <Screen>
        {wide ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 28 }}>
            <View style={{ flex: 3, minWidth: 0, gap: 16 }}>
              {facts}
              <MeetingRow o={o} />
              <PlaceRow o={o} />
              {content}
            </View>
            <View style={{ flex: 2, minWidth: 0, gap: 16 }}>
              {people}
              {extras}
            </View>
          </View>
        ) : (
          <>
            {facts}
            <View>
              <MeetingRow o={o} />
              <PlaceRow o={o} />
              {people}
            </View>
            {content}
            {extras}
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
  // In der Ansicht „Minimalistisch“ stehen die Gruppen im Kopf
  const calm = useCalm();
  const { t: tr } = useI18n();
  const groups = calm ? [] : eventGroups(o);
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
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.seriesPart')}</Text>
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

/** Chat zum Termin als Fläche: Symbol, Titel, letzte Nachrichten, Zahl der ungelesenen. */
function EventChat({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  const chatId = eventChatId(o.id);
  const preview = useEventChatPreview(chatId);
  const unread = useChats().data.find((c) => c.id === chatId)?.unread ?? 0;
  const surface = useSectionSurface();
  const lines = [...preview.data].reverse();
  return (
    <Pressable
      testID="event-chat"
      accessibilityRole="button"
      onPress={() => router.push(`/chats/${chatId}?occ=${o.id}`)}
      style={({ pressed, ...st }) => [
        surface,
        { flexDirection: 'row', alignItems: 'center', gap: 12 },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.85 },
      ]}
    >
      <MessageCircle size={22} color={t.text} strokeWidth={2} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{fmtTerms(tr('calendar.eventChat'), E)}</Text>
        {lines.length ? (
          lines.map((m) => (
            <Text key={m.id} numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
              {m.blocked ? tr('content.blockedMessage') : `${m.display_name}: ${m.deleted_at ? tr('calendar.messageDeleted') : markdownToPlain(m.body, { chat: true })}`}
            </Text>
          ))
        ) : (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.writeFirst')}</Text>
        )}
      </View>
      {unread > 0 ? (
        <View accessible accessibilityLabel={tr('calendar.detail.unread', { count: unread })}>
          <Badge testID="event-chat-unread" count={unread} />
        </View>
      ) : null}
    </Pressable>
  );
}

function SubHeading({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

/** Erinnerung (F-NOT-04) und, bei Serien, neue Termine verfolgen. */
function Reminders({ o }: { o: OccurrenceRow }) {
  const { t: tr } = useI18n();
  // „Minimalistisch“: Erinnerung als eine Zeile „…: 2 Std. ▾“
  const calm = useCalm();
  const db = usePowerSync();
  const me = useMe();
  const E = useAllTerms().event;
  const reminderDefault = eventDefaultsOf(useClubConfig()).reminder_min;
  const pref = useEventNotificationPref(o.event_id);
  const label = tr('calendar.detail.reminder');
  const value = String(pref.reminderMin ?? reminderDefault);
  const options = REMINDER_OPTIONS.map((r) => {
    const text = tr(`calendar.reminder.${r.min}`);
    return { key: String(r.min), label: r.min === reminderDefault ? tr('calendar.reminderDefault', { label: text }) : text, testID: `event-reminder-${r.min}` };
  });
  const change = (k: string) => {
    const min = Number(k);
    void setEventNotificationPref(db, me, o.event_id, { reminderMin: min === reminderDefault ? null : min });
  };
  return (
    <View testID="event-notify" style={{ gap: 8 }}>
      {calm ? (
        <SelectLine testID="event-reminder" label={label} value={value} onChange={change} options={options} />
      ) : (
        <>
          <SubHeading>{label}</SubHeading>
          <Segmented label={label} value={value} onChange={change} options={options} />
        </>
      )}
      {o.rrule ? (
        <SwitchRow
          testID="event-notify-new"
          label={tr('calendar.notifyNew', { other: E.other })}
          value={pref.notifyNew}
          onChange={(on) => void setEventNotificationPref(db, me, o.event_id, { notifyNewOccurrences: on })}
        />
      ) : null}
    </View>
  );
}
