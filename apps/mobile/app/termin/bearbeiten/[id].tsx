/**
 * Termin bearbeiten (F-EVT-04/05): „Nur dieser Termin“, „Dieser und alle folgenden“ oder „Alle Termine“.
 * Vor dem Speichern einer Serienänderung zeigt der Dialog die Folgen, die der Server berechnet (AK4).
 */
import { cap, fmtDuration, isDateValue, isTime, minutesBetween, shiftWall } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../../src/club-config';
import { useOccurrence } from '../../../src/data';
import { useErrorText, useI18n } from '../../../src/i18n';
import { runOnline } from '../../../src/online';
import { useSession } from '../../../src/session';
import { EventForm, type EventValues, fromRRule, toFields } from '../../../src/ui/event-form';
import { Button, Card, Chip, ConfirmButton, DetailScreen, EmptyState, Loading, Section, Text } from '../../../src/ui/kit';
import { FS } from '../../../src/ui/fonts';
import { useTheme } from '../../../src/ui/theme';
import { Field } from '../../../src/ui/rudel-form';
import { DateField, TimeField } from '../../../src/ui/date-field';

interface EventFull {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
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

export default function EditOccurrence() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { auth } = useSession();
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const E = useAllTerms().event;
  const { occurrence: o, isLoading } = useOccurrence(id);
  const line = { fontSize: FS.md, color: t.text };
  const [ev, setEv] = useState<EventFull | null>(null);
  const [scope, setScope] = useState<Scope | null>(null);
  const [pending, setPending] = useState<{ fields: ReturnType<typeof toFields>; preview: Preview } | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  if (!scope)
    return (
      <DetailScreen testID="edit-scope" title={tr('calendar.whatToChange')} subtitle={o.title} back={`/termin/${o.id}`}>
        <View style={{ gap: 12, maxWidth: 520 }}>
          <Button testID="scope-this" label={tr('calendar.onlyThis', { thisAcc: E.this.acc })} onPress={() => setScope('this')} />
          <Button testID="scope-following" kind="secondary" label={tr('calendar.thisAndFollowing', { thisAcc: cap(E.this.acc) })} onPress={() => setScope('this_and_following')} />
          <Button testID="scope-all" kind="secondary" label={tr('calendar.allInSeries', { other: E.other })} onPress={() => setScope('all')} />
          <Button kind="ghost" label={tr('common.cancel')} onPress={back} />
        </View>
      </DetailScreen>
    );

  if (scope === 'this') return <EditSingle id={o.id} start={o.start_at} end={o.end_at} title={o.title} cancelled={!!o.cancelled_at} single={!ev.rrule} ev={ev} onDone={back} />;

  const start = scope === 'all' ? ev.local_start : `${berlin(o.start_at, { year: 'numeric', month: '2-digit', day: '2-digit' })}T${ev.local_start.slice(11, 16)}`;
  const initial: EventValues = {
    title: ev.title,
    description: ev.description ?? '',
    location: ev.location ?? '',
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
  };
  const body = (fields: ReturnType<typeof toFields>) => ({ scope: scope === 'all' ? 'all' : 'this_and_following', occurrence_id: o.id, fields });

  if (pending) {
    const p = pending.preview;
    return (
      <DetailScreen testID="edit-confirm" title={tr('calendar.saveChange')} back={`/termin/${o.id}`}>
        <Card testID="edit-consequences">
          {p.mode === 'split' ? <Text style={line}>{tr('calendar.seriesSplit', { thisDat: E.this.dat })}</Text> : null}
          <Text style={line}>{tr('calendar.shifted', { count: p.verschoben, one: E.one, other: E.other })}</Text>
          {p.neu ? <Text style={line}>{tr('calendar.added', { count: p.neu, one: E.one, other: E.other })}</Text> : null}
          {p.entfallen ? (
            <Text style={line}>
              {tr('calendar.dropped', { count: p.entfallen, one: E.one, other: E.other })}
              {p.abgesagt_wegen_zusagen ? tr('calendar.droppedCommitted', { count: p.abgesagt_wegen_zusagen }) : ''}.
            </Text>
          ) : null}
        </Card>
        {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button
            testID="edit-save"
            label={tr('common.save')}
            onPress={() =>
              runOnline(auth, 'event.update', { event_id: ev.id, generation: p.generation, ...body(pending.fields) })
                .then(back)
                .catch((e) => setError(errorText(e)))
            }
          />
          <Button kind="secondary" label={tr('common.back')} onPress={() => setPending(null)} />
        </View>
      </DetailScreen>
    );
  }

  return (
    <DetailScreen testID="edit-series" title={scope === 'all' ? tr('calendar.editAll', { other: E.other }) : tr('calendar.editThisAndFollowing', { thisAcc: cap(E.this.acc) })} back={`/termin/${o.id}`}>
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      <EventForm
        initial={initial}
        submitLabel={tr('common.next')}
        onCancel={back}
        onSubmit={(v) => {
          const fields = toFields(v);
          auth
            .apiSend<Preview>('POST', `/api/v1/events/${ev.id}/preview-change`, body(fields))
            .then((preview) => setPending({ fields, preview }))
            .catch((e) => setError(errorText(e)));
        }}
      />
    </DetailScreen>
  );
}

function EditSingle({ id, start, end, title, cancelled, single, ev, onDone }: { id: string; start: string; end: string; title: string; cancelled: boolean; single: boolean; ev: EventFull; onDone: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const E = useAllTerms().event;
  const { auth } = useSession();
  const [date, setDate] = useState(berlin(start, { year: 'numeric', month: '2-digit', day: '2-digit' }));
  const [time, setTime] = useState(berlin(start, { hour: '2-digit', minute: '2-digit' }));
  const [duration, setDuration] = useState(Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000));
  const [name, setName] = useState(title);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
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

  return (
    <DetailScreen testID="edit-single" title={single ? tr('calendar.editOne', { one: E.one }) : tr('calendar.editOnlyThis', { thisAcc: E.this.acc })} subtitle={title} back={`/termin/${id}`}>
      <View style={{ gap: 20, maxWidth: 720 }}>
        {error ? <Text testID="edit-error" style={{ fontSize: FS.md, color: t.danger }}>{error}</Text> : null}
        <Field label={tr('calendar.titleField')} value={name} onChange={setName} testID="occ-title" />
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label={tr('calendar.date')} value={date} onChange={setDate} testID="occ-date" error={isDateValue(date) ? null : tr('calendar.pickDay')} />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label={tr('calendar.start')} value={time} onChange={setTime} testID="occ-time" error={isTime(time) ? null : tr('calendar.pickTime')} />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label={tr('calendar.endsOn')} value={endAt.date} min={date} onChange={(d) => setEnd(d, endAt.time)} testID="occ-end-date" />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label={tr('calendar.end')} value={endAt.time} onChange={(h) => setEnd(endAt.date, h)} testID="occ-end-time" help={endError ? undefined : tr('calendar.duration', { duration: fmtDuration(duration, locale) })} error={endError} />
          </View>
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            testID="occ-save"
            label={tr('common.save')}
            disabled={!startOk || !!endError}
            onPress={() =>
              run('occurrence.update', {
                ...(name !== title ? { title: name } : {}),
                // Zeit nur senden, wenn geändert: sonst gälte der Termin als einzeln verschoben (F-EVT-04 AK1)
                ...(date !== orig.date || time !== orig.time || duration !== orig.duration
                  ? { local_start: `${date}T${time}:00`, duration_min: duration }
                  : {}),
              })
            }
          />
        </View>
        <Section title={cancelled ? tr('calendar.isCancelled', { theNom: cap(E.the.nom) }) : tr('calendar.cancelOne', { one: E.one })}>
          {cancelled ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="occ-uncancel" kind="secondary" label={tr('calendar.uncancel')} onPress={() => run('occurrence.uncancel', {})} />
            </View>
          ) : (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {SUGGESTIONS.map((s) => {
                  const label = tr(`calendar.suggestions.${s}`);
                  return <Chip key={s} label={label} selected={reason === label} onPress={() => setReason(label)} />;
                })}
              </View>
              <Field label={tr('calendar.reason')} help={tr('calendar.reasonHelp')} value={reason} onChange={setReason} testID="occ-reason" />
              <View style={{ alignSelf: 'flex-start' }}>
                <Button testID="occ-cancel" kind="danger" label={tr('calendar.cancelOne', { one: E.one })} disabled={!reason.trim()} onPress={() => run('occurrence.cancel', { reason: reason.trim() })} />
              </View>
            </>
          )}
        </Section>
        <View style={{ gap: 8, alignSelf: 'flex-start' }}>
          <ConfirmButton testID="occ-delete" label={tr('calendar.deleteOnly', { one: E.one })} confirm={tr('calendar.deleteForever', { one: E.one })} onPress={() => run('occurrence.delete', {}, () => router.replace('/'))} />
          <Button kind="ghost" label={tr('common.cancel')} onPress={onDone} />
        </View>
      </View>
    </DetailScreen>
  );
}
