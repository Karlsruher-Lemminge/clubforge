/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 */
import { dateLocale, fmtDuration, isDateValue, isTime, minutesBetween, shiftWall } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useMyRudel, usePlaces } from '../data';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAllTerms, useModule } from '../club-config';
import { DateField, TimeField } from './date-field';
import { FS } from './fonts';
import { Button, Card, Chip, Section, SwitchRow, Text } from './kit';
import { Field } from './rudel-form';
import { useTheme } from './theme';

export type Visibility = 'club' | 'rudel' | 'private';
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const NTH = ['1', '2', '3', '4', '-1'] as const;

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

const weekdayCode = (date: string) => WEEKDAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7];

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
  const { t: tr } = useI18n();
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
            <Chip key={m.id} selected label={tr('calendar.removeName', { name: m.display_name })} onPress={() => onChange(selected.filter((x) => x !== m.id))} />
          ))}
        </View>
      ) : null}
      {hits
        .filter((m) => !selected.includes(m.id))
        .map((m) => (
          <Chip key={m.id} testID={`${testID}-hit`} label={tr('calendar.addName', { name: m.display_name })} onPress={() => (onChange([...selected, m.id]), setQ(''))} />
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
  const { t: tr, locale } = useI18n();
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
  // `<= 0` lässt NaN durch (NaN <= 0 ist falsch); JSON würde daraus null und der Server 422.
  let endError: string | null = null;
  if (!(v.duration_min > 0)) endError = tr('calendar.endAfterStart');
  else if (v.duration_min > MAX_DURATION) endError = tr('calendar.maxDays');
  const untilInvalid = v.repeat.kind !== 'none' && v.repeat.end === 'until' && (!isDateValue(v.repeat.until) || v.repeat.until < v.date);
  const untilError = untilInvalid ? tr('calendar.untilError') : null;
  // Sichtbarkeit „Gruppe“ ohne Auswahl lässt der Server nicht zu; ohne Hinweis bleibt „Anlegen“ stumm grau.
  let blockReason: string | null = null;
  if (!v.title.trim()) blockReason = tr('calendar.needTitle');
  else if (!isDateValue(v.date)) blockReason = tr('calendar.pickDay');
  else if (!isTime(v.time)) blockReason = tr('calendar.pickTime');
  else if (endError) blockReason = endError;
  else if (untilError) blockReason = untilError;
  else if (v.visibility === 'rudel' && v.rudel_ids.length === 0) {
    blockReason = myRudel.length === 0 ? tr('calendar.groupsPending', { other: g.other }) : tr('calendar.needGroup', { group: g.a.acc });
  }
  const valid = blockReason == null;

  useEffect(() => {
    // Dauer außerhalb 1…14 Tage und ein ungültiges Serienende lehnt preview-rule mit 422 ab. Der Hinweis steht
    // schon am Formular; die Anfrage würde nur die Konsole rot färben.
    const untilBad = v.repeat.kind !== 'none' && v.repeat.end === 'until' && (!isDateValue(v.repeat.until) || v.repeat.until < v.date);
    if (!isDateValue(v.date) || !isTime(v.time) || !(v.duration_min > 0) || v.duration_min > MAX_DURATION || untilBad) {
      setPreview((p) => (p.length ? [] : p));
      return;
    }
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
      <Field label={tr('calendar.titleField')} value={v.title} onChange={(x) => set('title', x)} testID="ev-title" />
      <View style={[wrap, { alignItems: 'flex-start' }]}>
        <View style={{ flex: 3, minWidth: 170 }}>
          <DateField label={tr('calendar.date')} value={v.date} onChange={(x) => set('date', x)} testID="ev-date" error={isDateValue(v.date) ? null : tr('calendar.pickDay')} />
        </View>
        <View style={{ flex: 2, minWidth: 120 }}>
          <TimeField label={tr('calendar.start')} value={v.time} onChange={(x) => set('time', x)} testID="ev-time" error={isTime(v.time) ? null : tr('calendar.pickTime')} />
        </View>
      </View>
      <View style={[wrap, { alignItems: 'flex-start' }]}>
        <View style={{ flex: 3, minWidth: 170 }}>
          <DateField label={tr('calendar.endsOn')} value={end.date} min={v.date} onChange={(x) => setEnd(x, end.time)} testID="ev-end-date" />
        </View>
        <View style={{ flex: 2, minWidth: 120 }}>
          <TimeField label={tr('calendar.end')} value={end.time} onChange={(x) => setEnd(end.date, x)} testID="ev-end-time" help={endError ? undefined : tr('calendar.duration', { duration: fmtDuration(v.duration_min, locale) })} error={endError} />
        </View>
      </View>
      <Field label={tr('calendar.place')} value={v.location} onChange={(x) => set('location', x)} testID="ev-location" />
      {places.length ? (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('calendar.clubPlace')}</Text>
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
          <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('calendar.clubPlaceHelp')}</Text>
        </View>
      ) : null}
      <Field label={tr('calendar.description')} value={v.description} onChange={(x) => set('description', x)} testID="ev-description" multiline />

      {!lockRepeat ? (
        <Section title={tr('calendar.repeat')}>
          <Choice
            testID="ev-repeat"
            value={v.repeat.kind}
            onChange={(k) => rep({ kind: k })}
            options={[
              ['none', tr('calendar.repeatKind.none')],
              ['daily', tr('calendar.repeatKind.daily')],
              ['weekly', tr('calendar.repeatKind.weekly')],
              ['monthly_nth', tr('calendar.repeatKind.monthly_nth')],
              ['monthly_day', tr('calendar.repeatKind.monthly_day')],
              ['yearly', tr('calendar.repeatKind.yearly')],
            ]}
          />
          {v.repeat.kind !== 'none' ? (
            <>
              <Field label={tr('calendar.interval')} value={String(v.repeat.interval)} onChange={(x) => rep({ interval: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-interval" numeric />
              {v.repeat.kind === 'weekly' ? (
                <View style={wrap}>
                  {WEEKDAYS.map((code) => (
                    <Chip
                      key={code}
                      testID={`ev-day-${code}`}
                      label={tr(`calendar.weekday.${code}`)}
                      selected={v.repeat.days.includes(code)}
                      onPress={() => rep({ days: v.repeat.days.includes(code) ? v.repeat.days.filter((d) => d !== code) : [...v.repeat.days, code] })}
                    />
                  ))}
                </View>
              ) : null}
              {v.repeat.kind === 'monthly_nth' ? (
                <Choice testID="ev-nth" value={v.repeat.nth} onChange={(n) => rep({ nth: n })} options={NTH.map((k) => [k, tr(`calendar.nth.${k}`)])} />
              ) : null}
              <Choice
                testID="ev-end"
                value={v.repeat.end}
                // „Endet am“ ohne Tag: drei Monate nach dem ersten Termin vorschlagen
                onChange={(e) => rep({ end: e, ...(e === 'until' && !isDateValue(v.repeat.until) && startOk ? { until: shiftWall(v.date, '12:00', 90 * 1440).date } : {}) })}
                options={[
                  ['never', tr('calendar.repeatEnd.never')],
                  ['until', tr('calendar.repeatEnd.until')],
                  ['count', tr('calendar.repeatEnd.count')],
                ]}
              />
              {v.repeat.end === 'until' ? <DateField label={tr('calendar.lastDay')} value={v.repeat.until} min={v.date} onChange={(x) => rep({ until: x })} testID="ev-until" error={untilError} /> : null}
              {v.repeat.end === 'count' ? (
                <Field label={tr('calendar.countLabel')} value={String(v.repeat.count)} onChange={(x) => rep({ count: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-count" numeric />
              ) : null}
            </>
          ) : null}
          {preview.length ? (
            <Text testID="ev-preview" style={{ fontSize: FS.sm, color: t.muted }}>
              {tr('calendar.nextDates', {
                dates: preview
                  .map((x) => new Intl.DateTimeFormat(dateLocale(locale), { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(x)))
                  .join(' · '),
              })}
            </Text>
          ) : null}
        </Section>
      ) : null}

      <Section title={tr('calendar.whoSees', { theAcc: E.the.acc })}>
        <Choice
          testID="ev-visibility"
          value={v.visibility}
          onChange={(x) => set('visibility', x)}
          options={[
            ['rudel', g.one],
            ['club', tr('calendar.wholeClub')],
            ['private', tr('calendar.inviteesOnly')],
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
        {v.visibility === 'private' ? <MemberPicker label={tr('calendar.searchInvitees')} selected={v.invitee_ids} onChange={(ids) => set('invitee_ids', ids)} testID="ev-invitees" /> : null}
      </Section>

      <Section title={tr('calendar.participation')}>
        <Field label={tr('calendar.capacityLimit')} help={tr('calendar.capacityHelp')} value={v.capacity} onChange={(x) => set('capacity', x.replace(/\D/g, ''))} testID="ev-capacity" numeric />
        <Field label={tr('calendar.minParticipants')} help={tr('calendar.minParticipantsHelp')} value={v.min_participants} onChange={(x) => set('min_participants', x.replace(/\D/g, ''))} testID="ev-min-participants" numeric />
        <Card>
          <SwitchRow testID="ev-waitlist" label={tr('calendar.waitlist')} value={v.waitlist} onChange={(x) => set('waitlist', x)} />
          <SwitchRow testID="ev-maybe" label={tr('calendar.allowMaybe')} value={v.allow_maybe} onChange={(x) => set('allow_maybe', x)} />
          <SwitchRow
            testID="ev-pv"
            label={tr('calendar.listResponsibleOnly')}
            value={v.participants_visibility === 'responsible'}
            onChange={(x) => set('participants_visibility', x ? 'responsible' : 'all')}
          />
          {guests ? <SwitchRow testID="ev-guests" label={tr('calendar.guestsAllowed')} help={tr('calendar.guestsHelp')} value={!!v.allow_guests} onChange={(x) => set('allow_guests', x)} /> : null}
        </Card>
        {guests && v.allow_guests ? (
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('calendar.maxGuests')}</Text>
            <Choice value={String(v.max_guests ?? 1)} options={[['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']]} onChange={(x) => set('max_guests', Number(x))} testID="ev-max-guests" />
          </View>
        ) : null}
        <MemberPicker label={tr('calendar.searchResponsibles')} selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
      </Section>

      <View style={{ gap: 8 }}>
        {blockReason ? (
          <Text testID="ev-block" style={{ fontSize: FS.sm, color: t.danger }}>
            {blockReason}
          </Text>
        ) : null}
        <View style={wrap}>
          <Button testID="ev-submit" label={submitLabel} disabled={!valid} onPress={() => onSubmit(v)} />
          <Button kind="secondary" label={tr('common.cancel')} onPress={onCancel} />
        </View>
      </View>
    </View>
  );
}
