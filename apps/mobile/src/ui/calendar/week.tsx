/** Wochenansicht ab Tablet-Breite (F-EVT-01 AK2). */
import { addDays, dateLocale, fmtDateValue, fmtTime, isoWeek, localDate, statusLabel, weekRange } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';

import { useCalendarRange, useEarliestDay } from '../../archive';
import { eventGroups, occurrenceColors, useCanCreateEvent } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { CalmTile } from '../calm';
import { dayParts, daysBetween } from '../dates';
import { usePreviews } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { Plus } from '../icons';
import { IconButton, Text } from '../kit';
import { useWeekSide } from '../layout';
import { useRemembered } from '../remember';
import { accentText, RADIUS, statusDot, useTheme } from '../theme';
import { dayStartIso, Legend, MiniMonth, StepNav, useSlide, useWeekKeys, weekBounds, weekMonday } from '../week-nav';
import { CalmWeekItem } from './calm-list';
import { ArchiveNote, type OccurrenceFilter, pressed } from './parts';

/**
 * Woche ab Tablet-Breite: mit genug Platz links das Monatsblatt (eine Zeile wählt ihre Woche) und die Gruppen der Woche,
 * rechts der Zeitraum als Titel, Pfeile und „Heute“ als eine Gruppe, darunter die sieben Tage; schmaler stehen die Gruppen
 * als Zeile über den Tagen. ← → und T, Wischen mit zwei Fingern; die Spalten gleiten in die Richtung, in die man blättert.
 * Karten tragen die Farbe der Gruppe, die eigene Antwort als Punkt.
 */
export function WeekView({
  previews,
  match,
  focus,
  filter,
}: {
  previews: boolean;
  match: OccurrenceFilter;
  /** Tag, über den man aus dem Monat kam */
  focus: string | null;
  /** „Alle | Meine“ in der Titelzeile */
  filter: ReactNode;
}) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const [todayKey] = useState(() => localDate(new Date().toISOString()));
  const earliest = useEarliestDay();
  const bounds = useMemo(() => weekBounds(todayKey, earliest), [todayKey, earliest]);
  const [offset, setOffset] = useRemembered('calendar.week.offset', 0);
  const monday = weekMonday(todayKey, offset);
  const from = useMemo(() => dayStartIso(monday), [monday]);
  const to = useMemo(() => dayStartIso(addDays(monday, 7)), [monday]);
  const week = useCalendarRange(from, to);
  const data = useMemo(() => (match ? week.data.filter(match) : week.data), [match, week.data]);
  const preview = usePreviews(from, to);
  const others = previews ? preview.data : [];
  const go = useCallback((n: number) => setOffset(Math.min(bounds.max, Math.max(bounds.min, n))), [bounds]);
  const step = useCallback((dir: -1 | 1) => setOffset((o) => Math.min(bounds.max, Math.max(bounds.min, o + dir))), [bounds]);
  const area = useRef<View>(null);
  useWeekKeys(area, step, () => go(0));
  const slide = useSlide(offset);
  const groups = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; color: string | null }>();
    for (const o of data) for (const g of eventGroups(o)) seen.set(g.id, g);
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);
  // Am Tablet braucht die Woche die ganze Breite: ohne Monatsblatt, die Legende steht über den Tagen
  const side = useWeekSide();
  const kw = isoWeek(monday);
  const when = offset === 0 ? tr('calendar.weekNav.thisWeek') : offset === 1 ? tr('calendar.nextWeek') : offset === -1 ? tr('calendar.previousWeek') : '';
  return (
    <View testID="week-view" style={styles.weekWrap}>
      {side ? (
        <View style={styles.weekSide}>
          <MiniMonth todayKey={todayKey} monday={monday} match={match} onPickWeek={(m) => go(daysBetween(weekMonday(todayKey, 0), m) / 7)} />
          {/* „Minimalistisch“: nur das Monatsblatt; die Farben erklären die Termine selbst, die Tasten bleiben */}
          {calm ? null : <Legend rows={groups} />}
          {calm ? null : <Text style={{ fontSize: FS.xs, lineHeight: 17, color: t.faint }}>{tr('calendar.weekNav.keys')}</Text>}
        </View>
      ) : null}
      <View ref={area} style={{ flex: 1, minWidth: 0, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
          <View style={{ flex: 1, minWidth: 220 }}>
            <Text testID="week-title" accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 36, color: t.text }}>
              {weekRange(monday, fmtLocale)}
            </Text>
            <Text testID="week-sub" style={{ fontSize: FS.sm, color: t.muted }}>
              {[tr('calendar.weekNav.kwYear', { week: kw.week, year: kw.year }), when].filter(Boolean).join(', ')}
            </Text>
          </View>
          {filter}
          <StepNav
            id="week"
            atToday={offset === 0}
            onToday={() => go(0)}
            prev={{ label: tr('calendar.previousWeek'), disabled: offset <= bounds.min, onPress: () => step(-1) }}
            next={{ label: tr('calendar.nextWeek'), disabled: offset >= bounds.max, onPress: () => step(1) }}
          />
        </View>
        {side || calm ? null : <Legend rows={groups} horizontal />}
        <ArchiveNote state={week.archive} />
        <Animated.View style={[styles.week, calm && { gap: 14 }, slide.style]}>
          {Array.from({ length: 7 }, (_, i) => {
            const key = addDays(monday, i);
            const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
            const today = key === todayKey;
            const past = key < todayKey;
            const items = data.filter((o) => localDate(o.start_at) === key);
            const extra = others.filter((o) => localDate(o.start_at) === key);
            return (
              <View
                key={key}
                testID={`week-col-${key}`}
                style={[
                  calm ? [styles.dayCalm, { borderTopColor: today ? t.text : t.divider }] : [styles.day, { backgroundColor: t.surface, borderColor: t.divider }],
                  today && !calm && { borderTopColor: accentText(t), borderTopWidth: 3 },
                  key === focus && (calm ? { backgroundColor: t.surface2 } : { borderColor: accentText(t), borderWidth: 2 }),
                  past && { opacity: 0.62 },
                ]}
              >
                {/* Schmale Spalten (Tablet, große Schrift): „+“ rutscht unter den Tag statt über den Rand */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                  {calm ? (
                    // Heute ohne Fläche: Ziffer und Wochentag in der Vereinsfarbe wie im Kopf der Liste
                    <View style={styles.weekHeadCalm}>
                      <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 34, color: today ? t.primary : t.text }}>{p.day}</Text>
                      <Text style={{ fontSize: FS.sm, fontWeight: today ? '700' : '500', color: today ? t.primary : t.muted }}>{p.weekdayShort}</Text>
                    </View>
                  ) : (
                    <View style={[styles.weekHead, today && { backgroundColor: t.primary }]}>
                      <Text style={{ fontSize: FS.xs, fontWeight: '500', color: today ? t.onPrimary : t.muted }}>{p.weekdayShort}</Text>
                      <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 24, color: today ? t.onPrimary : t.text }}>{p.day}</Text>
                    </View>
                  )}
                  <View style={{ flexGrow: 1 }} />
                  {/* „Minimalistisch“: angelegt wird über „Termin anlegen“, nicht an jedem Tag */}
                  {canCreate && !past && !calm ? (
                    <IconButton testID={`week-new-${key}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(key, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${key}` as never)} />
                  ) : null}
                </View>
                {calm ? items.map((o) => <CalmWeekItem key={o.id} o={o} />) : null}
                {calm
                  ? extra.map((o) => (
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
                  : null}
                {(calm ? [] : items).map((o) => {
                  const stripe = occurrenceColors(o)[0] ?? t.primary;
                  return (
                    <Pressable
                      key={o.id}
                      testID={`week-item-${o.id}`}
                      accessibilityRole="button"
                      onPress={() => router.push(`/termin/${o.id}`)}
                      style={(s) => [styles.weekItem, { backgroundColor: t.surface2, borderLeftColor: stripe }, ...pressed(t)(s as never)]}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.md, color: o.cancelled_at ? t.muted : t.text }}>{fmtTime(o.start_at, fmtLocale)}</Text>
                        {o.my_status ? (
                          <View
                            accessible
                            accessibilityLabel={statusLabel(o.my_status, locale)}
                            style={[styles.statusDot, { backgroundColor: statusDot(t, o.my_status) }]}
                          />
                        ) : null}
                      </View>
                      <Text
                        numberOfLines={3}
                        style={{ color: o.cancelled_at ? t.muted : t.text, fontSize: FS.xs, fontWeight: '700', textDecorationLine: o.cancelled_at ? 'line-through' : 'none' }}
                      >
                        {o.title}
                      </Text>
                      {o.location ? (
                        <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.xs }}>
                          {o.location}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
                {(calm ? [] : extra).map((o) => (
                  <Pressable
                    key={o.id}
                    testID={`week-preview-${o.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={tr('calendar.previewTitle', { title: o.title })}
                    onPress={() => router.push(`/vorschau/${o.id}`)}
                    style={(s) => [styles.weekItem, styles.weekPreview, { borderColor: t.border }, ...pressed(t)(s as never)]}
                  >
                    <Text numberOfLines={3} style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>
                      {tr('calendar.previewLine', { time: fmtTime(o.start_at, fmtLocale), title: o.title })}
                    </Text>
                  </Pressable>
                ))}
              </View>
            );
          })}
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: 'row', gap: 8 },
  weekWrap: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  weekSide: { width: 212, gap: 18, paddingTop: 4 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  day: { flex: 1, minHeight: 320, borderWidth: 1, borderRadius: RADIUS, padding: 8, gap: 6 },
  weekHead: { alignItems: 'center', minWidth: 40, paddingVertical: 2, paddingHorizontal: 6, borderRadius: RADIUS },
  dayCalm: { flex: 1, minHeight: 320, borderTopWidth: 2, paddingTop: 8, gap: 6 },
  weekHeadCalm: { flexDirection: 'row', alignItems: 'baseline', gap: 6, minHeight: 36 },
  weekItem: { minHeight: 44, borderRadius: RADIUS, borderLeftWidth: 4, padding: 6, gap: 2 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
});
