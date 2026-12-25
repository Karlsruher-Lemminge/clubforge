/**
 * Wochenwechsel im Kalender (Entwurf „Wochenwechsel“, 0.8.3). Am Handy: Wochenleiste zum Wischen, darunter in einer Reihe
 * Filter und Pfeile, „Heute“ nur abseits der laufenden Woche; den Monat öffnet der Seitentitel. In der Liste ab Tablet
 * öffnet „Oktober KW 43“ ein Monatsblatt zum Springen. Woche am Desktop: Monatsblatt aus dem Titel, in dem eine ganze
 * Woche wählbar ist, ← → und T, Wischen mit zwei Fingern. Nach vorn bis +12 Monate (Sync-Fenster,
 * SPEC-v2 § 2.3), zurück bis −30 Tage und online bis zum frühesten Termin (archive.ts).
 */
import { addDays, addMonths, dateLocale, fmtMonth, isoWeek, localDate, mondayOf, monthGrid, monthsBetween, weekRange, weeksBetween } from '@clubforge/core';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllTerms } from '../club-config';
import { useCalm } from '../display';
import { useCalendarRange, useEarliestDay } from '../archive';
import { dayColors, type UpcomingRow } from '../data';
import { useGroupTone } from '../group-tones';
import { useI18n } from '../i18n';
import type { OccurrenceFilter } from './calendar/parts';
import { dayParts } from './dates';
import { FAMILY, FS } from './fonts';
import { ChevronDown, ChevronLeft, ChevronRight, X } from './icons';
import { Button, CHROME_TEXT_MAX, Chip, IconButton, Text, useReduceMotion } from './kit';
import { accentText, ACTION_RADIUS, CARD_RADIUS, focusRing, FONT, RADIUS, type Theme, useTheme } from './theme';

const HEX = /^#[0-9a-f]{6}$/i;
const NATIVE = Platform.OS !== 'web';

export interface WeekBounds {
  min: number;
  max: number;
}

/** Erster Tag zum Zurückblättern: das Sync-Fenster (−30 Tage), online der früheste Termin (`useEarliestDay`). */
export function calendarStart(todayKey: string, earliest?: string | null): string {
  const window = addDays(todayKey, -30);
  return earliest && earliest < window ? earliest : window;
}

/** Wie weit man blättern kann, in Wochen ab der laufenden. */
export function weekBounds(todayKey: string, earliest?: string | null): WeekBounds {
  const here = mondayOf(todayKey);
  return { min: weeksBetween(here, mondayOf(calendarStart(todayKey, earliest))), max: weeksBetween(here, mondayOf(addDays(todayKey, 365))) };
}

export const weekMonday = (todayKey: string, offset: number) => addDays(mondayOf(todayKey), offset * 7);

/** Mitternacht eines Kalendertags in Gerätezeit als ISO: Grenzen der Abfragen wie in Woche und Monat. */
export const dayStartIso = (key: string) => new Date(`${key}T00:00:00`).toISOString();

/** Monat einer Woche nach ISO: der des Donnerstags („Oktober KW 44“ auch für 26. Oktober – 1. November). */
export const weekMonth = (monday: string) => addDays(monday, 3).slice(0, 7);

function byDay(rows: UpcomingRow[]): Map<string, UpcomingRow[]> {
  const map = new Map<string, UpcomingRow[]>();
  for (const o of rows) {
    if (o.cancelled_at) continue;
    const k = localDate(o.start_at);
    map.set(k, [...(map.get(k) ?? []), o]);
  }
  return map;
}

const pressed = (t: Theme) => (s: { pressed: boolean; focused?: boolean }) => [s.focused ? focusRing(t) : null, s.pressed ? { opacity: 0.8 } : null];

// ------------------------------------------------------------------------------------------------- Handy: Leiste

/**
 * Wochenleiste: Die Woche folgt dem Finger und rastet auf der nächsten oder vorigen ein (ab gut einem Fünftel der Breite
 * oder mit Schwung), am Rand federt sie zurück. Pfeile und die Aktionen für Screenreader tun dasselbe ohne Geste. Ein Tipp
 * auf einen Tag springt in der Liste dorthin; in der laufenden Woche sind vergangene Tage leise, die Liste beginnt heute.
 */
export function WeekStrip({
  offset,
  bounds,
  todayKey,
  rows,
  selected,
  onOffset,
  onDay,
  onJump,
  filter,
}: {
  offset: number;
  bounds: WeekBounds;
  todayKey: string;
  rows: UpcomingRow[];
  selected: string | null;
  onOffset: (offset: number) => void;
  onDay: (key: string) => void;
  /** Monatsblatt zum Springen; am Handy übernimmt das der Seitentitel */
  onJump?: () => void;
  /** Handy: steht unter der Leiste in einer Reihe mit den Pfeilen */
  filter?: ReactNode;
}) {
  const t = useTheme();
  const tone = useGroupTone();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const E = useAllTerms().event;
  const reduce = useReduceMotion();
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  const monday = weekMonday(todayKey, offset);
  const days = useMemo(() => byDay(rows), [rows]);
  const atMin = offset <= bounds.min;
  const atMax = offset >= bounds.max;
  // Erst nach dem Wechsel zurück auf die Mitte, sonst blitzt für ein Bild die alte Woche auf
  useLayoutEffect(() => x.setValue(0), [offset, x]);

  const latest = useRef({ offset, atMin, atMax, width, reduce, onOffset });
  latest.current = { offset, atMin, atMax, width, reduce, onOffset };
  const slide = (dir: -1 | 1) => {
    const l = latest.current;
    if ((dir < 0 && l.atMin) || (dir > 0 && l.atMax)) return;
    if (!l.width || l.reduce) return l.onOffset(l.offset + dir);
    Animated.timing(x, { toValue: -dir * l.width, duration: 180, useNativeDriver: NATIVE }).start(({ finished }) => finished && l.onOffset(l.offset + dir));
  };
  const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: NATIVE, bounciness: 6 }).start();
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 10 && Math.abs(g.dx) > 1.5 * Math.abs(g.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          const l = latest.current;
          const blocked = (g.dx > 0 && l.atMin) || (g.dx < 0 && l.atMax);
          x.setValue(blocked ? g.dx * 0.25 : g.dx);
        },
        onPanResponderRelease: (_e, g) => {
          const w = latest.current.width;
          const dir = g.dx < -w * 0.22 || g.vx < -0.4 ? 1 : g.dx > w * 0.22 || g.vx > 0.4 ? -1 : 0;
          const l = latest.current;
          if (!dir || (dir < 0 && l.atMin) || (dir > 0 && l.atMax)) return back();
          slide(dir);
        },
        onPanResponderTerminate: back,
      }),
    [x],
  );

  const kw = isoWeek(monday).week;
  const title = dayParts(`${weekMonth(monday)}-15T12:00:00.000Z`, fmtLocale).month;
  const week = (o: number) => {
    const m = weekMonday(todayKey, o);
    return (
      <View key={m} style={[styles.stripWeek, width ? { width } : { flex: 1 }]}>
        {Array.from({ length: 7 }, (_, i) => {
          const key = addDays(m, i);
          const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
          const today = key === todayKey;
          const past = o === 0 && key < todayKey;
          const active = selected === key;
          const items = days.get(key) ?? [];
          const colors = dayColors(items, tone, t.muted, 4);
          // Heute dunkel statt in der Vereinsfarbe: die gehört den Aktionen
          const fg = today ? t.bg : past ? t.faint : t.text;
          let label = tr('calendar.home.dayA11y', { weekday: p.weekdayShort, day: p.day, month: p.month });
          if (today) label = tr('calendar.home.dayA11yToday', { label });
          if (items.length) label = `${label}, ${tr('calendar.home.dayCount', { count: items.length, one: E.one, other: E.other })}`;
          return (
            <Pressable
              key={key}
              testID={o === offset ? `week-day-${key}` : undefined}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: active, disabled: past }}
              aria-pressed={active} // wie die Tageszellen im Monat (calendar/month.tsx)
              disabled={past || o !== offset}
              onPress={() => onDay(key)}
              style={(s) => [
                styles.stripDay,
                { backgroundColor: today ? t.text : active ? t.surface2 : 'transparent', borderColor: active ? t.text : 'transparent' },
                ...pressed(t)(s as never),
              ]}
            >
              {/* Feste Höhe und ein Siebtel der Breite: große Schrift nur begrenzt (der Tag steht ganz im Screenreader-Text) */}
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm - 1, fontWeight: '500', color: fg }}>{p.weekdayShort}</Text>
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 26, color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
              <View style={styles.dots}>
                {colors.map((c) => (
                  <View key={c} style={[styles.dot, { backgroundColor: today ? t.bg : c }]} />
                ))}
              </View>
            </Pressable>
          );
        })}
      </View>
    );
  };

  const arrows = (
    <>
      <IconButton testID="week-prev" icon={ChevronLeft} size={20} label={tr('calendar.previousWeek')} disabled={atMin} onPress={() => slide(-1)} />
      <IconButton testID="week-next" icon={ChevronRight} size={20} label={tr('calendar.nextWeek')} disabled={atMax} onPress={() => slide(1)} />
    </>
  );

  return (
    <View testID="week-strip" style={{ maxWidth: 720, gap: 6 }}>
      {onJump ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Pressable
            testID="week-jump"
            accessibilityRole="button"
            accessibilityLabel={tr('calendar.weekNav.jump')}
            onPress={onJump}
            hitSlop={6}
            style={(s) => [styles.jump, ...pressed(t)(s as never)]}
          >
            <Text testID="week-title" style={{ fontFamily: FAMILY.display, fontSize: FS.xl - 2, lineHeight: 24, color: t.text }}>
              {title}
            </Text>
            <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>{tr('calendar.weekNav.kw', { week: kw })}</Text>
            <ChevronDown size={16} color={t.muted} strokeWidth={2.4} />
          </Pressable>
          <View style={{ flex: 1 }} />
          {offset !== 0 ? <Chip testID="week-today" label={tr('calendar.today')} onPress={() => onOffset(0)} /> : null}
          {arrows}
        </View>
      ) : null}
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{ overflow: 'hidden' }}
        accessible={false}
        accessibilityActions={[
          { name: 'increment', label: tr('calendar.nextWeek') },
          { name: 'decrement', label: tr('calendar.previousWeek') },
        ]}
        onAccessibilityAction={(e) => slide(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        {...pan.panHandlers}
      >
        {width ? (
          <Animated.View style={{ flexDirection: 'row', width: width * 3, marginLeft: -width, transform: [{ translateX: x }] }}>
            {[offset - 1, offset, offset + 1].map(week)}
          </Animated.View>
        ) : (
          week(offset)
        )}
      </View>
      {onJump ? null : (
        <>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: 'row' }}>{filter}</View>
            {arrows}
          </View>
          {offset !== 0 ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text testID="week-range" style={{ flex: 1, fontSize: FS.sm, fontWeight: '700', color: t.text }}>
                {weekRange(monday, fmtLocale)}
              </Text>
              <Button testID="week-today" kind="secondary" label={tr('calendar.today')} onPress={() => onOffset(0)} />
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Monatsblatt

/**
 * Monatsraster mit Kalenderwochen links; Punkte an Tagen mit Terminen. `pick` wählt einen Tag (Handy) oder `pickWeek`
 * die ganze Woche (Desktop, die Zeile ist ein Knopf). Blättern in denselben Grenzen wie die Woche.
 */
function MonthSheetGrid({
  ym,
  todayKey,
  week,
  match,
  onYm,
  onPickDay,
  onPickWeek,
  compact,
  plain,
}: {
  ym: string;
  todayKey: string;
  /** Montag der gezeigten Woche: ihre Zeile ist markiert */
  week: string;
  match: OccurrenceFilter;
  onYm: (ym: string) => void;
  onPickDay?: (key: string) => void;
  onPickWeek?: (monday: string) => void;
  compact?: boolean;
  /** Ohne Punkte (Seitenleiste in „Minimalistisch“): die Termine stehen gleich daneben in der Woche */
  plain?: boolean;
}) {
  const t = useTheme();
  const tone = useGroupTone();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  // Immer sechs Wochen: sonst ändert sich beim Blättern die Höhe, und im Blatt rutschen die Pfeile weg
  const grid = useMemo(() => {
    const g = monthGrid(ym);
    return [...g, ...Array.from({ length: 42 - g.length }, (_, i) => addDays(g[g.length - 1], i + 1))];
  }, [ym]);
  const first = calendarStart(todayKey, useEarliestDay());
  const last = addDays(todayKey, 365);
  const q = useCalendarRange(dayStartIso(grid[0]), dayStartIso(addDays(grid[grid.length - 1], 1)));
  const days = useMemo(() => byDay(match ? q.data.filter(match) : q.data), [q.data, match]);
  const weekdays = grid.slice(0, 7).map((k) => dayParts(`${k}T12:00:00.000Z`, fmtLocale).weekdayShort);
  // Zeilen bzw. Tage sind Tippflächen: mindestens 44 px hoch (NF-A11Y-01), die Markierung des Tages bleibt klein
  const cell = 44;
  const num = compact ? 24 : 36;
  return (
    <View testID="month-sheet" style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text testID="month-sheet-title" accessibilityRole="header" style={{ flex: 1, fontFamily: FAMILY.display, fontSize: compact ? FS.lg : FS.xl, color: t.text }}>
          {fmtMonth(ym, fmtLocale)}
        </Text>
        <IconButton testID="month-sheet-prev" icon={ChevronLeft} size={18} label={tr('calendar.previousMonth')} disabled={monthsBetween(first.slice(0, 7), ym) <= 0} onPress={() => onYm(addMonths(ym, -1))} />
        <IconButton testID="month-sheet-next" icon={ChevronRight} size={18} label={tr('calendar.nextMonth')} disabled={monthsBetween(ym, last.slice(0, 7)) <= 0} onPress={() => onYm(addMonths(ym, 1))} />
      </View>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.gridRow}>
        <Text style={[styles.kwHead, { color: t.faint }]}>{tr('calendar.weekNav.kwShort')}</Text>
        {weekdays.map((w) => (
          <Text key={w} style={{ flex: 1, textAlign: 'center', fontSize: FS.xs, fontWeight: '700', color: t.muted }}>
            {w}
          </Text>
        ))}
      </View>
      {Array.from({ length: grid.length / 7 }, (_, w) => {
        const row = grid.slice(w * 7, w * 7 + 7);
        const monday = row[0];
        const shown = monday === week;
        const outside = row[6] < first || monday > last;
        const cells = row.map((key) => {
          const inMonth = key.slice(0, 7) === ym;
          const today = key === todayKey;
          const off = key < first || key > last;
          const items = days.get(key) ?? [];
          const colors = plain ? [] : dayColors(items, tone, t.muted, 3);
          // „Minimalistisch“: heute ohne Fläche, nur in der Farbe für Text auf Grund
          const fg = today ? (calm ? accentText(t) : t.bg) : off ? t.faint : inMonth ? t.text : t.muted;
          const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
          const body = (
            <>
              <View style={[styles.num, { width: num, height: compact ? 22 : 28 }, today && !calm && { backgroundColor: t.text }]}>
                <Text style={{ fontSize: compact ? FS.sm - 1 : FS.md - 1, fontWeight: today ? (calm ? '900' : '700') : '500', color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
              </View>
              <View style={styles.dots}>
                {colors.map((c) => (
                  <View key={c} style={[styles.dotSmall, { backgroundColor: c }]} />
                ))}
              </View>
            </>
          );
          if (!onPickDay)
            return (
              <View key={key} style={[styles.cell, { minHeight: cell }]}>
                {body}
              </View>
            );
          return (
            <Pressable
              key={key}
              testID={`jump-day-${key}`}
              accessibilityRole="button"
              accessibilityLabel={tr('calendar.home.dayA11y', { weekday: p.weekday, day: p.day, month: p.month })}
              disabled={off}
              onPress={() => onPickDay(key)}
              style={(s) => [styles.cell, { minHeight: cell }, ...pressed(t)(s as never)]}
            >
              {body}
            </Pressable>
          );
        });
        const kw = <Text style={[styles.kwHead, { color: shown ? t.text : t.faint, fontWeight: '700' }]}>{isoWeek(monday).week}</Text>;
        const rowStyle = [styles.gridRow, styles.weekRow, shown && { backgroundColor: t.surface2, borderColor: calm ? 'transparent' : t.text }];
        if (onPickWeek)
          return (
            <Pressable
              key={monday}
              testID={`mini-week-${monday}`}
              accessibilityRole="button"
              accessibilityLabel={tr('calendar.weekNav.weekOf', { week: isoWeek(monday).week })}
              accessibilityState={{ selected: shown, disabled: outside }}
              aria-pressed={shown}
              disabled={outside}
              onPress={() => onPickWeek(monday)}
              style={(s) => [...rowStyle, (s as { hovered?: boolean }).hovered && !shown && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
            >
              {kw}
              {cells}
            </Pressable>
          );
        return (
          <View key={monday} style={rowStyle}>
            {kw}
            {cells}
          </View>
        );
      })}
    </View>
  );
}

/** Blatt zum Springen (Liste ab Tablet): Monat mit Kalenderwochen und Abkürzungen. Die Wahl schließt das Blatt. */
export function JumpSheet({ todayKey, monday, match, onPick, onClose }: { todayKey: string; monday: string; match: OccurrenceFilter; onPick: (key: string) => void; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const [ym, setYm] = useState(weekMonth(monday));
  const nextMonday = addDays(mondayOf(todayKey), 7);
  // Nächster Samstag: ab heute, an einem Samstag der in einer Woche
  const sat = addDays(todayKey, ((5 - ((new Date(`${todayKey}T12:00:00Z`).getUTCDay() + 6) % 7) + 7) % 7) || 7);
  const quick: { key: string; label: string; to: string }[] = [
    { key: 'today', label: tr('calendar.today'), to: todayKey },
    { key: 'next-week', label: tr('calendar.nextWeek'), to: nextMonday },
    { key: 'saturday', label: tr('calendar.weekNav.nextSaturday'), to: sat },
    { key: 'four-weeks', label: tr('calendar.weekNav.inFourWeeks'), to: addDays(todayKey, 28) },
  ];
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="jump-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text accessibilityRole="header" style={[FONT.heading, { flex: 1, fontSize: FS.xl, color: t.text }]}>
              {tr('calendar.weekNav.jump')}
            </Text>
            <IconButton testID="jump-sheet-close" icon={X} label={tr('common.close')} onPress={onClose} />
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {quick.map((c) => (
              <Chip key={c.key} testID={`jump-${c.key}`} label={c.label} onPress={() => onPick(c.to)} />
            ))}
          </View>
          <MonthSheetGrid ym={ym} todayKey={todayKey} week={monday} match={match} onYm={setYm} onPickDay={onPick} />
        </ScrollView>
      </View>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------- Desktop

/** Monatsblatt der Woche: folgt der gezeigten Woche, eine Zeile wählt ihre Woche. */
export function MiniMonth({ todayKey, monday, match, onPickWeek }: { todayKey: string; monday: string; match: OccurrenceFilter; onPickWeek: (monday: string) => void }) {
  const [ym, setYm] = useState(weekMonth(monday));
  useEffect(() => setYm(weekMonth(monday)), [monday]);
  const calm = useCalm();
  return <MonthSheetGrid compact plain={calm} ym={ym} todayKey={todayKey} week={monday} match={match} onYm={setYm} onPickWeek={onPickWeek} />;
}

/**
 * Aus dem Titel der Woche aufgeklappt (Entwurf 0.8.3): Monatsblatt und die Farben der Gruppen über den Tagen, statt ihnen
 * dauernd Breite zu nehmen. Schließt mit der Wahl einer Woche, einem Tipp daneben oder Escape; der Fokus geht hinein und
 * danach zurück auf den Titel.
 */
export function WeekPanel({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const box = useRef<View>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const before = document.activeElement as HTMLElement | null;
    (box.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <>
      <Pressable testID="week-panel-close" accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} style={styles.panelBehind} {...({ tabIndex: -1 } as object)} />
      <View
        ref={box}
        testID="week-panel"
        role="dialog"
        aria-label={tr('calendar.weekNav.jump')}
        {...({ tabIndex: -1 } as object)}
        style={[styles.panel, { backgroundColor: t.surface, borderColor: t.border }, { outlineStyle: 'none' as never }]}
      >
        {children}
      </View>
    </>
  );
}

/**
 * Tastatur und Trackpad im Web: ← → wechseln die Woche, T springt auf heute; nicht beim Schreiben und nicht mit
 * Strg/Alt/Cmd. Wischen mit zwei Fingern zur Seite sammelt die Bewegung und wechselt einmal, dann kurz Pause.
 */
export function useWeekKeys(target: { current: unknown }, step: (dir: -1 | 1) => void, today: () => void) {
  const latest = useRef({ step, today });
  latest.current = { step, today };
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? '')) return;
      // Über dem Kalender liegt ein Dialog (Schnellsuche, Sprungblatt): die Woche dahinter bleibt stehen
      if (el?.closest?.('[aria-modal="true"]')) return;
      if (e.key === 'ArrowLeft') latest.current.step(-1);
      else if (e.key === 'ArrowRight') latest.current.step(1);
      else if (e.key === 't' || e.key === 'T') latest.current.today();
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    const node = target.current as HTMLElement | null;
    let sum = 0;
    let locked = 0;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      const now = Date.now();
      if (now < locked) return;
      sum += e.deltaX;
      if (Math.abs(sum) < 80) return;
      latest.current.step(sum > 0 ? 1 : -1);
      sum = 0;
      locked = now + 500;
    };
    node?.addEventListener?.('wheel', onWheel, { passive: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      node?.removeEventListener?.('wheel', onWheel);
    };
  }, [target]);
}

/** Die Spalten gleiten in die Richtung, in die man blättert (ohne bei „Bewegung reduzieren“). */
export function useSlide(offset: number): { style: object } {
  const reduce = useReduceMotion();
  const v = useRef(new Animated.Value(0)).current;
  const prev = useRef(offset);
  useLayoutEffect(() => {
    const dir = Math.sign(offset - prev.current);
    prev.current = offset;
    if (!dir || reduce) return;
    v.setValue(dir);
    Animated.timing(v, { toValue: 0, duration: 200, useNativeDriver: NATIVE }).start();
  }, [offset, reduce, v]);
  return {
    style: {
      opacity: v.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.2, 1, 0.2] }),
      transform: [{ translateX: v.interpolate({ inputRange: [-1, 0, 1], outputRange: [-48, 0, 48] }) }],
    },
  };
}

/**
 * Zurück, „Heute“ und Vor als eine Gruppe (Woche und Monat). „Heute“ steht immer da und ist im laufenden Zeitraum nur
 * gedämpft: Tauchte es erst beim Blättern auf, sprängen die Pfeile unter dem Zeiger weg.
 */
export function StepNav({
  id,
  atToday,
  prev,
  next,
  onToday,
}: {
  /** Präfix der testIDs (`week` → week-prev, week-today, week-next) */
  id: string;
  atToday: boolean;
  prev: { label: string; disabled: boolean; onPress: () => void };
  next: { label: string; disabled: boolean; onPress: () => void };
  onToday: () => void;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={[styles.btnGroup, { borderColor: t.border }]}>
      <IconButton testID={`${id}-prev`} icon={ChevronLeft} size={20} label={prev.label} disabled={prev.disabled} onPress={prev.onPress} />
      <Pressable
        testID={`${id}-today`}
        accessibilityRole="button"
        accessibilityState={{ disabled: atToday }}
        disabled={atToday}
        onPress={onToday}
        style={(s) => [styles.btnToday, { borderColor: t.border }, ...pressed(t)(s as never)]}
      >
        <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: atToday ? t.faint : t.text }}>{tr('calendar.today')}</Text>
      </Pressable>
      <IconButton testID={`${id}-next`} icon={ChevronRight} size={20} label={next.label} disabled={next.disabled} onPress={next.onPress} />
    </View>
  );
}

/** Gruppen der gezeigten Wochen mit ihrer Farbe. */
export function Legend({ rows }: { rows: { id: string; name: string; color: string | null }[] }) {
  const t = useTheme();
  const tone = useGroupTone();
  if (!rows.length) return null;
  return (
    <View testID="week-legend" style={{ gap: 6 }}>
      {rows.map((g) => (
        <View key={g.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '100%' }}>
          <View style={[styles.legendSq, { backgroundColor: HEX.test(tone(g.id, g.color) ?? '') ? (tone(g.id, g.color) as string) : t.muted }]} />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm, color: t.text }}>
            {g.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  jump: { flexDirection: 'row', alignItems: 'baseline', gap: 6, minHeight: 44, paddingVertical: 6, paddingRight: 6, borderRadius: RADIUS },
  // Abstand 3: bei 360 px Breite bleibt jeder Tag mindestens 44 px breit
  stripWeek: { flexDirection: 'row', gap: 3 },
  stripDay: { flex: 1, minWidth: 0, minHeight: 64, borderRadius: ACTION_RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  dots: { flexDirection: 'row', gap: 3, height: 6, justifyContent: 'center' },
  dot: { width: 6, height: 6, borderRadius: 1 },
  dotSmall: { width: 4, height: 4, borderRadius: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS * 2, borderTopRightRadius: RADIUS * 2, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
  gridRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  weekRow: { borderRadius: RADIUS, borderWidth: 1, borderColor: 'transparent' },
  kwHead: { width: 26, textAlign: 'center', fontSize: FS.xs, fontVariant: ['tabular-nums'] },
  cell: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 2, borderRadius: RADIUS, paddingVertical: 2 },
  num: { alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS },
  legendSq: { width: 10, height: 10, borderRadius: 2 },
  // Im Web am Fenster ausgerichtet: ein großes Feld in der Seite verlängerte sie
  panelBehind: Platform.OS === 'web' ? { position: 'fixed' as never, top: 0, left: 0, right: 0, bottom: 0, zIndex: 19 } : { position: 'absolute', top: -2000, left: -2000, right: -2000, bottom: -2000, zIndex: 19 },
  panel: { position: 'absolute', top: 0, left: 0, zIndex: 20, flexDirection: 'row', gap: 24, padding: 16, borderWidth: 1, borderRadius: CARD_RADIUS, maxWidth: '100%', boxShadow: '0 8px 28px rgba(0,0,0,0.22)' },
  btnGroup: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: RADIUS, overflow: 'hidden' },
  btnToday: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderLeftWidth: 1, borderRightWidth: 1 },
});
