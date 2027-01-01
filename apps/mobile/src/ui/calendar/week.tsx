/** Wochenansicht ab Tablet-Breite (F-EVT-01 AK2, Entwurf 0.8.3). */
import { addDays, dateLocale, dayEntries, fmtDateValue, fmtTime, isoWeek, isWeekend, localDate, placeLabel, softHyphens, WEEK_GAP, weekBlocks, weekColumn, weekInTwoRows, weekRange } from '@clubforge/core';
import { router } from 'expo-router';
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useMemo, useRef } from 'react';
import { Animated, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useCalendarRange } from '../../archive';
import { eventGroups, occurrenceColors, type UpcomingRow, useCanCreateEvent, useNowIso } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useHoliday } from '../../holidays';
import { useI18n } from '../../i18n';
import { dayParts, daysBetween } from '../dates';
import { type PreviewRow, usePreviews } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { Plus } from '../icons';
import { IconButton, Text, useTextScale } from '../kit';
import { useRowGestures } from '../row-answers';
import { CARD_RADIUS, RADIUS, useTheme } from '../theme';
import { dayStartIso, Legend, MiniMonth, StepNav, useSlide, useWeekKeys, type WeekBounds, weekMonday, WeekPanel } from '../week-nav';
import { ArchiveNote, MyStatus, type OccurrenceFilter, pressed } from './parts';

/** Ab dieser Spaltenbreite passt der Ort lesbar unter den Titel */
const WEEK_PLACE_MIN = 130;
/** Über so vielen Terminen am Tag werden die Kacheln flach: Uhrzeit und Antwort in einer Zeile, ohne Ort */
const WEEK_FULL = 5;
/** Ab dieser Länge bekommt ein Wort in der schmalen Spalte Trennstellen */
const WEEK_WORD = 8;

/** Unterzeile der Woche: „KW 43, 2026, diese Woche“. */
export function useWeekSub(monday: string, offset: number): string {
  const { t: tr } = useI18n();
  const kw = isoWeek(monday);
  const when = offset === 0 ? tr('calendar.weekNav.thisWeek') : offset === 1 ? tr('calendar.nextWeek') : offset === -1 ? tr('calendar.previousWeek') : '';
  return [tr('calendar.weekNav.kwYear', { week: kw.week, year: kw.year }), when].filter(Boolean).join(', ');
}

/**
 * Zwei Wochen untereinander über die ganze Breite: die gewählte und die danach. Der Zeitraum steht im Seitentitel, er klappt
 * Monatsblatt und Gruppenfarben auf (`WeekPanel`). ← → und T, Wischen mit zwei Fingern; geblättert wird wochenweise, die
 * Spalten gleiten in die Richtung. In schmalen Fenstern steht jede Woche in zwei Reihen (`weekInTwoRows`). Karten tragen die Farbe der Gruppe und die eigene Antwort in Worten.
 */
export function WeekView({
  todayKey,
  offset,
  onOffset,
  bounds,
  previews,
  match,
  focus,
  filter,
  panel,
  onPanel,
}: {
  todayKey: string;
  /** Wochen ab der laufenden */
  offset: number;
  onOffset: Dispatch<SetStateAction<number>>;
  bounds: WeekBounds;
  previews: boolean;
  match: OccurrenceFilter;
  /** Tag, über den man aus dem Monat kam */
  focus: string | null;
  /** „Alle | Meine“ in der Zeile der Pfeile */
  filter: ReactNode;
  /** Monatsblatt aus dem Titel offen */
  panel: boolean;
  onPanel: (open: boolean) => void;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const now = useNowIso(60_000);
  const { width } = useWindowDimensions();
  const scale = useTextScale();
  const twoRows = weekInTwoRows(width, scale);
  const roomy = weekColumn(width, twoRows ? 4 : 7) >= WEEK_PLACE_MIN * Math.max(1, scale);
  const monday = weekMonday(todayKey, offset);
  const blocks = useMemo(() => weekBlocks(monday, 2), [monday]);
  const from = useMemo(() => dayStartIso(monday), [monday]);
  const to = useMemo(() => dayStartIso(addDays(monday, blocks.length * 7)), [monday, blocks.length]);
  const week = useCalendarRange(from, to);
  const data = useMemo(() => (match ? week.data.filter(match) : week.data), [match, week.data]);
  const preview = usePreviews(from, to);
  const others = previews ? preview.data : [];
  const go = useCallback((n: number) => onOffset(Math.min(bounds.max, Math.max(bounds.min, n))), [bounds, onOffset]);
  // Als Funktion: zwei schnelle Tastendrücke zählen auch vor dem nächsten Rendern
  const step = useCallback((dir: -1 | 1) => onOffset((o) => Math.min(bounds.max, Math.max(bounds.min, o + dir))), [bounds, onOffset]);
  const area = useRef<View>(null);
  useWeekKeys(area, step, () => go(0));
  const slide = useSlide(offset);
  const groups = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; color: string | null }>();
    for (const o of data) for (const g of eventGroups(o)) seen.set(g.id, g);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);
  const pickWeek = (m: string) => {
    onPanel(false);
    go(daysBetween(weekMonday(todayKey, 0), m) / 7);
  };
  const month = <MiniMonth todayKey={todayKey} monday={monday} match={match} onPickWeek={pickWeek} />;
  const steps = (
    <StepNav
      id="week"
      atToday={offset === 0}
      onToday={() => go(0)}
      prev={{ label: tr('calendar.previousWeek'), disabled: offset <= bounds.min, onPress: () => step(-1) }}
      next={{ label: tr('calendar.nextWeek'), disabled: offset >= bounds.max, onPress: () => step(1) }}
    />
  );
  return (
    <View testID="week-view" style={styles.weekWrap}>
      {panel ? (
        <WeekPanel onClose={() => onPanel(false)}>
          <View style={styles.weekSide}>{month}</View>
          <View style={{ width: 200, flexShrink: 1, gap: 14 }}>
            <Legend rows={groups} />
            <Text style={{ fontSize: FS.xs, lineHeight: 17, color: t.muted }}>{tr('calendar.weekNav.keys')}</Text>
          </View>
        </WeekPanel>
      ) : null}
      <View ref={area} style={{ flex: 1, minWidth: 0, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          {steps}
          <View style={{ flex: 1 }} />
          {filter}
        </View>
        <ArchiveNote state={week.archive} />
        <Animated.View style={[{ gap: 12 }, slide.style]}>
          {blocks.map((days, i) => (
            <View key={i} testID={i ? 'week-following' : undefined} style={{ gap: 12 }}>
              {i ? (
                <Text testID="week-next-title" accessibilityRole="header" style={{ marginTop: 8, fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 28, color: t.text }}>
                  {weekRange(days[0], fmtLocale)}
                </Text>
              ) : null}
              {(twoRows ? [days.slice(0, 4), days.slice(4)] : [days]).map((row) => (
                <View key={row[0]} style={styles.week}>
                  {row.map((key) => (
                    <DayColumn
                      key={key}
                      day={key}
                      todayKey={todayKey}
                      now={now}
                      items={data.filter((o) => localDate(o.start_at) === key)}
                      previews={others.filter((o) => localDate(o.start_at) === key)}
                      focused={key === focus}
                      roomy={roomy}
                    />
                  ))}
                  {/* Hält die Spalten der zweiten Reihe so breit wie die der ersten */}
                  {twoRows && row.length < 4 ? <View style={styles.dayGap} /> : null}
                </View>
              ))}
            </View>
          ))}
        </Animated.View>
      </View>
    </View>
  );
}

function DayColumn({ day, todayKey, now, items, previews, focused, roomy }: { day: string; todayKey: string; now: string; items: UpcomingRow[]; previews: PreviewRow[]; focused: boolean; roomy: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const holiday = useHoliday()(day);
  const p = dayParts(`${day}T12:00:00.000Z`, fmtLocale);
  const today = day === todayKey;
  const past = day < todayKey;
  const weekend = isWeekend(day);
  const entries = dayEntries(items, previews);
  return (
    <View
      testID={`week-col-${day}`}
      style={[
        [styles.day, holiday ? { backgroundColor: t.holiday, borderColor: t.holidayLine } : { backgroundColor: weekend ? t.weekend : t.surface, borderColor: t.divider }],
        // Heute mit kräftigem Rahmen; der Tag, über den man aus dem Monat kam, in Textfarbe
        today && styles.dayMarked,
        today && { borderColor: t.primary },
        focused && [styles.dayMarked, { borderColor: t.text }],
        past && { opacity: 0.62 },
      ]}
    >
      {/* Sehr schmale Spalten (große Schrift): „+“ rutscht unter den Tag statt über den Rand */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', minHeight: 44, marginRight: -8 }}>
        <View style={styles.weekHead}>
            <Text style={{ fontSize: FS.sm, fontWeight: today ? '700' : '400', color: today ? t.text : t.muted }}>{p.weekdayShort}</Text>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 26, color: t.text }}>{p.day}</Text>
          </View>
        <View style={{ flexGrow: 1 }} />
        {canCreate && !past ? (
          <IconButton testID={`week-new-${day}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(day, fmtLocale) })} onPress={() => router.push(`/events/new?date=${day}` as never)} />
        ) : null}
      </View>
      {holiday ? (
        <Text testID={`holiday-${day}`} style={{ marginTop: -4, paddingLeft: 2, fontSize: FS.xs + 1, lineHeight: 16, color: t.onHoliday }}>
          {softHyphens(holiday, WEEK_WORD)}
        </Text>
      ) : null}
      {entries.map((e) => (e.kind === 'occurrence' ? <Tile key={e.row.id} o={e.row} now={now} roomy={roomy} flat={entries.length > WEEK_FULL} raised={weekend && !holiday && !t.dark} /> : <PreviewTile key={e.row.id} p={e.row} />))}
    </View>
  );
}

/** `roomy`: Spalte breit genug für den Ort; sonst steht er nur im Termin. `raised`: weiß statt im Grund des hellen Wochenendes. */
function Tile({ o: row, now, roomy, flat, raised }: { o: UpcomingRow; now: string; roomy: boolean; flat: boolean; raised: boolean }) {
  const { shown: o, press } = useRowGestures(row, now);
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const tone = useGroupTone();
  const place = roomy && !flat ? placeLabel(o, tr('calendar.video.name')) : null;
  const cancelled = !!o.cancelled_at;
  const time = <Text style={{ fontFamily: FAMILY.display, fontSize: FS.md, lineHeight: 20, color: cancelled ? t.muted : t.text }}>{fmtTime(o.start_at, dateLocale(locale))}</Text>;
  const answer = <MyStatus o={o} now={now} size={FS.xs + 1} />;
  return (
    <Pressable
      testID={`week-item-${o.id}`}
      accessibilityRole="button"
      {...press}
      onPress={() => router.push(`/events/${o.id}`)}
      style={(s) => [styles.weekItem, flat && styles.weekFlat, { backgroundColor: raised ? t.surface : t.surface2, borderLeftColor: occurrenceColors(o, tone)[0] ?? t.muted }, ...pressed(t)(s as never)]}
    >
      {flat ? (
        <View style={styles.weekLine}>
          {time}
          {answer}
        </View>
      ) : (
        time
      )}
      <Text numberOfLines={flat ? 2 : 4} style={{ color: cancelled ? t.muted : t.text, fontSize: FS.sm - 1, lineHeight: 17, fontWeight: '700', textDecorationLine: cancelled ? 'line-through' : 'none' }}>
        {softHyphens(o.title, WEEK_WORD)}
      </Text>
      {place ? (
        <Text numberOfLines={2} style={{ color: t.muted, fontSize: FS.xs + 1, lineHeight: 17 }}>
          {place}
        </Text>
      ) : null}
      {flat ? null : answer}
    </Pressable>
  );
}

function PreviewTile({ p }: { p: PreviewRow }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  return (
    <Pressable
      testID={`week-preview-${p.id}`}
      accessibilityRole="button"
      accessibilityLabel={tr('calendar.previewTitle', { title: p.title })}
      onPress={() => router.push(`/preview/${p.id}`)}
      style={(s) => [styles.weekItem, styles.weekPreview, { borderColor: t.border }, ...pressed(t)(s as never)]}
    >
      <Text numberOfLines={4} style={{ color: t.muted, fontSize: FS.xs + 1, lineHeight: 17, fontWeight: '700' }}>
        {`${fmtTime(p.start_at, dateLocale(locale))} ${softHyphens(p.title, WEEK_WORD)}`}
      </Text>
      <Text style={{ color: t.muted, fontSize: FS.xs + 1, lineHeight: 17 }}>{tr('calendar.preview')}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: 'row', gap: WEEK_GAP },
  // Über dem, was auf der Seite folgt: das Monatsblatt liegt darüber
  weekWrap: { flexDirection: 'row', gap: 16, alignItems: 'flex-start', zIndex: 1 },
  weekSide: { width: 212, gap: 18, paddingTop: 4 },
  day: { flex: 1, minWidth: 0, minHeight: 240, borderWidth: 1, borderRadius: CARD_RADIUS, padding: 6, gap: 6 },
  // Rand und Innenabstand wie `day`: `flex: 1` verteilt nur, was danach übrig ist
  dayGap: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: 'transparent', padding: 6 },
  // Der dickere Rahmen nimmt sich den Platz vom Abstand, sonst wären die Kacheln des Tages schmaler
  dayMarked: { borderWidth: 2, padding: 5 },
  weekHead: { flexDirection: 'row', alignItems: 'baseline', gap: 5, paddingLeft: 2 },
  weekItem: { minHeight: 44, borderRadius: RADIUS, borderLeftWidth: 4, paddingVertical: 8, paddingHorizontal: 6, gap: 3 },
  weekFlat: { paddingVertical: 4, gap: 0 },
  // Mit großer Schrift rutscht die Antwort unter die Uhrzeit
  weekLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
});
