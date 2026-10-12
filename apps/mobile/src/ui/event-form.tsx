/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 */
import { useQuery } from '@powersync/react';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { useMyRudel } from '../data';
import { useSession } from '../session';
import { Body, Button, Card, Muted, Row } from './kit';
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
}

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
  };
}

function Choice<T extends string>({ value, options, onChange, testID }: { value: T; options: [T, string][]; onChange: (v: T) => void; testID: string }) {
  return (
    <Row style={{ flexWrap: 'wrap' }}>
      {options.map(([k, label]) => (
        <Button key={k} testID={`${testID}-${k}`} kind="toggle" label={label} active={value === k} onPress={() => onChange(k)} />
      ))}
    </Row>
  );
}

function MemberPicker({ label, selected, onChange, testID }: { label: string; selected: string[]; onChange: (ids: string[]) => void; testID: string }) {
  const t = useTheme();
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
    <View style={{ gap: 6 }}>
      <Field label={label} value={q} onChange={setQ} testID={testID} />
      <Row style={{ flexWrap: 'wrap' }}>
        {chosen.map((m) => (
          <Pressable key={m.id} onPress={() => onChange(selected.filter((x) => x !== m.id))} style={{ borderWidth: 1, borderColor: t.primary, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
            <Text style={{ color: t.primary }}>{m.display_name} ✕</Text>
          </Pressable>
        ))}
      </Row>
      {hits
        .filter((m) => !selected.includes(m.id))
        .map((m) => (
          <Pressable key={m.id} testID={`${testID}-hit`} onPress={() => (onChange([...selected, m.id]), setQ(''))}>
            <Body>+ {m.display_name}</Body>
          </Pressable>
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
  const { auth } = useSession();
  const { data: myRudel } = useMyRudel();
  const [v, setV] = useState(initial);
  const [preview, setPreview] = useState<string[]>([]);
  const set = <K extends keyof EventValues>(k: K, x: EventValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const rep = (patch: Partial<Repeat>) => setV((p) => ({ ...p, repeat: { ...p.repeat, ...patch } }));
  const valid = v.title.trim() && /^\d{4}-\d{2}-\d{2}$/.test(v.date) && /^\d{2}:\d{2}$/.test(v.time) &&
    (v.visibility !== 'rudel' || v.rudel_ids.length > 0);

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || !/^\d{2}:\d{2}$/.test(v.time)) return;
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

  return (
    <View testID="event-form" style={{ gap: 12 }}>
      <Field label="Titel" value={v.title} onChange={(x) => set('title', x)} testID="ev-title" />
      <Row style={{ gap: 12, flexWrap: 'wrap' }}>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Field label="Datum (JJJJ-MM-TT)" value={v.date} onChange={(x) => set('date', x)} testID="ev-date" />
        </View>
        <View style={{ flex: 1, minWidth: 100 }}>
          <Field label="Beginn (HH:MM)" value={v.time} onChange={(x) => set('time', x)} testID="ev-time" />
        </View>
        <View style={{ flex: 1, minWidth: 100 }}>
          <Field label="Dauer (Minuten)" value={String(v.duration_min)} onChange={(x) => set('duration_min', Number(x.replace(/\D/g, '')) || 0)} testID="ev-duration" />
        </View>
      </Row>
      <Field label="Ort" value={v.location} onChange={(x) => set('location', x)} testID="ev-location" />
      <Field label="Beschreibung" value={v.description} onChange={(x) => set('description', x)} testID="ev-description" multiline />

      {!lockRepeat ? (
        <Card>
          <Body style={{ fontWeight: '700' }}>Wiederholung</Body>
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
              <Field label="Alle … (Intervall)" value={String(v.repeat.interval)} onChange={(x) => rep({ interval: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-interval" />
              {v.repeat.kind === 'weekly' ? (
                <Row style={{ flexWrap: 'wrap' }}>
                  {WEEKDAYS.map(([code, label]) => (
                    <Button
                      key={code}
                      testID={`ev-day-${code}`}
                      kind="toggle"
                      label={label}
                      active={v.repeat.days.includes(code)}
                      onPress={() => rep({ days: v.repeat.days.includes(code) ? v.repeat.days.filter((d) => d !== code) : [...v.repeat.days, code] })}
                    />
                  ))}
                </Row>
              ) : null}
              {v.repeat.kind === 'monthly_nth' ? (
                <Choice testID="ev-nth" value={v.repeat.nth} onChange={(n) => rep({ nth: n })} options={NTH.map(([k, l]) => [k, `am ${l}`])} />
              ) : null}
              <Choice
                testID="ev-end"
                value={v.repeat.end}
                onChange={(e) => rep({ end: e })}
                options={[
                  ['never', 'Endet nie'],
                  ['until', 'Endet am'],
                  ['count', 'Nach Anzahl'],
                ]}
              />
              {v.repeat.end === 'until' ? <Field label="Letzter Tag (JJJJ-MM-TT)" value={v.repeat.until} onChange={(x) => rep({ until: x })} testID="ev-until" /> : null}
              {v.repeat.end === 'count' ? (
                <Field label="Anzahl Termine" value={String(v.repeat.count)} onChange={(x) => rep({ count: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-count" />
              ) : null}
            </>
          ) : null}
          {preview.length ? (
            <Muted testID="ev-preview">
              Nächste Termine:{' '}
              {preview
                .map((x) => new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(x)))
                .join(' · ')}
            </Muted>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <Body style={{ fontWeight: '700' }}>Wer sieht den Termin?</Body>
        <Choice
          testID="ev-visibility"
          value={v.visibility}
          onChange={(x) => set('visibility', x)}
          options={[
            ['rudel', 'Rudel'],
            ['club', 'Ganzer Verein'],
            ['private', 'Nur Eingeladene'],
          ]}
        />
        {v.visibility === 'rudel' ? (
          <Row style={{ flexWrap: 'wrap' }}>
            {myRudel.map((r) => (
              <Button
                key={r.id}
                testID={`ev-rudel-${r.id}`}
                kind="toggle"
                label={r.name}
                active={v.rudel_ids.includes(r.id)}
                onPress={() => set('rudel_ids', v.rudel_ids.includes(r.id) ? v.rudel_ids.filter((x) => x !== r.id) : [...v.rudel_ids, r.id])}
              />
            ))}
          </Row>
        ) : null}
        {v.visibility === 'private' ? <MemberPicker label="Eingeladene suchen" selected={v.invitee_ids} onChange={(ids) => set('invitee_ids', ids)} testID="ev-invitees" /> : null}
      </Card>

      <Card>
        <Body style={{ fontWeight: '700' }}>Teilnahme</Body>
        <Field label="Teilnehmerlimit (leer = keins)" value={v.capacity} onChange={(x) => set('capacity', x.replace(/\D/g, ''))} testID="ev-capacity" />
        <Field label="Mindestteilnehmer (leer = keine; Verantwortliche bekommen 24 h vorher einen Hinweis)" value={v.min_participants} onChange={(x) => set('min_participants', x.replace(/\D/g, ''))} testID="ev-min-participants" />
        <Row style={{ flexWrap: 'wrap' }}>
          <Button kind="toggle" testID="ev-waitlist" label="Warteliste" active={v.waitlist} onPress={() => set('waitlist', !v.waitlist)} />
          <Button kind="toggle" testID="ev-maybe" label="„Vielleicht“ erlaubt" active={v.allow_maybe} onPress={() => set('allow_maybe', !v.allow_maybe)} />
          <Button
            kind="toggle"
            testID="ev-pv"
            label="Teilnehmerliste nur für Verantwortliche"
            active={v.participants_visibility === 'responsible'}
            onPress={() => set('participants_visibility', v.participants_visibility === 'all' ? 'responsible' : 'all')}
          />
        </Row>
        <MemberPicker label="Verantwortliche suchen" selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
      </Card>

      <Row>
        <Button testID="ev-submit" label={submitLabel} disabled={!valid} onPress={() => onSubmit(v)} />
        <Button kind="secondary" label="Abbrechen" onPress={onCancel} />
      </Row>
    </View>
  );
}
