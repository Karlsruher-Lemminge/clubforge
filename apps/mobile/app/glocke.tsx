/**
 * Glocke: Benachrichtigungen in der App (Mockup Bildschirm 9, F-NOT-01), nach Tagen gruppiert (Entwurf „Startblock“).
 * Ungelesenes liegt auf der Fläche und trägt das Quadrat in der Akzentfarbe; Antippen markiert gelesen und öffnet das Ziel.
 */
import { dateLocale, fmtDayLong, fmtTime, localDate, markAllNotificationsRead, markNotificationsRead } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import * as L from 'lucide-react-native';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useNotifications, useUnreadNotifications } from '../src/data';
import { useCalm } from '../src/display';
import { useI18n } from '../src/i18n';
import { useMe } from '../src/session';
import { FS } from '../src/ui/fonts';
import { Bell as BellIcon, CalendarDays, Car, ChevronDown, ChevronUp, Flag, type IconType, ListChecks, MessageCircle, Newspaper, Users, Wrench } from '../src/ui/icons';
import { Button, EmptyState, IconButton, Screen, ScreenHeader, Text } from '../src/ui/kit';
import { accentText, focusRing, RADIUS, useTheme } from '../src/ui/theme';

const Sliders = L.SlidersHorizontal as unknown as IconType;
const AtSign = L.AtSign as unknown as IconType;
const ArrowUp = L.ArrowUp as unknown as IconType;
const Heart = L.Heart as unknown as IconType;

/** Symbol zur Art (Regel-Matrix, notification-matrix.ts); Unbekanntes bekommt die Glocke. */
function iconOf(type: string): IconType {
  if (type === 'mention') return AtSign;
  if (type === 'reaction') return Heart;
  if (type === 'waitlist_promoted') return ArrowUp;
  if (type.startsWith('news')) return Newspaper;
  if (type.startsWith('poll')) return ListChecks;
  if (type.startsWith('carpool')) return Car;
  if (type.startsWith('report') || type === 'moderation_action') return Flag;
  if (type.startsWith('rudel')) return Users;
  if (type.startsWith('maintenance')) return Wrench;
  if (type.endsWith('message')) return MessageCircle;
  if (type.startsWith('event') || type.startsWith('occurrence') || type.startsWith('series') || type.startsWith('commitment') || type === 'track_changed' || type === 'responsible_assigned' || type === 'min_participants') return CalendarDays;
  return BellIcon;
}

/** Was Handlungsbedarf oder besonderes Gewicht hat, trägt das Symbol im Signalton (Entwurf: „Wichtig“, Absage). */
const SIGNAL = new Set(['news_important', 'occurrence_cancelled', 'commitment_rejected', 'carpool_cancelled', 'report_escalated', 'moderation_action']);

export default function Bell() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data, isLoading } = useNotifications();
  const unread = useUnreadNotifications();
  const E = useAllTerms().event;
  const dl = dateLocale(locale);

  // Tage in der Vereinszeit; die Abfrage liefert schon neueste zuerst
  const days = useMemo(() => {
    const today = localDate(new Date().toISOString());
    const yesterday = localDate(new Date(Date.now() - 86_400_000).toISOString());
    const out: { key: string; label: string; items: typeof data }[] = [];
    for (const n of data) {
      const key = localDate(n.created_at);
      let d = out[out.length - 1];
      if (!d || d.key !== key) {
        const label = key === today ? tr('notify.bell.today') : key === yesterday ? tr('notify.bell.yesterday') : fmtDayLong(n.created_at, dl, 'other');
        d = { key, label, items: [] };
        out.push(d);
      }
      d.items.push(n);
    }
    return out;
  }, [data, dl, tr]);

  return (
    <Screen testID="bell">
      <ScreenHeader
        title={tr('nav.notifications')}
        actions={<IconButton testID="notification-settings" icon={Sliders} label={tr('notify.bell.settings')} onPress={() => router.push('/profil/benachrichtigungen')} />}
      />
      <View style={styles.wrap}>
        {data.length ? (
          <View style={styles.bar}>
            <Text accessibilityLiveRegion="polite" style={{ flex: 1, fontSize: FS.md - 1, color: t.muted }}>
              {unread ? tr('notify.bell.unreadCount', { count: unread }) : tr('notify.bell.allRead')}
            </Text>
            <Button testID="notifications-read-all" kind={calm ? 'ghost' : 'secondary'} label={tr('notify.bell.markAll')} disabled={unread === 0} onPress={() => void markAllNotificationsRead(db, me)} />
          </View>
        ) : null}
        {!isLoading && data.length === 0 ? <EmptyState>{tr('notify.bell.empty', { events: E.other })}</EmptyState> : null}
        {days.map((d) => (
          <View key={d.key} testID={`bell-day-${d.key}`}>
            <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginTop: 12, marginBottom: 4 }}>
              {d.label}
            </Text>
            {(calm ? runs(d.items) : d.items.map((n) => [n])).map((run) =>
              run.length > 1 ? (
                <BellGroup key={run[0].id} run={run} render={row} />
              ) : (
                row(run[0])
              ),
            )}
          </View>
        ))}
      </View>
    </Screen>
  );

  function row(n: (typeof data)[number]) {
    const isUnread = !n.read_at;
    const Icon = iconOf(n.type);
    const signal = SIGNAL.has(n.type);
    return (
      <Pressable
        key={n.id}
        testID="notification"
        accessibilityRole="button"
        onPress={() => {
          void markNotificationsRead(db, [n.id]);
          if (n.target_url) router.push(n.target_url as never);
        }}
        style={(s) => [
          styles.row,
          { backgroundColor: isUnread ? t.surface : 'transparent', borderBottomColor: t.divider },
          // „Minimalistisch“ (F-DAR-04 AK7): flache Zeile mit Trennlinie, Ungelesenes nur fett mit dunklem Punkt
          calm && styles.rowCalm,
          (s as { focused?: boolean }).focused && focusRing(t),
          s.pressed && { opacity: 0.8 },
        ]}
      >
        <View style={[styles.iconBox, calm ? styles.iconCalm : signal ? { borderWidth: 1, borderColor: t.signal } : { backgroundColor: t.divider }]}>
          <Icon size={18} color={signal ? t.signal : calm ? t.muted : accentText(t)} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.lg - 1, lineHeight: 21, fontWeight: isUnread ? (calm ? '900' : '700') : '500', color: t.text }}>{n.title}</Text>
          {n.body ? <Text style={{ fontSize: FS.md - 1, lineHeight: 20, color: calm ? t.muted : t.text }}>{n.body}</Text> : null}
          <Text style={{ fontSize: FS.sm - 1, color: t.muted, fontVariant: ['tabular-nums'] }}>{fmtTime(n.created_at, dl)}</Text>
        </View>
        {isUnread ? (
          <View testID="notification-unread" accessibilityLabel={tr('notify.bell.unread')} style={[styles.dot, { backgroundColor: calm ? t.text : accentText(t) }]} />
        ) : null}
      </Pressable>
    );
  }
}

type BellRow = ReturnType<typeof useNotifications>['data'][number];

/** Aufeinanderfolgende Einträge gleicher Art und gleichen Titels („Neue Meldung“ fünfmal) als eine Gruppe. */
function runs(items: BellRow[]): BellRow[][] {
  const out: BellRow[][] = [];
  for (const n of items) {
    const last = out[out.length - 1];
    if (last && last[0].type === n.type && last[0].title === n.title) last.push(n);
    else out.push([n]);
  }
  return out;
}

/**
 * „Minimalistisch“: eine Zeile „5 × Neue Meldung“ mit der neuesten Uhrzeit, fett, solange einer ungelesen ist; ein Tipp
 * klappt die einzelnen Einträge auf (sie markieren beim Öffnen wie sonst als gelesen).
 */
function BellGroup({ run, render }: { run: BellRow[]; render: (n: BellRow) => ReactNode }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const Icon = iconOf(run[0].type);
  const unread = run.some((n) => !n.read_at);
  return (
    <View testID="notification-group">
      <Pressable
        testID="notification-group-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? tr('notify.bell.groupHide') : tr('notify.bell.groupShow')}
        onPress={() => setOpen((o) => !o)}
        style={(s) => [styles.row, styles.rowCalm, { borderBottomColor: t.divider }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <View style={[styles.iconBox, styles.iconCalm]}>
          <Icon size={18} color={SIGNAL.has(run[0].type) ? t.signal : t.muted} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.lg - 1, lineHeight: 21, fontWeight: unread ? '900' : '500', color: t.text }}>
            {tr('notify.bell.groupTitle', { count: run.length, title: run[0].title })}
          </Text>
          <Text style={{ fontSize: FS.sm - 1, color: t.muted, fontVariant: ['tabular-nums'] }}>{fmtTime(run[0].created_at, dateLocale(locale))}</Text>
        </View>
        {open ? <ChevronUp size={18} color={t.muted} strokeWidth={2} /> : <ChevronDown size={18} color={t.muted} strokeWidth={2} />}
      </Pressable>
      {open ? <View style={{ paddingLeft: 36 }}>{run.map(render)}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: 720, width: '100%' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, borderRadius: RADIUS, borderBottomWidth: 1 },
  iconBox: { width: 36, height: 36, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  rowCalm: { backgroundColor: 'transparent', paddingHorizontal: 0, paddingVertical: 14, borderRadius: 0 },
  iconCalm: { width: 24, height: 24 },
  dot: { width: 10, height: 10, borderRadius: 2, marginTop: 6, flexShrink: 0 },
});
