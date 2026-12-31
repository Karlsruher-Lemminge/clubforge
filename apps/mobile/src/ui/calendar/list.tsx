/** Terminliste nach Tagen (F-EVT-01, Entwurf 0.8.3): Tagesüberschrift, Zeile eines Termins. */
import { seats, dateLocale, type DayEntry, fmtDayLong, fmtTime, listDays, localDate, placeLabel } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { SeatsLine } from '../seats';
import { useAllTerms, useModule } from '../../club-config';
import { type EventGroup, eventGroups, type UpcomingRow, useNowIso } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useHoliday } from '../../holidays';
import { useI18n } from '../../i18n';
import { daysBetween } from '../dates';
import { type PreviewRow } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { CalendarDays, Check, ChevronDown, ChevronUp } from '../icons';
import { CHROME_TEXT_MAX, CONTROL_TEXT_MAX, EmptyState, ScreenScroll, Text, useTextScale } from '../kit';
import { useWidthClass } from '../layout';
import { ListPlaceholders } from '../list-placeholders';
import { RouteBadge } from '../occurrence-attachments';
import { RideHint } from '../rides';
import { type RowPress, useRowGestures } from '../row-answers';
import { currentRow, useCompactPane, useSelectedOccurrence } from '../split';
import { SwipeRow, type SwipeSides } from '../swipe-row';
import { RADIUS, useTheme } from '../theme';
import { type CalendarOnly, MyStatus, pressed } from './parts';

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Termine nach Tagen ab heute bzw. ab dem Montag der gewählten Woche. Tage ohne Eintrag entfallen; nur der in der
 * Wochenleiste angetippte Tag steht auch leer da, damit der Tipp eine Antwort hat.
 */
export function ListView({
  data,
  previews,
  isLoading,
  focus,
  only,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  focus: { key: string; n: number } | null;
  only: CalendarOnly;
  onShowAll: () => void;
}) {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const now = useNowIso(60_000);
  const scrollTo = useContext(ScreenScroll);
  const refs = useRef(new Map<string, View>());
  const done = useRef(0);
  const holiday = useHoliday();
  // Gefiltert zählen nur Termine: Ein freier Feiertag ist dort keine Antwort
  const days = useMemo(() => listDays(data, previews, focus?.key ?? null, only === 'all' ? (k) => !!holiday(k) : undefined), [data, previews, focus?.key, only, holiday]);
  // Scrollen, sobald der Tag gerendert ist (nach dem Wechsel der Woche kommen die Zeilen erst mit der Abfrage)
  useEffect(() => {
    if (!focus || focus.n === done.current) return;
    const node = refs.current.get(focus.key);
    if (!node) return;
    done.current = focus.n;
    scrollTo(node);
  }, [focus, days, scrollTo]);

  if (isLoading && days.length === 0) return <ListPlaceholders testID="calendar-loading" />;
  if (days.length === 0)
    return only !== 'all' ? (
      <EmptyState
        testID={`calendar-${only}-empty`}
        icon={only === 'open' ? Check : CalendarDays}
        title={tr(only === 'open' ? 'calendar.filter.emptyOpenTitle' : 'calendar.filter.emptyMineTitle', { events: terms.event.other })}
        action={{ label: tr('calendar.filter.showAll', { events: terms.event.other }), onPress: onShowAll, testID: 'filter-show-all' }}
      >
        {only === 'open' ? tr('calendar.filter.emptyOpen') : tr('calendar.filter.emptyMine')}
      </EmptyState>
    ) : (
      <EmptyState icon={CalendarDays} title={tr('calendar.emptyRangeTitle', { none: terms.event.none.nom })}>
        {tr('calendar.emptyRange')}
      </EmptyState>
    );
  return (
    <View style={{ width: '100%' }}>
      {days.map((d) => (
        <DaySection
          key={d.key}
          dayKey={d.key}
          entries={d.entries}
          now={now}
          onRef={(v) => {
            if (v) refs.current.set(d.key, v);
            else refs.current.delete(d.key);
          }}
        />
      ))}
    </View>
  );
}

/** Tagesüberschrift gedämpft und halbfett („Heute, Freitag, 23. Oktober“), darunter Termine und Vorschauen nach der Uhrzeit. */
export function DaySection({
  dayKey,
  entries,
  now,
  onRef,
  selected,
}: {
  dayKey: string;
  entries: DayEntry<UpcomingRow, PreviewRow>[];
  now: string;
  onRef?: (v: View | null) => void;
  /** im Monat am Handy der angetippte Tag */
  selected?: boolean;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const opened = useSelectedOccurrence();
  const holiday = useHoliday()(dayKey);
  // Ab zwei Absagen am Tag eine Zeile: Sie drängen sonst das, was stattfindet, aus dem Bild
  const [open, setOpen] = useState(false);
  const gone = entries.filter((e) => e.row.cancelled_at);
  const off = gone.length > 1 ? gone : [];
  const rows = off.length && !open ? entries.filter((e) => !e.row.cancelled_at) : entries;
  const long = fmtDayLong(`${dayKey}T12:00:00.000Z`, dateLocale(locale), 'other');
  const diff = daysBetween(localDate(now), dayKey);
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  return (
    <View ref={onRef} testID={`day-${dayKey}`}>
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} accessibilityRole="header" style={[{ marginTop: 14, marginBottom: 2, fontSize: FS.sm, fontWeight: selected ? '900' : '700', color: selected ? t.text : t.muted }, !!holiday && { backgroundColor: t.holiday, borderRadius: RADIUS, overflow: 'hidden', paddingVertical: 6, paddingHorizontal: 10, marginBottom: 4 }]}>
        {head}
        {holiday ? <Text testID={`holiday-${dayKey}`} style={{ color: t.onHoliday }}>{`, ${holiday}`}</Text> : null}
      </Text>
      {entries.length ? null : (
        <Text testID={`day-free-${dayKey}`} style={{ paddingVertical: 8, fontSize: FS.sm, color: t.faint, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          {tr('calendar.weekNav.free')}
        </Text>
      )}
      {rows.map((e) => (e.kind === 'occurrence' ? <OccurrenceRow key={e.row.id} o={e.row} now={now} opened={opened === e.row.id} /> : <PreviewLine key={e.row.id} p={e.row} opened={opened === e.row.id} />))}
      {off.length ? (
        <Pressable testID={`cancelled-${dayKey}`} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => setOpen(!open)} style={(s) => [{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: t.divider }, ...pressed(t)(s as never)]}>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{tr('calendar.cancelledMany', { count: off.length, titles: off.map((e) => e.row.title).join(', ') })}</Text>
          {open ? <ChevronUp size={18} color={t.muted} /> : <ChevronDown size={18} color={t.muted} />}
        </Pressable>
      ) : null}
    </View>
  );
}

/** Zeile ohne Fläche direkt auf dem Hintergrund: Beginn, Titel, eine Zeile Beiwerk, rechts die eigene Antwort. */
function Line({
  testID,
  label,
  opened,
  onPress,
  time,
  title,
  quiet,
  struck,
  groups,
  fallback,
  meta,
  count,
  below,
  trailing,
  press,
  swipe,
}: {
  testID: string;
  label?: string;
  opened?: boolean;
  onPress: () => void;
  time: ReactNode;
  title: string;
  /** Schrift gedämpft (Vorschau, abgesagt) */
  quiet: boolean;
  struck: boolean;
  groups: EventGroup[];
  /** Farbe des Quadrats, wenn der Termin keiner Gruppe gehört; ohne Farbe kein Quadrat */
  fallback: string | null;
  meta: string;
  /** Zusagen: stehen immer ganz da, gekürzt wird davor */
  count?: string;
  below?: ReactNode;
  trailing: ReactNode;
  /** Langes Drücken und Aktionen für VoiceOver und TalkBack */
  press?: RowPress;
  /** Antworten beim Wischen; ohne sie gibt die Zeile nur leicht nach */
  swipe?: SwipeSides;
}) {
  const t = useTheme();
  const tone = useGroupTone();
  const colors = groups.length ? [...new Set(groups.map((g) => tone(g.id, g.color) ?? '').map((c) => (HEX.test(c) ? c : t.muted)))].slice(0, 3) : fallback ? [fallback] : [];
  // Neben großer Schrift bliebe für den Titel nur eine Spalte: Die Antwort rückt darunter
  const stack = useTextScale() >= 1.5;
  const text = [groups.map((g) => g.name).join(', '), meta].filter(Boolean).join(', ');
  return (
    <SwipeRow {...swipe} background={t.bg}>
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...currentRow(opened)}
      {...press}
      onPress={onPress}
      style={(s) => [styles.row, { borderBottomColor: t.divider }, opened && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
    >
      {/* Der Druck gilt der Zeile: Tauscht ein Sync den Text darin aus, während der Finger liegt, verwirft der Browser den Klick */}
      <View pointerEvents="none" style={styles.time}>{time}</View>
      <View pointerEvents="none" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', lineHeight: 21, color: quiet ? t.muted : t.text, textDecorationLine: struck ? 'line-through' : 'none' }}>{title}</Text>
        {text || count ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {colors.map((c) => (
              <View key={c} style={[styles.square, { backgroundColor: c }]} />
            ))}
            <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={1} style={{ flexShrink: 1, marginLeft: colors.length ? 2 : 0, fontSize: FS.sm, color: t.muted }}>
              {text}
            </Text>
            {count ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexShrink: 0, marginLeft: -4, fontSize: FS.sm, color: t.muted }}>{text ? `, ${count}` : count}</Text> : null}
          </View>
        ) : null}
        {below}
        {stack ? <View style={{ alignItems: 'flex-start' }}>{trailing}</View> : null}
      </View>
      {stack ? null : trailing}
    </Pressable>
    </SwipeRow>
  );
}

function Time({ at, quiet }: { at: string; quiet: boolean }) {
  const t = useTheme();
  const { locale } = useI18n();
  return (
    <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 26, color: quiet ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>
      {fmtTime(at, dateLocale(locale))}
    </Text>
  );
}

export function OccurrenceRow({ o: row, now, prefix = 'occ', opened }: { o: UpcomingRow; now: string; /** Kennung; „Heute“ nutzt eine eigene */ prefix?: string; /** steht rechts daneben offen */ opened?: boolean }) {
  const t = useTheme();
  const rides = useModule('rides');
  const { shown: o, press, swipe } = useRowGestures(row, now);
  const { t: tr, locale } = useI18n();
  const compact = useCompactPane();
  // Am Handy eine kurze Zeile (Gruppen und Zusagen, ohne Gruppe der Ort); mit mehr Breite auch Ende, Ort und Strecke
  const roomy = useWidthClass() !== 'phone' && !compact;
  const cancelled = !!o.cancelled_at;
  const groups = eventGroups(o);
  const going = cancelled || o.archived ? null : seats(o, locale);
  const meta = [
    roomy ? tr('calendar.home.until', { time: fmtTime(o.end_at, dateLocale(locale)) }) : '',
    roomy || !groups.length ? (placeLabel(o, tr('calendar.video.name')) ?? '') : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Line
      testID={`${prefix}-${o.id}`}
      opened={opened}
      onPress={() => router.push(`/events/${o.id}`)}
      time={<Time at={o.start_at} quiet={cancelled} />}
      title={o.title}
      quiet={cancelled}
      struck={cancelled}
      groups={groups}
      fallback={HEX.test(o.color ?? '') ? (o.color as string) : t.muted}
      meta={meta}
      count={going && !going.bar ? going.text : ''}
      below={
        cancelled ? null : (
          <>
            <SeatsLine a={going} />
            {rides ? <RideHint o={o} /> : null}
            {roomy ? <RouteBadge o={o} /> : null}
          </>
        )
      }
      trailing={<MyStatus o={o} now={now} />}
      press={press}
      swipe={swipe}
    />
  );
}

/** Vorschau eines Termins anderer Gruppen (Migration 0032): gleiche Zeile, gedämpft und mit „Vorschau“ statt der Antwort. */
function PreviewLine({ p, opened }: { p: PreviewRow; opened?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!p.cancelled_at;
  const time = p.all_day ? tr('calendar.allDay') : tr('calendar.timeRange', { start: fmtTime(p.start_at, fmtLocale), end: fmtTime(p.end_at, fmtLocale) });
  return (
    <Line
      testID={`preview-${p.id}`}
      label={tr(cancelled ? 'calendar.previewTitleTimeCancelled' : 'calendar.previewTitleTime', { title: p.title, time })}
      opened={opened}
      onPress={() => router.push(`/preview/${p.id}`)}
      time={p.all_day ? <Text style={{ fontSize: FS.xs, fontWeight: '700', color: t.muted }}>{tr('calendar.allDay')}</Text> : <Time at={p.start_at} quiet />}
      title={p.title}
      quiet
      struck={cancelled}
      groups={eventGroups(p)}
      fallback={null}
      meta=""
      trailing={
        <Text testID="preview-badge" style={{ fontSize: FS.sm, color: t.muted }}>
          {cancelled ? tr('calendar.previewCancelled') : tr('calendar.preview')}
        </Text>
      }
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, minHeight: 56, borderBottomWidth: 1 },
  // Mindestbreite statt fester Breite: die Uhrzeit bricht sonst je nach Schriftpaar und „Gut lesbar“ um
  time: { minWidth: 54, flexShrink: 0 },
  square: { width: 9, height: 9, borderRadius: 2, flexShrink: 0 },
});
