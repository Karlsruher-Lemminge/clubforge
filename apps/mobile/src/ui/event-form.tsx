/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 *
 * Aufbau: Titel, Tag als Leiste, Beginn und Ende als Felder mit drei üblichen Zeiten des Vereins, darunter eine Karte mit
 * den Zeilen Ort, Für wen, Verantwortlich, Gäste und Mehr. Jede Zeile zeigt ihren Wert und klappt beim Antippen auf; offen
 * ist nur, was zum Anlegen noch fehlt. Der Knopf steht im festen Fuß der Seite (`ScreenFooter`), zurück geht es über den
 * Pfeil im Kopf. Ein einmaliger Termin (`once`) und ein einzelner Termin einer Serie (`series`) haben denselben Aufbau.
 */
import { cap, dateLocale, draftChanged, fmtDateValue, fmtDay, fmtDuration, fmtTime, fmtWall, fmtWallSpan, isDateValue, isTime, localDate, MAX_GUESTS, MAX_OPEN_DAYS, meetingAndPlace, meetingService, meetingText, minutesBetween, type OccurrenceValues, OPENS_NOW, type OpensChoice, opensChoice, opensTooLate, opensWall, placeLabel, readInvitation, rsvpOpensOf, sameField, type SharedField, shiftWall, todayValue, toRsvpOpens, type UsualTime, usualTimes, withResponsibles } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useTerms } from '../clubs/branding';
import { useMyRudel, usePlaces } from '../data';
import type { DraftKeeper } from '../event-draft';
import { type EventTemplate, jsonIds, useMyEventTemplates } from '../event-templates';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAllTerms, useModule } from '../club-config';
import { useDraftGuard } from './back';
import { DiscardDialog } from './confirm';
import { DateField, TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { GroupChoice } from './group-choice';
import { FilePickSheet, useFolderGroups } from './group-files';
import { ChevronDown, ChevronUp } from './icons';
import { Button, CHROME_TEXT_MAX, CONTROL_TEXT_MAX, Chip, Group, HScroll, ScreenFooter, ScreenReveal, SwitchRow, Text, TextField, TextInput, useTextScale } from './kit';
import { useFormColumns } from './layout';
import { Field, NUMERIC } from './rudel-form';
import { CARD_RADIUS, choiceLook, focusRing, RADIUS, type Theme, useChoiceLook, useTheme } from './theme';
import { useMeet, VideoField } from './video-field';

export type Visibility = 'club' | 'rudel' | 'private';
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const NTH = ['1', '2', '3', '4', '-1'] as const;
const DAYS_AHEAD = 14;
/** Anmeldeschluss-Schnellwahl in Minuten vor Beginn (0 = bis zum Beginn) */
const DEADLINE_CHIPS = [0, 120, 1440] as const;
/** Plätze als Schnellwahl; jede andere Zahl über „Andere Zahl“ */
const SEAT_CHIPS = [8, 12, 16, 20];
const REPEAT_KINDS: Repeat['kind'][] = ['none', 'weekly', 'daily', 'monthly_nth', 'monthly_day', 'yearly'];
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
  /** Videotreffen als Text (Link, Telefon, ID, PIN); fehlt bei Servern vor 0.8.7, dann bleibt ein Link im Ort */
  video?: string;
  /** Vereinsort (F-EVT-09): Karte und „Route planen“ am Termin; der Freitext „Ort“ bleibt daneben möglich */
  place_id?: string | null;
  date: string; // YYYY-MM-DD (Wandzeit Europe/Berlin)
  time: string; // HH:MM
  duration_min: number;
  /** Dann zählen nur die Tage; gespeichert von Mitternacht an. Ohne Wert nicht gesendet */
  all_day?: boolean;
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
  /** Zusagebeginn; ohne Wert nicht gesendet, dann bleibt er beim Bearbeiten, wie er ist */
  rsvp_opens?: OpensChoice;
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

/** Ort und Treffen beim Speichern; ein Link, der im Feld „Ort“ gelandet ist, zieht um */
function whereFields(v: EventValues) {
  const location = v.location.trim() || null;
  if (v.video === undefined) return { location };
  const typed = meetingAndPlace({ location });
  return { location: typed.place, meeting: readInvitation(v.video) ?? typed.meeting };
}

/** Nutzlast für event.create bzw. event.update (`fields`). */
export function toFields(v: EventValues) {
  return {
    title: v.title.trim(),
    description: v.description.trim() || null,
    ...whereFields(v),
    place_id: v.place_id ?? null,
    local_start: `${v.date}T${v.time}:00`,
    duration_min: v.duration_min,
    ...(v.all_day === undefined ? {} : { all_day: v.all_day }),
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
    ...(v.rsvp_opens ? { rsvp_opens: toRsvpOpens(v.rsvp_opens, v.duration_min) } : {}),
    ...(v.color !== undefined ? { color: v.color } : {}),
    ...(v.allow_decline_after_deadline !== undefined ? { allow_decline_after_deadline: v.allow_decline_after_deadline } : {}),
  };
}

/** Die Eingaben, die je Termin abweichen dürfen, zum Vergleich mit Serie und altem Stand */
export function occurrenceValues(v: EventValues): OccurrenceValues {
  const f = toFields(v) as ReturnType<typeof toFields> & Pick<OccurrenceValues, 'meeting'>;
  return {
    title: f.title,
    location: f.location,
    description: f.description,
    ...(v.video === undefined ? {} : { meeting: f.meeting ?? null }),
    capacity: f.capacity,
    guests: guestLimit(v),
    responsible_ids: f.responsible_ids,
    local_start: f.local_start,
    duration_min: f.duration_min,
  };
}

/** Ein solches Feld mit den Werten von `from` */
export function takeField(k: SharedField, from: EventValues): Partial<EventValues> {
  if (k === 'location') return { location: from.location, place_id: from.place_id };
  if (k === 'meeting') return { video: from.video };
  if (k === 'guests') return { allow_guests: from.allow_guests, max_guests: from.max_guests };
  return { [k]: from[k] };
}

/** Gäste je Zusage, 0 = keine */
const guestLimit = (v: EventValues) => (v.allow_guests ? (v.max_guests ?? 1) : 0);

// ------------------------------------------------------------------------------------------------- Bausteine des Entwurfs

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6, alignItems: 'center' as const };
const HEX = /^#[0-9a-f]{6}$/i;
const ring = (t: Theme) => t.text;
// Wandzeit-Tag als Mittag UTC formatieren, damit weder Zeitzone noch Umstellung ihn verschieben
const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const weekdayLabel = (date: string, locale: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(noon(date));
/** Kalendertag im Satz: „Fr., 23. Oktober“ */
export const dayText = (date: string, locale: string) => (isDateValue(date) ? fmtDay(noon(date).toISOString(), locale) : '');

/** Überschrift eines Abschnitts („Was steht an?“): Titel-Schrift, groß, nicht in Großbuchstaben. */
export function StepHeading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: 34, lineHeight: 38, color: t.text }}>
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
 * Große Auswahl-Kachel des Entwurfs: gewählt getönt mit Rahmen in Textfarbe (`choiceLook`), sonst mit Rahmen. `cols` verteilt sie im Raster.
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
  const look = choiceLook(t, selected);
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
          minWidth: 44,
          maxWidth: '100%',
          borderRadius: 22,
          borderWidth: 1,
          paddingHorizontal: 12,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
        },
        look.box,
        cols ? { flexGrow: 1, flexBasis: `${Math.floor(100 / cols) - 3}%` as `${number}%`, paddingHorizontal: 4 } : null,
        (s as { pressed?: boolean }).pressed && { opacity: 0.8 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
        style,
      ]}
    >
      {square ? <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: square }} /> : null}
      {children ?? (
        // Kacheln im Raster (Uhrzeiten, Fristen): große Schrift nur begrenzt, sonst würde „18:30“ zu „18:…“
        <Text numberOfLines={1} maxFontSizeMultiplier={cols ? CHROME_TEXT_MAX : CONTROL_TEXT_MAX} style={{ flexShrink: 1, fontSize: FS.md - 1, fontWeight: selected ? look.weight : '400', color: look.ink, fontVariant: ['tabular-nums'] }}>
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
}: {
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
          borderRadius: CARD_RADIUS,
          borderWidth: 1,
          backgroundColor: selected ? t.surface2 : t.surface,
          borderColor: selected ? on : t.dark ? 'transparent' : t.divider,
        },
        (s as { pressed?: boolean }).pressed && { opacity: 0.85 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
      ]}
    >
      {stripe ? <View style={{ width: 12, height: 40, borderRadius: 3, flexShrink: 0, backgroundColor: stripe }} /> : radio && !trailing ? dot : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
        {extra ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{extra}</Text> : null}
      </View>
      {trailing ?? (stripe && radio ? dot : null)}
    </Pressable>
  );
}

/** Beginn und Ende als Felder; gespeichert wird die Dauer. Der letzte Tag erscheint nur, wenn der Termin darüber hinausgeht. */
export function TimeFields({
  date,
  time,
  duration,
  onTime,
  onDuration,
  prefix,
  children,
}: {
  date: string;
  time: string;
  duration: number;
  onTime: (time: string) => void;
  onDuration: (min: number) => void;
  /** Kennungen `<prefix>-time`, `-end-time`, `-end-date` */
  prefix: string;
  /** zwischen den Feldern und der Zeile mit der Dauer (Vorschläge) */
  children?: ReactNode;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const stack = useTextScale() >= 1.5;
  const ok = isDateValue(date) && isTime(time);
  const end = ok ? shiftWall(date, time, duration) : { date: '', time: '' };
  const [days, setDays] = useState(() => ok && end.date !== date);
  const setEnd = (d: string, h: string) => {
    if (ok && isDateValue(d) && isTime(h)) onDuration(minutesBetween({ date, time }, { date: d, time: h }));
  };
  const error = durationError(tr, duration);
  const half = stack ? undefined : ({ flex: 1, minWidth: 0 } as const);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: stack ? 'column' : 'row', gap: 12, alignItems: stack ? 'stretch' : 'flex-start' }}>
        <View style={half}>
          <TimeField bare label={tr('calendar.start')} value={time} onChange={onTime} testID={`${prefix}-time`} error={isTime(time) ? null : tr('calendar.pickTime')} />
        </View>
        <View style={half}>
          <TimeField bare label={tr('calendar.end')} value={end.time} onChange={(h) => setEnd(end.date, h)} testID={`${prefix}-end-time`} error={error} />
        </View>
      </View>
      {children}
      {days || end.date !== date ? (
        <DateField label={tr('calendar.endsOn')} value={end.date} min={date} onChange={(d) => setEnd(d, end.time)} testID={`${prefix}-end-date`} />
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, minHeight: 44 }}>
        {error ? null : <Text testID={`${prefix}-duration`} style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('calendar.duration', { duration: fmtDuration(duration, locale) })}</Text>}
        {ok && !days && end.date === date ? <Button testID={`${prefix}-end-day`} kind="ghost" label={tr('calendar.form.otherEndDay')} onPress={() => setDays(true)} /> : null}
      </View>
    </View>
  );
}

/** `<= 0` ließe NaN durch; JSON würde daraus null und der Server 422. */
export function durationError(tr: (key: string) => string, duration: number): string | null {
  if (!(duration > 0)) return tr('calendar.endAfterStart');
  return duration > MAX_DURATION ? tr('calendar.maxDays') : null;
}

/** So oft beginnt im Verein ein Termin zu dieser Zeit; ganztägige zählen nicht. */
const Q_USUAL_TIMES = `
  SELECT substr(e.local_start, 12, 5) AS time, e.duration_min, count(o.id) AS n
  FROM event e JOIN occurrence o ON o.event_id = e.id
  WHERE coalesce(e.all_day, 0) = 0 GROUP BY 1, 2 ORDER BY n DESC LIMIT 20`;

/** Drei übliche Zeiten des Vereins als Zeitspanne wie die Felder darüber; ein Tipp setzt Beginn und Ende. */
function UsualTimes({ time, duration, onPick }: { time: string; duration: number; onPick: (u: UsualTime) => void }) {
  const { t: tr, locale } = useI18n();
  const { data, isLoading } = useQuery<UsualTime>(Q_USUAL_TIMES);
  const times = useMemo(() => usualTimes(data), [data]);
  if (isLoading) return null;
  return (
    <View style={{ gap: 8 }}>
      <SubLabel>{tr('calendar.form.usualTimes')}</SubLabel>
      <View style={wrap}>
        {times.map((u) => (
          <Chip
            key={u.time}
            testID={`ev-timechip-${u.time.replace(':', '')}`}
            label={fmtWallSpan(u.time, u.duration_min, dateLocale(locale))}
            selected={time === u.time && duration === u.duration_min}
            onPress={() => onPick(u)}
          />
        ))}
      </View>
    </View>
  );
}

/** Zahl mit − und +, in der Mitte das Feld (leer = keine). */
function Stepper({ label, help, value, onChange, testID, placeholder, minusLabel, plusLabel, max = Infinity }: { label: string; help: string; value: string; onChange: (v: string) => void; testID: string; placeholder: string; minusLabel: string; plusLabel: string; max?: number }) {
  const t = useTheme();
  const n = Number(value) || 0;
  const set = (next: number) => onChange(next > 0 ? String(Math.min(max, next)) : '');
  const btn = (text: string, a11y: string, next: number, id: string) => (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      disabled={next < 0 || next > max}
      onPress={() => set(next)}
      style={(s) => [{ width: 44, opacity: next < 0 || next > max ? 0.4 : 1, height: 44, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, alignItems: 'center', justifyContent: 'center' }, (s as { focused?: boolean }).focused ? focusRing(t) : null]}
    >
      <Text style={{ fontSize: FS.xl, color: t.text }}>{text}</Text>
    </Pressable>
  );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 10, paddingHorizontal: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider, flexWrap: 'wrap' }}>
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
          onChangeText={(x) => set(Number(x.replace(/\D/g, '')))}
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

export function MemberPicker({ label, selected, onChange, testID }: { label: string; selected: string[]; onChange: (ids: string[]) => void; testID: string }) {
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

/** Frühere eigene Termine (Titel, Wochentag und Zeit, Ort); ein Tipp übernimmt sie. */
function TemplateList({ templates, selected, onPick }: { templates: EventTemplate[]; selected: string | null; onPick: (tp: EventTemplate) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data: myRudel } = useMyRudel();
  const dl = dateLocale(locale);
  return (
    <View testID="ev-templates" accessibilityRole="radiogroup" style={{ gap: 6 }}>
        {templates.map((tp) => {
          const anchor = tp.last_at ?? tp.next_at;
          const time = tp.local_start.slice(11, 16);
          const wd = weekdayLabel(anchor ? localDate(anchor) : tp.local_start.slice(0, 10), dl);
          const meta = [`${wd} ${tp.all_day ? tr('calendar.allDay') : fmtWall(time, dl)}`, placeLabel(tp, tr('calendar.video.name'))].filter(Boolean).join(', ');
          const firstRudel = jsonIds(tp.rudel_ids)
            .map((id) => myRudel.find((r) => r.id === id)?.color)
            .find((c) => HEX.test(c ?? ''));
          const stripe = HEX.test(tp.color ?? '') ? (tp.color as string) : (firstRudel ?? t.border);
          const on = selected === tp.id;
          return (
            <Pressable
              key={tp.id}
              testID={`template-${tp.id}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              aria-checked={on}
              onPress={() => onPick(tp)}
              style={(s) => [
                { minHeight: 48, justifyContent: 'center', paddingVertical: 6, paddingHorizontal: 10, borderRadius: CARD_RADIUS, borderWidth: 1, borderLeftWidth: 4, borderLeftColor: stripe },
                { borderColor: on ? ring(t) : t.border, borderLeftColor: stripe, backgroundColor: on ? t.surface2 : t.surface },
                (s as { focused?: boolean }).focused ? focusRing(t) : null,
                (s as { pressed?: boolean }).pressed && { opacity: 0.85 },
              ]}
            >
              <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={1} style={{ fontSize: FS.sm + 1, fontWeight: on ? '900' : '700', color: t.text }}>
                {tp.title}
              </Text>
              <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
                {meta}
              </Text>
            </Pressable>
          );
        })}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Formular

export function EventForm({
  initial,
  resume,
  submitLabel,
  onSubmit,
  once,
  series,
  templates,
  datePinned,
  intro,
  error,
  draft,
}: {
  initial: EventValues;
  /** Eingaben, mit denen es weitergeht; „geändert“ misst sich weiter an `initial` */
  resume?: EventValues;
  submitLabel: string;
  onSubmit: (v: EventValues) => void;
  /** Ablehnung des Servers: steht am Knopf, oben im langen Formular sähe sie niemand */
  error?: string | null;
  /** Bestehender einmaliger Termin: ohne Wiederholung */
  once?: boolean;
  /** Ein einzelner Termin dieser Serie: nur, was je Termin abweichen darf; jede Zeile sagt, ob sie der Serie folgt */
  series?: EventValues;
  /** Beim Anlegen: frühere eigene Termine als Vorlage anbieten */
  templates?: boolean;
  /** Tag kam von außen (Kalendertag, Terminfindung): Vorlagen lassen ihn stehen */
  datePinned?: boolean;
  /** Beim Anlegen: sichert die Eingaben, bis der Termin angelegt oder verworfen ist */
  draft?: DraftKeeper;
  /** Hinweis unter „Wer kann zusagen?“ (beim Anlegen: Vorgaben des Vereins) */
  intro?: string;
}) {
  const guests = useModule('guests');
  const folderGroups = useFolderGroups();
  const [pickingFile, setPickingFile] = useState(false);
  const { auth } = useSession();
  const { data: myRudel } = useMyRudel();
  const { data: places } = usePlaces();
  const g = useTerms();
  const terms = useAllTerms();
  const E = terms.event;
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const [v, setV] = useState(resume ?? initial);
  useDraftGuard(v, false, initial, draft?.drop);
  useEffect(() => draft?.keep(v), [draft, v]);
  const [preview, setPreview] = useState<string[]>([]);
  const [tpl, setTpl] = useState<string | null>(null);
  const [dateTouched, setDateTouched] = useState(!!datePinned || !!resume);
  const [today] = useState(() => todayValue());
  const tone = useGroupTone();
  const [customDeadline, setCustomDeadline] = useState(!isChipDeadline(v.rsvp_deadline_min));
  const set = <K extends keyof EventValues>(k: K, x: EventValues[K]) => setV((p) => ({ ...p, [k]: x }));
  const meet = useMeet(v.video !== undefined, (url) => set('video', url));
  const rep = (patch: Partial<Repeat>) => setV((p) => ({ ...p, repeat: { ...p.repeat, ...patch } }));
  const setDate = (x: string) => {
    setDateTouched(true);
    set('date', x);
  };
  const startOk = isDateValue(v.date) && isTime(v.time);
  const endError = durationError(tr, v.duration_min);
  const untilInvalid = v.repeat.kind !== 'none' && v.repeat.end === 'until' && (!isDateValue(v.repeat.until) || v.repeat.until < v.date);
  const untilError = untilInvalid ? tr('calendar.untilError') : null;
  const oddSeats = (x: string) => !!x && !SEAT_CHIPS.includes(Number(x));
  const [otherSeats, setOtherSeats] = useState(() => oddSeats(v.capacity));
  // Sichtbarkeit „Gruppe“ ohne Auswahl lässt der Server nicht zu; ohne Hinweis bleibt „Anlegen“ stumm grau.
  let blockReason: string | null = null;
  if (!v.title.trim()) blockReason = tr('calendar.needTitle');
  else if (!isDateValue(v.date)) blockReason = tr('calendar.pickDay');
  else if (!isTime(v.time)) blockReason = tr('calendar.pickTime');
  else if (endError) blockReason = endError;
  else if (untilError) blockReason = untilError;
  else if (!series && v.visibility === 'rudel' && v.rudel_ids.length === 0) {
    blockReason = myRudel.length === 0 ? tr('calendar.groupsPending', { other: g.other }) : tr('calendar.needGroup', { group: g.a.acc });
  }
  const video = v.video?.trim() ? readInvitation(v.video) : null;
  if (!blockReason && v.video?.trim() && !video) blockReason = tr('calendar.video.noLink');
  const opens = v.rsvp_opens ?? OPENS_NOW;
  const opensRule = toRsvpOpens(opens, v.duration_min);
  const setOpens = (patch: Partial<OpensChoice>) => set('rsvp_opens', { ...opens, ...patch });
  let opensError: string | null = null;
  if (!blockReason && opens.kind === 'day' && !isTime(opens.time)) blockReason = tr('calendar.form.opensTime');
  else if (!blockReason && opensTooLate(opensRule, v.date, v.time, v.rsvp_deadline_min ?? 0)) blockReason = opensError = tr('calendar.form.opensTooLate');
  if (!blockReason && meet.creating) blockReason = tr('calendar.video.creating');
  // „Andere Zahl“ gewählt, aber keine eingetragen: sonst entstünde der Termin wortlos ohne Grenze
  if (!blockReason && otherSeats && !Number(v.capacity)) blockReason = tr('calendar.form.needSeats');
  const valid = blockReason == null;
  // Ein leeres neues Formular beginnt nicht mit einer Mahnung
  const [tried, setTried] = useState(false);
  const untitled = !v.title.trim();

  const single = !!once || !!series;
  useEffect(() => {
    if (single) return;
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
  }, [v, auth, single]);

  // Stand, den eine Vorlage ohne Nachfrage ersetzen darf: das leere Formular oder die Vorlage davor
  const [untouched, setUntouched] = useState(initial);
  const [asking, setAsking] = useState<EventTemplate | null>(null);
  const pickTemplate = (tp: EventTemplate) => {
    if (draftChanged({ ...untouched, date: v.date }, v)) setAsking(tp);
    else applyTemplate(tp);
  };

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
    setAsking(null);
    setOpen((o) => ({ ...o, template: false }));
    if (tp.rsvp_deadline_min != null) setCustomDeadline(!isChipDeadline(tp.rsvp_deadline_min));
    const p = v;
    const next: EventValues = {
      ...p,
      title: tp.title,
      description,
      ...(p.video === undefined ? { location: tp.location ?? '' } : { location: meetingAndPlace(tp).place ?? '', video: meetingText(meetingAndPlace(tp).meeting) }),
      place_id: tp.place_id,
      date,
      time,
      duration_min: tp.duration_min > 0 ? tp.duration_min : p.duration_min,
      all_day: !!tp.all_day,
      repeat,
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
      rsvp_opens: opensChoice(rsvpOpensOf(tp), tp.duration_min, repeat.kind === 'weekly'),
      color: tp.color,
    };
    setV(next);
    setUntouched(next);
    setOtherSeats(oddSeats(next.capacity));
  };

  const t = useTheme();
  const choice = useChoiceLook();
  const cols = useFormColumns();
  const dayStrip = Array.from({ length: DAYS_AHEAD }, (_, i) => shiftWall(today, '12:00', i * 1440).date);
  // Das Feld des Systems erst über „Anderer Tag“ oder wenn der Tag nicht in der Leiste steht
  const [otherDay, setOtherDay] = useState(false);
  const showDate = otherDay || !dayStrip.includes(v.date);
  const [allRepeat, setAllRepeat] = useState(() => !['none', 'weekly', 'daily'].includes(v.repeat.kind));
  const own = useMyEventTemplates();
  // Offen ist, was zum Anlegen fehlt
  const [open, setOpen] = useState<Record<string, boolean>>(() => ({
    who: (v.visibility === 'rudel' && v.rudel_ids.length === 0) || (v.visibility === 'private' && v.invitee_ids.length === 0),
  }));
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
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
  const { data: responsibles } = useQuery<{ display_name: string }>('SELECT display_name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name', [JSON.stringify(series && !v.responsible_ids.length ? series.responsible_ids : v.responsible_ids)]);
  const sub = { gap: 8 };
  // Breite statt `flex: 1`: Kommt `flex` oder eine Basis von 0 erst beim Drehen dazu, rechnet Yoga nativ mit der alten Breite
  const column = { width: cols ? ('50%' as const) : ('100%' as const), flexShrink: cols ? 1 : 0, minWidth: 0 };
  const placeName = places.find((p) => p.id === v.place_id)?.name;
  const isPlace = (p: { id: string; name: string }) => v.place_id === p.id || (!!series && v.location.trim() === p.name);
  const seats = v.capacity ? tr('calendar.form.seatsN', { count: Number(v.capacity) }) : tr('calendar.form.noLimit');
  const deadlineText = isChipDeadline(deadline) && !customDeadline ? deadlineLabel[deadline as 0 | 120 | 1440] : tr('calendar.form.deadlineBefore', { duration: fmtDuration(deadline, locale) });
  // Tag und Uhrzeit am ersten Termin: So sieht man, was „3 Tage vorher um 20:00“ bedeutet
  const opensAt = startOk && !(opens.kind === 'day' && !isTime(opens.time)) ? opensWall(opensRule, v.date, v.time) : null;
  const opensText = opensAt ? tr('calendar.form.opensFrom', { day: dayText(opensAt.date, dl), time: fmtWall(opensAt.time, dl) }) : null;
  const opensOptions: { key: OpensChoice['kind']; label: string }[] = [
    { key: 'now', label: tr('calendar.form.opensNow') },
    { key: 'week', label: tr('calendar.form.opensWeek') },
    // nur wöchentlich gibt es einen Termin der Vorwoche
    ...(v.repeat.kind === 'weekly' || opens.kind === 'prev' ? [{ key: 'prev' as const, label: tr('calendar.form.opensPrev', { the: E.the.nom, one: E.one }) }] : []),
    { key: 'day', label: tr('calendar.form.opensDay') },
    { key: 'hours', label: tr('calendar.form.opensHours') },
  ];
  const more = [
    v.allow_maybe ? tr('calendar.form.maybeOn') : tr('calendar.form.maybeOff'),
    v.participants_visibility === 'responsible' ? tr('calendar.form.listOwn') : null,
    Number(v.min_participants) > 0 ? tr('calendar.form.minN', { count: Number(v.min_participants) }) : null,
  ]
    .filter(Boolean)
    .join(', ');
  // Was vom Üblichen abweicht, steht in der Zeile „Mehr“
  const extras = [
    v.repeat.kind === 'none' ? null : tr(`calendar.repeatKind.${v.repeat.kind}`),
    v.capacity ? seats : null,
    opensText,
    v.description.trim().split('\n')[0],
  ]
    .filter(Boolean)
    .join(', ');
  const repeatKinds = (allRepeat ? REPEAT_KINDS : REPEAT_KINDS.slice(0, 3)).map((k) => [k, tr(`calendar.repeatKind.${k}`)] as [Repeat['kind'], string]);

  // ------------------------------------------------------------ Fuß: was noch fehlt und der Knopf (am Bildschirm fest)
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const vRef = useRef(v);
  vRef.current = v;
  const footer = (
    <>
      {error ? <Text testID="ev-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      {blockReason && (tried || !untitled) ? (
        <Text testID="ev-block" style={{ fontSize: FS.sm, color: endError || untilError || opensError ? t.danger : t.muted }}>
          {blockReason}
        </Text>
      ) : null}
      <Button testID="ev-submit" label={submitLabel} disabled={!valid && !untitled} onPress={() => (valid ? submitRef.current(vRef.current) : setTried(true))} style={{ minHeight: 52, alignSelf: 'stretch' }} />
    </>
  );
  const setFooter = useContext(ScreenFooter);
  useEffect(() => {
    if (setFooter) setFooter(footer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- der Fuß hängt nur an diesen Werten, Aufrufe gehen über Refs
  }, [setFooter, error, tried, untitled, blockReason, endError, untilError, opensError, valid, submitLabel, t]);
  useEffect(() => (setFooter ? () => setFooter(null) : undefined), [setFooter]);

  // Ganze Tage in Minuten Wandzeit; gerundet, weil ein Tag mit Zeitumstellung 23 oder 25 Stunden hat
  const wholeDays = (from: string, to: string) => (Math.round((noon(to).getTime() - noon(from).getTime()) / 86_400_000) + 1) * 1440;
  const lastDay = startOk ? new Date(noon(v.date).getTime() + (Math.max(1, Math.round(v.duration_min / 1440)) - 1) * 86_400_000).toISOString().slice(0, 10) : '';
  const clock = useRef({ time: '18:00', duration_min: 90 });
  const setAllDay = (on: boolean) => {
    if (on) clock.current = { time: v.time, duration_min: v.duration_min };
    setV((p) => ({ ...p, all_day: on, ...(on ? { time: '00:00', duration_min: startOk && p.duration_min > 0 ? wholeDays(p.date, shiftWall(p.date, p.time, p.duration_min - 1).date) : 1440 } : clock.current) }));
  };
  const dateField = <DateField label={tr('calendar.date')} value={v.date} onChange={setDate} testID="ev-date" error={isDateValue(v.date) ? null : tr('calendar.pickDay')} />;
  const whenBlock = (
    <>
      <TextField testID="ev-title" label={tr('calendar.titleField')} placeholder={tr('calendar.form.what')} value={v.title} onChangeText={(x) => set('title', x)} />
      {single ? dateField : <View style={sub}>
        <SubLabel>{tr('calendar.form.day')}</SubLabel>
        <HScroll contentStyle={{ paddingBottom: 4 }}>
          {dayStrip.map((d) => {
            const on = v.date === d;
            return (
              <Pick key={d} testID={`ev-daychip-${d}`} selected={on} a11yLabel={fmtDateValue(d, dl)} onPress={() => setDate(d)} style={{ minWidth: 52, minHeight: 58, borderRadius: 10, flexDirection: 'column', gap: 2, paddingHorizontal: 4 }}>
                <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm - 1, fontWeight: '500', color: choice(on).ink }}>{weekdayLabel(d, dl)}</Text>
                <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 22, lineHeight: 24, color: choice(on).ink }}>{Number(d.slice(8, 10))}</Text>
              </Pick>
            );
          })}
          <MoreChip testID="ev-daychip-other" label={tr('calendar.form.otherDay')} onPress={() => setOtherDay(true)} />
        </HScroll>
        {showDate ? dateField : null}
      </View>}
      {/* Ein einzelner Termin folgt darin seiner Serie */}
      {v.all_day === undefined || series ? null : <Group><SwitchRow testID="ev-all-day" label={tr('calendar.form.allDay')} value={v.all_day} onChange={setAllDay} /></Group>}
      {v.all_day ? (
        <DateField label={tr('calendar.form.lastDay')} value={lastDay} min={v.date} onChange={(d) => isDateValue(d) && startOk && set('duration_min', wholeDays(v.date, d))} testID="ev-last-day" error={endError} />
      ) : <TimeFields prefix="ev" date={v.date} time={v.time} duration={v.duration_min} onTime={(x) => set('time', x)} onDuration={(m) => set('duration_min', m)}>
        {single ? null : <UsualTimes time={v.time} duration={v.duration_min} onPick={(u) => setV((p) => ({ ...p, time: u.time, duration_min: u.duration_min }))} />}
      </TimeFields>}
    </>
  );

  // Einzelner Termin einer Serie: Folgt die Zeile ihr? Weicht sie ab, führt ein Knopf zurück
  const usual = series ? occurrenceValues(series) : null;
  const now = usual ? withResponsibles(occurrenceValues(v), usual) : null;
  const follows = (...ks: SharedField[]) => !now || !usual || ks.every((k) => sameField(k, now, usual));
  const origin = (value: string, ...ks: SharedField[]) => (series ? tr(follows(...ks) ? 'calendar.form.likeSeries' : 'calendar.form.unlikeSeries', { value }) : value);
  const reset = (id: string, ...ks: SharedField[]) =>
    series && !follows(...ks) ? (
      <View style={{ alignSelf: 'flex-start' }}>
        <Button
          testID={`ev-reset-${id}`}
          kind="ghost"
          label={tr('calendar.form.followSeries')}
          onPress={() => {
            if (ks.includes('capacity')) setOtherSeats(oddSeats(series.capacity));
            setV((p) => Object.assign({ ...p }, ...ks.map((k) => takeField(k, series))));
          }}
        />
      </View>
    ) : null;

  // Freitext neben einem Vereinsort bleibt möglich, dann stehen beide da
  const typedPlace = v.location.trim();
  const whereText = [typedPlace && placeName && typedPlace !== placeName ? `${typedPlace} (${placeName})` : typedPlace || placeName, video ? (meetingService(video.url) ?? tr('calendar.video.name')) : null].filter(Boolean).join(', ');
  const whereRow = (
    <FormRow id="where" label={tr('calendar.place')} value={origin(whereText || tr('calendar.form.noPlace'), 'location', 'meeting')} open={!!open.where} onToggle={() => toggle('where')}>
      <Field label={tr('calendar.place')} value={v.location} onChange={(x) => setV((p) => ({ ...p, location: x, ...(series ? { place_id: null } : {}) }))} testID="ev-location" />
      {places.length ? (
        <View style={{ gap: 6 }}>
          <SubLabel>{tr('calendar.clubPlace')}</SubLabel>
          <View style={wrap}>
            {places.map((p) => (
              <Chip
                key={p.id}
                testID={`ev-place-${p.id}`}
                label={p.name}
                selected={isPlace(p)}
                onPress={() => {
                  const on = !isPlace(p);
                  // Ein einzelner Termin hat nur den Namen des Ortes, die Karte findet ihn darüber (Q_OCCURRENCE)
                  // Steht im Feld nur der Name eines Vereinsorts, wechselt er mit; eigener Text bleibt
                  setV((x) => {
                    const named = !x.location.trim() || places.some((q) => q.name === x.location.trim());
                    return { ...x, place_id: on ? p.id : null, location: series || named ? (on ? p.name : '') : x.location };
                  });
                }}
              />
            ))}
          </View>
        </View>
      ) : null}
      {v.video === undefined ? null : <VideoField testID="ev-video" meet={meet} value={v.video} onChange={(x) => set('video', x)} />}
      {reset('where', 'location', 'meeting')}
    </FormRow>
  );

  const visHelp = {
    rudel: tr('calendar.form.visRudelHelp', { members: terms.member.other, other: g.other, theAcc: E.the.acc }),
    club: tr('calendar.form.visClubHelp', { members: terms.member.other, theAcc: E.the.acc }),
    private: tr('calendar.form.visPrivateHelp'),
  };
  const whoRow = (
    <FormRow id="who" label={tr('calendar.form.rowWho')} value={who} open={!!open.who} onToggle={() => toggle('who')}>
      <Choice
        testID="ev-visibility"
        value={v.visibility}
        onChange={(k) => set('visibility', k)}
        options={[
          ['rudel', cap(g.one)],
          ['club', tr('calendar.wholeClub')],
          ['private', tr('calendar.inviteesOnly')],
        ]}
      />
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{visHelp[v.visibility]}</Text>
      {v.visibility === 'rudel' && myRudel.length ? (
        <View style={sub}>
          <SubLabel>{tr('calendar.form.whichGroups', { other: g.other })}</SubLabel>
          <GroupChoice
            groups={myRudel}
            value={v.rudel_ids}
            onChange={(ids) => set('rudel_ids', ids)}
            chip={(r, selected, onPress) => (
              <Pick key={r.id} testID={`ev-rudel-${r.id}`} label={r.name} square={HEX.test(r.color ?? '') ? (tone(r.id, r.color) as string) : t.muted} selected={selected} onPress={onPress} />
            )}
          />
        </View>
      ) : null}
      {v.visibility === 'private' ? (
        <View style={sub}>
          <SubLabel>{tr('calendar.form.invite')}</SubLabel>
          <MemberPicker label={tr('calendar.searchInvitees')} selected={v.invitee_ids} onChange={(ids) => set('invitee_ids', ids)} testID="ev-invitees" />
        </View>
      ) : null}
    </FormRow>
  );

  const nested = !cols && !series;
  const responsibleRow = (
    <FormRow id="responsible" label={tr('calendar.form.responsible')} value={origin(responsibles.map((m) => m.display_name).join(', ') || tr('calendar.form.none'), 'responsible_ids')} open={!!open.responsible} onToggle={() => toggle('responsible')}>
      <MemberPicker label={tr('calendar.searchResponsibles')} selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
      {reset('responsible', 'responsible_ids')}
    </FormRow>
  );
  const guestMax = guestLimit(v);
  const guestsRow = guests ? (
    <FormRow id="guests" label={tr('calendar.form.rowGuests')} value={origin(guestMax ? tr('calendar.form.guestsUpTo', { count: guestMax }) : tr('calendar.form.none'), 'guests')} open={!!open.guests} onToggle={() => toggle('guests')}>
      <Stepper
        testID="ev-guests"
        label={tr('calendar.form.guestsPerAnswer')}
        help={tr('calendar.guestsHelp')}
        placeholder="0"
        minusLabel={tr('calendar.form.guestsMinus')}
        plusLabel={tr('calendar.form.guestsPlus')}
        max={MAX_GUESTS}
        value={guestMax ? String(guestMax) : ''}
        onChange={(x) => setV((p) => ({ ...p, allow_guests: !!x, max_guests: Number(x) || 1 }))}
      />
      {templates ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.form.guestsStay')}</Text>}
      {reset('guests', 'guests')}
    </FormRow>
  ) : null;
  const seatsField = (
    <View style={sub}>
      <SubLabel>{tr('calendar.form.seats')}</SubLabel>
      <View style={wrap}>
        {/* Leer heißt am einzelnen Termin „wie die Serie“: Hat sie ein Limit, geht „ohne Grenze“ dort nicht */}
        {series?.capacity ? null : <Pick testID="ev-capacity-none" label={tr('calendar.form.noLimit')} selected={!v.capacity && !otherSeats} onPress={() => (setOtherSeats(false), set('capacity', ''))} />}
        {SEAT_CHIPS.map((n) => (
          <Pick key={n} testID={`ev-capacity-${n}`} label={String(n)} selected={!otherSeats && v.capacity === String(n)} onPress={() => (setOtherSeats(false), set('capacity', String(n)))} />
        ))}
        <MoreChip testID="ev-capacity-other" label={tr('calendar.form.otherNumber')} onPress={() => setOtherSeats(true)} />
      </View>
      {otherSeats ? <TextField testID="ev-capacity" label={tr('calendar.form.seats')} value={v.capacity} onChangeText={(x) => set('capacity', x.replace(/\D/g, ''))} keyboardType="number-pad" autoFocus={!v.capacity} /> : null}
      {v.capacity && !series ? (
        <SwitchRow testID="ev-waitlist" label={tr('calendar.waitlist')} help={tr('calendar.form.waitlistHelp')} value={v.waitlist} onChange={(x) => set('waitlist', x)} />
      ) : null}
    </View>
  );
  const fileGroups = v.visibility === 'rudel' ? myRudel.filter((r) => v.rudel_ids.includes(r.id) && folderGroups.includes(r.id)) : [];
  const descriptionRow = (
    <FormRow id="description" nested={nested} label={tr('calendar.description')} value={origin(v.description.trim().split('\n')[0] || tr('calendar.form.none'), 'description')} open={!!open.description} onToggle={() => toggle('description')}>
      <TextField testID="ev-description" label={tr('calendar.description')} placeholder={tr('calendar.form.descriptionHint')} value={v.description} onChangeText={(x) => set('description', x)} multiline />
      {fileGroups.length ? <Button testID="ev-drive-file" kind="secondary" label={tr('rudel.files.insert')} onPress={() => setPickingFile(true)} /> : null}
      {pickingFile ? (
        <FilePickSheet
          groups={fileGroups}
          onClose={() => setPickingFile(false)}
          onPick={(f, url) => {
            setPickingFile(false);
            // Eigener Absatz: Daraus macht die Terminseite eine Karte
            set('description', [v.description.trimEnd(), `[${f.name.replace(/[[\]]/g, ' ').trim()}](${url})`].filter(Boolean).join('\n\n'));
          }}
        />
      ) : null}
      {reset('description', 'description')}
    </FormRow>
  );
  const optional = series ? (
    <>
      <FormRow id="rsvp" label={tr('calendar.form.seats')} value={origin(seats, 'capacity')} open={!!open.rsvp} onToggle={() => toggle('rsvp')}>
        {seatsField}
        {reset('capacity', 'capacity')}
      </FormRow>
      {descriptionRow}
    </>
  ) : (
    <>
      {!once ? (
        <FormRow id="repeat" nested={nested} label={tr('calendar.repeat')} value={tr(`calendar.repeatKind.${v.repeat.kind}`)} open={!!open.repeat} onToggle={() => toggle('repeat')}>
          <Choice testID="ev-repeat" value={v.repeat.kind} onChange={(k) => rep({ kind: k })} options={repeatKinds} />
          {allRepeat ? null : <MoreChip testID="ev-repeat-more" label={tr('calendar.form.repeatMore')} onPress={() => setAllRepeat(true)} />}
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
              {v.repeat.kind === 'monthly_nth' ? <Choice testID="ev-nth" value={v.repeat.nth} onChange={(n) => rep({ nth: n })} options={NTH.map((k) => [k, tr(`calendar.nth.${k}`)])} /> : null}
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
            <Text testID="ev-preview" style={{ fontSize: FS.sm + 1, color: t.text }}>
              {tr('calendar.nextDates', {
                dates: preview
                  .map((x) => fmtDay(x, dl))
                  .join(' · '),
              })}
            </Text>
          ) : null}
        </FormRow>
      ) : null}

      <FormRow id="rsvp" nested={nested} label={tr('calendar.form.rowRsvp')} value={[seats, opensText, deadlineText].filter(Boolean).join(', ')} open={!!open.rsvp} onToggle={() => toggle('rsvp')}>
        {seatsField}
        <View style={sub}>
          <SubLabel>{tr('calendar.form.opens')}</SubLabel>
          <View style={wrap}>
              {opensOptions.map((x) => (
                <Pick key={x.key} testID={`ev-opens-${x.key}`} label={x.label} selected={opens.kind === x.key} onPress={() => setOpens({ kind: x.key })} />
              ))}
            </View>
          {opens.kind === 'day' ? (
            <View style={[wrap, { alignItems: 'flex-start', gap: 12 }]}>
              <View style={{ flex: 1, minWidth: 120 }}>
                <TextField
                  testID="ev-opens-days"
                  label={tr('calendar.form.opensDays')}
                  value={String(opens.days)}
                  onChangeText={(x) => setOpens({ days: Math.min(MAX_OPEN_DAYS, Number(x.replace(/\D/g, '')) || 0) })}
                  {...NUMERIC}
                />
              </View>
              <View style={{ flex: 1, minWidth: 120 }}>
                <TimeField label={tr('calendar.form.opensClock')} value={opens.time} onChange={(x) => setOpens({ time: x })} testID="ev-opens-time" error={isTime(opens.time) ? null : tr('calendar.pickTime')} />
              </View>
            </View>
          ) : null}
          {opens.kind === 'hours' ? (
            <TextField
              testID="ev-opens-hours-field"
              label={tr('calendar.form.deadlineHours')}
              help={tr('calendar.form.deadlineBefore', { duration: fmtDuration(opens.minutes, locale) })}
              value={String(Math.round(opens.minutes / 60))}
              onChangeText={(x) => setOpens({ minutes: Math.max(1, Math.min(MAX_OPEN_DAYS * 1440, (Number(x.replace(/\D/g, '')) || 0) * 60)) })}
              {...NUMERIC}
            />
          ) : null}
          {opensText ? (
            <Text testID="ev-opens-hint" style={{ fontSize: FS.sm, color: t.muted }}>
              {v.repeat.kind === 'none' ? opensText : tr('calendar.form.opensFirst', { from: opensText })}
            </Text>
          ) : null}
        </View>
        <View style={sub}>
          <SubLabel>{tr('calendar.form.deadline')}</SubLabel>
          <View style={wrap}>
              {DEADLINE_CHIPS.map((m) => (
                <Pick key={m} testID={`ev-deadline-${m}`} label={deadlineLabel[m]} selected={!customDeadline && deadline === m} onPress={() => (setCustomDeadline(false), set('rsvp_deadline_min', m))} />
              ))}
              <Pick testID="ev-deadline-custom" label={tr('calendar.form.deadlineCustom')} selected={customDeadline} onPress={() => setCustomDeadline(true)} />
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
      </FormRow>

      {descriptionRow}

      <FormRow id="more" nested={nested} label={tr('calendar.form.rowMore')} value={more} open={!!open.more} onToggle={() => toggle('more')}>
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
        </Group>
      </FormRow>
    </>
  );

  // „Mehr“ klappt eigene Zeilen bis ans Ende der Karte auf: Erst wenn sie gewachsen ist, rollt sie ins Bild
  const card = useRef<View>(null);
  const extrasRow = useRef<View>(null);
  const extrasOpening = useRef(false);
  const reveal = useContext(ScreenReveal);
  const cardGrew = () => {
    if (extrasOpening.current) reveal(extrasRow.current, card.current);
    extrasOpening.current = false;
  };

  // Ab Tablet-Breite steht das Optionale rechts daneben, sonst hinter „Mehr“
  return (
    <View testID="event-form" style={{ width: '100%', flexDirection: cols ? 'row' : 'column', alignItems: cols ? 'flex-start' : 'stretch', gap: cols ? 28 : 18 }}>
      {asking ? (
        <DiscardDialog
          testID="template-ask"
          title={tr('calendar.form.templateTitle')}
          body={tr('calendar.form.templateBody')}
          stay={{ testID: 'template-stay', label: tr('calendar.form.templateStay'), onPress: () => setAsking(null) }}
          discard={{ testID: 'template-take', label: tr('calendar.form.templateTake'), onPress: () => applyTemplate(asking) }}
        />
      ) : null}
      <View style={[column, { gap: 18 }]}>
        {whenBlock}
        <View ref={card} collapsable={false} onLayout={cardGrew}>
        <Group>
          {whereRow}
          {series ? null : whoRow}
          {responsibleRow}
          {guestsRow}
          {templates && own.length ? (
            <FormRow id="template" label={tr('calendar.form.template')} value={own.find((x) => x.id === tpl)?.title ?? tr('calendar.form.templates')} open={!!open.template} onToggle={() => toggle('template')}>
              <TemplateList templates={own} selected={tpl} onPick={pickTemplate} />
            </FormRow>
          ) : null}
          {cols || series ? null : <FormRow id="extras" label={tr('calendar.form.rowExtras')} value={extras || tr(once ? 'calendar.form.extrasHintDetails' : 'calendar.form.extrasHint')} open={!!open.extras} box={extrasRow} onToggle={() => ((extrasOpening.current = !open.extras), toggle('extras'))} />}
          {!cols && open.extras && intro ? <Text style={{ fontSize: FS.sm, color: t.muted, paddingLeft: 28, paddingRight: 14, paddingVertical: 10 }}>{intro}</Text> : null}
          {!cols && (open.extras || series) ? optional : null}
        </Group>
        </View>
        {setFooter ? null : <View style={{ gap: 8 }}>{footer}</View>}
      </View>
      {cols ? (
        <View style={[column, { gap: 8 }]}>
          {intro ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{intro}</Text> : null}
          <Group>{optional}</Group>
        </View>
      ) : null}
    </View>
  );
}

/** Zeile der Karte mit Bezeichnung und aktuellem Wert; ein Tipp klappt die Eingaben darunter auf. `nested`: unter „Mehr“. */
export function FormRow({ id, label, value, open, nested, box, onToggle, children }: { id: string; label: string; value: string; open: boolean; nested?: boolean; /** eigener Griff auf die Zeile */ box?: RefObject<View | null>; onToggle: () => void; children?: ReactNode }) {
  const t = useTheme();
  const Chevron = open ? ChevronUp : ChevronDown;
  const reveal = useContext(ScreenReveal);
  const own = useRef<View>(null);
  const row = box ?? own;
  const opening = useRef(false);
  const inset = nested ? 28 : 14;
  return (
    <View
      ref={row}
      testID={`ev-row-${id}`}
      collapsable={false}
      onLayout={() => {
        // Erst mit dem Inhalt steht die Höhe fest
        if (opening.current) reveal(row.current);
        opening.current = false;
      }}
    >
      <Pressable
        testID={`ev-row-${id}-toggle`}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          opening.current = !open && !!children;
          onToggle();
        }}
        style={(s) => [{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: inset, paddingRight: 14 }, (s as { focused?: boolean }).focused ? focusRing(t) : null, (s as { pressed?: boolean }).pressed && { opacity: 0.8 }]}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: nested ? FS.md : FS.lg - 1, fontWeight: '700', color: t.text }}>{label}</Text>
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={2} style={{ fontSize: FS.sm, color: t.muted }}>{value}</Text>
        </View>
        <Chevron size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
      {open && children ? <View style={{ gap: 14, paddingLeft: inset, paddingRight: 14, paddingTop: 4, paddingBottom: 18 }}>{children}</View> : null}
    </View>
  );
}

/** Weitere Wahl hinter der Schnellwahl („Andere Zeit“): gestrichelt. */
function MoreChip({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        { minHeight: 44, minWidth: 44, alignSelf: 'flex-start', paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
        (s as { pressed?: boolean }).pressed && { opacity: 0.8 },
      ]}
    >
      <Text style={{ fontSize: FS.sm + 1, color: t.muted, textDecorationLine: 'none' }}>{label}</Text>
    </Pressable>
  );
}
