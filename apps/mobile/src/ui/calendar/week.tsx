/** Wochenansicht ab Tablet-Breite (F-EVT-01 AK2, Entwurf 0.8.3). */
import { addDays, dateLocale, dayEntries, fmtDateValue, fmtTime, isoWeek, localDate, placeLabel, weekBlocks, weekRange } from '@clubforge/core';
import { router } from 'expo-router';
import { type Dispatch, type ReactNode, type SetStateAction, useCallback, useMemo, useRef } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';

import { useCalendarRange } from '../../archive';
import { eventGroups, occurrenceColors, type UpcomingRow, useCanCreateEvent, useNowIso } from '../../data';
import { useCalm } from '../../display';
import { useGroupTone } from '../../group-tones';
import { useI18n } from '../../i18n';
import { CalmTile } from '../calm';
import { dayParts, daysBetween } from '../dates';
import { type PreviewRow, usePreviews } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { Plus } from '../icons';
import { IconButton, Text } from '../kit';
import { useWeekSide } from '../layout';
import { CARD_RADIUS, RADIUS, useTheme } from '../theme';
import { dayStartIso, Legend, MiniMonth, StepNav, useSlide, useWeekKeys, type WeekBounds, weekMonday, WeekPanel } from '../week-nav';
import { CalmWeekItem } from './calm-list';
import { ArchiveNote, MyStatus, type OccurrenceFilter, pressed } from './parts';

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
 * Spalten gleiten in die Richtung. Karten tragen die Farbe der Gruppe und die eigene Antwort in Worten.
 * „Minimalistisch“ behält eine Woche mit dem Monatsblatt links und eigener Titelzeile.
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
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const now = useNowIso(60_000);
  const monday = weekMonday(todayKey, offset);
  const blocks = useMemo(() => weekBlocks(monday, calm ? 1 : 2), [monday, calm]);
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
  const side = useWeekSide() && calm;
  const sub = useWeekSub(monday, offset);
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
      {side ? <View style={styles.weekSide}>{month}</View> : null}
      {panel && !calm ? (
        <WeekPanel onClose={() => onPanel(false)}>
          <View style={styles.weekSide}>{month}</View>
          <View style={{ width: 200, flexShrink: 1, gap: 14 }}>
            <Legend rows={groups} />
            <Text style={{ fontSize: FS.xs, lineHeight: 17, color: t.muted }}>{tr('calendar.weekNav.keys')}</Text>
          </View>
        </WeekPanel>
      ) : null}
      <View ref={area} style={{ flex: 1, minWidth: 0, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: calm ? 'flex-end' : 'center', flexWrap: 'wrap', gap: 12 }}>
          {calm ? (
            <View style={{ flex: 1, minWidth: 220 }}>
              <Text testID="week-title" accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 36, color: t.text }}>
                {weekRange(monday, fmtLocale)}
              </Text>
              <Text testID="week-sub" style={{ fontSize: FS.sm, color: t.muted }}>
                {sub}
              </Text>
            </View>
          ) : (
            <>
              {steps}
              <View style={{ flex: 1 }} />
            </>
          )}
          {filter}
          {calm ? steps : null}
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
              <View style={[styles.week, calm && { gap: 14 }]}>
                {days.map((key) => (
                  <DayColumn
                    key={key}
                    day={key}
                    todayKey={todayKey}
                    now={now}
                    items={data.filter((o) => localDate(o.start_at) === key)}
                    previews={others.filter((o) => localDate(o.start_at) === key)}
                    focused={key === focus}
                  />
                ))}
              </View>
            </View>
          ))}
        </Animated.View>
      </View>
    </View>
  );
}

function DayColumn({ day, todayKey, now, items, previews, focused }: { day: string; todayKey: string; now: string; items: UpcomingRow[]; previews: PreviewRow[]; focused: boolean }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const p = dayParts(`${day}T12:00:00.000Z`, fmtLocale);
  const today = day === todayKey;
  const past = day < todayKey;
  return (
    <View
      testID={`week-col-${day}`}
      style={[
        calm ? [styles.dayCalm, { borderTopColor: today ? t.text : t.divider }] : [styles.day, { backgroundColor: t.surface, borderColor: t.divider }],
        // Heute mit kräftigem Rahmen; der Tag, über den man aus dem Monat kam, in Textfarbe
        today && !calm && styles.dayMarked,
        today && !calm && { borderColor: t.primary },
        focused && (calm ? { backgroundColor: t.surface2 } : [styles.dayMarked, { borderColor: t.text }]),
        past && { opacity: 0.62 },
      ]}
    >
      {/* Sehr schmale Spalten (große Schrift): „+“ rutscht unter den Tag statt über den Rand */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', minHeight: 44, marginRight: calm ? 0 : -8 }}>
        {calm ? (
          // Heute ohne Fläche: Ziffer und Wochentag in der Vereinsfarbe wie im Kopf der Liste
          <View style={styles.weekHeadCalm}>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 34, color: today ? t.primary : t.text }}>{p.day}</Text>
            <Text style={{ fontSize: FS.sm, fontWeight: today ? '700' : '500', color: today ? t.primary : t.muted }}>{p.weekdayShort}</Text>
          </View>
        ) : (
          <View style={styles.weekHead}>
            <Text style={{ fontSize: FS.sm, fontWeight: today ? '700' : '400', color: today ? t.text : t.muted }}>{p.weekdayShort}</Text>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 26, color: t.text }}>{p.day}</Text>
          </View>
        )}
        <View style={{ flexGrow: 1 }} />
        {/* „Minimalistisch“: angelegt wird über „Termin anlegen“, nicht an jedem Tag */}
        {canCreate && !past && !calm ? (
          <IconButton testID={`week-new-${day}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(day, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${day}` as never)} />
        ) : null}
      </View>
      {calm ? items.map((o) => <CalmWeekItem key={o.id} o={o} />) : null}
      {calm
        ? previews.map((o) => (
            <CalmTile
              key={o.id}
              testID={`week-preview-${o.id}`}
              kind="preview"
              color={null}
              accessibilityLabel={tr('calendar.previewTitle', { title: o.title })}
              time={fmtTime(o.start_at, fmtLocale)}
              title={o.title}
              struck={!!o.cancelled_at}
              onPress={() => router.push(`/vorschau/${o.id}`)}
            />
          ))
        : dayEntries(items, previews).map((e) => (e.kind === 'occurrence' ? <Tile key={e.row.id} o={e.row} now={now} /> : <PreviewTile key={e.row.id} p={e.row} />))}
    </View>
  );
}

function Tile({ o, now }: { o: UpcomingRow; now: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const tone = useGroupTone();
  const place = placeLabel(o, tr('calendar.video.name'));
  const cancelled = !!o.cancelled_at;
  return (
    <Pressable
      testID={`week-item-${o.id}`}
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.weekItem, { backgroundColor: t.surface2, borderLeftColor: occurrenceColors(o, tone)[0] ?? t.muted }, ...pressed(t)(s as never)]}
    >
      <Text style={{ fontFamily: FAMILY.display, fontSize: FS.md, lineHeight: 20, color: cancelled ? t.muted : t.text }}>{fmtTime(o.start_at, dateLocale(locale))}</Text>
      <Text numberOfLines={4} style={{ color: cancelled ? t.muted : t.text, fontSize: FS.sm, lineHeight: 18, fontWeight: '700', textDecorationLine: cancelled ? 'line-through' : 'none' }}>
        {o.title}
      </Text>
      {place ? (
        <Text numberOfLines={2} style={{ color: t.muted, fontSize: FS.xs + 1, lineHeight: 17 }}>
          {place}
        </Text>
      ) : null}
      <MyStatus o={o} now={now} size={FS.xs + 1} />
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
      onPress={() => router.push(`/vorschau/${p.id}`)}
      style={(s) => [styles.weekItem, styles.weekPreview, { borderColor: t.border }, ...pressed(t)(s as never)]}
    >
      <Text numberOfLines={4} style={{ color: t.muted, fontSize: FS.xs + 1, lineHeight: 17, fontWeight: '700' }}>
        {tr('calendar.previewLine', { time: fmtTime(p.start_at, dateLocale(locale)), title: p.title })}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: 'row', gap: 10 },
  // Über dem, was auf der Seite folgt: das Monatsblatt liegt darüber
  weekWrap: { flexDirection: 'row', gap: 16, alignItems: 'flex-start', zIndex: 1 },
  weekSide: { width: 212, gap: 18, paddingTop: 4 },
  day: { flex: 1, minWidth: 0, minHeight: 240, borderWidth: 1, borderRadius: CARD_RADIUS, padding: 8, gap: 8 },
  // Der dickere Rahmen nimmt sich den Platz vom Abstand, sonst wären die Kacheln des Tages schmaler
  dayMarked: { borderWidth: 2, padding: 7 },
  weekHead: { flexDirection: 'row', alignItems: 'baseline', gap: 5, paddingLeft: 2 },
  dayCalm: { flex: 1, minHeight: 320, borderTopWidth: 2, paddingTop: 8, gap: 6 },
  weekHeadCalm: { flexDirection: 'row', alignItems: 'baseline', gap: 6, minHeight: 36 },
  weekItem: { minHeight: 44, borderRadius: RADIUS, borderLeftWidth: 5, padding: 8, gap: 3 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
});
