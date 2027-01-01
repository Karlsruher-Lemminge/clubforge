/** Monatsansicht (SPEC-darstellung § 1.2 und § 9). */
import { addDays, addMonths, dateLocale, dayActions, dayEntries, fmtDayLong, fmtTime, isoWeek, isWeekend, localDate, LONG_PRESS_MS, monthGrid, monthsBetween } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useCalendarRange, useEarliestDay } from '../../archive';
import { useAllTerms } from '../../club-config';
import { occurrenceColors, type UpcomingRow, useCanCreateEvent, useNowIso } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useHoliday } from '../../holidays';
import { useI18n } from '../../i18n';
import { leaveFromSheet } from '../back';
import { dayParts } from '../dates';
import { type PreviewRow, usePreviews } from '../event-preview';
import { FS } from '../fonts';
import { CalendarDays, Plus } from '../icons';
import { CHROME_TEXT_MAX, Group, ListRow, ScreenScroll, Text } from '../kit';
import { useRemembered } from '../remember';
import { Sheet } from '../sheet';
import { RADIUS, useTheme } from '../theme';
import { calendarStart, StepNav, weekMonday } from '../week-nav';
import { DayMarks } from './day-marks';
import { DaySection } from './list';
import { MonthSwipe } from './month-swipe';
import { ArchiveNote, DAY, type OccurrenceFilter, pressed } from './parts';

/**
 * Monatsraster (Mo–So). Nach vorn bis +12 Monate (Sync-Fenster, SPEC-v2 § 2.3), zurück online bis zum frühesten Termin
 * (archive.ts). „Meine Termine“ und die Vorschau anderer Gruppen gelten wie in der Woche.
 * Am Handy („Kalender“, SPEC-darstellung § 1.2): kompakte Tage mit Punkten, darunter die Woche des gewählten Tages wie in
 * der Liste. Ein Tipp auf einen Tag klappt den Monat auf dessen Woche zu, die Pfeile blättern dann Wochen; der Griff klappt
 * wieder auf. Ab Tablet: links die Kalenderwochen, im Tag die ersten Titel; Tag und KW öffnen die Woche mit diesem Tag.
 */
/** Stand der Monatsansicht. Der Kalender hält ihn, weil der Monat im Seitentitel steht. */
export function useMonthState(todayKey: string) {
  const [ym, setYm] = useRemembered('calendar.month.ym', todayKey.slice(0, 7));
  const [selected, setSelected] = useRemembered<string | null>('calendar.month.day', todayKey);
  const [folded, setFolded] = useRemembered('calendar.month.folded', false);
  return { ym, setYm, selected, setSelected, folded, setFolded };
}

export function MonthView({
  state,
  previews,
  match,
  wide,
  onWeek,
  filter,
}: {
  state: ReturnType<typeof useMonthState>;
  previews: boolean;
  match: OccurrenceFilter;
  wide: boolean;
  onWeek: (key: string) => void;
  /** ab Tablet „Alle | Meine“ in der Zeile der Pfeile */
  filter: ReactNode;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const terms = useAllTerms();
  const E = terms.event;
  const scrollTo = useContext(ScreenScroll);
  const todayKey = localDate(new Date().toISOString());
  const thisMonth = todayKey.slice(0, 7);
  const first = calendarStart(todayKey, useEarliestDay()).slice(0, 7);
  const last = localDate(new Date(Date.now() + 365 * DAY).toISOString()).slice(0, 7);
  const { ym, setYm, selected, setSelected, folded, setFolded } = state;
  const now = useNowIso(60_000);
  const tone = useGroupTone();
  const holidayOn = useHoliday();
  const fold = !wide && folded;
  const days = useMemo(() => monthGrid(ym), [ym]);
  // Grenzen in Gerätezeit wie die Wochenansicht; ein Tag Rand, damit nichts an der Zeitzone hängen bleibt
  const from = useMemo(() => new Date(new Date(`${days[0]}T00:00:00`).getTime() - DAY).toISOString(), [days]);
  const to = useMemo(() => new Date(new Date(`${days[days.length - 1]}T00:00:00`).getTime() + 2 * DAY).toISOString(), [days]);
  const range = useCalendarRange(from, to);
  const data = useMemo(() => (match ? range.data.filter(match) : range.data), [match, range.data]);
  const preview = usePreviews(from, to);
  const others = previews ? preview.data : [];
  const byDay = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const at = (iso: string) => {
      const k = localDate(iso);
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) at(o.start_at).items.push(o);
    for (const p of others) at(p.start_at).previews.push(p);
    return map;
  }, [data, others]);
  // Ohne Wahl (anderer Monat als der laufende) der erste Tag mit Terminen, sonst der Erste: unter dem Raster steht immer eine Woche
  const sel = selected ?? days.find((k) => k.startsWith(ym) && byDay.get(k)?.items.length) ?? `${ym}-01`;
  const monday = weekMonday(sel, 0);
  const go = (n: number) => {
    const next = addMonths(ym, n);
    setYm(next);
    setSelected(next === thisMonth ? todayKey : null);
  };
  const inRange = (key: string) => monthsBetween(first, key.slice(0, 7)) >= 0 && monthsBetween(key.slice(0, 7), last) >= 0;
  const stepWeek = (dir: -1 | 0 | 1) => {
    const k = dir === 0 ? todayKey : addDays(sel, dir * 7);
    setSelected(k);
    setYm(k.slice(0, 7));
  };
  // Nach dem Zuklappen: Stehen volle Tage davor, rollt die Liste zum angetippten Tag. Sonst bleibt die Wochenzeile stehen, und
  // der Kopf des Monats kommt nach oben, wenn er schon aus dem Bild gescrollt war
  const top = useRef<View>(null);
  const picked = useRef<View>(null);
  const { height } = useWindowDimensions();
  const low = useRef(0);
  low.current = height * 0.6;
  const [jumped, setJumped] = useState(0);
  useEffect(() => {
    if (!jumped || !top.current) return;
    const head = () => {
      const el = top.current as unknown as { getBoundingClientRect?: () => { top: number } } | null;
      if (el?.getBoundingClientRect && el.getBoundingClientRect().top >= 0) return;
      scrollTo(top.current);
    };
    const day = picked.current;
    if (!day) return head();
    day.measureInWindow((_x, y) => (y > low.current ? scrollTo(day) : head()));
  }, [jumped, scrollTo]);
  const pick = (key: string) => {
    setSelected(key);
    setYm(key.slice(0, 7));
    setFolded(true);
    setJumped((n) => n + 1);
  };
  const weekdays = days.slice(0, 7).map((k) => dayParts(`${k}T12:00:00.000Z`, fmtLocale).weekdayShort);
  const rows = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7)).filter((r) => !fold || r[0] === monday);
  const week = isoWeek(monday).week;
  const steps = fold
    ? { page: monday, prev: inRange(addDays(sel, -7)), next: inRange(addDays(sel, 7)), onStep: stepWeek }
    : { page: ym, prev: monthsBetween(first, ym) > 0, next: monthsBetween(ym, last) > 0, onStep: go };
  // Langes Drücken auf einen Tag (App): Blatt mit „Neuer Termin“ und „Diese Woche zeigen“
  const canCreate = useCanCreateEvent();
  const [held, setHeld] = useState<string | null>(null);
  const actionsOf = (key: string) => dayActions({ day: key, today: todayKey, canCreate, weekShown: fold && weekMonday(key, 0) === monday });
  const hold = (key: string) =>
    Platform.OS === 'web' || !actionsOf(key).length
      ? null
      : {
          onLongPress: () => setHeld(key),
          delayLongPress: LONG_PRESS_MS,
          accessibilityActions: [{ name: 'longpress', label: tr('calendar.gesture.more') }],
          onAccessibilityAction: () => setHeld(key),
        };

  const cell = (key: string) => {
    const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
    const inMonth = fold || key.slice(0, 7) === ym;
    const today = key === todayKey;
    const active = !wide && sel === key;
    const day = byDay.get(key);
    const items = (day?.items ?? []).filter((o) => !o.cancelled_at);
    const others = (day?.previews ?? []).filter((p) => !p.cancelled_at);
    const count = items.length + others.length;
    // „+1 weitere“ nähme denselben Platz wie der Termin
    const lines = count === 4 ? 4 : 3;
    const holiday = holidayOn(key);
    let label = tr('calendar.home.dayA11y', { weekday: p.weekday, day: p.day, month: p.month });
    if (today) label = tr('calendar.home.dayA11yToday', { label });
    if (holiday) label = `${label}, ${holiday}`;
    if (items.length) label = `${label}, ${tr('calendar.home.dayCount', { count: items.length, one: E.one, other: E.other })}`;
    // Am Handy steht der Name erst unter dem Raster, dort trägt die Zahl den Ton
    const fg = today ? t.bg : !inMonth ? t.faint : holiday && !wide ? t.onHoliday : t.text;
    return (
      <Pressable
        key={key}
        testID={`month-day-${key}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={wide ? tr('calendar.opensWeek') : undefined}
        accessibilityState={{ selected: active }}
        // react-native-web gibt accessibilityState nicht aus, und an einem Knopf ist aria-selected nicht erlaubt. Breit
        // öffnet der Tag die Woche und ist nie gewählt
        aria-pressed={wide ? undefined : active}
        {...hold(key)}
        onPress={() => (wide ? onWeek(key) : pick(key))}
        style={(s) => [
          styles.monthDay,
          wide ? { minHeight: 96 } : styles.monthDayPhone,
          { borderColor: active ? t.text : holiday && inMonth ? t.holidayLine : t.divider, backgroundColor: !inMonth ? 'transparent' : holiday ? t.holiday : active ? t.surface2 : isWeekend(key) ? t.weekend : t.surface },
          ...pressed(t)(s as never),
        ]}
      >
        <View style={[styles.monthNum, !wide && styles.monthNumPhone, today && { backgroundColor: t.text }]}>
          <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm, fontWeight: '700', color: fg, fontVariant: ['tabular-nums'] }}>{p.day}</Text>
        </View>
        {wide ? (
          <View style={{ alignSelf: 'stretch' }}>
            {holiday ? (
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} testID={`holiday-${key}`} numberOfLines={1} style={{ fontSize: FS.xs, lineHeight: 19, paddingHorizontal: 3, color: inMonth ? t.onHoliday : t.faint }}>
                {holiday}
              </Text>
            ) : null}
            {/* Die Titel sind kein eigenes Ziel (als 44 px hohe Knöpfe wäre der Monat höher als das Fenster): ein Klick in den
                Tag öffnet die Woche, dort steht jeder Termin als Knopf */}
            {[...items, ...others].slice(0, lines).map((o) => {
              const own = 'my_status' in o;
              const mark = own ? (occurrenceColors(o, tone)[0] ?? t.muted) : t.muted;
              return (
                <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} key={o.id} numberOfLines={1} style={{ fontSize: FS.xs, lineHeight: 19, paddingHorizontal: 3, color: own && inMonth ? t.text : t.muted }}>
                  <Text style={{ fontWeight: '700', color: mark }}>{own ? '■ ' : '□ '}</Text>
                  {`${fmtTime(o.start_at, fmtLocale)} ${o.title}`}
                </Text>
              );
            })}
            {count > lines ? <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.xs, color: t.muted, paddingHorizontal: 3 }}>{tr('calendar.moreCount', { count: count - lines })}</Text> : null}
          </View>
        ) : (
          <DayMarks items={items} previews={others.length} />
        )}
      </Pressable>
    );
  };

  return (
    <View testID="month-view" style={{ gap: wide ? 10 : 6 }}>
      <View ref={top} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6 }}>
        {/* Der Monat steht im Seitentitel */}
        {wide ? null : (
          <View style={{ flex: 1, minWidth: 80 }}>
            {fold ? (
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} testID="month-kw" style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
                {tr('calendar.weekNav.weekLong', { week })}
              </Text>
            ) : null}
          </View>
        )}
        {fold ? (
          <StepNav
            id="month-week"
            atToday={monday === weekMonday(todayKey, 0)}
            onToday={() => stepWeek(0)}
            prev={{ label: tr('calendar.previousWeek'), disabled: !steps.prev, onPress: () => stepWeek(-1) }}
            next={{ label: tr('calendar.nextWeek'), disabled: !steps.next, onPress: () => stepWeek(1) }}
          />
        ) : (
          <StepNav
            id="month"
            atToday={ym === thisMonth}
            onToday={() => go(monthsBetween(ym, thisMonth))}
            prev={{ label: tr('calendar.previousMonth'), disabled: !steps.prev, onPress: () => go(-1) }}
            next={{ label: tr('calendar.nextMonth'), disabled: !steps.next, onPress: () => go(1) }}
          />
        )}
        {wide ? <View style={{ flex: 1 }} /> : null}
        {filter}
      </View>
      <ArchiveNote state={range.archive} />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.monthRow}>
        {wide ? (
          <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[styles.kw, { fontSize: FS.xs, fontWeight: '700', color: t.muted, textAlign: 'center' }]}>{tr('calendar.kwShort')}</Text>
        ) : null}
        {weekdays.map((w) => (
          <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} key={w} style={{ flex: 1, textAlign: 'center', fontSize: FS.xs, fontWeight: '700', color: t.muted }}>
            {w}
          </Text>
        ))}
      </View>
      <MonthSwipe {...steps} style={{ gap: wide ? 10 : 6 }}>
      {rows.map((r) => (
        <View key={r[0]} style={styles.monthRow}>
          {wide ? (
            <Pressable
              testID={`month-kw-${r[0]}`}
              accessibilityRole="button"
              accessibilityLabel={tr('calendar.openWeek', { week: isoWeek(r[0]).week })}
              onPress={() => onWeek(r[0])}
              style={(s) => [styles.kw, styles.kwCell, (s as { hovered?: boolean }).hovered && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
            >
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.xs, color: t.muted, fontVariant: ['tabular-nums'] }}>{isoWeek(r[0]).week}</Text>
            </Pressable>
          ) : null}
          {r.map(cell)}
        </View>
      ))}
      </MonthSwipe>
      {wide ? null : (
        <>
          <Pressable
            testID="month-fold"
            accessibilityRole="button"
            accessibilityState={{ expanded: !fold }}
            aria-expanded={!fold}
            accessibilityLabel={fold ? tr('calendar.showMonth') : tr('calendar.showWeek')}
            onPress={() => setFolded(!fold)}
            style={(s) => [styles.grab, ...pressed(t)(s as never)]}
          >
            <View style={[styles.grabBar, { backgroundColor: t.border }]} />
            <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.xs, fontWeight: '700', color: t.muted }}>{fold ? tr('calendar.month') : tr('calendar.week')}</Text>
          </Pressable>
          <View testID="month-day-list" style={{ width: '100%' }}>
            {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((k) => (
              <DaySection key={k} dayKey={k} entries={dayEntries(byDay.get(k)?.items ?? [], byDay.get(k)?.previews ?? [])} now={now} selected={k === sel} onRef={k === sel ? (v) => void (picked.current = v) : undefined} />
            ))}
          </View>
        </>
      )}
      {held ? (
        <DaySheet
          day={held}
          actions={actionsOf(held)}
          onClose={() => setHeld(null)}
          onWeek={() => (wide ? onWeek(held) : pick(held))}
        />
      ) : null}
    </View>
  );
}

function DaySheet({ day, actions, onClose, onWeek }: { day: string; actions: ('create' | 'week')[]; onClose: () => void; onWeek: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const E = useAllTerms().event;
  const then = (go: () => void) => () => {
    onClose();
    go();
  };
  return (
    <Sheet testID="day-sheet" title={fmtDayLong(`${day}T12:00:00.000Z`, dateLocale(locale), 'other')} onClose={onClose} background={t.bg}>
      <Group>
        {actions.includes('create') ? (
          <ListRow testID="day-create" icon={Plus} title={tr('calendar.gesture.newOnDay', { new: E.new })} onPress={then(() => leaveFromSheet(() => router.push(`/events/new?date=${day}` as never)))} />
        ) : null}
        {actions.includes('week') ? <ListRow testID="day-week" icon={CalendarDays} title={tr('calendar.gesture.week')} onPress={then(onWeek)} /> : null}
      </Group>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // Abstand 3: bei 360 px Breite bleibt jeder Tag mindestens 44 px breit
  monthRow: { flexDirection: 'row', gap: 3 },
  monthDay: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: RADIUS, padding: 4, gap: 4, alignItems: 'center' },
  monthNum: { minWidth: 26, height: 26, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  // Handy: 44 hoch statt fast quadratisch, damit unter fünf Wochen noch Termine stehen
  monthDayPhone: { minHeight: 44, paddingVertical: 3, gap: 3, justifyContent: 'center' },
  monthNumPhone: { height: 24 },
  kw: { width: 44, flexShrink: 0 },
  kwCell: { alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS },
  grab: { minHeight: 44, alignItems: 'center', justifyContent: 'center', gap: 4 },
  grabBar: { width: 36, height: 4, borderRadius: 2 },
});
