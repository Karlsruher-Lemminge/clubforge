/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 *
 * Aufbau nach dem Entwurf „Startblock“ in vier Abschnitten (Was, Wann und wo, Für wen, Wer kann zusagen), aber auf
 * einer Seite statt in Schritten: Alles bleibt ohne Weiterklicken erreichbar (Tastatur, Screenreader, E2E über testIDs).
 * Schnellwahlen (Tag, Beginn, Dauer) setzen nur die Felder darunter; das Ende bleibt das Eingabefeld (Entscheidung
 * vom 16.10.), die Dauer-Chips verschieben es.
 */
import { dateLocale, fmtDateValue, fmtDay, fmtDuration, fmtTime, isDateValue, isTime, localDate, minutesBetween, shiftWall, todayValue } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useMyRudel, usePlaces } from '../data';
import { useCalm } from '../display';
import { type EventTemplate, jsonIds, useMyEventTemplates } from '../event-templates';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAllTerms, useModule } from '../club-config';
import { DateField, TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { Plus } from './icons';
import { Button, CHROME_TEXT_MAX, Chip, Group, HScroll, SwitchRow, Text, TextField, TextInput } from './kit';
import { useFormColumns } from './layout';
import { Field, NUMERIC } from './rudel-form';
import { accentText, choiceLook, focusRing, markInk, RADIUS, type Theme, useChoiceLook, useTheme } from './theme';

export type Visibility = 'club' | 'rudel' | 'private';
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const NTH = ['1', '2', '3', '4', '-1'] as const;
/** Häufige Anfangszeiten als Schnellwahl; jede andere Uhrzeit geht über das Feld */
const START_TIMES = ['07:00', '09:00', '10:00', '17:00', '18:00', '18:30', '19:00', '19:30'] as const;
const DAYS_AHEAD = 14;
/** Anmeldeschluss-Schnellwahl in Minuten vor Beginn (0 = bis zum Beginn) */
const DEADLINE_CHIPS = [0, 120, 1440] as const;
const isChipDeadline = (m: number | null | undefined) => (DEADLINE_CHIPS as readonly number[]).includes(m ?? 0);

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
  /** Anmeldeschluss in Minuten vor Beginn; ohne Wert (null) nicht gesendet, der Server nimmt dann 0 */
  rsvp_deadline_min?: number | null;
  /** Werte ohne eigenes Feld: beim Bearbeiten mitschicken, sonst setzt `event.update` sie auf den Standard zurück */
  color?: string | null;
  allow_decline_after_deadline?: boolean;
}

const MAX_DURATION = 20_160;
const MAX_DEADLINE_MIN = 60 * 24 * 60;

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
    ...(v.color !== undefined ? { color: v.color } : {}),
    ...(v.allow_decline_after_deadline !== undefined ? { allow_decline_after_deadline: v.allow_decline_after_deadline } : {}),
  };
}

// ------------------------------------------------------------------------------------------------- Bausteine des Entwurfs

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6, alignItems: 'center' as const };
const HEX = /^#[0-9a-f]{6}$/i;
const ring = markInk;
// Wandzeit-Tag als Mittag UTC formatieren, damit weder Zeitzone noch Umstellung ihn verschieben
const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const weekdayLabel = (date: string, locale: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(noon(date));
/** „Fr., 23.10.“ */
export const shortDate = (date: string, locale: string) =>
  isDateValue(date) ? new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(noon(date)) : '';

/** Überschrift eines Abschnitts („Was steht an?“): Titel-Schrift, groß, nicht in Großbuchstaben. */
export function StepHeading({ children }: { children: string }) {
  const t = useTheme();
  // „Minimalistisch“: kleiner, damit der Seitentitel („Neuer Termin“) die einzige große Überschrift bleibt
  const calm = useCalm();
  return (
    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: calm ? FS.xl : 34, lineHeight: calm ? 28 : 38, color: t.text }}>
      {children}
    </Text>
  );
}

/** Kleine Überschrift über einer Auswahl („Tag“, „Beginn“). */
export function SubLabel({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ fontSize: FS.sm + 1, fontWeight: '500', color: t.muted }}>{children}</Text>;
}

/**
 * Große Auswahl-Kachel des Entwurfs: gewählt in der Primärfarbe (in der Ansicht „Minimalistisch“ hell mit dunklem Rahmen,
 * `choiceLook`), sonst mit Rahmen. `cols` verteilt sie im Raster.
 */
export function Pick({
  label,
  selected,
  onPress,
  testID,
  cols,
  a11yLabel,
  square,
  style,
  children,
}: {
  label?: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
  cols?: number;
  a11yLabel?: string;
  /** Farbmarke vor dem Text (Gruppenfarbe) */
  square?: string;
  style?: ViewStyle;
  children?: ReactNode;
}) {
  const t = useTheme();
  const calm = useCalm();
  const look = choiceLook(t, selected, calm);
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityState={{ selected }}
      style={(s) => [
        {
          minHeight: 44,
          maxWidth: '100%',
          borderRadius: RADIUS,
          borderWidth: 1,
          paddingHorizontal: 10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
        },
        look.box,
        // „Minimalistisch“: Gruppen (mit Farbmarke) ohne Kasten, solange nicht gewählt
        calm && square && !selected ? { borderColor: 'transparent', paddingHorizontal: 4 } : null,
        cols ? { flexGrow: 1, flexBasis: `${Math.floor(100 / cols) - 3}%` as `${number}%`, paddingHorizontal: 4 } : null,
        (s as { pressed?: boolean }).pressed && { opacity: 0.8 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
        style,
      ]}
    >
      {square ? <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: selected && !calm ? t.onPrimary : square }} /> : null}
      {children ?? (
        // Kacheln im Raster (Uhrzeiten, Fristen): große Schrift nur begrenzt, sonst würde „18:30“ zu „18:…“
        <Text numberOfLines={1} maxFontSizeMultiplier={cols ? CHROME_TEXT_MAX : undefined} style={{ flexShrink: 1, fontSize: FS.md, fontWeight: look.weight === '400' ? '700' : look.weight, color: look.ink, fontVariant: ['tabular-nums'] }}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

export function Choice<T extends string>({ value, options, onChange, testID, cols }: { value: T; options: [T, string][]; onChange: (v: T) => void; testID: string; cols?: number }) {
  return (
    <View style={wrap}>
      {options.map(([k, label]) => (
        <Pick key={k} testID={`${testID}-${k}`} label={label} selected={value === k} onPress={() => onChange(k)} cols={cols} />
      ))}
    </View>
  );
}

/** Wahl als Karte mit Kreis (Sichtbarkeit, Vorlagen, Umfang beim Bearbeiten). */
export function RadioCard({
  title,
  help,
  extra,
  selected,
  onPress,
  testID,
  stripe,
  radio = true,
  trailing,
  flat,
}: {
  /** Flache Zeile mit Trennlinie statt Karte (Vorlagen in „Minimalistisch“) */
  flat?: boolean;
  title: string;
  help?: string;
  extra?: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
  stripe?: string;
  radio?: boolean;
  trailing?: ReactNode;
}) {
  const t = useTheme();
  // „Minimalistisch“: gewählt mit dunklem, kräftigerem Rahmen statt in der Vereinsfarbe
  const calm = useCalm();
  const on = ring(t);
  const dot = (
    <View
      style={{
        width: 20,
        height: 20,
        borderRadius: 10,
        flexShrink: 0,
        borderWidth: selected ? 6 : 2,
        borderColor: selected ? on : t.faint,
        backgroundColor: selected ? t.bg : 'transparent',
      }}
    />
  );
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole={radio ? 'radio' : 'button'}
      accessibilityState={radio ? { checked: selected } : undefined}
      style={(s) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: RADIUS,
          borderWidth: 1,
          backgroundColor: selected ? t.surface2 : t.surface,
          borderColor: selected ? on : t.dark ? 'transparent' : t.divider,
        },
        calm && selected ? { borderWidth: 2, margin: -1 } : null,
        flat ? { backgroundColor: selected ? t.surface2 : 'transparent', borderWidth: 0, borderBottomWidth: 1, borderColor: t.divider, borderRadius: 0, margin: 0, paddingHorizontal: 8 } : null,
        (s as { pressed?: boolean }).pressed && { opacity: 0.85 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
      ]}
    >
      {stripe ? <View style={{ width: flat ? 4 : 12, height: flat ? 36 : 40, borderRadius: flat ? 2 : 3, flexShrink: 0, backgroundColor: stripe }} /> : radio && !trailing ? dot : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
        {extra ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{extra}</Text> : null}
      </View>
      {trailing ?? (stripe && radio ? dot : null)}
    </Pressable>
  );
}

/** Dauer-Schnellwahl: setzt das Ende, das Ende-Feld bleibt die Eingabe. */
export function DurationChips({ value, onChange, testID = 'ev-duration' }: { value: number; onChange: (min: number) => void; testID?: string }) {
  const { t: tr } = useI18n();
  const options: [number, string][] = [
    [60, tr('calendar.form.dur60')],
    [90, tr('calendar.form.dur90')],
    [120, tr('calendar.form.dur120')],
    [180, tr('calendar.form.dur180')],
  ];
  return (
    <View style={wrap}>
      {options.map(([m, label]) => (
        <Pick key={m} testID={`${testID}-${m}`} label={label} selected={value === m} onPress={() => onChange(m)} cols={4} />
      ))}
    </View>
  );
}

/** „Dauer, endet um 19:30“ (mit Tag, wenn das Ende auf einen anderen Tag fällt). */
export function EndsAtLabel({ date, end }: { date: string; end: { date: string; time: string } }) {
  const { t: tr, locale } = useI18n();
  if (!end.time) return <SubLabel>{tr('calendar.end')}</SubLabel>;
  return (
    <SubLabel>
      {end.date === date ? tr('calendar.form.endsAt', { time: end.time }) : tr('calendar.form.endsAtDay', { day: shortDate(end.date, dateLocale(locale)), time: end.time })}
    </SubLabel>
  );
}

/** Zahl mit − und +, in der Mitte das Feld (leer = ohne Grenze). */
function Stepper({ label, help, value, onChange, testID, placeholder, minusLabel, plusLabel }: { label: string; help: string; value: string; onChange: (v: string) => void; testID: string; placeholder: string; minusLabel: string; plusLabel: string }) {
  const t = useTheme();
  const n = Number(value) || 0;
  const btn = (text: string, a11y: string, next: number, id: string) => (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={() => onChange(next > 0 ? String(next) : '')}
      style={(s) => [{ width: 44, height: 44, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }, (s as { focused?: boolean }).focused ? focusRing(t) : null]}
    >
      <Text style={{ fontSize: FS.xl, color: t.text }}>{text}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 10, paddingHorizontal: 14, borderRadius: RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider, flexWrap: 'wrap' }}>
      <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{label}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {btn('−', minusLabel, n - 1, `${testID}-minus`)}
        <TextInput
          testID={testID}
          accessibilityLabel={label}
          value={value}
          onChangeText={(x) => onChange(x.replace(/\D/g, ''))}
          placeholder={placeholder}
          placeholderTextColor={t.muted}
          {...NUMERIC}
          style={{ width: 76, minHeight: 44, textAlign: 'center', fontFamily: FAMILY.display, fontSize: 28, color: t.text, fontVariant: ['tabular-nums'] }}
        />
        {btn('+', plusLabel, n + 1, `${testID}-plus`)}
      </View>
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
      {chosen.length ? (
        <View style={wrap}>
          {chosen.map((m) => (
            <Chip key={m.id} selected label={tr('calendar.removeName', { name: m.display_name })} onPress={() => onChange(selected.filter((x) => x !== m.id))} />
          ))}
        </View>
      ) : null}
      <Field label={label} value={q} onChange={setQ} testID={testID} />
      {hits.length ? (
        <View style={wrap}>
          {hits
            .filter((m) => !selected.includes(m.id))
            .map((m) => (
              <Chip key={m.id} testID={`${testID}-hit`} label={tr('calendar.addName', { name: m.display_name })} onPress={() => (onChange([...selected, m.id]), setQ(''))} />
            ))}
        </View>
      ) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Vorlagen


/** Tag der Vorlage für die Schnellwahl: der Wochentag ihres letzten (sonst nächsten) Einzeltermins. */
function templateWeekdays(tp: EventTemplate, rep: Repeat): string[] {
  if (rep.kind === 'weekly' && rep.days.length) return rep.days;
  const anchor = tp.last_at ?? tp.next_at;
  return [weekdayCode(anchor ? localDate(anchor) : tp.local_start.slice(0, 10))];
}

/** Erster passender Tag ab `from` (höchstens eine Woche weiter), dessen Beginn noch nicht vorbei ist. */
function nextMatchingDate(from: string, time: string, days: string[]): string {
  const today = todayValue();
  const nowTime = fmtTime(new Date().toISOString());
  const start = from < today ? today : from;
  for (let i = 0; i < 8; i++) {
    const d = shiftWall(start, '12:00', i * 1440).date;
    if (days.includes(weekdayCode(d)) && (d > today || (d === today && time > nowTime))) return d;
  }
  return from;
}

function TemplateList({ selected, onPick }: { selected: string | null; onPick: (tp: EventTemplate) => void }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const templates = useMyEventTemplates();
  const { data: myRudel } = useMyRudel();
  if (!templates.length) return null;
  const dl = dateLocale(locale);
  return (
    <View testID="ev-templates" accessibilityRole="radiogroup" style={{ gap: calm ? 0 : 8 }}>
      <SubLabel>{tr('calendar.form.templates')}</SubLabel>
      {templates.map((tp) => {
        const rep = fromRRule(tp.rrule, null);
        const anchor = tp.last_at ?? tp.next_at;
        const time = tp.local_start.slice(11, 16);
        const end = isTime(time) ? shiftWall(tp.local_start.slice(0, 10), time, tp.duration_min).time : '';
        const wd = weekdayLabel(anchor ? localDate(anchor) : tp.local_start.slice(0, 10), dl);
        const meta = [`${wd} ${time}–${end}`, tp.location?.trim(), rep.kind !== 'none' ? tr(`calendar.repeatKind.${rep.kind}`) : null].filter(Boolean).join(', ');
        const going = (tp.going ?? 0) + (tp.guests ?? 0);
        const last = tp.last_at
          ? tp.last_capacity
            ? tr('calendar.form.templateLastSeats', { day: fmtDay(tp.last_at, dl), going, capacity: tp.last_capacity })
            : tr('calendar.form.templateLast', { day: fmtDay(tp.last_at, dl), count: going })
          : tp.next_at
            ? tr('calendar.form.templateNext', { day: fmtDay(tp.next_at, dl) })
            : undefined;
        const firstRudel = jsonIds(tp.rudel_ids)
          .map((id) => myRudel.find((r) => r.id === id)?.color)
          .find((c) => HEX.test(c ?? ''));
        const stripe = HEX.test(tp.color ?? '') ? (tp.color as string) : (firstRudel ?? t.border);
        return <RadioCard key={tp.id} testID={`template-${tp.id}`} title={tp.title} help={meta} extra={last} stripe={stripe} flat={calm} selected={selected === tp.id} onPress={() => onPick(tp)} />;
      })}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Formular

export function EventForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  lockRepeat,
  templates,
  datePinned,
  intro,
}: {
  initial: EventValues;
  submitLabel: string;
  onSubmit: (v: EventValues) => void;
  onCancel: () => void;
  lockRepeat?: boolean; // Einzeltermin einer Serie: Wiederholung nicht änderbar
  /** Beim Anlegen: frühere eigene Termine als Vorlage anbieten */
  templates?: boolean;
  /** Tag kam von außen (Kalendertag, Terminfindung): Vorlagen lassen ihn stehen */
  datePinned?: boolean;
  /** Hinweis unter „Wer kann zusagen?“ (beim Anlegen: Vorgaben des Vereins) */
  intro?: string;
}) {
  const guests = useModule('guests');
  const { auth } = useSession();
  const { data: myRudel } = useMyRudel();
  const { data: places } = usePlaces();
  const g = useTerms();
  const terms = useAllTerms();
  const E = terms.event;
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const [v, setV] = useState(initial);
  const [preview, setPreview] = useState<string[]>([]);
  const [tpl, setTpl] = useState<string | null>(null);
  const [dateTouched, setDateTouched] = useState(!!datePinned);
  const [descOpen, setDescOpen] = useState(!!initial.description.trim());
  const [today] = useState(() => todayValue());
  const [customDeadline, setCustomDeadline] = useState(!isChipDeadline(initial.rsvp_deadline_min));
  const set = <K extends keyof EventValues>(k: K, x: EventValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const rep = (patch: Partial<Repeat>) => setV((p) => ({ ...p, repeat: { ...p.repeat, ...patch } }));
  const setDate = (x: string) => {
    setDateTouched(true);
    set('date', x);
  };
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

  // Vorlage übernehmen: alles außer dem Tag. Den lässt sie stehen, wenn er gewählt wurde, sonst nimmt sie den nächsten
  // passenden Wochentag. Gruppen nur, in denen die Person noch ist (sonst lehnt der Server ab).
  const applyTemplate = (tp: EventTemplate) => {
    const time = isTime(tp.local_start.slice(11, 16)) ? tp.local_start.slice(11, 16) : v.time;
    const repeat = fromRRule(tp.rrule, null);
    const days = templateWeekdays(tp, repeat);
    // ein einzelner Wochentag folgt dem gewählten Tag, mehrere bleiben wie in der Vorlage
    if (repeat.kind === 'weekly' && repeat.days.length <= 1) repeat.days = [];
    const date = dateTouched || !isDateValue(v.date) ? v.date : nextMatchingDate(v.date, time, days);
    const mine = new Set(myRudel.map((r) => r.id));
    const description = tp.description ?? '';
    setTpl(tp.id);
    if (description.trim()) setDescOpen(true);
    if (tp.rsvp_deadline_min != null) setCustomDeadline(!isChipDeadline(tp.rsvp_deadline_min));
    setV((p) => ({
      ...p,
      title: tp.title,
      description,
      location: tp.location ?? '',
      place_id: tp.place_id,
      date,
      time,
      duration_min: tp.duration_min > 0 ? tp.duration_min : p.duration_min,
      repeat: lockRepeat ? p.repeat : repeat,
      visibility: tp.visibility === 'club' ? 'club' : 'rudel',
      rudel_ids: jsonIds(tp.rudel_ids).filter((id) => mine.has(id)),
      responsible_ids: jsonIds(tp.responsible_ids),
      capacity: tp.capacity ? String(tp.capacity) : '',
      min_participants: tp.min_participants ? String(tp.min_participants) : '',
      waitlist: tp.waitlist == null ? p.waitlist : !!tp.waitlist,
      allow_maybe: tp.allow_maybe == null ? p.allow_maybe : !!tp.allow_maybe,
      participants_visibility: tp.participants_visibility === 'responsible' ? 'responsible' : 'all',
      allow_guests: tp.allow_guests == null ? p.allow_guests : !!tp.allow_guests,
      max_guests: tp.max_guests ?? p.max_guests,
      rsvp_deadline_min: tp.rsvp_deadline_min ?? p.rsvp_deadline_min,
      color: tp.color,
    }));
  };

  const t = useTheme();
  const calm = useCalm();
  const choice = useChoiceLook();
  const cols = useFormColumns();
  const dayStrip = Array.from({ length: DAYS_AHEAD }, (_, i) => shiftWall(today, '12:00', i * 1440).date);
  const deadline = v.rsvp_deadline_min ?? 0;
  const deadlineLabel = { 0: tr('calendar.form.deadlineStart'), 120: tr('calendar.form.deadline2h'), 1440: tr('calendar.form.deadline1d') };
  const firstGroup = v.visibility === 'rudel' ? myRudel.find((r) => r.id === v.rudel_ids[0]) : undefined;
  const who =
    v.visibility === 'club'
      ? tr('calendar.wholeClub')
      : v.visibility === 'private'
        ? tr('calendar.inviteesOnly')
        : firstGroup
          ? `${firstGroup.name}${v.rudel_ids.length > 1 ? ` +${v.rudel_ids.length - 1}` : ''}`
          : tr('calendar.form.noGroupChosen', { none: g.none.nom });
  const summaryColor = HEX.test(v.color ?? '') ? (v.color as string) : HEX.test(firstGroup?.color ?? '') ? (firstGroup?.color as string) : t.border;
  const block = { gap: 18 };
  const sub = { gap: 8 };
  const column = cols ? { flex: 1, minWidth: 0, gap: 32 } : { gap: 32 };

  return (
    <View testID="event-form" style={[{ gap: 32 }, cols ? null : { maxWidth: 720 }]}>
      {/* Ab Tablet-Breite links „Was“ und „Wann und wo“, rechts „Für wen“ und „Wer kann zusagen“; Abschluss darunter */}
      <View style={cols ? { flexDirection: 'row', alignItems: 'flex-start', gap: 32 } : { gap: 32 }}>
        <View style={column}>
          {/* ------------------------------------------------------------ Was steht an? */}
          <View style={block}>
            <StepHeading>{tr('calendar.form.what')}</StepHeading>
            <TextField
              testID="ev-title"
              label={tr('calendar.titleField')}
              value={v.title}
              onChangeText={(x) => set('title', x)}
              style={{ minHeight: 52, fontSize: FS.lg + 1, fontWeight: '700' }}
            />
            {templates ? <TemplateList selected={tpl} onPick={applyTemplate} /> : null}
            {descOpen ? (
              <TextField
                testID="ev-description"
                label={tr('calendar.description')}
                placeholder={tr('calendar.form.descriptionHint')}
                value={v.description}
                onChangeText={(x) => set('description', x)}
                multiline
              />
            ) : (
              <Pressable
                testID="ev-description-open"
                accessibilityRole="button"
                onPress={() => setDescOpen(true)}
                style={(s) => [
                  { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 14, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, flexDirection: 'row', alignItems: 'center', gap: 8 },
                  // „Minimalistisch“: Textknopf ohne Kasten
                  calm && { borderColor: 'transparent', paddingHorizontal: 0 },
                  (s as { focused?: boolean }).focused ? focusRing(t) : null,
                ]}
              >
                <Plus size={16} color={t.text} strokeWidth={2.2} />
                <Text style={{ fontSize: FS.sm + 1, color: t.text }}>{tr('calendar.form.addDescription')}</Text>
              </Pressable>
            )}
          </View>

          {/* ------------------------------------------------------------ Wann und wo? */}
          <View style={block}>
            <StepHeading>{tr('calendar.form.when')}</StepHeading>
            <View style={sub}>
              <SubLabel>{tr('calendar.form.day')}</SubLabel>
              <HScroll contentStyle={{ paddingBottom: 4 }}>
                {dayStrip.map((d) => {
                  const on = v.date === d;
                  return (
                    <Pick key={d} testID={`ev-daychip-${d}`} selected={on} a11yLabel={fmtDateValue(d, dl)} onPress={() => setDate(d)} style={{ minWidth: 52, minHeight: 62, flexDirection: 'column', gap: 2, paddingHorizontal: 4 }}>
                      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm - 1, fontWeight: '500', color: choice(on).ink }}>{weekdayLabel(d, dl)}</Text>
                      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 26, color: choice(on).ink }}>{Number(d.slice(8, 10))}</Text>
                    </Pick>
                  );
                })}
              </HScroll>
            </View>
            <View style={sub}>
              <SubLabel>{tr('calendar.start')}</SubLabel>
              <View style={wrap}>
                {START_TIMES.map((x) => (
                  <Pick key={x} testID={`ev-timechip-${x.replace(':', '')}`} label={x} selected={v.time === x} onPress={() => set('time', x)} cols={4} />
                ))}
              </View>
            </View>
            <View style={[wrap, { alignItems: 'flex-start', gap: 12 }]}>
              <View style={{ flex: 3, minWidth: 170 }}>
                <DateField label={tr('calendar.date')} value={v.date} onChange={setDate} testID="ev-date" error={isDateValue(v.date) ? null : tr('calendar.pickDay')} />
              </View>
              <View style={{ flex: 2, minWidth: 120 }}>
                <TimeField label={tr('calendar.start')} value={v.time} onChange={(x) => set('time', x)} testID="ev-time" error={isTime(v.time) ? null : tr('calendar.pickTime')} />
              </View>
            </View>
            <View style={sub}>
              <EndsAtLabel date={v.date} end={end} />
              <DurationChips value={v.duration_min} onChange={(m) => set('duration_min', m)} />
            </View>
            <View style={[wrap, { alignItems: 'flex-start', gap: 12 }]}>
              <View style={{ flex: 3, minWidth: 170 }}>
                <DateField label={tr('calendar.endsOn')} value={end.date} min={v.date} onChange={(x) => setEnd(x, end.time)} testID="ev-end-date" />
              </View>
              <View style={{ flex: 2, minWidth: 120 }}>
                <TimeField label={tr('calendar.end')} value={end.time} onChange={(x) => setEnd(end.date, x)} testID="ev-end-time" help={endError ? undefined : tr('calendar.duration', { duration: fmtDuration(v.duration_min, locale) })} error={endError} />
              </View>
            </View>

            {!lockRepeat ? (
              <View style={sub}>
                <SubLabel>{tr('calendar.repeat')}</SubLabel>
                <Choice
                  testID="ev-repeat"
                  value={v.repeat.kind}
                  onChange={(k) => rep({ kind: k })}
                  cols={2}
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
                  <View style={{ gap: 12, marginTop: 4 }}>
                    <Field label={tr('calendar.interval')} value={String(v.repeat.interval)} onChange={(x) => rep({ interval: Math.max(1, Number(x.replace(/\D/g, '')) || 1) })} testID="ev-interval" numeric />
                    {v.repeat.kind === 'weekly' ? (
                      <View style={[wrap, { gap: 4 }]}>
                        {WEEKDAYS.map((code) => (
                          <Pick
                            key={code}
                            testID={`ev-day-${code}`}
                            label={tr(`calendar.weekday.${code}`)}
                            cols={7}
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
                      cols={3}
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
                  </View>
                ) : null}
                {preview.length ? (
                  <Text testID="ev-preview" style={{ fontSize: FS.sm + 1, color: accentText(t) }}>
                    {tr('calendar.nextDates', {
                      dates: preview
                        .map((x) => new Intl.DateTimeFormat(dl, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(x)))
                        .join(' · '),
                    })}
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={sub}>
              <Field label={tr('calendar.place')} value={v.location} onChange={(x) => set('location', x)} testID="ev-location" />
              {places.length ? (
                <View style={{ gap: 6 }}>
                  <SubLabel>{tr('calendar.clubPlace')}</SubLabel>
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
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.clubPlaceHelp')}</Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>
        <View style={column}>
          {/* ------------------------------------------------------------ Für wen? */}
          <View style={block}>
            <StepHeading>{tr('calendar.form.who')}</StepHeading>
            <View accessibilityRole="radiogroup" accessibilityLabel={tr('calendar.whoSees', { theAcc: E.the.acc })} style={sub}>
              {(
                [
                  ['rudel', g.one, tr('calendar.form.visRudelHelp', { members: terms.member.other, other: g.other, theAcc: E.the.acc })],
                  ['club', tr('calendar.wholeClub'), tr('calendar.form.visClubHelp', { members: terms.member.other, theAcc: E.the.acc })],
                  ['private', tr('calendar.inviteesOnly'), tr('calendar.form.visPrivateHelp')],
                ] as [Visibility, string, string][]
              ).map(([k, label, help]) => (
                <RadioCard key={k} testID={`ev-visibility-${k}`} title={label} help={help} selected={v.visibility === k} onPress={() => set('visibility', k)} />
              ))}
            </View>
            {v.visibility === 'rudel' ? (
              <View style={sub}>
                <SubLabel>{tr('calendar.form.whichGroups', { other: g.other })}</SubLabel>
                <View style={wrap}>
                  {myRudel.map((r) => (
                    <Pick
                      key={r.id}
                      testID={`ev-rudel-${r.id}`}
                      label={r.name}
                      square={HEX.test(r.color ?? '') ? (r.color as string) : t.muted}
                      selected={v.rudel_ids.includes(r.id)}
                      onPress={() => set('rudel_ids', v.rudel_ids.includes(r.id) ? v.rudel_ids.filter((x) => x !== r.id) : [...v.rudel_ids, r.id])}
                    />
                  ))}
                </View>
              </View>
            ) : null}
            {v.visibility === 'private' ? (
              <View style={sub}>
                <SubLabel>{tr('calendar.form.invite')}</SubLabel>
                <MemberPicker label={tr('calendar.searchInvitees')} selected={v.invitee_ids} onChange={(ids) => set('invitee_ids', ids)} testID="ev-invitees" />
              </View>
            ) : null}
            <View style={sub}>
              <SubLabel>{tr('calendar.form.responsible')}</SubLabel>
              <MemberPicker label={tr('calendar.searchResponsibles')} selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
            </View>
          </View>

          {/* ------------------------------------------------------------ Wer kann zusagen? */}
          <View style={[block, { gap: 14 }]}>
            <StepHeading>{tr('calendar.form.rsvp')}</StepHeading>
            {intro ? <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{intro}</Text> : null}
            <Stepper
              testID="ev-capacity"
              label={tr('calendar.form.seats')}
              help={tr('calendar.capacityHelp')}
              placeholder={tr('calendar.form.open')}
              minusLabel={tr('calendar.form.seatsMinus')}
              plusLabel={tr('calendar.form.seatsPlus')}
              value={v.capacity}
              onChange={(x) => set('capacity', x)}
            />
            <Group>
              <SwitchRow testID="ev-waitlist" label={tr('calendar.waitlist')} help={v.capacity ? tr('calendar.form.waitlistHelp') : tr('calendar.form.waitlistNoCap')} value={v.waitlist} onChange={(x) => set('waitlist', x)} />
            </Group>
            <View style={sub}>
              <SubLabel>{tr('calendar.form.deadline')}</SubLabel>
              <View style={wrap}>
                {DEADLINE_CHIPS.map((m) => (
                  <Pick key={m} testID={`ev-deadline-${m}`} label={deadlineLabel[m]} cols={2} selected={!customDeadline && deadline === m} onPress={() => (setCustomDeadline(false), set('rsvp_deadline_min', m))} />
                ))}
                <Pick testID="ev-deadline-custom" label={tr('calendar.form.deadlineCustom')} cols={2} selected={customDeadline} onPress={() => setCustomDeadline(true)} />
              </View>
              {customDeadline ? (
                <TextField
                  testID="ev-deadline-hours"
                  label={tr('calendar.form.deadlineHours')}
                  help={deadline > 0 ? tr('calendar.form.deadlineBefore', { duration: fmtDuration(deadline, locale) }) : undefined}
                  // ganze Stunden; ein Vereinsstandard wie 90 Min. steht gerundet im Feld und genau im Hinweis darunter
                  value={deadline ? String(Math.round(deadline / 60)) : ''}
                  onChangeText={(x) => set('rsvp_deadline_min', Math.min(MAX_DEADLINE_MIN, (Number(x.replace(/\D/g, '')) || 0) * 60))}
                  {...NUMERIC}
                />
              ) : null}
            </View>

            <View style={[sub, { borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 14 }]}>
              <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                {tr('calendar.form.more')}
              </Text>
              <Stepper
                testID="ev-min-participants"
                label={tr('calendar.form.minimum')}
                help={tr('calendar.minParticipantsHelp')}
                placeholder="0"
                minusLabel={tr('calendar.form.minMinus')}
                plusLabel={tr('calendar.form.minPlus')}
                value={v.min_participants}
                onChange={(x) => set('min_participants', x)}
              />
              <Group>
                <SwitchRow testID="ev-maybe" label={tr('calendar.allowMaybe')} help={tr('calendar.form.maybeHelp')} value={v.allow_maybe} onChange={(x) => set('allow_maybe', x)} />
                <SwitchRow
                  testID="ev-pv"
                  label={tr('calendar.listResponsibleOnly')}
                  help={tr('calendar.form.listHelp')}
                  value={v.participants_visibility === 'responsible'}
                  onChange={(x) => set('participants_visibility', x ? 'responsible' : 'all')}
                />
                {guests ? <SwitchRow testID="ev-guests" label={tr('calendar.guestsAllowed')} help={tr('calendar.guestsHelp')} value={!!v.allow_guests} onChange={(x) => set('allow_guests', x)} /> : null}
              </Group>
              {guests && v.allow_guests ? (
                <View style={{ gap: 6 }}>
                  <SubLabel>{tr('calendar.maxGuests')}</SubLabel>
                  <Choice value={String(v.max_guests ?? 1)} options={[['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']]} onChange={(x) => set('max_guests', Number(x))} testID="ev-max-guests" cols={4} />
                </View>
              ) : null}
            </View>
          </View>
        </View>
      </View>

      {/* ------------------------------------------------------------ Zusammenfassung und Anlegen */}
      <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 14 }}>
        <View testID="ev-summary" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, backgroundColor: summaryColor }} />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm + 1, color: t.text }}>
            <Text style={{ fontWeight: '700', color: t.text }}>{v.title.trim() || tr('calendar.form.untitled')}</Text>
            {[shortDate(v.date, dl), startOk && end.time ? `${v.time}–${end.time}` : '', who]
              .filter(Boolean)
              .map((x) => `, ${x}`)
              .join('')}
          </Text>
        </View>
        {blockReason ? (
          <Text testID="ev-block" style={{ fontSize: FS.sm, color: t.danger }}>
            {blockReason}
          </Text>
        ) : null}
        <View style={[wrap, { gap: 8 }]}>
          <Button kind="secondary" label={tr('common.cancel')} onPress={onCancel} style={{ minHeight: 52, paddingHorizontal: 18 }} />
          <Button testID="ev-submit" label={submitLabel} disabled={!valid} onPress={() => onSubmit(v)} style={{ minHeight: 52, flexGrow: 1 }} />
        </View>
      </View>
    </View>
  );
}
