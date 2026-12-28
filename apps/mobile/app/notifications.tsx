/**
 * Glocke: Benachrichtigungen in der App (F-NOT-01). Oben, was auf eine Entscheidung wartet, darunter die Tage; Gleiches
 * steht gebündelt mit Anzahl und lässt sich öffnen (`arrangeBell` in core). Antippen markiert gelesen und öffnet das Ziel.
 */
import { arrangeBell, needsReview, type BellBundle, dateLocale, fmtDayLong, fmtTerms, fmtTime, localDate, markAllNotificationsRead, markNotificationsRead } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import * as L from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useIsClubAdmin, useNotifications, useUnreadNotifications } from '../src/data';
import { useI18n } from '../src/i18n';
import { useReviews } from '../src/reviews';
import { useMe } from '../src/session';
import { FS } from '../src/ui/fonts';
import { Bell as BellIcon, CalendarDays, Car, ChevronDown, ChevronRight, ChevronUp, Flag, type IconType, ListChecks, MessageCircle, Newspaper, Users, Wrench } from '../src/ui/icons';
import { Badge, Button, EmptyState, Group, IconButton, Screen, ScreenHeader, Section, Text } from '../src/ui/kit';
import { focusRing, markInk, RADIUS, useTheme } from '../src/ui/theme';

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

type BellRow = ReturnType<typeof useNotifications>['data'][number];
type PressState = { pressed: boolean; focused?: boolean };

export default function Bell() {
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data, isLoading } = useNotifications();
  const unread = useUnreadNotifications();
  const clubAdmin = useIsClubAdmin();
  const terms = useAllTerms();
  const dl = dateLocale(locale);
  const open = useReviews(useMemo(() => data.some(needsReview), [data]));
  const { waiting, days } = useMemo(() => arrangeBell(data, { clubAdmin, open }), [data, clubAdmin, open]);
  const today = localDate(new Date().toISOString());
  const yesterday = localDate(new Date(Date.now() - 86_400_000).toISOString());
  const readAll = (
    <Button testID="notifications-read-all" kind="ghost" label={tr('notify.bell.markAllShort')} a11yLabel={tr('notify.bell.markAll')} disabled={unread === 0} onPress={() => void markAllNotificationsRead(db, me)} />
  );
  return (
    <Screen testID="bell">
      <ScreenHeader
        title={tr('nav.notifications')}
        actions={<IconButton testID="notification-settings" icon={Sliders} label={tr('notify.bell.settings')} onPress={() => router.push('/profile/notifications')} />}
      />
      <View style={styles.wrap}>
        {!isLoading && data.length === 0 ? <EmptyState icon={BellIcon} title={tr('notify.bell.emptyTitle')}>{tr('notify.bell.empty', { events: terms.event.other })}</EmptyState> : null}
        {waiting.length ? (
          <Section testID="bell-waiting" title={tr('notify.bell.waiting')} action={days.length ? undefined : readAll}>
            <Group>
              {waiting.map((b) => (
                <Task key={b.key} bundle={b} />
              ))}
            </Group>
          </Section>
        ) : null}
        {days.map(({ day, bundles }, i) => (
          <Section
            key={day}
            testID={`bell-day-${day}`}
            title={day === today ? tr('notify.bell.today') : day === yesterday ? tr('notify.bell.yesterday') : fmtDayLong(bundles[0].latest.created_at, dl, 'other')}
            action={i === 0 ? readAll : undefined}
          >
            <View>
              {bundles.map((b) => (
                <Bundle key={b.key} bundle={b} />
              ))}
            </View>
          </Section>
        ))}
      </View>
    </Screen>
  );
}

/** Worum es geht, eine kurze Zeile: bei Meldungen, was schon zu lange liegt, sonst das Neueste. */
function taskLine(b: BellBundle<BellRow>, tr: ReturnType<typeof useI18n>['t']): string | null {
  if (b.title && b.overdue) return tr(b.overdue === b.count ? 'notify.bell.overdueAll' : 'notify.bell.overdue', { count: b.overdue });
  return b.latest.body || (b.title ? b.latest.title : null);
}

/**
 * Eine Aufgabe unter „Wartet auf dich“: eine Zeile mit Zahl, die dorthin führt, wo sie sich erledigen lässt. Ohne
 * gemeinsames Ziel klappt sie auf.
 */
function Task({ bundle: b }: { bundle: BellBundle<BellRow> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const terms = useAllTerms();
  const [open, setOpen] = useState(false);
  const many = b.items.length > 1;
  const expands = many && !b.target;
  const go = () => {
    void markNotificationsRead(db, b.items.map((n) => n.id));
    if (b.target) router.push(b.target as never);
  };
  const Icon = iconOf(b.type);
  const Chevron = expands ? (open ? ChevronUp : ChevronDown) : ChevronRight;
  const line = taskLine(b, tr);
  return (
    <View testID={many ? 'notification-group' : undefined}>
      <Pressable
        testID={!many ? 'notification' : expands ? 'notification-group-toggle' : 'notification-group-open'}
        accessibilityRole="button"
        aria-expanded={expands ? open : undefined}
        accessibilityHint={expands ? tr(open ? 'notify.bell.groupHide' : 'notify.bell.groupShow') : undefined}
        onPress={expands ? () => setOpen((o) => !o) : go}
        style={(s) => [styles.task, (s as PressState).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <View style={[styles.iconBox, { backgroundColor: t.surface2 }]}>
          <Icon size={18} color={t.text} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.lg - 1, lineHeight: 21, fontWeight: '700', color: t.text }}>
            {b.title ? fmtTerms(tr(b.title.key, b.title.vars), terms.group, terms) : b.latest.title}
          </Text>
          {line ? <Text numberOfLines={2} style={{ fontSize: FS.sm, lineHeight: 19, color: b.title && b.overdue ? t.signal : t.muted }}>{line}</Text> : null}
        </View>
        <Badge testID="notification-unread" count={b.count} />
        <Chevron size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
      {open && expands ? <Single items={b.items} /> : null}
    </View>
  );
}

/** Die Einträge eines geöffneten Bündels */
function Single({ items }: { items: BellRow[] }) {
  const t = useTheme();
  return (
    <View style={[styles.inner, { borderTopColor: t.divider }]}>
      {items.map((n) => (
        <Bundle key={n.id} bundle={{ key: n.id, type: n.type, items: [n], latest: n, unread: n.read_at ? 0 : 1, count: 1, overdue: 0, title: null, target: n.target_url }} />
      ))}
    </View>
  );
}

/**
 * Ein Bündel oder ein einzelner Eintrag eines Tages. Haben alle dasselbe Ziel, führt die Zeile dorthin und der Pfeil
 * daneben öffnet das Bündel; sonst öffnet es die Zeile selbst.
 */
function Bundle({ bundle: b }: { bundle: BellBundle<BellRow> }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const terms = useAllTerms();
  const [open, setOpen] = useState(false);
  const many = b.items.length > 1;
  const go = () => {
    void markNotificationsRead(db, b.items.map((n) => n.id));
    if (b.target) router.push(b.target as never);
  };
  const toggle = () => setOpen((o) => !o);
  const expands = many && !b.target;
  const time = fmtTime(b.latest.created_at, dateLocale(locale));
  const Icon = iconOf(b.type);
  const signal = SIGNAL.has(b.type);
  const Chevron = open ? ChevronUp : ChevronDown;
  const chevron = <Chevron size={18} color={t.muted} strokeWidth={2} />;
  const text = many ? tr('notify.bell.latest', { time, text: b.latest.body || b.latest.title }) : b.latest.body;
  const press = (s: PressState) => [s.focused && focusRing(t), s.pressed && { opacity: 0.8 }];
  return (
    <View testID={many ? 'notification-group' : undefined} style={{ borderBottomWidth: 1, borderBottomColor: t.divider }}>
      <View style={styles.line}>
        <Pressable
          testID={!many ? 'notification' : expands ? 'notification-group-toggle' : 'notification-group-open'}
          accessibilityRole="button"
          aria-expanded={expands ? open : undefined}
          accessibilityHint={expands ? tr(open ? 'notify.bell.groupHide' : 'notify.bell.groupShow') : undefined}
          onPress={expands ? toggle : go}
          style={(s) => [styles.row, press(s as PressState)]}
        >
          <View style={[styles.iconBox, { backgroundColor: t.surface2 }, signal && { borderWidth: 1, borderColor: t.signal }]}>
            <Icon size={18} color={signal ? t.signal : t.text} strokeWidth={2} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: FS.lg - 1, lineHeight: 21, fontWeight: b.unread ? '700' : '500', color: t.text }}>
              {b.title ? fmtTerms(tr(b.title.key, b.title.vars), terms.group, terms) : b.latest.title}
            </Text>
            {text ? <Text style={{ fontSize: FS.md - 1, lineHeight: 20, color: t.muted }}>{text}</Text> : null}
            {many && b.unread > 0 && b.unread < b.items.length ? (
              <Text style={{ fontSize: FS.sm, color: t.text }}>{tr('notify.bell.someUnread', { count: b.unread })}</Text>
            ) : null}
          </View>
          <View style={styles.side}>
            {many ? null : <Text style={{ fontSize: FS.sm, color: t.muted, fontVariant: ['tabular-nums'] }}>{time}</Text>}
            {b.unread ? <View testID="notification-unread" role="img" aria-label={tr('notify.bell.unread')} style={[styles.dot, { backgroundColor: markInk(t) }]} /> : null}
          </View>
          {expands ? chevron : null}
        </Pressable>
        {many && !expands ? (
          <Pressable
            testID="notification-group-toggle"
            accessibilityRole="button"
            accessibilityLabel={tr(open ? 'notify.bell.groupHide' : 'notify.bell.groupShow')}
            aria-expanded={open}
            onPress={toggle}
            style={(s) => [styles.toggle, press(s as PressState)]}
          >
            {chevron}
          </Pressable>
        ) : null}
      </View>
      {open && many ? <Single items={b.items} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { maxWidth: 720, width: '100%', gap: 20 },
  task: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 14 },
  line: { flexDirection: 'row', alignItems: 'flex-start' },
  row: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderRadius: RADIUS },
  side: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 21, flexShrink: 0 },
  toggle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS, marginRight: -10 },
  inner: { paddingLeft: 24, borderTopWidth: 1 },
  iconBox: { width: 36, height: 36, borderRadius: RADIUS + 3, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  dot: { width: 10, height: 10, borderRadius: 2, flexShrink: 0 },
});
