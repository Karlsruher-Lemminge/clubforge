/**
 * Termin bearbeiten (F-EVT-04/05): „Nur dieser Termin“, „Dieser und alle folgenden“ oder „Alle Termine“.
 * Vor dem Speichern einer Serienänderung zeigt der Dialog die Folgen, die der Server berechnet (AK4). Ein einmaliger und
 * ein einzelner Termin (`EditOne`) haben eine Seite mit demselben Formular wie das Anlegen.
 */
import { cap, dateLocale, draftChanged, fmtDay, fmtTime, fmtWhen, type Meeting, meetingAndPlace, meetingText, occurrenceChange, opensChoice, overriddenFields, type RsvpOpens, type SharedField, softHyphens, todayValue } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../../src/club-config';
import { type OccurrenceRow, useOccurrence } from '../../../src/data';
import { jsonIds } from '../../../src/event-templates';
import { useErrorText, useI18n } from '../../../src/i18n';
import { runOnline, useIntent } from '../../../src/online';
import { useSession } from '../../../src/session';
import { useDraftGuard, useLeaveGuard } from '../../../src/ui/back';
import { dayText, EventForm, type EventValues, FormRow, fromRRule, occurrenceValues, RadioCard, StepHeading, SubLabel, takeField, toFields } from '../../../src/ui/event-form';
import { Button, Chip, ConfirmButton, DetailScreen, EmptyState, Group, Loading, Tag, Text } from '../../../src/ui/kit';
import { FS } from '../../../src/ui/fonts';
import { CalendarDays, ChevronRight } from '../../../src/ui/icons';
import { CARD_RADIUS, useTheme } from '../../../src/ui/theme';
import { Field } from '../../../src/ui/rudel-form';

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
  all_day?: boolean;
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
const berlin = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('sv-SE', { ...opts, timeZone: 'Europe/Berlin' }).format(new Date(iso));
const HEX = /^#[0-9a-f]{6}$/i;
const DAY = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
const CLOCK = { hour: '2-digit', minute: '2-digit' } as const;

/** Das Event als Eingaben des Formulars, mit `start` (Wandzeit) als Beginn. */
function eventValues(ev: EventFull, start: string): EventValues {
  const where = meetingAndPlace({ meeting: ev.meeting ? JSON.stringify(ev.meeting) : null, location: ev.location });
  return {
    title: ev.title,
    description: ev.description ?? '',
    ...(ev.meeting === undefined ? { location: ev.location ?? '' } : { location: where.place ?? '', video: meetingText(where.meeting) }),
    place_id: ev.place_id,
    date: start.slice(0, 10),
    time: start.slice(11, 16),
    duration_min: ev.duration_min,
    all_day: ev.all_day,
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
}

/** Kopf aller Bearbeiten-Ansichten (Entwurf): Farbmarke, Titel, Tag und Zeit, ob Serie, ob abgesagt. */
function EventSummary({ title, start, end, allDay, series, cancelled, color }: { title: string; allDay: boolean; start: string; end: string; series: boolean; cancelled: boolean; color: string | null }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const line = [allDay ? `${fmtDay(start, dl)}, ${tr('calendar.allDay')}` : `${fmtWhen(start, dl)}–${fmtTime(end, dl)}`, series ? tr('calendar.form.partOfSeries') : null].filter(Boolean).join(', ');
  return (
    <View testID="edit-summary" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
      <View style={{ width: 10, height: 36, borderRadius: 2, flexShrink: 0, backgroundColor: HEX.test(color ?? '') ? (color as string) : t.border }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{softHyphens(title)}</Text>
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
  const [cancelling, setCancelling] = useState(false);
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
        // Vertretung: nur für diesen Termin verantwortlich, die Serie gehört anderen (F-EVT-08 AK2)
        if (!e.rrule || !e.can_edit) setScope('this');
      })
      .catch((e) => setError(errorText(e)));
  }, [o?.event_id, auth]); // eslint-disable-line react-hooks/exhaustive-deps

  const plain = (children: React.ReactNode) => (
    <DetailScreen title={tr('calendar.editOne', { one: E.one })} back={`/events/${id}`}>
      {children}
    </DetailScreen>
  );
  if (isLoading) return plain(<Loading label={tr('common.loading')} />);
  if (!o) return plain(<EmptyState icon={CalendarDays} title={tr('calendar.notVisibleTitle', { thisAcc: E.this.acc })} />);
  if (!ev) return plain(error ? <EmptyState icon={CalendarDays} title={tr('calendar.archive.errorTitle')}>{error}</EmptyState> : <Loading label={tr('common.loading')} />);
  if (!ev.can_edit && !(ev.rrule && o.i_am_responsible)) return plain(<EmptyState icon={CalendarDays} title={tr('calendar.cannotEdit', { thisAcc: E.this.acc })} />);
  const back = () => router.replace(`/events/${o.id}`);
  const day = dayText(berlin(o.start_at, DAY), dateLocale(locale));
  const summary = <EventSummary title={o.title} start={o.start_at} end={o.end_at} allDay={!!o.all_day} series={!!ev.rrule} cancelled={!!o.cancelled_at} color={ev.color} />;
  const source = ev.source?.active ? <SourceNote source={ev.source} onFollow={() => runOnline(auth, 'event.follow_source', { event_id: ev.id }).then(() => setEv({ ...ev, source: { ...ev.source!, hand: [] } })).catch((e) => setError(errorText(e)))} /> : null;
  const chevron = <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />;

  const ongoing = !ev.until_local || ev.until_local > todayValue();
  const stop = (command: 'event.end_series' | 'event.delete') => {
    setError(null);
    void runOnline(auth, command, { event_id: ev.id }, intent)
      .then(() => router.replace('/calendar'))
      .catch((e) => setError(errorText(e)));
  };

  if (!scope)
    return (
      <DetailScreen testID="edit-scope" title={tr('calendar.editOne', { one: E.one })} back={`/events/${o.id}`}>
        <View style={{ gap: 10 }}>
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
              <Button testID="scope-cancel" kind="secondary" color={t.signal} label={tr('calendar.form.cancelOn', { one: E.one, day })} onPress={() => (setCancelling(true), setScope('this'))} style={{ minHeight: 52 }} />
            </View>
          ) : null}
          <View testID="series-end-section" style={{ gap: 8, marginTop: 14 }}>
            <SubLabel>{tr('calendar.form.seriesQuestion')}</SubLabel>
            {ongoing ? <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('calendar.form.endSeriesHelp', { other: E.other })}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginLeft: -8 }}>
              {ongoing ? <ConfirmButton testID="series-end" label={tr('calendar.form.endSeries')} confirm={tr('calendar.form.endSeriesConfirm')} onPress={() => stop('event.end_series')} /> : null}
              <ConfirmButton testID="series-delete" label={tr('calendar.form.deleteSeries')} confirm={tr('calendar.form.deleteSeriesConfirm')} onPress={() => stop('event.delete')} />
            </View>
            {error ? <Text testID="series-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
          </View>
        </View>
      </DetailScreen>
    );

  if (scope === 'this') return <EditOne o={o} ev={ev} cancelOpen={cancelling} summary={<>{ev.rrule || o.cancelled_at ? summary : null}{ev.rrule ? null : source}</>} onDone={back} />;

  const start = scope === 'all' ? ev.local_start : `${berlin(o.start_at, DAY)}T${ev.local_start.slice(11, 16)}`;
  const initial = eventValues(ev, start);
  const body = (fields: ReturnType<typeof toFields>) => ({ scope: scope === 'all' ? 'all' : 'this_and_following', occurrence_id: o.id, fields });

  if (pending) {
    const p = pending.preview;
    return (
      <DetailScreen testID="edit-confirm" title={tr('calendar.saveChange')} back={`/events/${o.id}`}>
        {summary}
        {p.mode === 'split' || p.verschoben || p.neu || p.entfallen ? <View testID="edit-consequences" style={{ gap: 8 }}>
          <SubLabel>{tr('calendar.form.consequences')}</SubLabel>
          {p.mode === 'split' ? <Effect>{tr('calendar.seriesSplit', { thisDat: E.this.dat })}</Effect> : null}
          {p.verschoben ? <Effect>{tr('calendar.shifted', { count: p.verschoben, one: E.one, other: E.other })}</Effect> : null}
          {p.neu ? <Effect>{tr('calendar.added', { count: p.neu, one: E.one, other: E.other })}</Effect> : null}
          {p.entfallen ? (
            <Effect warn>
              {tr('calendar.dropped', { count: p.entfallen, one: E.one, other: E.other })}
              {p.abgesagt_wegen_zusagen ? tr('calendar.droppedCommitted', { count: p.abgesagt_wegen_zusagen }) : ''}.
            </Effect>
          ) : null}
        </View> : null}
        {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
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
    <DetailScreen testID="edit-series" title={scope === 'all' ? tr('calendar.editAll', { other: E.other }) : tr('calendar.editThisAndFollowing', { thisAcc: cap(E.this.acc) })} back={`/events/${o.id}`}>
      {summary}
      <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>
        {scope === 'all' ? tr('calendar.form.seriesAllHelp', { other: E.other }) : tr('calendar.form.seriesFollowingHelp', { day, other: E.other })}
      </Text>
      <EventForm
        initial={initial}
        error={error}
        resume={edited ?? undefined}
        submitLabel={tr('common.next')}
        onSubmit={(v) => {
          const fields = toFields(v);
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
    <View testID="event-source" style={{ gap: 8, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider }}>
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

/**
 * Ein Termin für sich: einmalig oder einer aus einer Serie („Nur dieser Termin“). Was wohin gespeichert wird, entscheidet
 * `occurrence-edit.ts`; absagen und löschen stehen darunter.
 */
function EditOne({ o, ev, cancelOpen, summary, onDone }: { o: OccurrenceRow; ev: EventFull; cancelOpen: boolean; summary: React.ReactNode; onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const E = useAllTerms().event;
  const { auth } = useSession();
  const intent = useIntent();
  const once = !ev.rrule;
  const cancelled = !!o.cancelled_at;
  // Stand beim Öffnen: Kommt während des Bearbeitens etwas per Sync, misst sich „geändert“ weiter daran
  const [{ own, base, initial, linked }] = useState(() => {
    const own = overriddenFields(o);
    const base = eventValues(ev, `${berlin(o.start_at, DAY)}T${berlin(o.start_at, CLOCK)}`);
    const has = (k: SharedField) => own.includes(k);
    // Ort und Treffen zusammen lesen: Vor 0.8.7 stand der Link im Ort
    const meeting = has('meeting') ? o.meeting_override : ev.meeting ? JSON.stringify(ev.meeting) : null;
    const where = meetingAndPlace({ meeting, location: has('location') ? o.location_override : ev.location });
    const initial: EventValues = {
      ...base,
      title: o.title,
      duration_min: Math.round((Date.parse(o.end_at) - Date.parse(o.start_at)) / 60_000),
      ...(base.video === undefined ? { location: (has('location') ? o.location_override : ev.location) ?? '' } : { location: where.place ?? '', video: meetingText(where.meeting) }),
      ...(has('location') ? { place_id: null } : {}),
      ...(has('description') ? { description: o.description_override ?? '' } : {}),
      ...(has('capacity') ? { capacity: String(o.capacity_override) } : {}),
      ...(has('guests') ? { allow_guests: !!o.allow_guests, max_guests: o.max_guests ?? 1 } : {}),
      ...(has('responsible_ids') ? { responsible_ids: jsonIds(o.occ_responsible_ids) } : {}),
      // Zusagebeginn und Frist gelten für die ganze Serie
      ...(once ? {} : { rsvp_opens: undefined }),
    };
    return { own, base, initial, linked: !meeting && !!where.meeting };
  });
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(cancelOpen);
  const [error, setError] = useState<string | null>(null);
  useDraftGuard(reason);
  const run = (cmd: string, payload: object, after = onDone) => runOnline(auth, cmd, { occurrence_id: o.id, ...payload }).then(after).catch((e) => setError(errorText(e)));

  // Einmalig: Titel und Zeit bleiben am Termin, ebenso, was dort schon abweicht. Das Event bekommt dafür seine alten Werte;
  // „ohne Grenze“ braucht beide, denn am Termin heißt leer „wie das Event“.
  // „Ganztägig“ gehört dem Event: Wechselt es, wechselt dort auch die Zeit.
  const eventFields = (v: EventValues) => {
    const kept = own.filter((k) => k !== 'capacity' || v.capacity).map((k) => takeField(k, base));
    return { ...toFields(Object.assign({ ...v }, ...kept)), title: ev.title, ...(v.all_day === base.all_day ? { local_start: ev.local_start, duration_min: ev.duration_min } : {}) };
  };
  // Bis zu drei Commands nacheinander: Scheitert ein späterer, misst sich „geändert“ beim nächsten Versuch an dem, was schon
  // gespeichert ist. Sonst bliebe ein Feld stehen, das jemand danach zurückstellt.
  const saved = useRef({ event: eventFields(initial), occ: occurrenceValues(initial), partly: false }).current;
  const save = async (v: EventValues) => {
    setError(null);
    const after = occurrenceValues(v);
    const { update, responsibles } = occurrenceChange(saved.occ, after, occurrenceValues(base), once ? own : undefined);
    // Ein Link im Ort der Serie ginge mit einem eigenen Ort verloren
    if (update && linked && typeof update.location === 'string' && !('meeting' in update)) update.meeting = after.meeting;
    try {
      const fields = eventFields(v);
      if (once && draftChanged(saved.event, fields)) {
        const body = { scope: 'all', occurrence_id: o.id, fields };
        const { generation } = await auth.apiSend<Preview>('POST', `/api/v1/events/${ev.id}/preview-change`, body);
        await runOnline(auth, 'event.update', { event_id: ev.id, generation, ...body }, intent);
        Object.assign(saved, { event: fields, partly: true });
      }
      if (update) {
        await runOnline(auth, 'occurrence.update', { occurrence_id: o.id, ...update });
        Object.assign(saved, { occ: { ...after, responsible_ids: saved.occ.responsible_ids }, partly: true });
      }
      if (responsibles) await runOnline(auth, 'occurrence.set_responsibles', { occurrence_id: o.id, member_ids: responsibles });
      onDone();
    } catch (e) {
      setError(saved.partly ? tr('calendar.form.partlySaved', { reason: errorText(e) }) : errorText(e));
    }
  };

  const cancelLabel = tr('calendar.cancelOne', { one: E.one });
  return (
    <DetailScreen testID="edit-single" title={once ? tr('calendar.editOne', { one: E.one }) : tr('calendar.editOnlyThis', { thisAcc: E.this.acc })} back={`/events/${o.id}`}>
      <View style={{ gap: 18 }}>
        {summary}
        {once ? null : <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('calendar.form.singleNote', { other: E.other })}</Text>}
        <EventForm initial={initial} once={once} series={once ? undefined : base} error={error} submitLabel={tr('common.save')} onSubmit={(v) => void save(v)} />
        <View testID="occ-cancel-section" style={{ gap: 10 }}>
          {cancelled ? (
            <>
              <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>{tr('calendar.isCancelled', { theNom: cap(E.the.nom) })}</Text>
              <Button testID="occ-uncancel" kind="secondary" label={tr('calendar.uncancel')} onPress={() => run('occurrence.uncancel', {})} style={{ minHeight: 48 }} />
            </>
          ) : (
            <Group>
              <FormRow id="cancel" label={cancelLabel} value={tr('calendar.form.cancelRow')} open={open} onToggle={() => setOpen(!open)}>
                <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('calendar.form.cancelHelp', { theNom: cap(E.the.nom) })}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {SUGGESTIONS.map((s) => {
                    const label = tr(`calendar.suggestions.${s}`);
                    return <Chip key={s} label={label} selected={reason === label} onPress={() => setReason(label)} />;
                  })}
                </View>
                <Field label={tr('calendar.reason')} help={tr('calendar.reasonHelp')} value={reason} onChange={setReason} testID="occ-reason" />
                <Button testID="occ-cancel" kind="secondary" color={t.signal} label={cancelLabel} disabled={!reason.trim()} onPress={() => run('occurrence.cancel', { reason: reason.trim() })} style={{ minHeight: 52 }} />
              </FormRow>
            </Group>
          )}
          <View style={{ alignItems: 'flex-start' }}>
            <ConfirmButton testID="occ-delete" label={tr('calendar.deleteOnly', { one: E.one })} confirm={tr('calendar.deleteForever', { one: E.one })} onPress={() => run('occurrence.delete', {}, () => router.replace('/calendar'))} />
          </View>
        </View>
      </View>
    </DetailScreen>
  );
}
