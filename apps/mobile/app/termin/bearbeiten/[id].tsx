/**
 * Termin bearbeiten (F-EVT-04/05): „Nur dieser Termin“, „Dieser und alle folgenden“ oder „Alle Termine“.
 * Vor dem Speichern einer Serienänderung zeigt der Dialog die Folgen, die der Server berechnet (AK4).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useOccurrence } from '../../../src/data';
import { errorText, runOnline } from '../../../src/online';
import { useSession } from '../../../src/session';
import { EventForm, type EventValues, fromRRule, toFields } from '../../../src/ui/event-form';
import { Body, Button, Card, Empty, Loading, Muted, Row, Screen, Title } from '../../../src/ui/kit';
import { Field } from '../../../src/ui/rudel-form';

interface EventFull {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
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
  const { occurrence: o, isLoading } = useOccurrence(id);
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

  if (isLoading) return <Loading />;
  if (!o) return <Empty>Diesen Termin gibt es (für dich) nicht.</Empty>;
  if (!ev) return error ? <Empty>{error}</Empty> : <Loading />;
  if (!ev.can_edit) return <Empty>Du darfst diesen Termin nicht bearbeiten.</Empty>;
  const back = () => router.replace(`/termin/${o.id}`);

  if (!scope)
    return (
      <Screen testID="edit-scope">
        <Title>Was möchtest du ändern?</Title>
        <Button testID="scope-this" label="Nur diesen Termin" onPress={() => setScope('this')} />
        <Button testID="scope-following" kind="secondary" label="Diesen und alle folgenden" onPress={() => setScope('this_and_following')} />
        <Button testID="scope-all" kind="secondary" label="Alle Termine der Serie" onPress={() => setScope('all')} />
        <Button kind="secondary" label="Abbrechen" onPress={back} />
      </Screen>
    );

  if (scope === 'this') return <EditSingle id={o.id} start={o.start_at} end={o.end_at} title={o.title} cancelled={!!o.cancelled_at} single={!ev.rrule} ev={ev} onDone={back} />;

  const start = scope === 'all' ? ev.local_start : `${berlin(o.start_at, { year: 'numeric', month: '2-digit', day: '2-digit' })}T${ev.local_start.slice(11, 16)}`;
  const initial: EventValues = {
    title: ev.title,
    description: ev.description ?? '',
    location: ev.location ?? '',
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
  };
  const body = (fields: ReturnType<typeof toFields>) => ({ scope: scope === 'all' ? 'all' : 'this_and_following', occurrence_id: o.id, fields });

  if (pending) {
    const p = pending.preview;
    return (
      <Screen testID="edit-confirm">
        <Title>Änderung speichern?</Title>
        <Card testID="edit-consequences">
          {p.mode === 'split' ? <Body>Die Serie wird ab diesem Termin geteilt.</Body> : null}
          <Body>{p.verschoben} Termine bekommen die neue Zeit.</Body>
          {p.neu ? <Body>{p.neu} Termine kommen neu hinzu.</Body> : null}
          {p.entfallen ? (
            <Body>
              {p.entfallen} Termine entfallen{p.abgesagt_wegen_zusagen ? `, ${p.abgesagt_wegen_zusagen} davon haben Zusagen und werden abgesagt` : ''}.
            </Body>
          ) : null}
        </Card>
        {error ? <Muted>{error}</Muted> : null}
        <Row>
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
        </Row>
      </Screen>
    );
  }

  return (
    <Screen testID="edit-series">
      <Title>{scope === 'all' ? 'Alle Termine bearbeiten' : 'Diesen und alle folgenden bearbeiten'}</Title>
      {error ? <Muted>{error}</Muted> : null}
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
    </Screen>
  );
}

function EditSingle({ id, start, end, title, cancelled, single, ev, onDone }: { id: string; start: string; end: string; title: string; cancelled: boolean; single: boolean; ev: EventFull; onDone: () => void }) {
  const { auth } = useSession();
  const [date, setDate] = useState(berlin(start, { year: 'numeric', month: '2-digit', day: '2-digit' }));
  const [time, setTime] = useState(berlin(start, { hour: '2-digit', minute: '2-digit' }));
  const [duration, setDuration] = useState(String(Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000)));
  const [name, setName] = useState(title);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = (cmd: string, payload: object, after = onDone) =>
    runOnline(auth, cmd, { occurrence_id: id, ...payload }).then(after).catch((e) => setError(errorText(e)));
  const initial = { date, time, duration };
  const [orig] = useState(initial);

  return (
    <Screen testID="edit-single">
      <Title>{single ? 'Termin bearbeiten' : 'Nur diesen Termin bearbeiten'}</Title>
      {error ? <Muted testID="edit-error">{error}</Muted> : null}
      <Field label="Titel" value={name} onChange={setName} testID="occ-title" />
      <Row style={{ gap: 12, flexWrap: 'wrap' }}>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Field label="Datum (JJJJ-MM-TT)" value={date} onChange={setDate} testID="occ-date" />
        </View>
        <View style={{ flex: 1, minWidth: 100 }}>
          <Field label="Beginn (HH:MM)" value={time} onChange={setTime} testID="occ-time" />
        </View>
        <View style={{ flex: 1, minWidth: 100 }}>
          <Field label="Dauer (Minuten)" value={duration} onChange={(x) => setDuration(x.replace(/\D/g, ''))} testID="occ-duration" />
        </View>
      </Row>
      <Button
        testID="occ-save"
        label="Speichern"
        onPress={() =>
          run('occurrence.update', {
            ...(name !== title ? { title: name } : {}),
            // Zeit nur senden, wenn geändert: sonst gälte der Termin als einzeln verschoben (F-EVT-04 AK1)
            ...(date !== orig.date || time !== orig.time || duration !== orig.duration
              ? { local_start: `${date}T${time}:00`, duration_min: Number(duration) || ev.duration_min }
              : {}),
          })
        }
      />
      <Card>
        <Body style={{ fontWeight: '700' }}>{cancelled ? 'Termin ist abgesagt' : 'Termin absagen'}</Body>
        {cancelled ? (
          <Button testID="occ-uncancel" kind="secondary" label="Absage zurücknehmen" onPress={() => run('occurrence.uncancel', {})} />
        ) : (
          <>
            <Row style={{ flexWrap: 'wrap' }}>
              {SUGGESTIONS.map((s) => (
                <Button key={s} kind="toggle" label={s} active={reason === s} onPress={() => setReason(s)} />
              ))}
            </Row>
            <Field label="Grund (Pflicht)" value={reason} onChange={setReason} testID="occ-reason" />
            <Button testID="occ-cancel" label="Absagen" disabled={!reason.trim()} onPress={() => run('occurrence.cancel', { reason: reason.trim() })} />
          </>
        )}
      </Card>
      <Button testID="occ-delete" kind="secondary" label="Termin löschen (nur ohne Zusagen)" onPress={() => run('occurrence.delete', {}, () => router.replace('/'))} />
      <Button kind="secondary" label="Abbrechen" onPress={onDone} />
    </Screen>
  );
}
