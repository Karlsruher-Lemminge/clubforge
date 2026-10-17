/** Kalender: Liste der kommenden Termine; am Desktop zusätzlich Wochenansicht (Mockup Bildschirm 2). */
import { dateLocale, fmtDateValue, fmtDayLong, fmtTime, localDate, statusLabel } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { eventGroups, type UpcomingRow, useCanCreateEvent, useUpcoming } from '../src/data';
import { useI18n } from '../src/i18n';
import { dayParts } from '../src/ui/dates';
import { FAMILY, FS } from '../src/ui/fonts';
import { Plus } from '../src/ui/icons';
import { OpenPolls } from '../src/ui/poll';
import { RulesPrompt } from '../src/ui/report';
import { Button, EmptyState, GroupChips, IconButton, Group, ListRow, Screen, ScreenHeader, Segmented, StatusPill, Text } from '../src/ui/kit';
import { useAllTerms, useModule, useModules } from '../src/club-config';
import { NewsSection } from '../src/ui/news';
import { CalendarGroupsHint } from '../src/ui/calendar-groups';
import { PreviewCard, type PreviewRow, PreviewToggle, usePreviews, usePreviewsShown } from '../src/ui/event-preview';
import { ExtCards } from '../src/ui/extensions';
import { OnboardingGate } from '../src/ui/onboarding';
import { statusColor, statusDot, type Theme, useTheme } from '../src/ui/theme';
import { RouteBadge } from '../src/ui/occurrence-attachments';
import { RideHint } from '../src/ui/rides';

const DAY = 86_400_000;

function startOfWeek(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export default function Calendar() {
  const modules = useModules();
  const { t: tr } = useI18n();
  const wide = useWindowDimensions().width >= 900;
  const [mode, setMode] = useState<'list' | 'week'>('list');
  const canCreate = useCanCreateEvent();
  const E = useAllTerms().event;
  // Fenster bewusst fest beim ersten Rendern, sonst würde die Abfrage bei jedem Rendern neu starten
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 90 * DAY).toISOString() };
  });
  const upcoming = useUpcoming(range.from, range.to);
  // Terminvorschau anderer Gruppen (Migration 0032): unter den echten Terminen des Tages, abschaltbar je Gerät
  const previews = usePreviews(range.from, range.to);
  const [showPreviews, setShowPreviews] = usePreviewsShown();
  const shown = showPreviews ? previews.data : [];
  return (
    <Screen testID="calendar">
      <ScreenHeader
        title={tr('nav.calendar')}
        actions={
          <>
            {wide ? (
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { key: 'list', label: tr('calendar.list'), testID: 'mode-list' },
                  { key: 'week', label: tr('calendar.week'), testID: 'mode-week' },
                ]}
              />
            ) : null}
            {canCreate && wide ? <Button testID="event-new-btn" label={tr('calendar.createOne', { one: E.one })} onPress={() => router.push('/termin/neu')} /> : null}
            {canCreate && !wide ? <IconButton testID="event-new-btn" icon={Plus} label={tr('calendar.createOne', { one: E.one })} filled onPress={() => router.push('/termin/neu')} /> : null}
          </>
        }
      />
      <OnboardingGate>
        <RulesPrompt />
        {/* Der Kalender zeigt nur Termine des Vereins und der eigenen Gruppen: oben erklären, Beitreten direkt von hier */}
        {upcoming.isLoading ? null : <CalendarGroupsHint upcoming={upcoming.data.length} previews={shown.length} />}
        {modules.news ? <NewsSection /> : null}
        {modules.integrations ? <ExtCards /> : null}
        {modules.polls ? <OpenPolls /> : null}
        {previews.data.length ? <PreviewToggle shown={showPreviews} onChange={setShowPreviews} /> : null}
        {wide && mode === 'week' ? (
          <WeekView previews={showPreviews} />
        ) : (
          <ListView data={upcoming.data} previews={shown} isLoading={upcoming.isLoading} />
        )}
      </OnboardingGate>
    </Screen>
  );
}

function ListView({ data, previews, isLoading }: { data: UpcomingRow[]; previews: PreviewRow[]; isLoading: boolean }) {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const days = useMemo(() => {
    const map = new Map<string, { items: UpcomingRow[]; previews: PreviewRow[] }>();
    const day = (iso: string) => {
      const k = localDate(iso);
      if (!map.has(k)) map.set(k, { items: [], previews: [] });
      return map.get(k)!;
    };
    for (const o of data) day(o.start_at).items.push(o);
    for (const p of previews) day(p.start_at).previews.push(p);
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }, [data, previews]);

  if (!isLoading && data.length === 0 && previews.length === 0)
    return <EmptyState>{tr('calendar.emptyRange', { none: terms.event.none.nom })}</EmptyState>;
  return (
    <View style={{ gap: 20, maxWidth: 720 }}>
      {days.map(([day, d]) => (
        <DaySection key={day} items={d.items} previews={d.previews} />
      ))}
    </View>
  );
}

/** Tageskopf mit der Tageszahl als „Startnummer“, darunter die Termine des Tages in einer Gruppe, dann Vorschauen. */
function DaySection({ items, previews }: { items: UpcomingRow[]; previews: PreviewRow[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const first = (items[0] ?? previews[0]).start_at;
  const d = dayParts(first, fmtLocale);
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.dayHead} accessible accessibilityRole="header" accessibilityLabel={fmtDayLong(first, fmtLocale)}>
        <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: d.today ? t.primary : t.text }}>{d.day}</Text>
        <View style={{ paddingBottom: 3 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '900', color: d.today ? t.primary : t.text }}>{d.today ? tr('calendar.todayWithWeekday', { weekday: d.weekday }) : d.weekday}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{d.month}</Text>
        </View>
      </View>
      {items.length ? (
        <Group>
          {items.map((o) => (
            <OccurrenceRow key={o.id} o={o} t={t} />
          ))}
        </Group>
      ) : null}
      {previews.map((p) => (
        <PreviewCard key={p.id} p={p} />
      ))}
    </View>
  );
}

function attendanceLabel(tr: ReturnType<typeof useI18n>['t'], o: UpcomingRow): string {
  if (o.cancelled_at) return tr('calendar.cancelled');
  const count = (o.going ?? 0) + (o.guests ?? 0);
  const going = o.capacity ? tr('calendar.goingOf', { count, capacity: o.capacity }) : tr('calendar.goingCount', { count });
  if (!o.waitlist) return going;
  return tr('calendar.goingWithWaitlist', { going, waitlist: o.waitlist });
}

function OccurrenceRow({ o, t }: { o: UpcomingRow; t: Theme }) {
  const rides = useModule('rides');
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const where = o.location ?? '';
  const count = attendanceLabel(tr, o);
  return (
    <ListRow
      testID={`occ-${o.id}`}
      onPress={() => router.push(`/termin/${o.id}`)}
      chevron={false}
      stripe={o.color ?? t.primary}
      leading={
        <View style={styles.time}>
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: cancelled ? t.muted : t.text }}>{fmtTime(o.start_at, fmtLocale)}</Text>
          <Text style={{ fontSize: FS.xs, color: t.muted }}>{fmtTime(o.end_at, fmtLocale)}</Text>
        </View>
      }
      title={o.title}
      titleStyle={{ textDecorationLine: cancelled ? 'line-through' : 'none', color: cancelled ? t.muted : t.text }}
      subtitle={
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{[where, count].filter(Boolean).join(', ')}</Text>
          {cancelled || !rides ? null : <RideHint o={o} />}
          {cancelled ? null : <RouteBadge o={o} />}
          <GroupChips testID={`occ-groups-${o.id}`} groups={eventGroups(o)} />
        </View>
      }
      trailing={<MyStatus t={t} o={o} />}
    />
  );
}

function MyStatus({ t, o }: { t: Theme; o: UpcomingRow }) {
  const { t: tr, locale } = useI18n();
  if (o.pending > 0) return <StatusPill testID="pill-pending" label={tr('calendar.sending')} color={t.declined} />;
  if (!o.my_status) return null;
  const label = o.my_status === 'waitlist' ? tr('calendar.waitlistPos', { pos: o.my_waitlist_pos ?? '' }) : statusLabel(o.my_status, locale);
  return <StatusPill testID={`pill-${o.my_status}`} label={label} color={statusColor(t, o.my_status)} />;
}

function WeekView({ previews }: { previews: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const canCreate = useCanCreateEvent();
  const [offset, setOffset] = useState(0);
  const start = useMemo(() => new Date(startOfWeek(new Date()).getTime() + offset * 7 * DAY), [offset]);
  const { data } = useUpcoming(start.toISOString(), new Date(start.getTime() + 7 * DAY).toISOString());
  const preview = usePreviews(start.toISOString(), new Date(start.getTime() + 7 * DAY).toISOString());
  const others = previews ? preview.data : [];
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * DAY));
  const todayKey = localDate(new Date().toISOString());
  return (
    <View testID="week-view" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="secondary" label={tr('calendar.previousWeek')} onPress={() => setOffset(offset - 1)} />
        <Button kind="secondary" label={tr('calendar.today')} onPress={() => setOffset(0)} />
        <Button kind="secondary" label={tr('calendar.nextWeek')} onPress={() => setOffset(offset + 1)} />
      </View>
      <View style={styles.week}>
        {days.map((d) => {
          const key = localDate(d.toISOString());
          const items = data.filter((o) => localDate(o.start_at) === key);
          const extra = others.filter((o) => localDate(o.start_at) === key);
          const p = dayParts(d.toISOString(), fmtLocale);
          return (
            <View key={key} style={[styles.day, { backgroundColor: t.surface, borderColor: key === todayKey ? t.primary : t.border }, t.shadow]}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: key === todayKey ? t.primary : t.text }}>{p.day}</Text>
                <Text style={{ fontSize: FS.xs, color: t.muted, flex: 1 }}>{p.weekday.slice(0, 2)}</Text>
                {canCreate ? (
                  <IconButton testID={`week-new-${key}`} icon={Plus} size={18} label={tr('calendar.createOnDate', { date: fmtDateValue(key, fmtLocale) })} onPress={() => router.push(`/termin/neu?date=${key}` as never)} />
                ) : null}
              </View>
              {items.map((o) => (
                <Pressable
                  key={o.id}
                  accessibilityRole="button"
                  onPress={() => router.push(`/termin/${o.id}`)}
                  style={({ pressed }) => [
                    styles.weekItem,
                    { backgroundColor: t.surface2, borderLeftColor: o.my_status ? statusDot(t, o.my_status) : (o.color ?? t.primary) },
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Text numberOfLines={3} style={{ color: t.text, fontSize: FS.xs, fontWeight: '700' }}>
                    {fmtTime(o.start_at, fmtLocale)} {o.title}
                  </Text>
                </Pressable>
              ))}
              {extra.map((o) => (
                <Pressable
                  key={o.id}
                  testID={`week-preview-${o.id}`}
                  accessibilityRole="button"
                  accessibilityLabel={tr('calendar.previewTitle', { title: o.title })}
                  onPress={() => router.push(`/vorschau/${o.id}`)}
                  style={({ pressed }) => [styles.weekItem, styles.weekPreview, { borderColor: t.border }, pressed && { opacity: 0.8 }]}
                >
                  <Text numberOfLines={3} style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>
                    {tr('calendar.previewLine', { time: fmtTime(o.start_at, fmtLocale), title: o.title })}
                  </Text>
                </Pressable>
              ))}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dayHead: { flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  time: { width: 48 },
  week: { flexDirection: 'row', gap: 8 },
  day: { flex: 1, minHeight: 320, borderWidth: 1, borderRadius: 14, padding: 8, gap: 6 },
  weekItem: { borderRadius: 8, borderLeftWidth: 4, padding: 6 },
  weekPreview: { borderLeftWidth: 1, borderWidth: 1, borderStyle: 'dashed' },
});
