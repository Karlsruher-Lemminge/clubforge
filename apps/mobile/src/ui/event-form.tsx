/**
 * Termin bzw. Serie anlegen und bearbeiten (F-EVT-03, F-EVT-05). Die Wiederholung ist die Teilmenge aus
 * F-EVT-03 AK3; die Vorschau der nächsten fünf Termine rechnet der Server (dieselbe Logik wie beim Speichern).
 *
 * Aufbau (SPEC-darstellung § 1.3, Vorschlag A „Eine Seite, Zeilen mit Wert“): Titel und Vorlagen, darunter Zeilen für
 * Wann, Wo und Für wen, dann das Optionale (Wiederholung, Zusagen, Verantwortlich, Beschreibung, Weitere). Jede Zeile
 * zeigt ihren Wert und klappt beim Antippen auf; offen ist, was zum Anlegen noch fehlt. Jede Angabe gibt es einmal: Tag,
 * Beginn und Dauer als Schnellwahl, die Felder des Systems erst über „Anderer Tag“, „Andere Zeit“, „Ende wählen“.
 * Zusammenfassung und „Anlegen“ stehen im festen Fuß der Seite (`ScreenFooter`).
 */
import { dateLocale, fmtDateValue, fmtDuration, fmtTime, isDateValue, isTime, localDate, MAX_OPEN_DAYS, meetingAndPlace, meetingService, meetingText, minutesBetween, OPENS_NOW, type OpensChoice, opensChoice, opensTooLate, opensWall, placeLabel, readInvitation, rsvpOpensOf, shiftWall, todayValue, toRsvpOpens } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useTerms } from '../clubs/branding';
import { useMyRudel, usePlaces } from '../data';
import { useCalm } from '../display';
import { type EventTemplate, jsonIds, useMyEventTemplates } from '../event-templates';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { useAllTerms, useModule } from '../club-config';
import { DateField, TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { ChevronDown, ChevronUp } from './icons';
import { Button, CHROME_TEXT_MAX, Chip, Group, HScroll, ScreenFooter, SwitchRow, Text, TextField, TextInput } from './kit';
import { useFormColumns } from './layout';
import { Field, NUMERIC } from './rudel-form';
import { ChoiceLine } from './select-line';
import { CARD_RADIUS, choiceLook, focusRing, RADIUS, type Theme, useChoiceLook, useTheme } from './theme';

export type Visibility = 'club' | 'rudel' | 'private';
const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const NTH = ['1', '2', '3', '4', '-1'] as const;
/** Häufige Anfangszeiten als Schnellwahl; jede andere Uhrzeit geht über das Feld */
const START_TIMES = ['07:00', '09:00', '10:00', '17:00', '18:00', '18:30', '19:00', '19:30'] as const;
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

// ------------------------------------------------------------------------------------------------- Bausteine des Entwurfs

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6, alignItems: 'center' as const };
const HEX = /^#[0-9a-f]{6}$/i;
const ring = (t: Theme) => t.text;
// Wandzeit-Tag als Mittag UTC formatieren, damit weder Zeitzone noch Umstellung ihn verschieben
const noon = (date: string) => new Date(`${date}T12:00:00Z`);
const weekdayLabel = (date: string, locale: string) => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(noon(date));
/** „Fr., 23.10.“ */
export const shortDate = (date: string, locale: string) =>
  isDateValue(date) ? new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(noon(date)) : '';

function ErrorLine({ text, testID }: { text: string; testID: string }) {
  const t = useTheme();
  return <Text testID={testID} accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{text}</Text>;
}

/** Link oder ganze Einladung; beim Verlassen des Feldes bleibt nur, was erkannt wurde. */
export function VideoField({ value, onChange, testID }: { value: string; onChange: (v: string) => void; testID: string }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const showError = useErrorText();
  const [meet, setMeet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ohne Netz oder bei älteren Servern fehlt nur der Knopf; einen Link einfügen geht immer
  useEffect(() => {
    let live = true;
    auth.apiGet<{ available: boolean }>('/api/v1/meet').then((r) => live && setMeet(r.available)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [auth]);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      onChange((await auth.apiSend<{ url: string }>('POST', '/api/v1/meet', {})).url);
    } catch (e) {
      setError(showError(e));
    } finally {
      setBusy(false);
    }
  };
  const found = value.trim() ? readInvitation(value) : null;
  const parts = found ? [meetingService(found.url) ?? tr('calendar.video.name'), found.phone ? tr('calendar.video.withPhone') : null, found.pin ? tr('calendar.video.withPin') : null].filter(Boolean).join(', ') : '';
  const field = (
    <TextField
      testID={testID}
      label={tr('calendar.video.name')}
      value={value}
      onChangeText={onChange}
      onBlur={() => found && onChange(meetingText(found))}
      multiline
      autoCapitalize="none"
      autoCorrect={false}
      help={found ? tr('calendar.video.found', { parts }) : tr('calendar.video.help')}
      error={value.trim() && !found ? tr('calendar.video.noLink') : undefined}
    />
  );
  return (
    <View style={{ gap: 6 }}>
      {field}
      {meet && !value.trim() ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID={`${testID}-create`} kind="secondary" label={tr('calendar.video.create')} disabled={busy} onPress={() => void create()} />
        </View>
      ) : null}
      {error ? <ErrorLine testID={`${testID}-error`} text={error} /> : null}
    </View>
  );
}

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
 * Große Auswahl-Kachel des Entwurfs: gewählt getönt mit Rahmen in Textfarbe (in der Ansicht „Minimalistisch“ hell mit dunklem Rahmen,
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
          borderRadius: calm ? RADIUS : 10,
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
      {square ? <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: square }} /> : null}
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
  // „Minimalistisch“: Wörter mit Unterstrich statt gerahmter Kacheln
  if (useCalm()) return <ChoiceLine value={value} onChange={onChange} options={options.map(([k, label]) => ({ key: k, label, testID: `${testID}-${k}` }))} />;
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
          borderRadius: CARD_RADIUS,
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
export function DurationChips({ value, onChange, testID = 'ev-duration', children }: { value: number; onChange: (min: number) => void; testID?: string; /** weitere Wahl dahinter („Ende wählen“) */ children?: ReactNode }) {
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
        <Pick key={m} testID={`${testID}-${m}`} label={label} selected={value === m} onPress={() => onChange(m)} />
      ))}
      {children}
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

/** Frühere eigene Termine als Leiste kompakter Kacheln (Titel, Wochentag und Zeit, Ort); ein Tipp übernimmt sie. */
function TemplateList({ selected, onPick }: { selected: string | null; onPick: (tp: EventTemplate) => void }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const templates = useMyEventTemplates();
  const { data: myRudel } = useMyRudel();
  if (!templates.length) return null;
  const dl = dateLocale(locale);
  return (
    <View testID="ev-templates" accessibilityRole="radiogroup" style={{ gap: 6 }}>
      <SubLabel>{tr('calendar.form.templates')}</SubLabel>
      <HScroll contentStyle={{ paddingBottom: 4 }}>
        {templates.map((tp) => {
          const anchor = tp.last_at ?? tp.next_at;
          const time = tp.local_start.slice(11, 16);
          const wd = weekdayLabel(anchor ? localDate(anchor) : tp.local_start.slice(0, 10), dl);
          const meta = [`${wd} ${time}`, placeLabel(tp, tr('calendar.video.name'))].filter(Boolean).join(' · ');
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
                { minHeight: 48, maxWidth: 240, justifyContent: 'center', paddingVertical: 6, paddingHorizontal: 10, borderRadius: CARD_RADIUS, borderWidth: 1, borderLeftWidth: 4, borderLeftColor: stripe },
                calm
                  ? { borderColor: 'transparent', borderLeftColor: stripe, borderRadius: 0, backgroundColor: on ? t.surface2 : 'transparent' }
                  : { borderColor: on ? ring(t) : t.border, borderLeftColor: stripe, backgroundColor: on ? t.surface2 : t.surface },
                (s as { focused?: boolean }).focused ? focusRing(t) : null,
                (s as { pressed?: boolean }).pressed && { opacity: 0.85 },
              ]}
            >
              <Text numberOfLines={1} style={{ fontSize: FS.sm + 1, fontWeight: on ? '900' : '700', color: t.text }}>
                {tp.title}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
                {meta}
              </Text>
            </Pressable>
          );
        })}
      </HScroll>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Formular

export function EventForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  detailsOnly,
  templates,
  datePinned,
  intro,
}: {
  initial: EventValues;
  submitLabel: string;
  onSubmit: (v: EventValues) => void;
  onCancel: () => void;
  /** Einmaliger Termin: Titel, Zeit und Wiederholung stehen auf der Seite davor, hier nur alles andere */
  detailsOnly?: boolean;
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
  const [today] = useState(() => todayValue());
  const tone = useGroupTone();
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
  const video = v.video?.trim() ? readInvitation(v.video) : null;
  if (!blockReason && v.video?.trim() && !video) blockReason = tr('calendar.video.noLink');
  const opens = v.rsvp_opens ?? OPENS_NOW;
  const opensRule = toRsvpOpens(opens, v.duration_min);
  const setOpens = (patch: Partial<OpensChoice>) => set('rsvp_opens', { ...opens, ...patch });
  let opensError: string | null = null;
  if (!blockReason && opens.kind === 'day' && !isTime(opens.time)) blockReason = tr('calendar.form.opensTime');
  else if (!blockReason && opensTooLate(opensRule, v.date, v.time, v.rsvp_deadline_min ?? 0)) blockReason = opensError = tr('calendar.form.opensTooLate');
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
    if (tp.rsvp_deadline_min != null) setCustomDeadline(!isChipDeadline(tp.rsvp_deadline_min));
    setV((p) => ({
      ...p,
      title: tp.title,
      description,
      ...(p.video === undefined ? { location: tp.location ?? '' } : { location: meetingAndPlace(tp).place ?? '', video: meetingText(meetingAndPlace(tp).meeting) }),
      place_id: tp.place_id,
      date,
      time,
      duration_min: tp.duration_min > 0 ? tp.duration_min : p.duration_min,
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
    }));
  };

  const t = useTheme();
  const calm = useCalm();
  const choice = useChoiceLook();
  const cols = useFormColumns();
  const dayStrip = Array.from({ length: DAYS_AHEAD }, (_, i) => shiftWall(today, '12:00', i * 1440).date);
  // Schnellwahl zuerst; die Felder für Tag, Uhrzeit und Ende erst über „Anderer Tag“, „Andere Zeit“, „Ende wählen“ (oder
  // wenn der Wert nicht in der Schnellwahl liegt, etwa beim Bearbeiten eines mehrtägigen Termins)
  const [exact, setExact] = useState(() => !dayStrip.includes(initial.date) || (isDateValue(initial.date) && isTime(initial.time) && shiftWall(initial.date, initial.time, initial.duration_min).date !== initial.date));
  const showExact = exact || !!endError;
  const [allRepeat, setAllRepeat] = useState(() => !['none', 'weekly', 'daily'].includes(initial.repeat.kind));
  const [otherSeats, setOtherSeats] = useState(() => !!initial.capacity && !SEAT_CHIPS.includes(Number(initial.capacity)));
  // Offen ist, was zum Anlegen fehlt; „Wann“ immer (häufigste Änderung)
  const [open, setOpen] = useState<Record<string, boolean>>(() => ({
    when: true,
    where: !initial.location.trim() && !initial.place_id && !initial.video,
    who: (initial.visibility === 'rudel' && initial.rudel_ids.length === 0) || (initial.visibility === 'private' && initial.invitee_ids.length === 0),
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
  const summaryColor = HEX.test(v.color ?? '') ? (v.color as string) : HEX.test(firstGroup?.color ?? '') ? (firstGroup?.color as string) : t.border;
  const { data: responsibles } = useQuery<{ display_name: string }>('SELECT display_name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name', [JSON.stringify(v.responsible_ids)]);
  const sub = { gap: 8 };
  const column = cols ? { flex: 1, minWidth: 0 } : null;
  const startTimes = [...new Set([...START_TIMES, ...(isTime(v.time) ? [v.time] : [])])].sort();
  const when = [shortDate(v.date, dl), startOk && end.time ? `${v.time}–${end.time}${end.date !== v.date ? ` (${shortDate(end.date, dl)})` : ''}` : ''].filter(Boolean).join(' · ');
  const placeName = places.find((p) => p.id === v.place_id)?.name;
  const seats = v.capacity ? tr('calendar.form.seatsN', { count: Number(v.capacity) }) : tr('calendar.form.noLimit');
  const deadlineText = isChipDeadline(deadline) && !customDeadline ? deadlineLabel[deadline as 0 | 120 | 1440] : tr('calendar.form.deadlineBefore', { duration: fmtDuration(deadline, locale) });
  // Tag und Uhrzeit am ersten Termin: So sieht man, was „3 Tage vorher um 20:00“ bedeutet
  const opensAt = startOk && !(opens.kind === 'day' && !isTime(opens.time)) ? opensWall(opensRule, v.date, v.time) : null;
  const opensText = opensAt ? tr('calendar.form.opensFrom', { day: shortDate(opensAt.date, dl), time: opensAt.time }) : null;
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
    guests && v.allow_guests ? tr('calendar.form.guestsShort') : null,
    Number(v.min_participants) > 0 ? tr('calendar.form.minN', { count: Number(v.min_participants) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const repeatKinds = (allRepeat ? REPEAT_KINDS : REPEAT_KINDS.slice(0, 3)).map((k) => [k, tr(`calendar.repeatKind.${k}`)] as [Repeat['kind'], string]);

  // ------------------------------------------------------------ Fuß: Zusammenfassung und Anlegen (am Bildschirm fest)
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const vRef = useRef(v);
  vRef.current = v;
  const summaryText = [shortDate(v.date, dl), startOk && end.time ? `${v.time}–${end.time}` : '', who].filter(Boolean).map((x) => `, ${x}`).join('');
  const titleText = v.title.trim() || tr('calendar.form.untitled');
  const footer = (
    <>
      {blockReason ? (
        <Text testID="ev-block" style={{ fontSize: FS.sm, color: endError || untilError || opensError ? t.danger : t.muted }}>
          {blockReason}
        </Text>
      ) : (
        <View testID="ev-summary" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <View style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, backgroundColor: summaryColor }} />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm + 1, color: t.text }}>
            <Text style={{ fontWeight: '700', color: t.text }}>{titleText}</Text>
            {summaryText}
          </Text>
        </View>
      )}
      <View style={[wrap, { gap: 8 }]}>
        <Button kind={calm ? 'ghost' : 'secondary'} label={tr('common.cancel')} onPress={() => cancelRef.current()} style={{ minHeight: 48, paddingHorizontal: 18 }} />
        <Button testID="ev-submit" label={submitLabel} disabled={!valid} grey onPress={() => submitRef.current(vRef.current)} style={{ minHeight: 48, flexGrow: 1 }} />
      </View>
    </>
  );
  const setFooter = useContext(ScreenFooter);
  useEffect(() => {
    if (setFooter) setFooter(footer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- der Fuß hängt nur an diesen Werten, Aufrufe gehen über Refs
  }, [setFooter, blockReason, endError, untilError, opensError, valid, titleText, summaryText, summaryColor, submitLabel, calm, t]);
  useEffect(() => (setFooter ? () => setFooter(null) : undefined), [setFooter]);

  const titleBlock = (
    <View style={{ gap: 12 }}>
      <TextField
        testID="ev-title"
        label={tr('calendar.titleField')}
        placeholder={tr('calendar.form.what')}
        value={v.title}
        onChangeText={(x) => set('title', x)}
        style={{ minHeight: 52, fontSize: FS.lg + 1, fontWeight: '700' }}
      />
      {templates ? <TemplateList selected={tpl} onPick={applyTemplate} /> : null}
    </View>
  );

  const whenRow = (
    <FormRow id="when" label={tr('calendar.form.rowWhen')} value={when} open={!!open.when} onToggle={() => toggle('when')}>
      <View style={sub}>
        <SubLabel>{tr('calendar.form.day')}</SubLabel>
        <HScroll contentStyle={{ paddingBottom: 4 }}>
          {dayStrip.map((d) => {
            const on = v.date === d;
            return (
              <Pick key={d} testID={`ev-daychip-${d}`} selected={on} a11yLabel={fmtDateValue(d, dl)} onPress={() => setDate(d)} style={{ minWidth: 52, minHeight: 58, flexDirection: 'column', gap: 2, paddingHorizontal: 4 }}>
                <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm - 1, fontWeight: '500', color: choice(on).ink }}>{weekdayLabel(d, dl)}</Text>
                <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 22, lineHeight: 24, color: choice(on).ink }}>{Number(d.slice(8, 10))}</Text>
              </Pick>
            );
          })}
          <MoreChip testID="ev-daychip-other" label={tr('calendar.form.otherDay')} onPress={() => setExact(true)} />
        </HScroll>
      </View>
      <View style={sub}>
        <SubLabel>{tr('calendar.start')}</SubLabel>
        <View style={wrap}>
          {startTimes.map((x) => (
            <Pick key={x} testID={`ev-timechip-${x.replace(':', '')}`} label={x} selected={v.time === x} onPress={() => set('time', x)} />
          ))}
          <MoreChip testID="ev-timechip-other" label={tr('calendar.form.otherTime')} onPress={() => setExact(true)} />
        </View>
      </View>
      <View style={sub}>
        <EndsAtLabel date={v.date} end={end} />
        <DurationChips value={v.duration_min} onChange={(m) => set('duration_min', m)}>
          <MoreChip testID="ev-duration-other" label={tr('calendar.form.pickEnd')} onPress={() => setExact(true)} />
        </DurationChips>
      </View>
      {showExact ? (
        <View style={{ gap: 12 }}>
          <View style={[wrap, { alignItems: 'flex-start', gap: 12 }]}>
            <View style={{ flex: 3, minWidth: 170 }}>
              <DateField label={tr('calendar.date')} value={v.date} onChange={setDate} testID="ev-date" error={isDateValue(v.date) ? null : tr('calendar.pickDay')} />
            </View>
            <View style={{ flex: 2, minWidth: 120 }}>
              <TimeField label={tr('calendar.start')} value={v.time} onChange={(x) => set('time', x)} testID="ev-time" error={isTime(v.time) ? null : tr('calendar.pickTime')} />
            </View>
          </View>
          <View style={[wrap, { alignItems: 'flex-start', gap: 12 }]}>
            <View style={{ flex: 3, minWidth: 170 }}>
              <DateField label={tr('calendar.endsOn')} value={end.date} min={v.date} onChange={(x) => setEnd(x, end.time)} testID="ev-end-date" />
            </View>
            <View style={{ flex: 2, minWidth: 120 }}>
              <TimeField label={tr('calendar.end')} value={end.time} onChange={(x) => setEnd(end.date, x)} testID="ev-end-time" help={endError ? undefined : tr('calendar.duration', { duration: fmtDuration(v.duration_min, locale) })} error={endError} />
            </View>
          </View>
        </View>
      ) : null}
    </FormRow>
  );

  const whereText = [v.location.trim() || placeName, video ? (meetingService(video.url) ?? tr('calendar.video.name')) : null].filter(Boolean).join(', ');
  const whereRow = (
    <FormRow id="where" label={tr('calendar.form.rowWhere')} value={whereText || tr('calendar.form.noPlace')} quiet={!whereText} open={!!open.where} onToggle={() => toggle('where')}>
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
        </View>
      ) : null}
      {v.video === undefined ? null : <VideoField testID="ev-video" value={v.video} onChange={(x) => set('video', x)} />}
    </FormRow>
  );

  const visHelp = {
    rudel: tr('calendar.form.visRudelHelp', { members: terms.member.other, other: g.other, theAcc: E.the.acc }),
    club: tr('calendar.form.visClubHelp', { members: terms.member.other, theAcc: E.the.acc }),
    private: tr('calendar.form.visPrivateHelp'),
  };
  const whoRow = (
    <FormRow id="who" label={tr('calendar.form.rowWho')} value={who} quiet={v.visibility === 'rudel' && !firstGroup} open={!!open.who} onToggle={() => toggle('who')}>
      <Choice
        testID="ev-visibility"
        value={v.visibility}
        onChange={(k) => set('visibility', k)}
        cols={3}
        options={[
          ['rudel', g.one],
          ['club', tr('calendar.wholeClub')],
          ['private', tr('calendar.inviteesOnly')],
        ]}
      />
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{visHelp[v.visibility]}</Text>
      {v.visibility === 'rudel' && myRudel.length ? (
        <View style={sub}>
          <SubLabel>{tr('calendar.form.whichGroups', { other: g.other })}</SubLabel>
          <View style={wrap}>
            {myRudel.map((r) => (
              <Pick
                key={r.id}
                testID={`ev-rudel-${r.id}`}
                label={r.name}
                square={HEX.test(r.color ?? '') ? (tone(r.id, r.color) as string) : t.muted}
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
    </FormRow>
  );

  const optional = (
    <View>
      <View style={{ gap: 2, paddingBottom: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
          {tr('calendar.form.optional')}
        </Text>
        {intro ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{intro}</Text> : null}
      </View>
      {!detailsOnly ? (
        <FormRow id="repeat" label={tr('calendar.repeat')} value={tr(`calendar.repeatKind.${v.repeat.kind}`)} quiet={v.repeat.kind === 'none'} open={!!open.repeat} onToggle={() => toggle('repeat')}>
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
                  .map((x) => new Intl.DateTimeFormat(dl, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(x)))
                  .join(' · '),
              })}
            </Text>
          ) : null}
        </FormRow>
      ) : null}

      <FormRow id="rsvp" label={tr('calendar.form.rowRsvp')} value={[seats, opensText, deadlineText].filter(Boolean).join(' · ')} quiet={!v.capacity && deadline === 0 && !opensText} open={!!open.rsvp} onToggle={() => toggle('rsvp')}>
        <View style={sub}>
          <SubLabel>{tr('calendar.form.seats')}</SubLabel>
          <View style={wrap}>
            <Pick testID="ev-capacity-none" label={tr('calendar.form.noLimit')} selected={!v.capacity && !otherSeats} onPress={() => (setOtherSeats(false), set('capacity', ''))} />
            {SEAT_CHIPS.map((n) => (
              <Pick key={n} testID={`ev-capacity-${n}`} label={String(n)} selected={!otherSeats && v.capacity === String(n)} onPress={() => (setOtherSeats(false), set('capacity', String(n)))} />
            ))}
            <MoreChip testID="ev-capacity-other" label={tr('calendar.form.otherNumber')} onPress={() => setOtherSeats(true)} />
          </View>
          {otherSeats ? <Field label={tr('calendar.form.seats')} value={v.capacity} onChange={(x) => set('capacity', x.replace(/\D/g, ''))} testID="ev-capacity" numeric /> : null}
          {v.capacity ? (
            <SwitchRow testID="ev-waitlist" label={tr('calendar.waitlist')} help={tr('calendar.form.waitlistHelp')} value={v.waitlist} onChange={(x) => set('waitlist', x)} />
          ) : null}
        </View>
        <View style={sub}>
          <SubLabel>{tr('calendar.form.opens')}</SubLabel>
          {calm ? (
            <ChoiceLine value={opens.kind} onChange={(k) => setOpens({ kind: k as OpensChoice['kind'] })} options={opensOptions.map((x) => ({ ...x, testID: `ev-opens-${x.key}` }))} />
          ) : (
            <View style={wrap}>
              {opensOptions.map((x) => (
                <Pick key={x.key} testID={`ev-opens-${x.key}`} label={x.label} selected={opens.kind === x.key} onPress={() => setOpens({ kind: x.key })} />
              ))}
            </View>
          )}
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
          {calm ? (
            <ChoiceLine
              value={customDeadline ? 'custom' : String(deadline)}
              onChange={(k) => (k === 'custom' ? setCustomDeadline(true) : (setCustomDeadline(false), set('rsvp_deadline_min', Number(k))))}
              options={[
                ...DEADLINE_CHIPS.map((m) => ({ key: String(m), label: deadlineLabel[m], testID: `ev-deadline-${m}` })),
                { key: 'custom', label: tr('calendar.form.deadlineCustom'), testID: 'ev-deadline-custom' },
              ]}
            />
          ) : (
            <View style={wrap}>
              {DEADLINE_CHIPS.map((m) => (
                <Pick key={m} testID={`ev-deadline-${m}`} label={deadlineLabel[m]} selected={!customDeadline && deadline === m} onPress={() => (setCustomDeadline(false), set('rsvp_deadline_min', m))} />
              ))}
              <Pick testID="ev-deadline-custom" label={tr('calendar.form.deadlineCustom')} selected={customDeadline} onPress={() => setCustomDeadline(true)} />
            </View>
          )}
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

      <FormRow id="responsible" label={tr('calendar.form.responsible')} value={responsibles.map((m) => m.display_name).join(', ') || tr('calendar.form.none')} quiet={!responsibles.length} open={!!open.responsible} onToggle={() => toggle('responsible')}>
        <MemberPicker label={tr('calendar.searchResponsibles')} selected={v.responsible_ids} onChange={(ids) => set('responsible_ids', ids)} testID="ev-responsibles" />
      </FormRow>

      <FormRow id="description" label={tr('calendar.description')} value={v.description.trim().split('\n')[0] || tr('calendar.form.none')} quiet={!v.description.trim()} open={!!open.description} onToggle={() => toggle('description')}>
        <TextField testID="ev-description" label={tr('calendar.description')} placeholder={tr('calendar.form.descriptionHint')} value={v.description} onChangeText={(x) => set('description', x)} multiline />
      </FormRow>

      <FormRow id="more" label={tr('calendar.form.rowMore')} value={more} quiet open={!!open.more} onToggle={() => toggle('more')} last>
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
      </FormRow>
    </View>
  );

  // Ab Tablet-Breite links Titel, Wann, Wo und Für wen, rechts das Optionale (SPEC-darstellung § 1.3)
  return (
    <View testID="event-form" style={[{ gap: 24 }, cols ? null : { maxWidth: 720 }]}>
      <View style={cols ? { flexDirection: 'row', alignItems: 'flex-start', gap: 40 } : { gap: 24 }}>
        <View style={[column, { gap: 16 }]}>
          {detailsOnly ? null : titleBlock}
          <View>
            {detailsOnly ? null : whenRow}
            {whereRow}
            {whoRow}
          </View>
        </View>
        <View style={column}>{optional}</View>
      </View>
      {setFooter ? null : <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 12 }}>{footer}</View>}
    </View>
  );
}

/** Zeile mit Bezeichnung und aktuellem Wert; ein Tipp klappt die Eingaben darunter auf (Vorschlag A „Termin anlegen“). */
function FormRow({ id, label, value, quiet, open, onToggle, last, children }: { id: string; label: string; value: string; quiet?: boolean; open: boolean; onToggle: () => void; last?: boolean; children: ReactNode }) {
  const t = useTheme();
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View testID={`ev-row-${id}`} style={[{ borderTopWidth: 1, borderTopColor: t.divider }, last && { borderBottomWidth: 1, borderBottomColor: t.divider }]}>
      <Pressable
        testID={`ev-row-${id}-toggle`}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={onToggle}
        style={(s) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }, (s as { focused?: boolean }).focused ? focusRing(t) : null, (s as { pressed?: boolean }).pressed && { opacity: 0.8 }]}
      >
        <Text numberOfLines={2} style={{ width: 112, flexShrink: 0, fontSize: FS.sm + 1, color: t.muted }}>
          {label}
        </Text>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: FS.md, fontWeight: quiet ? '400' : '700', color: quiet ? t.muted : t.text }}>
          {value}
        </Text>
        <Chevron size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
      {open ? <View style={{ gap: 14, paddingBottom: 18 }}>{children}</View> : null}
    </View>
  );
}

/** Weitere Wahl hinter der Schnellwahl („Andere Zeit“): gestrichelt, in „Minimalistisch“ unterstrichener Text. */
function MoreChip({ label, onPress, testID }: { label: string; onPress: () => void; testID: string }) {
  const t = useTheme();
  const calm = useCalm();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [
        { minHeight: 44, minWidth: 44, alignSelf: 'flex-start', paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
        calm && { borderColor: 'transparent', paddingHorizontal: 2 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
        (s as { pressed?: boolean }).pressed && { opacity: 0.8 },
      ]}
    >
      <Text style={{ fontSize: FS.sm + 1, color: calm ? t.text : t.muted, textDecorationLine: calm ? 'underline' : 'none' }}>{label}</Text>
    </Pressable>
  );
}
