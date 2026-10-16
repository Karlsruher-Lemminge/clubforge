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
import { errorText, runOnline } from '../../../src/online';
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
const SUGGESTIONS = ['Feiertag', 'Halle belegt', 'Wetter', 'Trainer:in krank'];
const berlin = (iso: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('sv-SE', { ...opts, timeZone: 'Europe/Berlin' }).format(new Date(iso));

export default function EditOccurrence() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { auth } = useSession();
  const t = useTheme();
  const E = useAllTerms().event;
  const { occurrence: o, isLoading } = useOccurrence(id);
  const line = { fontSize: FS.md, color: t.text };
  const n = (k: number) => `${k} ${k === 1 ? E.one : E.other}`;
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
    <DetailScreen title={`${E.one} bearbeiten`} back={`/termin/${id}`}>
      {children}
    </DetailScreen>
  );
  if (isLoading) return plain(<Loading />);
  if (!o) return plain(<EmptyState>{`${cap(E.this.acc)} gibt es (für dich) nicht.`}</EmptyState>);
  if (!ev) return plain(error ? <EmptyState>{error}</EmptyState> : <Loading />);
  if (!ev.can_edit) return plain(<EmptyState>{`Du darfst ${E.this.acc} nicht bearbeiten.`}</EmptyState>);
  const back = () => router.replace(`/termin/${o.id}`);

  if (!scope)
    return (
      <DetailScreen testID="edit-scope" title="Was möchtest du ändern?" subtitle={o.title} back={`/termin/${o.id}`}>
        <View style={{ gap: 12, maxWidth: 520 }}>
          <Button testID="scope-this" label={`Nur ${E.this.acc}`} onPress={() => setScope('this')} />
          <Button testID="scope-following" kind="secondary" label={`${cap(E.this.acc)} und alle folgenden`} onPress={() => setScope('this_and_following')} />
          <Button testID="scope-all" kind="secondary" label={`Alle ${E.other} der Serie`} onPress={() => setScope('all')} />
          <Button kind="ghost" label="Abbrechen" onPress={back} />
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
      <DetailScreen testID="edit-confirm" title="Änderung speichern?" back={`/termin/${o.id}`}>
        <Card testID="edit-consequences">
          {p.mode === 'split' ? <Text style={line}>{`Die Serie wird ab ${E.this.dat} geteilt.`}</Text> : null}
          <Text style={line}>{`${n(p.verschoben)} ${p.verschoben === 1 ? 'bekommt' : 'bekommen'} die neue Zeit.`}</Text>
          {p.neu ? <Text style={line}>{`${n(p.neu)} ${p.neu === 1 ? 'kommt' : 'kommen'} neu hinzu.`}</Text> : null}
          {p.entfallen ? (
            <Text style={line}>
              {n(p.entfallen)} {p.entfallen === 1 ? 'entfällt' : 'entfallen'}{p.abgesagt_wegen_zusagen ? `, ${p.abgesagt_wegen_zusagen} davon haben Zusagen und werden abgesagt` : ''}.
            </Text>
          ) : null}
        </Card>
        {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button
            testID="edit-save"
            label="Speichern"
            onPress={() =>
              runOnline(auth, 'event.update', { event_id: ev.id, generation: p.generation, ...body(pending.fields) })
                .then(back)
                .catch((e) => setError(errorText(e)))
            }
          />
          <Button kind="secondary" label="Zurück" onPress={() => setPending(null)} />
        </View>
      </DetailScreen>
    );
  }

  return (
    <DetailScreen testID="edit-series" title={scope === 'all' ? `Alle ${E.other} bearbeiten` : `${cap(E.this.acc)} und alle folgenden bearbeiten`} back={`/termin/${o.id}`}>
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      <EventForm
        initial={initial}
        submitLabel="Weiter"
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
  const endError = duration <= 0 ? 'Das Ende muss nach dem Beginn liegen.' : duration > 20_160 ? 'Höchstens 14 Tage.' : null;

  return (
    <DetailScreen testID="edit-single" title={single ? `${E.one} bearbeiten` : `Nur ${E.this.acc} bearbeiten`} subtitle={title} back={`/termin/${id}`}>
      <View style={{ gap: 20, maxWidth: 720 }}>
        {error ? <Text testID="edit-error" style={{ fontSize: FS.md, color: t.danger }}>{error}</Text> : null}
        <Field label="Titel" value={name} onChange={setName} testID="occ-title" />
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label="Datum" value={date} onChange={setDate} testID="occ-date" error={isDateValue(date) ? null : 'Bitte einen Tag wählen.'} />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label="Beginn" value={time} onChange={setTime} testID="occ-time" error={isTime(time) ? null : 'Bitte eine Uhrzeit wählen.'} />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <View style={{ flex: 3, minWidth: 170 }}>
            <DateField label="Endet am" value={endAt.date} min={date} onChange={(d) => setEnd(d, endAt.time)} testID="occ-end-date" />
          </View>
          <View style={{ flex: 2, minWidth: 120 }}>
            <TimeField label="Ende" value={endAt.time} onChange={(h) => setEnd(endAt.date, h)} testID="occ-end-time" help={endError ? undefined : `Dauer ${fmtDuration(duration)}`} error={endError} />
          </View>
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button
            testID="occ-save"
            label="Speichern"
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
        <Section title={cancelled ? `${cap(E.the.nom)} ist abgesagt` : `${E.one} absagen`}>
          {cancelled ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="occ-uncancel" kind="secondary" label="Absage zurücknehmen" onPress={() => run('occurrence.uncancel', {})} />
            </View>
          ) : (
            <>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {SUGGESTIONS.map((s) => (
                  <Chip key={s} label={s} selected={reason === s} onPress={() => setReason(s)} />
                ))}
              </View>
              <Field label="Grund" help="Pflicht, die Teilnehmenden sehen ihn" value={reason} onChange={setReason} testID="occ-reason" />
              <View style={{ alignSelf: 'flex-start' }}>
                <Button testID="occ-cancel" kind="danger" label={`${E.one} absagen`} disabled={!reason.trim()} onPress={() => run('occurrence.cancel', { reason: reason.trim() })} />
              </View>
            </>
          )}
        </Section>
        <View style={{ gap: 8, alignSelf: 'flex-start' }}>
          <ConfirmButton testID="occ-delete" label={`${E.one} löschen (nur ohne Zusagen)`} confirm={`${E.one} endgültig löschen`} onPress={() => run('occurrence.delete', {}, () => router.replace('/'))} />
          <Button kind="ghost" label="Abbrechen" onPress={onDone} />
        </View>
      </View>
    </DetailScreen>
  );
}
