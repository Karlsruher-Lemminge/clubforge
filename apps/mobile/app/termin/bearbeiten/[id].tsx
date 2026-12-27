/**
 * Termin bearbeiten (F-EVT-04/05): „Nur dieser Termin“, „Dieser und alle folgenden“ oder „Alle Termine“.
 * Vor dem Speichern einer Serienänderung zeigt der Dialog die Folgen, die der Server berechnet (AK4).
 */
import { cap, dateLocale, fmtDay, fmtDuration, fmtTime, isDateValue, isTime, type Meeting, meetingAndPlace, meetingText, minutesBetween, opensChoice, readInvitation, type RsvpOpens, shiftWall } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../../src/clubs/branding';
import { useAllTerms, useModule } from '../../../src/club-config';
import { type OccurrenceRow, useOccurrence } from '../../../src/data';
import { useErrorText, useI18n } from '../../../src/i18n';
import { runOnline, useIntent } from '../../../src/online';
import { useSession } from '../../../src/session';
import { leave, useDraftGuard, useLeaveGuard } from '../../../src/ui/back';
import { Choice, DurationChips, EndsAtLabel, EventForm, type EventValues, fromRRule, RadioCard, shortDate, StepHeading, SubLabel, toFields } from '../../../src/ui/event-form';
import { useMeet, VideoField } from '../../../src/ui/video-field';
import { Button, Chip, ConfirmButton, DetailScreen, EmptyState, Loading, Tag, Text } from '../../../src/ui/kit';
import { FS } from '../../../src/ui/fonts';
import { ChevronRight } from '../../../src/ui/icons';
import { CARD_RADIUS, useTheme } from '../../../src/ui/theme';
import { Field } from '../../../src/ui/rudel-form';
import { DateField, TimeField } from '../../../src/ui/date-field';

interface EventFull {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  /** fehlt bei Servern vor 0.8.7 */
  meeting?: Meeting | null;
  place_id: string | null;
  local_start: string;
  duration_min: number;
  rrule: string | null;
  until_local: string | null;
  visibility: 'club' | 'rudel' | 'private';
  capacity: number | null;
  min_participants: number | null;
  waitlist: boolean;
  allow_maybe: boolean;
  participants_visibility: 'all' | 'responsible';
  allow_guests: boolean;
  max_guests: number;
  rsvp_deadline_min: number | null;
  /** fehlt bei Servern vor 0.8.4 */
  rsvp_opens?: RsvpOpens | null;
  /** Dienst, der den Termin pflegt; `hand`: von Hand geänderte Felder, die er nicht mehr anfasst */
  source?: { name: string; active: boolean; hand: string[] } | null;
  allow_decline_after_deadline: boolean;
  color: string | null;
  generation: number;
  rudel_ids: string[];
  invitee_ids: string[];
  responsible_ids: string[];
  can_edit: boolean;
}

interface Preview {
  generation: number;
  mode: 'all' | 'split';
  neu: number;
  verschoben: number;
  entfallen: number;
  abgesagt_wegen_zusagen: number;
}

type Scope = 'this' | 'this_and_following' | 'all';
const SUGGESTIONS = ['holiday', 'hall', 'weather', 'coach'] as const;
type GuestMode = 'event' | 'on' | 'off';
const guestMode = (o: OccurrenceRow): GuestMode => (o.allow_guests_override == null ? 'event' : o.allow_guests_override ? 'on' : 'off');

const seriesWhere = (ev: EventFull) => meetingAndPlace({ meeting: ev.meeting ? JSON.stringify(ev.meeting) : null, location: ev.location });

/** Was ein Termin bei den Gästen sendet (A4): `null` heißt wieder wie das Event. */
function guestPayload(mode: GuestMode, max: string) {
  if (mode === 'event') return { allow_guests: null, max_guests: null };
  return mode === 'on' ? { allow_guests: true, max_guests: Number(max) } : { allow_guests: false, max_guests: null };
}
const berlin = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('sv-SE', { ...opts, timeZone: 'Europe/Berlin' }).format(new Date(iso));
const HEX = /^#[0-9a-f]{6}$/i;

/** Kopf aller Bearbeiten-Ansichten (Entwurf): Farbmarke, Titel, Tag und Zeit, ob Serie, ob abgesagt. */
function EventSummary({ title, start, end, series, cancelled, color }: { title: string; start: string; end: string; series: boolean; cancelled: boolean; color: string | null }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const line = [`${fmtDay(start, dl)}, ${fmtTime(start, dl)}–${fmtTime(end, dl)}`, series ? tr('calendar.form.partOfSeries') : null].filter(Boolean).join(', ');
  return (
    <View testID="edit-summary" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider, maxWidth: 720 }}>
      <View style={{ width: 10, height: 36, borderRadius: 2, flexShrink: 0, backgroundColor: HEX.test(color ?? '') ? (color as string) : t.border }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted, fontVariant: ['tabular-nums'] }}>{line}</Text>
      </View>
      {cancelled ? <Tag tone="signal" label={tr('calendar.cancelled')} /> : null}
    </View>
  );
}

export default function EditOccurrence() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { auth } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const E = useAllTerms().event;
  const { occurrence: o, isLoading } = useOccurrence(id);
  const [ev, setEv] = useState<EventFull | null>(null);
  const [scope, setScope] = useState<Scope | null>(null);
  const [pending, setPending] = useState<{ fields: ReturnType<typeof toFields>; preview: Preview } | null>(null);
  // Zurück von der Seite mit den Folgen: das Formular beginnt mit den Eingaben, nicht mit dem alten Stand
  const [edited, setEdited] = useState<EventValues | null>(null);
  const [error, setError] = useState<string | null>(null);
  const intent = useIntent();
  // Auf der Seite mit den Folgen ist die Änderung noch nicht gespeichert
  useLeaveGuard(!!pending);

  useEffect(() => {
    if (!o) return;
    auth
      .apiGet<EventFull>(`/api/v1/events/${o.event_id}`)
      .then((e) => {
        setEv(e);
        if (!e.rrule) setScope('this');
      })
      .catch((e) => setError(errorText(e)));
  }, [o?.event_id, auth]); // eslint-disable-line react-hooks/exhaustive-deps

  const plain = (children: React.ReactNode) => (
    <DetailScreen title={tr('calendar.editOne', { one: E.one })} back={`/termin/${id}`}>
      {children}
    </DetailScreen>
  );
  if (isLoading) return plain(<Loading label={tr('common.loading')} />);
  if (!o) return plain(<EmptyState>{tr('calendar.missingForYou', { thisAcc: cap(E.this.acc) })}</EmptyState>);
  if (!ev) return plain(error ? <EmptyState>{error}</EmptyState> : <Loading label={tr('common.loading')} />);
  if (!ev.can_edit) return plain(<EmptyState>{tr('calendar.cannotEdit', { thisAcc: E.this.acc })}</EmptyState>);
  const back = () => router.replace(`/termin/${o.id}`);
  const day = shortDate(berlin(o.start_at, { year: 'numeric', month: '2-digit', day: '2-digit' }), dateLocale(locale));
  const summary = <EventSummary title={o.title} start={o.start_at} end={o.end_at} series={!!ev.rrule} cancelled={!!o.cancelled_at} color={ev.color} />;
  const source = ev.source?.active ? <SourceNote source={ev.source} onFollow={() => runOnline(auth, 'event.follow_source', { event_id: ev.id }).then(() => setEv({ ...ev, source: { ...ev.source!, hand: [] } })).catch((e) => setError(errorText(e)))} /> : null;
  const chevron = <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />;

  if (!scope)
    return (
      <DetailScreen testID="edit-scope" title={tr('calendar.editOne', { one: E.one })} back={`/termin/${o.id}`}>
        <View style={{ gap: 10, maxWidth: 720 }}>
          {summary}
          {source}
          <View style={{ height: 6 }} />
          <StepHeading>{tr('calendar.whatToChange')}</StepHeading>
          <RadioCard testID="scope-this" radio={false} trailing={chevron} title={tr('calendar.onlyThis', { thisAcc: E.this.acc })} help={tr('calendar.form.scopeThisHelp', { day })} selected={false} onPress={() => setScope('this')} />
          <RadioCard
            testID="scope-following"
            radio={false}
            trailing={chevron}
            title={tr('calendar.thisAndFollowing', { thisAcc: cap(E.this.acc) })}
            help={tr('calendar.form.scopeFollowingHelp', { day, other: E.other })}
            selected={false}
            onPress={() => setScope('this_and_following')}
          />
          <RadioCard testID="scope-all" radio={false} trailing={chevron} title={tr('calendar.allInSeries', { other: E.other })} help={tr('calendar.form.scopeAllHelp', { other: E.other })} selected={false} onPress={() => setScope('all')} />
          {!o.cancelled_at ? (
            <View style={{ gap: 8, marginTop: 14 }}>
              <SubLabel>{tr('calendar.form.cancelOnlyQuestion', { thisNom: E.this.nom })}</SubLabel>
              <Button testID="scope-cancel" kind="secondary" color={t.signal} label={tr('calendar.form.cancelOn', { one: E.one, day })} onPress={() => setScope('this')} style={{ minHeight: 52 }} />
            </View>
          ) : null}
          <Button kind="ghost" label={tr('common.cancel')} onPress={back} />
        </View>
      </DetailScreen>
    );

  if (scope === 'this') return <EditSingle id={o.id} start={o.start_at} end={o.end_at} title={o.title} cancelled={!!o.cancelled_at} single={!ev.rrule} occ={o} seriesVideo={ev.rrule && ev.meeting !== undefined ? meetingText(seriesWhere(ev).meeting) : undefined} summary={<>{summary}{ev.rrule ? null : source}</>} onDone={back} onDetails={ev.rrule ? undefined : () => setScope('all')} />;
  const once = !ev.rrule;
  const where = seriesWhere(ev);

  const start = scope === 'all' && !once ? ev.local_start : `${berlin(o.start_at, { year: 'numeric', month: '2-digit', day: '2-digit' })}T${once ? berlin(o.start_at, { hour: '2-digit', minute: '2-digit' }) : ev.local_start.slice(11, 16)}`;
  const initial: EventValues = {
    title: ev.title,
    description: ev.description ?? '',
    ...(ev.meeting === undefined ? { location: ev.location ?? '' } : { location: where.place ?? '', video: meetingText(where.meeting) }),
    place_id: ev.place_id,
    date: start.slice(0, 10),
    time: start.slice(11, 16),
    duration_min: ev.duration_min,
    repeat: fromRRule(ev.rrule, ev.until_local),
    visibility: ev.visibility,
    rudel_ids: ev.rudel_ids,
    invitee_ids: ev.invitee_ids,
    responsible_ids: ev.responsible_ids,
    capacity: ev.capacity ? String(ev.capacity) : '',
    min_participants: ev.min_participants ? String(ev.min_participants) : '',
    waitlist: ev.waitlist,
    allow_maybe: ev.allow_maybe,
    participants_visibility: ev.participants_visibility,
    allow_guests: ev.allow_guests,
    max_guests: ev.max_guests,
    // ohne diese Werte setzte event.update Frist, Farbe und Absage nach Frist auf den Standard zurück
    rsvp_deadline_min: ev.rsvp_deadline_min ?? 0,
    rsvp_opens: ev.rsvp_opens === undefined ? undefined : opensChoice(ev.rsvp_opens, ev.duration_min, ev.rrule?.startsWith('FREQ=WEEKLY') ?? false),
    color: ev.color,
    allow_decline_after_deadline: ev.allow_decline_after_deadline,
  };
  const body = (fields: ReturnType<typeof toFields>) => ({ scope: scope === 'all' ? 'all' : 'this_and_following', occurrence_id: o.id, fields });

  if (pending) {
    const p = pending.preview;
    return (
      <DetailScreen testID="edit-confirm" title={tr('calendar.saveChange')} back={`/termin/${o.id}`}>
        {summary}
        <View testID="edit-consequences" style={{ gap: 8, maxWidth: 720 }}>
          <SubLabel>{tr('calendar.form.consequences')}</SubLabel>
          {p.mode === 'split' ? <Effect>{tr('calendar.seriesSplit', { thisDat: E.this.dat })}</Effect> : null}
          <Effect>{tr('calendar.shifted', { count: p.verschoben, one: E.one, other: E.other })}</Effect>
          {p.neu ? <Effect>{tr('calendar.added', { count: p.neu, one: E.one, other: E.other })}</Effect> : null}
          {p.entfallen ? (
            <Effect warn>
              {tr('calendar.dropped', { count: p.entfallen, one: E.one, other: E.other })}
              {p.abgesagt_wegen_zusagen ? tr('calendar.droppedCommitted', { count: p.abgesagt_wegen_zusagen }) : ''}.
            </Effect>
          ) : null}
        </View>
        {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', maxWidth: 720 }}>
          <Button kind="secondary" label={tr('common.back')} onPress={() => setPending(null)} style={{ minHeight: 52, paddingHorizontal: 18 }} />
          <Button
            testID="edit-save"
            style={{ minHeight: 52, flexGrow: 1 }}
            label={tr('common.save')}
            onPress={() =>
              runOnline(auth, 'event.update', { event_id: ev.id, generation: p.generation, ...body(pending.fields) }, intent)
                .then(back)
                .catch((e) => setError(errorText(e)))
            }
          />
        </View>
      </DetailScreen>
    );
  }

  return (
    <DetailScreen testID="edit-series" title={once ? tr('calendar.form.details') : scope === 'all' ? tr('calendar.editAll', { other: E.other }) : tr('calendar.editThisAndFollowing', { thisAcc: cap(E.this.acc) })} back={`/termin/${o.id}`}>
      {summary}
      {once ? null : (
        <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21, maxWidth: 720 }}>
          {scope === 'all' ? tr('calendar.form.seriesAllHelp', { other: E.other }) : tr('calendar.form.seriesFollowingHelp', { day, other: E.other })}
        </Text>
      )}
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      <EventForm
        initial={initial}
        resume={edited ?? undefined}
        detailsOnly={once}
        submitLabel={tr(once ? 'common.save' : 'common.next')}
        onCancel={back}
        onSubmit={(v) => {
          // Einmalig: Titel und Zeit des Events unverändert mitgeben, sonst gälte eine einzelne Verschiebung doppelt
          const fields = toFields(once ? { ...v, title: ev.title, date: ev.local_start.slice(0, 10), time: ev.local_start.slice(11, 16), duration_min: ev.duration_min } : v);
          if (once) {
            auth
              .apiSend<Preview>('POST', `/api/v1/events/${ev.id}/preview-change`, body(fields))
              .then((p) => runOnline(auth, 'event.update', { event_id: ev.id, generation: p.generation, ...body(fields) }, intent))
              .then(back)
              .catch((e) => setError(errorText(e)));
            return;
          }
          auth
            .apiSend<Preview>('POST', `/api/v1/events/${ev.id}/preview-change`, body(fields))
            .then((preview) => {
              setEdited(v);
              setPending({ fields, preview });
            })
            .catch((e) => setError(errorText(e)));
        }}
      />
    </DetailScreen>
  );
}

/** Termin eines Dienstes: Was man hier ändert, bleibt gegen ihn bestehen, bis man es ihm wieder überlässt. */
function SourceNote({ source, onFollow }: { source: { name: string; hand: string[] }; onFollow: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const fields = [...new Set(source.hand.map((f) => tr(`calendar.sourceField.${f}`)))];
  return (
    <View testID="event-source" style={{ gap: 8, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, maxWidth: 720 }}>
      <Text style={{ fontSize: FS.sm + 1, lineHeight: 21, color: t.text }}>{tr('calendar.sourceNote', { name: source.name })}</Text>
      {fields.length ? (
        <>
          <Text testID="event-source-hand" style={{ fontSize: FS.sm + 1, lineHeight: 21, color: t.muted }}>{tr('calendar.sourceHand', { fields: fields.join(', ') })}</Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <ConfirmButton testID="event-source-follow" label={tr('calendar.sourceFollow', { name: source.name })} confirm={tr('calendar.sourceFollowConfirm')} onPress={onFollow} />
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Eine Folge der Änderung als Fläche; was entfällt, mit Rahmen in Signalfarbe. */
function Effect({ children, warn }: { children: React.ReactNode; warn?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, backgroundColor: warn ? 'transparent' : t.surface, borderWidth: 1, borderColor: warn ? t.signal : t.dark ? 'transparent' : t.divider }}>
      <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{children}</Text>
    </View>
  );
}

function EditSingle({
  id,
  start,
  end,
  title,
  cancelled,
  single,
  occ,
  seriesVideo,
  summary,
  onDone,
  onDetails,
}: {
  id: string;
  start: string;
  end: string;
  title: string;
  cancelled: boolean;
  single: boolean;
  occ: OccurrenceRow;
  /** Videotreffen der Serie als Text; ohne Wert kein eigenes Feld hier (einmaliger Termin, älterer Server) */
  seriesVideo?: string;
  summary: React.ReactNode;
  onDone: () => void;
  /** Einmaliger Termin: Ort, Gruppen, Plätze und Zusagen im ganzen Formular */
  onDetails?: () => void;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const groups = useTerms().other;
  const E = useAllTerms().event;
  const { auth } = useSession();
  const [date, setDate] = useState(berlin(start, { year: 'numeric', month: '2-digit', day: '2-digit' }));
  const [time, setTime] = useState(berlin(start, { hour: '2-digit', minute: '2-digit' }));
  const [duration, setDuration] = useState(Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000));
  const [name, setName] = useState(title);
  const [reason, setReason] = useState('');
  const [origVideo] = useState(() => meetingText(meetingAndPlace(occ).meeting));
  const [video, setVideo] = useState(origVideo);
  const meet = useMeet(seriesVideo !== undefined, setVideo);
  const newVideo = readInvitation(video);
  const videoChanged = seriesVideo !== undefined && meetingText(newVideo) !== origVideo;
  const videoBad = !!video.trim() && !newVideo;
  const [error, setError] = useState<string | null>(null);
  // Gäste nur dieses Termins (F-RSVP-04, A4): wie das Event, erlaubt mit eigener Höchstzahl oder keine
  const guestsOn = useModule('guests');
  const [guests, setGuests] = useState<GuestMode>(guestMode(occ));
  const [maxGuests, setMaxGuests] = useState(String(occ.max_guests_override ?? occ.event_max_guests ?? 1));
  const [origGuests] = useState({ mode: guests, max: maxGuests });
  const guestsChanged = guests !== origGuests.mode || (guests === 'on' && maxGuests !== origGuests.max);
  useDraftGuard({ date, time, duration, name, reason, video, guests, maxGuests });
  const inherited = occ.event_allow_guests
    ? tr('calendar.form.guestsStateOn', { count: occ.event_max_guests ?? 1 })
    : tr('calendar.form.guestsStateOff');
  const run = (cmd: string, payload: object, after = onDone) =>
    runOnline(auth, cmd, { occurrence_id: id, ...payload }).then(after).catch((e) => setError(errorText(e)));
  const initial = { date, time, duration };
  const [orig] = useState(initial);
  const startOk = isDateValue(date) && isTime(time);
  const endAt = startOk ? shiftWall(date, time, duration) : { date: '', time: '' };
  const setEnd = (d: string, h: string) => {
    if (startOk && isDateValue(d) && isTime(h)) setDuration(minutesBetween({ date, time }, { date: d, time: h }));
  };
  let endError: string | null = null;
  if (duration <= 0) endError = tr('calendar.endAfterStart');
  else if (duration > 20_160) endError = tr('calendar.maxDays');
  const row = { flexDirection: 'row' as const, gap: 12, flexWrap: 'wrap' as const, alignItems: 'flex-start' as const };
  const divided = { gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: t.divider };

  return (
    <DetailScreen testID="edit-single" title={single ? tr('calendar.editOne', { one: E.one }) : tr('calendar.editOnlyThis', { thisAcc: E.this.acc })} back={`/termin/${id}`}>
      <View style={{ gap: 18, maxWidth: 720 }}>
        {summary}
        {error ? <Text testID="edit-error" style={{ fontSize: FS.md, color: t.danger }}>{error}</Text> : null}
        <Field label={tr('calendar.titleField')} value={name} onChange={setName} testID="occ-title" />
        <View style={row}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label={tr('calendar.date')} value={date} onChange={setDate} testID="occ-date" error={isDateValue(date) ? null : tr('calendar.pickDay')} />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label={tr('calendar.start')} value={time} onChange={setTime} testID="occ-time" error={isTime(time) ? null : tr('calendar.pickTime')} />
          </View>
        </View>
        <View style={{ gap: 8 }}>
          <EndsAtLabel date={date} end={endAt} />
          <DurationChips value={duration} onChange={setDuration} testID="occ-duration" />
        </View>
        <View style={row}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label={tr('calendar.endsOn')} value={endAt.date} min={date} onChange={(d) => setEnd(d, endAt.time)} testID="occ-end-date" />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label={tr('calendar.end')} value={endAt.time} onChange={(h) => setEnd(endAt.date, h)} testID="occ-end-time" help={endError ? undefined : tr('calendar.duration', { duration: fmtDuration(duration, locale) })} error={endError} />
          </View>
        </View>
        {seriesVideo === undefined ? null : <VideoField testID="occ-video" meet={meet} value={video} onChange={setVideo} />}
        {guestsOn ? (
          <View testID="occ-guests" style={{ gap: 6 }}>
            <SubLabel>{tr('calendar.form.guestsThis', { thisDat: E.this.dat })}</SubLabel>
            <Choice
              value={guests}
              onChange={setGuests}
              testID="occ-guests"
              options={[
                ['event', tr('calendar.form.guestsInherit', { state: inherited })],
                ['on', tr('calendar.form.guestsOn')],
                ['off', tr('calendar.form.guestsOff')],
              ]}
            />
            {guests === 'on' ? (
              <>
                <SubLabel>{tr('calendar.maxGuests')}</SubLabel>
                <Choice value={maxGuests} options={[['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']]} onChange={setMaxGuests} testID="occ-max-guests" cols={4} />
              </>
            ) : null}
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.form.guestsThisHelp', { thisAcc: E.this.acc })}</Text>
          </View>
        ) : null}
        {!single ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.form.singleNote', { other: E.other })}</Text> : null}
        <Button
          testID="occ-save"
          label={tr('common.save')}
          style={{ minHeight: 52 }}
          disabled={!startOk || !!endError || videoBad || meet.creating}
          onPress={() =>
            run('occurrence.update', {
              ...(name !== title ? { title: name } : {}),
              // wie die Serie: Abweichung aufheben; leer: dieses Mal keins
              ...(videoChanged ? { meeting: meetingText(newVideo) === seriesVideo ? null : (newVideo ?? false) } : {}),
              ...(guestsChanged ? guestPayload(guests, maxGuests) : {}),
              // Zeit nur senden, wenn geändert: sonst gälte der Termin als einzeln verschoben (F-EVT-04 AK1)
              ...(date !== orig.date || time !== orig.time || duration !== orig.duration
                ? { local_start: `${date}T${time}:00`, duration_min: duration }
                : {}),
            })
          }
        />
        {onDetails ? (
          <RadioCard testID="occ-details" radio={false} trailing={<ChevronRight size={18} color={t.muted} strokeWidth={2.2} />} title={tr('calendar.form.details')} help={tr('calendar.form.detailsHelp', { groups })} selected={false} onPress={() => leave(onDetails)} />
        ) : null}
        <View testID="occ-cancel-section" style={divided}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
            {cancelled ? tr('calendar.isCancelled', { theNom: cap(E.the.nom) }) : tr('calendar.cancelOne', { one: E.one })}
          </Text>
          {cancelled ? (
            <Button testID="occ-uncancel" kind="secondary" label={tr('calendar.uncancel')} onPress={() => run('occurrence.uncancel', {})} style={{ minHeight: 48 }} />
          ) : (
            <>
              <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('calendar.form.cancelHelp', { theNom: cap(E.the.nom) })}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {SUGGESTIONS.map((s) => {
                  const label = tr(`calendar.suggestions.${s}`);
                  return <Chip key={s} label={label} selected={reason === label} onPress={() => setReason(label)} />;
                })}
              </View>
              <Field label={tr('calendar.reason')} help={tr('calendar.reasonHelp')} value={reason} onChange={setReason} testID="occ-reason" />
              <Button testID="occ-cancel" kind="secondary" color={t.signal} label={tr('calendar.cancelOne', { one: E.one })} disabled={!reason.trim()} onPress={() => run('occurrence.cancel', { reason: reason.trim() })} style={{ minHeight: 52 }} />
            </>
          )}
        </View>
        <View style={[divided, { alignItems: 'flex-start' }]}>
          <ConfirmButton testID="occ-delete" label={tr('calendar.deleteOnly', { one: E.one })} confirm={tr('calendar.deleteForever', { one: E.one })} onPress={() => run('occurrence.delete', {}, () => router.replace('/kalender'))} />
          <Button kind="ghost" label={tr('common.cancel')} onPress={() => leave(onDone)} />
        </View>
      </View>
    </DetailScreen>
  );
}
