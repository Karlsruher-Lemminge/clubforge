/** Kalender: Liste der kommenden Termine; am Desktop zusätzlich Wochenansicht (Mockup Bildschirm 2). */
import { fmtDayLong, fmtTime, localDate, STATUS_LABEL } from '@clubforge/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { type UpcomingRow, useCanCreateEvent, useUpcoming } from '../src/data';
import { Button, Card, Empty, Muted, Pill, Row, Screen, Title } from '../src/ui/kit';
import { statusColor, type Theme, useTheme } from '../src/ui/theme';

const DAY = 86_400_000;

function startOfWeek(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export default function Calendar() {
  const wide = useWindowDimensions().width >= 900;
  const [mode, setMode] = useState<'list' | 'week'>('list');
  const canCreate = useCanCreateEvent();
  return (
    <Screen testID="calendar">
      <Row style={{ justifyContent: 'space-between' }}>
        <Title>Kalender</Title>
        <Row>
          {wide ? (
            <>
              <Button kind="toggle" label="Liste" active={mode === 'list'} onPress={() => setMode('list')} testID="mode-list" />
              <Button kind="toggle" label="Woche" active={mode === 'week'} onPress={() => setMode('week')} testID="mode-week" />
            </>
          ) : null}
          {canCreate ? <Button testID="event-new-btn" label="+ Termin" onPress={() => router.push('/termin/neu')} /> : null}
        </Row>
      </Row>
      {wide && mode === 'week' ? <WeekView /> : <ListView />}
    </Screen>
  );
}

function ListView() {
  // Fenster bewusst fest beim ersten Rendern, sonst würde die Abfrage bei jedem Rendern neu starten
  const [range] = useState(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 90 * DAY).toISOString() };
  });
  const { data, isLoading } = useUpcoming(range.from, range.to);
  const days = useMemo(() => {
    const map = new Map<string, UpcomingRow[]>();
    for (const o of data) {
      const k = localDate(o.start_at);
      map.set(k, [...(map.get(k) ?? []), o]);
    }
    return [...map.entries()];
  }, [data]);

  if (!isLoading && data.length === 0) return <Empty>Keine Termine in den nächsten 90 Tagen.</Empty>;
  return (
    <View style={{ gap: 16 }}>
      {days.map(([day, items]) => (
        <View key={day} style={{ gap: 8 }}>
          <Muted style={{ fontWeight: '700', textTransform: 'uppercase', fontSize: 12 }}>{fmtDayLong(items[0].start_at)}</Muted>
          {items.map((o) => (
            <OccurrenceCard key={o.id} o={o} />
          ))}
        </View>
      ))}
    </View>
  );
}

function OccurrenceCard({ o }: { o: UpcomingRow }) {
  const t = useTheme();
  return (
    <Card testID={`occ-${o.id}`} onPress={() => router.push(`/termin/${o.id}`)} style={{ borderLeftWidth: 4, borderLeftColor: o.color ?? t.primary }}>
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: t.text, fontSize: 16, fontWeight: '700', textDecorationLine: o.cancelled_at ? 'line-through' : 'none' }}>
            {o.title}
          </Text>
          <Muted>
            {fmtTime(o.start_at)}–{fmtTime(o.end_at)}
            {o.location ? ` · ${o.location}` : ''}
          </Muted>
        </View>
        <StatusPill t={t} o={o} />
      </Row>
      <Muted style={{ fontSize: 13 }}>
        {o.cancelled_at ? 'Abgesagt' : `${o.going ?? 0}${o.capacity ? `/${o.capacity}` : ''} dabei${o.waitlist ? ` · ${o.waitlist} auf Warteliste` : ''}`}
      </Muted>
    </Card>
  );
}

function StatusPill({ t, o }: { t: Theme; o: UpcomingRow }) {
  if (o.pending > 0) return <Pill testID="pill-pending" label="wird gesendet" color={t.muted} />;
  if (!o.my_status) return null;
  const label = o.my_status === 'waitlist' ? `Warteliste ${o.my_waitlist_pos ?? ''}` : STATUS_LABEL[o.my_status];
  return <Pill testID={`pill-${o.my_status}`} label={label} color={statusColor(t, o.my_status)} />;
}

function WeekView() {
  const t = useTheme();
  const [offset, setOffset] = useState(0);
  const start = useMemo(() => new Date(startOfWeek(new Date()).getTime() + offset * 7 * DAY), [offset]);
  const { data } = useUpcoming(start.toISOString(), new Date(start.getTime() + 7 * DAY).toISOString());
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * DAY));
  return (
    <View testID="week-view" style={{ gap: 8 }}>
      <Row>
        <Button kind="secondary" label="‹" onPress={() => setOffset(offset - 1)} />
        <Button kind="secondary" label="Heute" onPress={() => setOffset(0)} />
        <Button kind="secondary" label="›" onPress={() => setOffset(offset + 1)} />
      </Row>
      <View style={styles.week}>
        {days.map((d) => {
          const key = localDate(d.toISOString());
          const items = data.filter((o) => localDate(o.start_at) === key);
          return (
            <View key={key} style={[styles.day, { borderColor: t.border, backgroundColor: t.surface }]}>
              <Muted style={{ fontWeight: '700', fontSize: 12 }}>{fmtDayLong(d.toISOString()).split(',')[0]}</Muted>
              <Muted style={{ fontSize: 12 }}>{key.slice(8, 10)}.{key.slice(5, 7)}.</Muted>
              {items.map((o) => (
                <Pressable
                  key={o.id}
                  onPress={() => router.push(`/termin/${o.id}`)}
                  style={[styles.weekItem, { backgroundColor: o.my_status ? statusColor(t, o.my_status) : t.surface2 }]}
                >
                  <Text numberOfLines={2} style={{ color: o.my_status ? '#fff' : t.text, fontSize: 12, fontWeight: '600' }}>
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
  week: { flexDirection: 'row', gap: 6 },
  day: { flex: 1, minHeight: 320, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 6, gap: 4 },
  weekItem: { borderRadius: 6, padding: 4 },
});
