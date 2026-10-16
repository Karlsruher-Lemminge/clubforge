/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 */
import { fmtDuration, isDateValue, isTime, minutesBetween, shiftWall } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useMyRudel, usePlaces } from '../data';
import { useSession } from '../session';
import { useAllTerms, useModule } from '../club-config';
import { DateField, TimeField } from './date-field';
import { FS } from './fonts';
import { Button, Card, Chip, Section, SwitchRow, Text } from './kit';
import { Field } from './rudel-form';
import { useTheme } from './theme';

export type Visibility = 'club' | 'rudel' | 'private';
const WEEKDAYS = [
  ['MO', 'Mo'],
  ['TU', 'Di'],
  ['WE', 'Mi'],
  ['TH', 'Do'],
  ['FR', 'Fr'],
  ['SA', 'Sa'],
  ['SU', 'So'],
] as const;
const NTH: [string, string][] = [
  ['1', 'ersten'],
  ['2', 'zweiten'],
  ['3', 'dritten'],
  ['4', 'vierten'],
  ['-1', 'letzten'],
];

export interface Repeat {
  kind: 'none' | 'daily' | 'weekly' | 'monthly_nth' | 'monthly_day' | 'yearly';
  interval: number;
  days: string[];
  nth: string;
  end: 'never' | 'until' | 'count';
  until: string;
  count: number;
}

export interface EventValues {
  title: string;
  description: string;
  location: string;
  /** Vereinsort (F-EVT-09): Karte und „Route planen“ am Termin; der Freitext „Ort“ bleibt daneben möglich */
  place_id?: string | null;
  date: string; // YYYY-MM-DD (Wandzeit Europe/Berlin)
  time: string; // HH:MM
  duration_min: number;
  repeat: Repeat;
  visibility: Visibility;
  rudel_ids: string[];
  invitee_ids: string[];
  responsible_ids: string[];
  capacity: string;
  min_participants: string;
  waitlist: boolean;
  allow_maybe: boolean;
  participants_visibility: 'all' | 'responsible';
  /** Gäste erlaubt; höchstens so viele pro Zusage (F-RSVP-04), Standard aus; 1 */
  allow_guests?: boolean;
  max_guests?: number;
  /** Anmeldeschluss in Minuten vor Beginn; nur beim Anlegen aus den Standardwerten des Vereins, ohne Standard (null) nicht gesendet */
  rsvp_deadline_min?: number | null;
}

const MAX_DURATION = 20_160;

const weekdayCode = (date: string) => WEEKDAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7][0];

export function toRRule(r: Repeat, date: string): string | null {
  const iv = r.interval > 1 ? `;INTERVAL=${r.interval}` : '';
  const count = r.end === 'count' ? `;COUNT=${r.count}` : '';
  switch (r.kind) {
    case 'none':
      return null;
    case 'daily':
      return `FREQ=DAILY${iv}${count}`;
    case 'weekly':
      return `FREQ=WEEKLY${iv};BYDAY=${(r.days.length ? r.days : [weekdayCode(date)]).join(',')}${count}`;
    case 'monthly_nth':
      return `FREQ=MONTHLY${iv};BYDAY=${r.nth}${weekdayCode(date)}${count}`;
    case 'monthly_day':
      return `FREQ=MONTHLY${iv};BYMONTHDAY=${Number(date.slice(8, 10))}${count}`;
    case 'yearly':
      return `FREQ=YEARLY${iv}${count}`;
  }
}

export function fromRRule(rrule: string | null, until: string | null): Repeat {
  const base: Repeat = { kind: 'none', interval: 1, days: [], nth: '1', end: until ? 'until' : 'never', until: until ?? '', count: 10 };
  if (!rrule) return base;
  const p = Object.fromEntries(rrule.split(';').map((x) => x.split('=') as [string, string]));
  const r = { ...base, interval: Number(p.INTERVAL ?? 1) };
  if (p.COUNT) Object.assign(r, { end: 'count', count: Number(p.COUNT) });
  switch (p.FREQ) {
    case 'DAILY':
      return { ...r, kind: 'daily' };
    case 'WEEKLY':
      return { ...r, kind: 'weekly', days: (p.BYDAY ?? '').split(',').filter(Boolean) };
    case 'MONTHLY':
      return p.BYMONTHDAY ? { ...r, kind: 'monthly_day' } : { ...r, kind: 'monthly_nth', nth: (p.BYDAY ?? '1').replace(/[A-Z]+$/, '') };
    default:
      return { ...r, kind: 'yearly' };
  }
}

/** Nutzlast für event.create bzw. event.update (`fields`). */
export function toFields(v: EventValues) {
  return {
    title: v.title.trim(),
    description: v.description.trim() || null,
    location: v.location.trim() || null,
    place_id: v.place_id ?? null,
    local_start: `${v.date}T${v.time}:00`,
    duration_min: v.duration_min,
    rrule: toRRule(v.repeat, v.date),
    until_local: v.repeat.kind !== 'none' && v.repeat.end === 'until' && v.repeat.until ? v.repeat.until : null,
    visibility: v.visibility,
    rudel_ids: v.visibility === 'rudel' ? v.rudel_ids : [],
    invitee_ids: v.visibility === 'private' ? v.invitee_ids : [],
    responsible_ids: v.responsible_ids,
    capacity: v.capacity ? Number(v.capacity) : null,
    min_participants: v.min_participants ? Number(v.min_participants) : null,
    waitlist: v.waitlist,
    allow_maybe: v.allow_maybe,
    participants_visibility: v.participants_visibility,
    allow_guests: v.allow_guests ?? false,
    max_guests: v.max_guests ?? 1,
    ...(v.rsvp_deadline_min != null ? { rsvp_deadline_min: v.rsvp_deadline_min } : {}),
  };
}

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };

function Choice<T extends string>({ value, options, onChange, testID }: { value: T; options: [T, string][]; onChange: (v: T) => void; testID: string }) {
  return (
    <View style={wrap}>
      {options.map(([k, label]) => (
        <Chip key={k} testID={`${testID}-${k}`} label={label} selected={value === k} onPress={() => onChange(k)} />
      ))}
    </View>
  );
}

function MemberPicker({ label, selected, onChange, testID }: { label: string; selected: string[]; onChange: (ids: string[]) => void; testID: string }) {
  const [q, setQ] = useState('');
  const { data: hits } = useQuery<{ id: string; display_name: string }>(
    "SELECT id, display_name FROM member WHERE ?1 <> '' AND display_name LIKE '%' || ?1 || '%' ORDER BY display_name LIMIT 8",
    [q.trim()],
  );
  const { data: chosen } = useQuery<{ id: string; display_name: string }>(
    'SELECT id, display_name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name',
    [JSON.stringify(selected)],
  );
  return (
    <View style={{ gap: 8 }}>
      <Field label={label} value={q} onChange={setQ} testID={testID} />
      {chosen.length ? (
        <View style={wrap}>
          {chosen.map((m) => (
            <Chip key={m.id} selected label={`${m.display_name} entfernen`} onPress={() => onChange(selected.filter((x) => x !== m.id))} />
          ))}
        </View>
      ) : null}
      {hits
        .filter((m) => !selected.includes(m.id))
        .map((m) => (
          <Chip key={m.id} testID={`${testID}-hit`} label={`${m.display_name} hinzufügen`} onPress={() => (onChange([...selected, m.id]), setQ(''))} />
        ))}
    </View>
  );
}

export function EventForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  lockRepeat,
}: {
  initial: EventValues;
  submitLabel: string;
  onSubmit: (v: EventValues) => void;
  onCancel: () => void;
  lockRepeat?: boolean; // Einzeltermin einer Serie: Wiederholung nicht änderbar
}) {
  const guests = useModule('guests');
  const { auth } = useSession();
  const { data: myRudel } = useMyRudel();
  const { data: places } = usePlaces();
  const g = useTerms();
  const E = useAllTerms().event;
  const [v, setV] = useState(initial);
  const [preview, setPreview] = useState<string[]>([]);
  const set = <K extends keyof EventValues>(k: K, x: EventValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const rep = (patch: Partial<Repeat>) => setV((p) => ({ ...p, repeat: { ...p.repeat, ...patch } }));
  const startOk = isDateValue(v.date) && isTime(v.time);
  // Ende als Tag und Uhrzeit; gespeichert wird weiter die Dauer (höchstens 14 Tage, F-EVT-03 AK6)
  const end = startOk ? shiftWall(v.date, v.time, v.duration_min) : { date: '', time: '' };
  const setEnd = (date: string, time: string) => {
    if (startOk && isDateValue(date) && isTime(time)) set('duration_min', minutesBetween({ date: v.date, time: v.time }, { date, time }));
  };
  const endError = v.duration_min <= 0 ? 'Das Ende muss nach dem Beginn liegen.' : v.duration_min > MAX_DURATION ? 'Höchstens 14 Tage.' : null;
  const untilError = v.repeat.kind !== 'none' && v.repeat.end === 'until' && (!isDateValue(v.repeat.until) || v.repeat.until < v.date) ? 'Ein Tag ab dem ersten Termin.' : null;
  const valid = v.title.trim() && startOk && !endError && !untilError && (v.visibility !== 'rudel' || v.rudel_ids.length > 0);

  useEffect(() => {
    if (!isDateValue(v.date) || !isTime(v.time)) return;
    const f = toFields(v);
    const id = setTimeout(() => {
      auth
        .apiSend<{ next: string[] }>('POST', '/api/v1/events/preview-rule', {
          local_start: f.local_start,
          duration_min: f.duration_min,
          rrule: f.rrule,
          until_local: f.until_local,
        })
        .then((r) => setPreview(r.next))
        .catch(() => setPreview([]));
    }, 300);
    return () => clearTimeout(id);
  }, [v, auth]);

  const t = useTheme();
  return (
    <View testID="event-form" style={{ gap: 20, maxWidth: 720 }}>
      <Field label="Titel" value={v.title} onChange={(x) => set('title', x)} testID="ev-title" />
      <View style={[wrap, { alignItems: 'flex-start' }]}>
        <View style={{ flex: 3, minWidth: 170 }}>
          <DateField label="Datum" value={v.date} onChange={(x) => set('date', x)} testID="ev-date" error={isDateValue(v.date) ? null : 'Bitte einen Tag wählen.'} />
        </View>
        <View style={{ flex: 2, minWidth: 120 }}>
          <TimeField label="Beginn" value={v.time} onChange={(x) => set('time', x)} testID="ev-time" error={isTime(v.time) ? null : 'Bitte eine Uhrzeit wählen.'} />
        </View>
      </View>
      <View style={[wrap, { alignItems: 'flex-start' }]}>
        <View style={{ flex: 3, minWidth: 170 }}>
          <DateField label="Endet am" value={end.date} min={v.date} onChange={(x) => setEnd(x, end.time)} testID="ev-end-date" />
        </View>
        <View style={{ flex: 2, minWidth: 120 }}>
          <TimeField label="Ende" value={end.time} onChange={(x) => setEnd(end.date, x)} testID="ev-end-time" help={endError ? undefined : `Dauer ${fmtDuration(v.duration_min)}`} error={endError} />
        </View>
      </View>
      <Field label="Ort" value={v.location} onChange={(x) => set('location', x)} testID="ev-location" />
      {places.length ? (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Vereinsort</Text>
          <View style={wrap}>
            {places.map((p) => (
              <Chip
                key={p.id}
                testID={`ev-place-${p.id}`}
                label={p.name}
                selected={v.place_id === p.id}
                onPress={() => {
                  const on = v.place_id !== p.id;
                  setV((x) => ({ ...x, place_id: on ? p.id : null, location: on && !x.location.trim() ? p.name : x.location }));
                }}
              />
            ))}
          </View>
          <Text style={{ fontSize: FS.xs, color: t.muted }}>Mit Vereinsort zeigt der Termin eine Karte und „Route planen“.</Text>
        </View>
      ) : null}
      <Field label="Beschreibung" value={v.description} onChange={(x) => set('description', x)} testID="ev-description" multiline />

      {!lockRepeat ? (
        <Section title="Wiederholung">
          <Choice
            testID="ev-repeat"
            value={v.repeat.kind}
            onChange={(k) => rep({ kind: k })}
            options={[
              ['none', 'Einmalig'],
              ['daily', 'Täglich'],
              ['weekly', 'Wöchentlich'],
              ['monthly_nth', 'Monatlich (Wochentag)'],
              ['monthly_day', 'Monatlich (Datum)'],
              ['yearly', 'Jährlich'],
            ]}
          />
          {v.repeat.kind !== 'none' ? (
            <>
              <Field label="Alle … (Intervall)" value={String(v.repeat.interval)} onChange={(x) => rep({ interval: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-interval" numeric />
              {v.repeat.kind === 'weekly' ? (
                <View style={wrap}>
                  {WEEKDAYS.map(([code, label]) => (
                    <Chip
                      key={code}
                      testID={`ev-day-${code}`}
                      label={label}
                      selected={v.repeat.days.includes(code)}
                      onPress={() => rep({ days: v.repeat.days.includes(code) ? v.repeat.days.filter((d) => d !== code) : [...v.repeat.days, code] })}
                    />
                  ))}
                </View>
              ) : null}
              {v.repeat.kind === 'monthly_nth' ? (
                <Choice testID="ev-nth" value={v.repeat.nth} onChange={(n) => rep({ nth: n })} options={NTH.map(([k, l]) => [k, `am ${l}`])} />
              ) : null}
              <Choice
                testID="ev-end"
                value={v.repeat.end}
                // „Endet am“ ohne Tag: drei Monate nach dem ersten Termin vorschlagen
                onChange={(e) => rep({ end: e, ...(e === 'until' && !isDateValue(v.repeat.until) && startOk ? { until: shiftWall(v.date, '12:00', 90 * 1440).date } : {}) })}
                options={[
                  ['never', 'Endet nie'],
                  ['until', 'Endet am'],
                  ['count', 'Nach Anzahl'],
                ]}
              />
              {v.repeat.end === 'until' ? <DateField label="Letzter Tag" value={v.repeat.until} min={v.date} onChange={(x) => rep({ until: x })} testID="ev-until" error={untilError} /> : null}
              {v.repeat.end === 'count' ? (
                <Field label="Anzahl Termine" value={String(v.repeat.count)} onChange={(x) => rep({ count: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-count" numeric />
              ) : null}
            </>
          ) : null}
          {preview.length ? (
            <Text testID="ev-preview" style={{ fontSize: FS.sm, color: t.muted }}>
              Nächste Termine:{' '}
              {preview
                .map((x) => new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(x)))
                .join(' · ')}
            </Text>
          ) : null}
        </Section>
      ) : null}

      <Section title={`Wer sieht ${E.the.acc}?`}>
        <Choice
          testID="ev-visibility"
          value={v.visibility}
          onChange={(x) => set('visibility', x)}
          options={[
            ['rudel', g.one],
            ['club', 'Ganzer Verein'],
            ['private', 'Nur Eingeladene'],
          ]}
        />
        {v.visibility === 'rudel' ? (
          <View style={wrap}>
            {myRudel.map((r) => (
              <Chip
                key={r.id}
                testID={`ev-rudel-${r.id}`}
                label={r.name}
                dot={r.color ?? undefined}
                selected={v.rudel_ids.includes(r.id)}
                onPress={() => set('rudel_ids', v.rudel_ids.includes(r.id) ? v.rudel_ids.filter((x) => x !== r.id) : [...v.rudel_ids, r.id])}
              />
            ))}
          </View>
        ) : null}
        {v.visibility === 'private' ? <MemberPicker label="Eingeladene suchen" selected={v.invitee_ids} onChange={(ids) => set('invitee_ids', ids)} testID="ev-invitees" /> : null}
      </Section>

      <Section title="Teilnahme">
        <Field label="Teilnehmerlimit" help="Leer lassen für kein Limit" value={v.capacity} onChange={(x) => set('capacity', x.replace(/\D/g, ''))} testID="ev-capacity" numeric />
        <Field label="Mindestteilnehmer" help="Leer lassen für keine. Verantwortliche bekommen 24 Stunden vorher einen Hinweis." value={v.min_participants} onChange={(x) => set('min_participants', x.replace(/\D/g, ''))} testID="ev-min-participants" numeric />
        <Card>
          <SwitchRow testID="ev-waitlist" label="Warteliste" value={v.waitlist} onChange={(x) => set('waitlist', x)} />
          <SwitchRow testID="ev-maybe" label="„Vielleicht“ erlauben" value={v.allow_maybe} onChange={(x) => set('allow_maybe', x)} />
          <SwitchRow
            testID="ev-pv"
            label="Teilnehmerliste nur für Verantwortliche"
            value={v.participants_visibility === 'responsible'}
            onChange={(x) => set('participants_visibility', x ? 'responsible' : 'all')}
          />
          {guests ? <SwitchRow testID="ev-guests" label="Gäste erlaubt" help="Zur Zusage „+ Gast“ mit Namen; Gäste zählen zum Limit" value={!!v.allow_guests} onChange={(x) => set('allow_guests', x)} /> : null}
        </Card>
        {guests && v.allow_guests ? (
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Gäste pro Zusage höchstens</Text>
            <Choice value={String(v.max_guests ?? 1)} options={[['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']]} onChange={(x) => set('max_guests', Number(x))} testID="ev-max-guests" />
          </View>
        ) : null}
        <MemberPicker label="Verantwortliche suchen" selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
      </Section>

      <View style={wrap}>
        <Button testID="ev-submit" label={submitLabel} disabled={!valid} onPress={() => onSubmit(v)} />
        <Button kind="secondary" label="Abbrechen" onPress={onCancel} />
      </View>
    </View>
  );
}
