/** Terminliste nach Tagen (F-EVT-01, Entwurf 0.8.3): Tagesüberschrift, Zeile eines Termins; „Minimalistisch“ zeigt `CalmDays`. */
import { addDays, seats, type CalendarDay, dateLocale, type DayEntry, fmtDayLong, fmtTime, listDays, localDate, placeLabel } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { type DimensionValue, Pressable, StyleSheet, View } from 'react-native';

import { SeatsLine } from '../seats';
import { useAllTerms, useModule } from '../../club-config';
import { type EventGroup, eventGroups, type UpcomingRow, useNowIso } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useI18n } from '../../i18n';
import { daysBetween } from '../dates';
import { type PreviewRow } from '../event-preview';
import { FAMILY, FS } from '../fonts';
import { Button, CHROME_TEXT_MAX, EmptyState, ScreenScroll, Text } from '../kit';
import { useWidthClass } from '../layout';
import { RouteBadge } from '../occurrence-attachments';
import { RideHint } from '../rides';
import { currentRow, useCompactPane, useSelectedOccurrence } from '../split';
import { useTheme } from '../theme';
import { CalmDays } from './calm-list';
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
  week,
  focus,
  only,
  calm,
  onShowAll,
}: {
  data: UpcomingRow[];
  previews: PreviewRow[];
  isLoading: boolean;
  /** Tage der gewählten Woche: „Minimalistisch“ fasst die leeren davon zusammen */
  week: { from: string; to: string };
  focus: { key: string; n: number } | null;
  only: CalendarOnly;
  calm: boolean;
  onShowAll: () => void;
}) {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const now = useNowIso(60_000);
  const scrollTo = useContext(ScreenScroll);
  const refs = useRef(new Map<string, View>());
  const done = useRef(0);
  const days = useMemo(() => listDays(data, previews, focus?.key ?? null), [data, previews, focus?.key]);
  // Scrollen, sobald der Tag gerendert ist (nach dem Wechsel der Woche kommen die Zeilen erst mit der Abfrage)
  useEffect(() => {
    if (!focus || focus.n === done.current) return;
    const node = refs.current.get(focus.key);
    if (!node) return;
    done.current = focus.n;
    scrollTo(node);
  }, [focus, days, scrollTo]);

  if (isLoading && days.length === 0) return <Placeholders />;
  if (days.length === 0)
    return only !== 'all' ? (
      <View testID={`calendar-${only}-empty`} style={{ gap: 8, alignItems: 'flex-start', maxWidth: 720 }}>
        <EmptyState>{only === 'open' ? tr('calendar.filter.emptyOpen') : tr('calendar.filter.emptyMine')}</EmptyState>
        <Button testID="filter-show-all" kind="secondary" label={tr('calendar.filter.showAll', { events: terms.event.other })} onPress={onShowAll} />
      </View>
    ) : (
      <EmptyState>{tr('calendar.emptyRange', { none: terms.event.none.nom })}</EmptyState>
    );
  if (calm) return <CalmDays days={calmDays(days, week)} />;
  return (
    <View style={{ maxWidth: 720, width: '100%' }}>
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

/** Graue Zeilen statt „keine Termine“, solange die Abfrage läuft; erst nach einem Moment, sonst flackern sie bei jedem Wechsel. */
function Placeholders() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  const bar = (width: DimensionValue, height: number) => <View style={{ width, height, borderRadius: 4, backgroundColor: t.surface2 }} />;
  return (
    <View testID="calendar-loading" accessibilityLabel={tr('common.loading')} accessibilityState={{ busy: true }} style={{ maxWidth: 720, width: '100%', gap: 24 }}>
      {[3, 2, 1].map((rows) => (
        <View key={rows} style={{ gap: 12 }}>
          {bar(150, 14)}
          {Array.from({ length: rows }, (_, i) => (
            <View key={i} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              {bar(44, 16)}
              <View style={{ flex: 1, gap: 8 }}>
                {bar('60%', 16)}
                {bar('35%', 12)}
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** Für „Minimalistisch“: dieselben Tage, dazu die leeren der gewählten Woche. */
function calmDays(days: CalendarDay<UpcomingRow, PreviewRow>[], week: { from: string; to: string }): [string, { items: UpcomingRow[]; previews: PreviewRow[] }][] {
  const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
  for (let k = week.from; days.length && k <= week.to; k = addDays(k, 1)) map.set(k, { items: [], previews: [] });
  for (const d of days)
    map.set(d.key, { items: d.entries.flatMap((e) => (e.kind === 'occurrence' ? [e.row] : [])), previews: d.entries.flatMap((e) => (e.kind === 'preview' ? [e.row] : [])) });
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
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
  const long = fmtDayLong(`${dayKey}T12:00:00.000Z`, dateLocale(locale), 'other');
  const diff = daysBetween(localDate(now), dayKey);
  const head = diff === 0 ? tr('calendar.todayWithWeekday', { weekday: long }) : diff === 1 ? tr('calendar.home.tomorrowWithDay', { day: long }) : long;
  return (
    <View ref={onRef} testID={`day-${dayKey}`}>
      <Text accessibilityRole="header" style={{ marginTop: 14, marginBottom: 2, fontSize: FS.sm, fontWeight: selected ? '900' : '700', color: selected ? t.text : t.muted }}>
        {head}
      </Text>
      {entries.length ? null : (
        <Text testID={`day-free-${dayKey}`} style={{ paddingVertical: 8, fontSize: FS.sm, color: t.faint, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          {tr('calendar.weekNav.free')}
        </Text>
      )}
      {entries.map((e) => (e.kind === 'occurrence' ? <OccurrenceRow key={e.row.id} o={e.row} now={now} opened={opened === e.row.id} /> : <PreviewLine key={e.row.id} p={e.row} opened={opened === e.row.id} />))}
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
}) {
  const t = useTheme();
  const tone = useGroupTone();
  const colors = groups.length ? [...new Set(groups.map((g) => tone(g.id, g.color) ?? '').map((c) => (HEX.test(c) ? c : t.muted)))].slice(0, 3) : fallback ? [fallback] : [];
  const text = [groups.map((g) => g.name).join(', '), meta].filter(Boolean).join(', ');
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...currentRow(opened)}
      onPress={onPress}
      style={(s) => [styles.row, { borderBottomColor: t.divider }, opened && { backgroundColor: t.surface2 }, ...pressed(t)(s as never)]}
    >
      {/* Der Druck gilt der Zeile: Tauscht ein Sync den Text darin aus, während der Finger liegt, verwirft der Browser den Klick */}
      <View pointerEvents="none" style={styles.time}>{time}</View>
      <View pointerEvents="none" style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', lineHeight: 21, color: quiet ? t.muted : t.text, textDecorationLine: struck ? 'line-through' : 'none' }}>{title}</Text>
        {text || count ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {colors.map((c) => (
              <View key={c} style={[styles.square, { backgroundColor: c }]} />
            ))}
            <Text numberOfLines={1} style={{ flexShrink: 1, marginLeft: colors.length ? 2 : 0, fontSize: FS.sm, color: t.muted }}>
              {text}
            </Text>
            {count ? <Text style={{ flexShrink: 0, marginLeft: -4, fontSize: FS.sm, color: t.muted }}>{text ? `, ${count}` : count}</Text> : null}
          </View>
        ) : null}
        {below}
      </View>
      {trailing}
    </Pressable>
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

export function OccurrenceRow({ o, now, prefix = 'occ', opened }: { o: UpcomingRow; now: string; /** Kennung; „Heute“ nutzt eine eigene */ prefix?: string; /** steht rechts daneben offen */ opened?: boolean }) {
  const t = useTheme();
  const rides = useModule('rides');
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
      onPress={() => router.push(`/termin/${o.id}`)}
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
      onPress={() => router.push(`/vorschau/${p.id}`)}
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
