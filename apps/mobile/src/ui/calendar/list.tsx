/** Terminliste nach Tagen (F-EVT-01): Tagesüberschrift, Zeile eines Termins; „Minimalistisch“ zeigt `CalmDays`. */
import { addDays, dateLocale, fmtDayLong, fmtTime, localDate } from '@clubforge/core';
import { router } from 'expo-router';
import { useContext, useEffect, useMemo, useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms, useModule } from '../../club-config';
import { eventGroups, type UpcomingRow } from '../../data';
import { useI18n } from '../../i18n';
import { daysBetween } from '../dates';
import { PreviewCard, type PreviewRow } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { Button, CHROME_TEXT_MAX, EmptyState, GroupChips, ScreenScroll, Text } from '../kit';
import { RouteBadge } from '../occurrence-attachments';
import { RideHint } from '../rides';
import { currentRow, useSelectedOccurrence } from '../split';
import { accentText, useTheme } from '../theme';
import { CalmDays } from './calm-list';
import { attendanceLabel, type CalendarOnly, MyStatus, pressed } from './parts';

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Termine nach Tagen ab heute bzw. ab dem Montag der gewählten Woche. Tage dieser Woche ohne Termin stehen leise mit da,
 * damit ein Tipp in der Leiste immer ein Ziel hat (nur wenn es überhaupt Termine gibt, sonst der leere Zustand).
 */
export function ListView({
  data,
  previews,
  isLoading,
  week,
  focus,
  only,
  calm,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  /** Tage der gewählten Woche, die auch ohne Termin dastehen */
  week: { from: string; to: string };
  focus: { key: string; n: number } | null;
  only: CalendarOnly;
  calm: boolean;
  onShowAll: () => void;
}) {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const scrollTo = useContext(ScreenScroll);
  const refs = useRef(new Map<string, View>());
  const done = useRef(0);
  const days = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const at = (k: string) => {
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) at(localDate(o.start_at)).items.push(o);
    for (const p of previews) at(localDate(p.start_at)).previews.push(p);
    if (map.size) for (let k = week.from; k <= week.to; k = addDays(k, 1)) at(k);
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }, [data, previews, week.from, week.to]);
  // Scrollen, sobald der Tag gerendert ist (nach dem Wechsel der Woche kommen die Zeilen erst mit der Abfrage)
  useEffect(() => {
    if (!focus || focus.n === done.current) return;
    const node = refs.current.get(focus.key);
    if (!node) return;
    done.current = focus.n;
    scrollTo(node);
  }, [focus, days, scrollTo]);

  if (!isLoading && days.length === 0)
    return only !== 'all' ? (
      <View testID={`calendar-${only}-empty`} style={{ gap: 8, alignItems: 'flex-start', maxWidth: 720 }}>
        <EmptyState>{only === 'open' ? tr('calendar.filter.emptyOpen') : tr('calendar.filter.emptyMine')}</EmptyState>
        <Button testID="filter-show-all" kind="secondary" label={tr('calendar.filter.showAll', { events: terms.event.other })} onPress={onShowAll} />
      </View>
    ) : (
      <EmptyState>{tr('calendar.emptyRange', { none: terms.event.none.nom })}</EmptyState>
    );
  if (calm) return <CalmDays days={days} />;
  return (
    <View style={{ maxWidth: 720, width: '100%' }}>
      {days.map(([k, d]) => (
        <DaySection
          key={k}
          dayKey={k}
          items={d.items}
          previews={d.previews}
          onRef={(v) => {
            if (v) refs.current.set(k, v);
            else refs.current.delete(k);
          }}
        />
      ))}
    </View>
  );
}

/** Tagesüberschrift gedämpft und halbfett („Heute, Freitag, 23. Oktober“), darunter die Termine, dann Vorschauen. */
export function DaySection({
  dayKey,
  items,
  previews,
  onRef,
  selected,
}: {
  dayKey?: string;
  items: UpcomingRow[];
  previews: PreviewRow[];
  onRef?: (v: View | null) => void;
  /** im Kalender des Handys der angetippte Tag */
  selected?: boolean;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const opened = useSelectedOccurrence();
  const fmtLocale = dateLocale(locale);
  const first = items[0]?.start_at ?? previews[0]?.start_at ?? `${dayKey}T12:00:00.000Z`;
  const long = fmtDayLong(first, fmtLocale, 'other');
  const diff = daysBetween(localDate(new Date().toISOString()), localDate(first));
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  const empty = !items.length && !previews.length;
  return (
    <View ref={onRef} testID={`day-${localDate(first)}`}>
      <Text accessibilityRole="header" style={{ marginTop: 12, marginBottom: 2, fontSize: FS.md - 1, fontWeight: selected ? '900' : '700', color: selected ? accentText(t) : t.muted }}>
        {head}
      </Text>
      {empty ? (
        <Text testID={`day-free-${dayKey}`} style={{ paddingVertical: 8, fontSize: FS.sm, color: t.faint, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          {tr('calendar.weekNav.free')}
        </Text>
      ) : null}
      {items.map((o) => (
        <OccurrenceRow key={o.id} o={o} opened={opened === o.id} />
      ))}
      {previews.length ? (
        <View style={{ gap: 8, paddingTop: 8 }}>
          {previews.map((p) => (
            <PreviewCard key={p.id} p={p} opened={opened === p.id} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Zeile ohne Fläche direkt auf dem Hintergrund (Entwurf): links Beginn groß und „bis“, in der Mitte Titel, Gruppen bzw.
 * Ort und Zusagen, rechts die eigene Antwort als Marke.
 */
export function OccurrenceRow({ o, prefix = 'occ', opened }: { o: UpcomingRow; /** Kennung; „Heute“ nutzt eine eigene */ prefix?: string; /** steht rechts daneben offen */ opened?: boolean }) {
  const t = useTheme();
  const rides = useModule('rides');
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const groups = eventGroups(o);
  const meta = [o.location ?? '', cancelled || o.archived ? '' : attendanceLabel(tr, o)].filter(Boolean).join(', ');
  const square = HEX.test(o.color ?? '') ? (o.color as string) : t.primary;
  return (
    <Pressable
      testID={`${prefix}-${o.id}`}
      accessibilityRole="button"
      {...currentRow(opened)}
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.row, { borderBottomColor: t.divider }, opened && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
    >
      <View style={styles.time}>
        <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: cancelled ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>
          {fmtTime(o.start_at, fmtLocale)}
        </Text>
        <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('calendar.home.until', { time: fmtTime(o.end_at, fmtLocale) })}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text style={{ fontSize: FS.lg, fontWeight: '700', lineHeight: 21, color: cancelled ? t.muted : t.text, textDecorationLine: cancelled ? 'line-through' : 'none' }}>
          {o.title}
        </Text>
        <GroupChips testID={`${prefix}-groups-${o.id}`} groups={groups} />
        {meta ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {groups.length ? null : <View style={[styles.square, { backgroundColor: square }]} />}
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted }}>
              {meta}
            </Text>
          </View>
        ) : null}
        {cancelled || !rides ? null : <RideHint o={o} />}
        {cancelled ? null : <RouteBadge o={o} />}
      </View>
      <MyStatus o={o} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, minHeight: 52, borderBottomWidth: 1 },
  // Mindestbreite statt fester Breite: die Uhrzeit bricht sonst je nach Schriftpaar und „Gut lesbar“ um
  time: { minWidth: 68, flexShrink: 0 },
  square: { width: 9, height: 9, borderRadius: 2, flexShrink: 0 },
});
