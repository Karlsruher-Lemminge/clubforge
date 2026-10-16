/** Kalender: Liste der kommenden Termine; am Desktop zusätzlich Wochenansicht (Mockup Bildschirm 2). */
import { fmtDayLong, fmtTime, localDate, STATUS_LABEL } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { eventGroups, type UpcomingRow, useCanCreateEvent, useUpcoming } from '../src/data';
import { dayParts } from '../src/ui/dates';
import { FAMILY, FS } from '../src/ui/fonts';
import { Plus } from '../src/ui/icons';
import { OpenPolls } from '../src/ui/poll';
import { RulesPrompt } from '../src/ui/report';
import { Button, EmptyState, GroupChips, IconButton, Group, ListRow, Screen, ScreenHeader, Segmented, StatusPill, Text } from '../src/ui/kit';
import { useAllTerms, useModule, useModules } from '../src/club-config';
import { NewsSection } from '../src/ui/news';
import { CalendarGroupsHint } from '../src/ui/calendar-groups';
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
  return (
    <Screen testID="calendar">
      <ScreenHeader
        title="Kalender"
        actions={
          <>
            {wide ? (
              <Segmented
                value={mode}
                onChange={setMode}
                options={[
                  { key: 'list', label: 'Liste', testID: 'mode-list' },
                  { key: 'week', label: 'Woche', testID: 'mode-week' },
                ]}
              />
            ) : null}
            {canCreate && wide ? <Button testID="event-new-btn" label={`${E.one} anlegen`} onPress={() => router.push('/termin/neu')} /> : null}
            {canCreate && !wide ? <IconButton testID="event-new-btn" icon={Plus} label={`${E.one} anlegen`} filled onPress={() => router.push('/termin/neu')} /> : null}
          </>
        }
      />
      <OnboardingGate />
      <RulesPrompt />
      {/* Der Kalender zeigt nur Termine des Vereins und der eigenen Gruppen: oben erklären, Beitreten direkt von hier */}
      {upcoming.isLoading ? null : <CalendarGroupsHint upcoming={upcoming.data.length} />}
      {modules.news ? <NewsSection /> : null}
      {modules.integrations ? <ExtCards /> : null}
      {modules.polls ? <OpenPolls /> : null}
      {wide && mode === 'week' ? <WeekView /> : <ListView data={upcoming.data} isLoading={upcoming.isLoading} />}
    </Screen>
  );
}

function ListView({ data, isLoading }: { data: UpcomingRow[]; isLoading: boolean }) {
  const terms = useAllTerms();
  const days = useMemo(() => {
    const map = new Map<string, UpcomingRow[]>();
    for (const o of data) {
      const k = localDate(o.start_at);
      map.set(k, [...(map.get(k) ?? []), o]);
    }
    return [...map.entries()];
  }, [data]);

  if (!isLoading && data.length === 0) return <EmptyState>{`In den nächsten 90 Tagen steht ${terms.event.none.nom} an.`}</EmptyState>;
  return (
    <View style={{ gap: 20, maxWidth: 720 }}>
      {days.map(([day, items]) => (
        <DaySection key={day} items={items} />
      ))}
    </View>
  );
}

/** Tageskopf mit der Tageszahl als „Startnummer“, darunter die Termine des Tages in einer Gruppe. */
function DaySection({ items }: { items: UpcomingRow[] }) {
  const t = useTheme();
  const d = dayParts(items[0].start_at);
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.dayHead} accessible accessibilityRole="header" accessibilityLabel={fmtDayLong(items[0].start_at)}>
        <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: d.today ? t.primary : t.text }}>{d.day}</Text>
        <View style={{ paddingBottom: 3 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '900', color: d.today ? t.primary : t.text }}>{d.today ? `Heute, ${d.weekday}` : d.weekday}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{d.month}</Text>
        </View>
      </View>
      <Group>
        {items.map((o) => (
          <OccurrenceRow key={o.id} o={o} t={t} />
        ))}
      </Group>
    </View>
  );
}

function OccurrenceRow({ o, t }: { o: UpcomingRow; t: Theme }) {
  const rides = useModule('rides');
  const cancelled = !!o.cancelled_at;
  const where = o.location ?? '';
  const count = cancelled ? 'Abgesagt' : `${(o.going ?? 0) + (o.guests ?? 0)}${o.capacity ? `/${o.capacity}` : ''} dabei${o.waitlist ? `, ${o.waitlist} auf Warteliste` : ''}`;
  return (
    <ListRow
      testID={`occ-${o.id}`}
      onPress={() => router.push(`/termin/${o.id}`)}
      chevron={false}
      stripe={o.color ?? t.primary}
      leading={
        <View style={styles.time}>
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: cancelled ? t.muted : t.text }}>{fmtTime(o.start_at)}</Text>
          <Text style={{ fontSize: FS.xs, color: t.muted }}>{fmtTime(o.end_at)}</Text>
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
  if (o.pending > 0) return <StatusPill testID="pill-pending" label="wird gesendet" color={t.declined} />;
  if (!o.my_status) return null;
  const label = o.my_status === 'waitlist' ? `Warteliste ${o.my_waitlist_pos ?? ''}` : STATUS_LABEL[o.my_status];
  return <StatusPill testID={`pill-${o.my_status}`} label={label} color={statusColor(t, o.my_status)} />;
}

function WeekView() {
  const t = useTheme();
  const [offset, setOffset] = useState(0);
  const start = useMemo(() => new Date(startOfWeek(new Date()).getTime() + offset * 7 * DAY), [offset]);
  const { data } = useUpcoming(start.toISOString(), new Date(start.getTime() + 7 * DAY).toISOString());
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * DAY));
  const todayKey = localDate(new Date().toISOString());
  return (
    <View testID="week-view" style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="secondary" label="Vorige Woche" onPress={() => setOffset(offset - 1)} />
        <Button kind="secondary" label="Heute" onPress={() => setOffset(0)} />
        <Button kind="secondary" label="Nächste Woche" onPress={() => setOffset(offset + 1)} />
      </View>
      <View style={styles.week}>
        {days.map((d) => {
          const key = localDate(d.toISOString());
          const items = data.filter((o) => localDate(o.start_at) === key);
          const p = dayParts(d.toISOString());
          return (
            <View key={key} style={[styles.day, { backgroundColor: t.surface, borderColor: key === todayKey ? t.primary : t.border }, t.shadow]}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: key === todayKey ? t.primary : t.text }}>{p.day}</Text>
                <Text style={{ fontSize: FS.xs, color: t.muted }}>{p.weekday.slice(0, 2)}</Text>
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
                    {fmtTime(o.start_at)} {o.title}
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
});
