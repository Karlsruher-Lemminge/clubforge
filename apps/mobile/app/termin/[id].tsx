/**
 * Termin-Detail mit Zusage und Teilnehmerliste (F-RSVP-01…03), Aufbau nach dem Entwurf „Startblock“: Überblick mit
 * großer Startzeit, Fläche „Deine Antwort“, Strecke, Mitfahrten, Chat, Anhänge, Erinnerung, Teilnehmende. Am Desktop
 * stehen Anhänge, Erinnerung und Teilnehmende in einer zweiten Spalte.
 */
import {
  type CommitmentStatus,
  dateLocale,
  eventDefaultsOf,
  eventChatId,
  fmtDay,
  fmtTerms,
  fmtDayLong,
  fmtTime,
  localDate,
  markdownToPlain,
  occupancy,
  REMINDER_OPTIONS,
  setCommitment,
  setEventNotificationPref,
  statusLabel,
  webAddress,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import {
  eventGroups,
  type OccurrenceRow,
  useChats,
  useEventChatPreview,
  useEventNotificationPref,
  useMemberNames,
  useNowIso,
  useOccurrence,
  useParticipants,
  useNotYetOpen,
} from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { occurrenceColor } from '../../src/ui/calm';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Clock, MapPin, MessageCircle, Pencil, Repeat } from '../../src/ui/icons';
import { Avatar, Badge, Button, Chip, GroupChips, IconButton, Loading, NavyHeader, RsvpBar, Screen, StatusPill, SwitchRow, Tag, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { SelectLine } from '../../src/ui/select-line';
import { AttendanceSection, MyAttendance } from '../../src/ui/attendance';
import { OccurrenceAttachments, OccurrenceRoutes } from '../../src/ui/occurrence-attachments';
import { PlaceMap } from '../../src/ui/route-map';
import { RidesSection } from '../../src/ui/rides';
import { ArchivedOccurrenceView } from '../../src/ui/archived-occurrence';
import { ExportParticipants, ShareOccurrence } from '../../src/ui/export';
import { ExtSections } from '../../src/ui/extensions';
import { GuestList, MyGuests, PersonRow } from '../../src/ui/guests';
import { useDetailWidth } from '../../src/ui/split';
import { accentText, focusRing, markInk, RADIUS, useSectionSurface, useTheme } from '../../src/ui/theme';

const back = () => (router.canGoBack() ? router.back() : router.replace('/kalender'));

/** So viele Teilnehmende stehen ohne „Alle anzeigen“ in der Liste. */
const PEOPLE_SHOWN = 8;

/** Ton der Status-Marke wie im Entwurf: Dabei auf Chip-Fläche, Vielleicht ruhig, Warteliste gestrichelt, Absage mit Rahmen. */
const statusTone = (s: string | null | undefined) => (s === 'going' ? 'chip' : s === 'maybe' ? 'muted' : s === 'waitlist' ? 'dashed' : 'outline');

export default function OccurrenceScreen() {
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
        <NavyHeader onBack={back} backLabel={tr('common.back')} />
        {/* Nicht auf dem Gerät: älter als das Sync-Fenster oder nicht sichtbar; online nachlesen (archive.ts) */}
        {isLoading ? <Loading label={tr('common.loading')} /> : <ArchivedOccurrenceView id={id} />}
      </View>
    );

  const canEdit = !!(o.may_edit || o.i_am_responsible);
  return (
    <View testID="occurrence" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        onBack={back}
        backLabel={tr('common.back')}
        title={calm ? undefined : E.one}
        tint={calm ? occurrenceColor(o) : undefined}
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
        {calm ? <CalmHero o={o} /> : null}
      </NavyHeader>
      <Detail o={o} canEdit={canEdit} />
    </View>
  );
}

function Detail({ o, canEdit }: { o: OccurrenceRow; canEdit: boolean }) {
  const modules = useModules();
  const wide = useDetailWidth() >= 1000;
  const main = (
    <>
      <Overview o={o} />
      {modules.attendance ? <AttendanceSection o={o} /> : null}
      <Answer o={o} guests={!!modules.guests} attendance={!!modules.attendance} />
      <OccurrenceRoutes occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} />
      {modules.rides ? <RidesSection o={o} /> : null}
      <EventChat o={o} />
      {modules.integrations ? <ExtSections occurrenceId={o.id} /> : null}
    </>
  );
  const side = (
    <>
      <OccurrenceAttachments occurrenceId={o.id} eventId={o.event_id} canEdit={canEdit} />
      <Reminders o={o} />
      <Participants o={o} />
    </>
  );
  return (
    <Screen>
      {wide ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 24 }}>
          <View style={{ flex: 3, minWidth: 0, gap: 16 }}>{main}</View>
          <View style={{ flex: 2, minWidth: 0, gap: 16 }}>{side}</View>
        </View>
      ) : (
        <>
          {main}
          {side}
        </>
      )}
    </Screen>
  );
}

/** „heute“, „morgen“, „in 3 Tagen“ nach Kalendertagen in der Vereinszeit; läuft der Termin, „läuft gerade“. */
function useWhen(o: OccurrenceRow): string {
  const { t: tr } = useI18n();
  const now = useNowIso(60_000);
  const t = Date.parse(now);
  if (t >= Date.parse(o.end_at)) return tr('calendar.detail.past');
  if (t >= Date.parse(o.start_at)) return tr('calendar.detail.running');
  const days = Math.round((Date.parse(localDate(o.start_at)) - Date.parse(localDate(now))) / 86_400_000);
  if (days <= 0) return tr('calendar.detail.today');
  if (days === 1) return tr('calendar.detail.tomorrow');
  return tr('calendar.detail.inDays', { count: days });
}

/** Kopf der Ansicht „Minimalistisch“: Gruppen, Titel, Startzeit mit Tag und „bis … , heute“, in Weiß auf der Farbe des Termins. */
function CalmHero({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const when = useWhen(o);
  const sameDay = localDate(o.start_at) === localDate(o.end_at);
  const until = sameDay ? tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.untilDay', { day: fmtDay(o.end_at, dl), time: fmtTime(o.end_at, dl) });
  const groups = eventGroups(o)
    .map((g) => g.name)
    .join(', ');
  const struck = o.cancelled_at ? 'line-through' : 'none';
  return (
    <View testID="occ-hero" style={{ gap: 4, paddingBottom: 4 }}>
      {groups ? (
        <Text testID="occ-groups" style={{ fontSize: FS.sm, fontWeight: '700', color: t.mutedOnNavy }}>
          {groups}
        </Text>
      ) : null}
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: t.onNavy, textDecorationLine: struck }}>
        {o.title}
      </Text>
      <Text style={{ fontSize: FS.md, fontWeight: '900', color: t.onNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck }}>
        {fmtDayLong(o.start_at, dl)}, {fmtTime(o.start_at, dl)}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.mutedOnNavy }}>{tr('calendar.detail.untilWhen', { until, when })}</Text>
    </View>
  );
}

/** Überblick: Gruppe, Titel, große Startzeit mit Datum, Ort mit „Route planen“, Beschreibung, Verantwortliche. */
function Overview({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  // In der Ansicht „Minimalistisch“ stehen Gruppe, Titel und Zeit schon im Kopf (CalmHero)
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const me = useMe();
  const when = useWhen(o);
  const hasPlace = o.place_lat !== null && o.place_lon !== null;
  const place = o.location || o.place_name;
  const address = o.place_address && o.place_address !== o.location ? o.place_address : null;
  // Videokonferenz als Ort (z. B. meet.google.com/…): als Link öffnen
  const placeUrl = o.place_name ? null : webAddress(o.location);
  const sameDay = localDate(o.start_at) === localDate(o.end_at);
  const until = sameDay ? tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.untilDay', { day: fmtDay(o.end_at, dl), time: fmtTime(o.end_at, dl) });
  const ids = useMemo(() => {
    try {
      const v: unknown = JSON.parse(o.responsible_ids ?? '[]');
      return Array.isArray(v) ? (v as string[]) : [];
    } catch {
      return [];
    }
  }, [o.responsible_ids]);
  const { data: people } = useMemberNames(ids);
  const responsible = ids
    .map((rid) => {
      const name = people.find((p) => p.id === rid)?.display_name;
      if (!name) return null;
      return rid === me ? tr('calendar.detail.you', { name }) : name;
    })
    .filter((n): n is string => !!n);

  return (
    <View style={{ gap: 8 }}>
      {calm ? null : (
        <>
      <GroupChips testID="occ-groups" groups={eventGroups(o)} />
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: t.text }}>
        {o.title}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', columnGap: 14, rowGap: 4, marginTop: 4 }}>
        <Text
          style={{
            fontFamily: FAMILY.display,
            fontSize: 64,
            lineHeight: 60,
            color: o.cancelled_at ? t.muted : accentText(t),
            fontVariant: ['tabular-nums'],
            textDecorationLine: o.cancelled_at ? 'line-through' : 'none',
          }}
        >
          {fmtTime(o.start_at, dl)}
        </Text>
        <View style={{ paddingBottom: 2, flexShrink: 1 }}>
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{fmtDayLong(o.start_at, dl, 'always')}</Text>
          <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('calendar.detail.untilWhen', { until, when })}</Text>
        </View>
      </View>
        </>
      )}
      {o.rrule ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Repeat size={15} color={t.muted} strokeWidth={2} />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.seriesPart')}</Text>
        </View>
      ) : null}
      {o.cancelled_at ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <StatusPill label={o.cancel_reason ? tr('calendar.cancelledReason', { reason: o.cancel_reason }) : tr('calendar.cancelled')} color={t.danger} />
        </View>
      ) : null}
      {hasPlace ? (
        <View style={{ marginTop: 6 }}>
          <PlaceMap name={o.place_name || o.location || o.title} lat={o.place_lat as number} lon={o.place_lon as number} testID="occurrence-place" label={place || o.title} address={address} />
        </View>
      ) : place ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, minHeight: 32 }}>
          <MapPin size={18} color={t.muted} strokeWidth={2} />
          <View style={{ flex: 1 }}>
            {placeUrl ? (
              <Text testID="occ-location-link" accessibilityRole="link" onPress={() => void Linking.openURL(placeUrl)} style={{ fontSize: FS.md, color: accentText(t), textDecorationLine: 'underline' }}>
                {place}
              </Text>
            ) : (
              <Text style={{ fontSize: FS.md, color: t.text }}>{place}</Text>
            )}
            {address ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{address}</Text> : null}
          </View>
        </View>
      ) : null}
      {/* Markdown-light wie bei Neuigkeiten: Links (auch nackte Adressen) sind anklickbar, Zeilenumbrüche bleiben */}
      {o.source_name ? <Text testID="occ-source" style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.viaSource', { name: o.source_name })}</Text> : null}
      {o.description ? (
        <View style={{ marginTop: 4 }}>
          <Markdown testID="occ-description" source={o.description} />
        </View>
      ) : null}
      {responsible.length ? (
        <Text testID="occ-responsible" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('calendar.detail.responsible', { count: responsible.length, names: responsible.join(', ') })}
        </Text>
      ) : null}
    </View>
  );
}

/** Fläche „Deine Antwort“: Status, Dabei/Vielleicht/Nein, Belegung, Frist, Gäste. */
function Answer({ o, guests, attendance }: { o: OccurrenceRow; guests: boolean; attendance: boolean }) {
  const t = useTheme();
  const calm = useCalm();
  const surface = useSectionSurface();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const db = usePowerSync();
  const me = useMe();
  const deadline = new Date(new Date(o.start_at).getTime() - o.rsvp_deadline_min * 60_000);
  const closed = Date.now() >= deadline.getTime();
  const early = useNotYetOpen(o.rsvp_opens_at);
  const answer = (s: CommitmentStatus) => void setCommitment(db, me, o.id, s);
  const options: CommitmentStatus[] = o.allow_maybe ? ['going', 'maybe', 'declined'] : ['going', 'declined'];
  const due = closed ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Clock size={15} color={t.muted} strokeWidth={1.8} />
      <Text style={{ fontSize: FS.sm, color: t.muted, flexShrink: 1 }}>{tr('errors.rsvp_closed')}</Text>
    </View>
  ) : early && o.rsvp_opens_at ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Clock size={15} color={t.muted} strokeWidth={1.8} />
      <Text testID="rsvp-opens" style={{ fontSize: FS.sm, color: t.muted, flexShrink: 1 }}>
        {tr('calendar.signupFrom', { day: fmtDay(o.rsvp_opens_at, dl), time: fmtTime(o.rsvp_opens_at, dl) })}
      </Text>
    </View>
  ) : (
    <Text style={{ fontSize: FS.sm, color: t.muted }}>
      {tr('calendar.signupUntil', { day: fmtDay(deadline.toISOString(), dl), time: fmtTime(deadline.toISOString(), dl) })}
    </Text>
  );
  return (
    <View style={[surface, { gap: 12 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 }}>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: calm ? FS.md : FS.lg - 1, fontWeight: calm ? '900' : '700', color: t.text }}>
          {tr('calendar.yourAnswer')}
        </Text>
        {o.pending > 0 ? (
          <Tag testID="pending" tone="muted" label={tr('calendar.sending')} />
        ) : o.my_status && !(calm && o.my_status !== 'waitlist') ? (
          // „Minimalistisch“: Dabei, Vielleicht und Nein stehen schon im gewählten Knopf, nur die Warteliste braucht die Marke
          <Tag
            testID="my-status"
            tone={statusTone(o.my_status)}
            label={o.my_status === 'waitlist' ? tr('calendar.waitlistPlace', { pos: o.my_waitlist_pos ?? '' }) : statusLabel(o.my_status, locale)}
          />
        ) : null}
      </View>
      <RsvpBar options={options} value={o.my_status} onSelect={answer} disabled={!!o.cancelled_at} isDisabled={(s) => (closed || early) && s !== 'declined'} />
      <Text testID="capacity" style={{ fontSize: FS.md - 1, color: t.muted }}>
        <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text, fontVariant: ['tabular-nums'] }}>{occupancy(o.going, o.guests).taken}</Text>
        {o.capacity ? tr('calendar.ofCapacity', { capacity: o.capacity }) : ''}
        {tr('calendar.goingWord')}
        {o.guests ? tr('calendar.guestsOf', { count: o.guests }) : ''}
        {o.maybe ? tr('calendar.maybeCount', { count: o.maybe }) : ''}
        {o.waitlist ? tr('calendar.waitlistCount', { count: o.waitlist }) : ''}
      </Text>
      {o.min_participants && (o.going ?? 0) < o.min_participants ? (
        <Text testID="min-participants" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('calendar.minLeft', { left: o.min_participants - (o.going ?? 0), min: o.min_participants })}
        </Text>
      ) : null}
      {guests ? <MyGuests o={o} aside={due} /> : due}
      {attendance ? <MyAttendance occurrenceId={o.id} /> : null}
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
      <MessageCircle size={22} color={markInk(t)} strokeWidth={2} />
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

/** Erinnerung als Chips (F-NOT-04) und, bei Serien, neue Termine verfolgen. */
function Reminders({ o }: { o: OccurrenceRow }) {
  const { t: tr } = useI18n();
  // „Minimalistisch“: Erinnerung als eine Zeile „…: 2 Std. ▾“, neue Termine der Serie als Schalter
  const calm = useCalm();
  const db = usePowerSync();
  const me = useMe();
  const E = useAllTerms().event;
  const reminderDefault = eventDefaultsOf(useClubConfig()).reminder_min;
  const notifyPref = useEventNotificationPref(o.event_id);
  const reminderLabel = (min: number) => {
    const label = tr(`calendar.reminder.${min}`);
    return min === reminderDefault ? tr('calendar.reminderDefault', { label }) : label;
  };
  if (calm)
    return (
      <View testID="event-notify">
        <SelectLine
          testID="event-reminder"
          label={tr('calendar.detail.reminder')}
          value={String(notifyPref.reminderMin ?? reminderDefault)}
          onChange={(k) => {
            const min = Number(k);
            void setEventNotificationPref(db, me, o.event_id, { reminderMin: min === reminderDefault ? null : min });
          }}
          options={REMINDER_OPTIONS.map((r) => ({ key: String(r.min), label: reminderLabel(r.min), testID: `event-reminder-${r.min}` }))}
        />
        {o.rrule ? (
          <SwitchRow
            testID="event-notify-new"
            label={tr('calendar.notifyNew', { other: E.other })}
            value={notifyPref.notifyNew}
            onChange={() => void setEventNotificationPref(db, me, o.event_id, { notifyNewOccurrences: !notifyPref.notifyNew })}
          />
        ) : null}
      </View>
    );
  return (
    <View testID="event-notify" style={{ gap: 8 }}>
      <SubHeading>{tr('calendar.detail.reminder')}</SubHeading>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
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
    </View>
  );
}

/** Teilnehmende als Liste mit Status-Marke; „Liste exportieren“ für Verantwortliche, lange Listen eingeklappt. */
function Participants({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  // „Minimalistisch“: nur Abweichungen von „Dabei“ markieren, die Liste besteht meist aus Zusagen
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const { data: participants } = useParticipants(o.id);
  const [all, setAll] = useState(false);
  const hideList = o.participants_visibility === 'responsible' && !o.i_am_responsible;
  const responsible = useMemo(() => {
    try {
      return new Set(JSON.parse(o.responsible_ids ?? '[]') as string[]);
    } catch {
      return new Set<string>();
    }
  }, [o.responsible_ids]);
  const shown = all ? participants : participants.slice(0, PEOPLE_SHOWN);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 }}>
        <Text accessibilityRole="header" style={{ flex: 1, fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
          {hideList || participants.length === 0 ? tr('calendar.participants') : tr('calendar.participantsCount', { count: participants.length })}
        </Text>
        <ExportParticipants occurrenceId={o.id} />
      </View>
      {hideList ? (
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('calendar.listHidden')}</Text>
      ) : participants.length === 0 ? (
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('calendar.noRsvps')}</Text>
      ) : (
        <View testID="participants">
          {shown.map((p) => {
            const name = p.display_name ?? tr('calendar.formerMember');
            return (
              <PersonRow
                key={p.id}
                avatar={<Avatar id={p.member_id} name={p.display_name} color={p.avatar_color} size={36} />}
                name={p.member_id === me ? tr('calendar.detail.you', { name }) : name}
                note={[responsible.has(p.member_id) ? tr('calendar.detail.isResponsible') : null, p.comment].filter(Boolean).join(', ') || null}
                trailing={calm && p.status === 'going' ? undefined : <Tag tone={statusTone(p.status)} label={p.status === 'waitlist' ? tr('calendar.waitlistPos', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale)} />}
              />
            );
          })}
        </View>
      )}
      {!hideList && participants.length > PEOPLE_SHOWN ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            testID="participants-all"
            kind="ghost"
            label={all ? tr('calendar.detail.showLess') : tr('calendar.detail.showAll', { count: participants.length })}
            onPress={() => setAll(!all)}
            style={{ paddingHorizontal: 0 }}
          />
        </View>
      ) : null}
      {hideList ? null : <GuestList occurrenceId={o.id} />}
    </View>
  );
}
