/**
 * Termin, der nicht auf dem Gerät liegt (älter als das Sync-Fenster, Suchtreffer, Link): online vom Server gelesen
 * (archive.ts) und nur zum Nachlesen gezeigt, ohne Zusage, Chat und Anhänge. Gibt es ihn nicht oder darf ich ihn nicht
 * sehen, bleibt es bei der allgemeinen Erklärung (`NotVisibleEvent`).
 */
import { dateLocale, fmtDay, fmtDayLong, fmtTime, localDate, statusLabel } from '@clubforge/core';
import { View } from 'react-native';

import { useArchivedOccurrence } from '../archive';
import { useAllTerms } from '../club-config';
import { eventGroups } from '../data';
import { useI18n } from '../i18n';
import { NotVisibleEvent } from './calendar-groups';
import { FAMILY, FS } from './fonts';
import { History, MapPin } from './icons';
import { Body, EmptyState, GroupChips, Loading, Screen, StatusPill, Tag, Text } from './kit';
import { useTheme } from './theme';

export function ArchivedOccurrenceView({ id }: { id: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const E = useAllTerms().event;
  const { occurrence: o, state } = useArchivedOccurrence(id, true);
  if (state === 'loading') return <Loading label={tr('common.loading')} />;
  if (state === 'missing') return <NotVisibleEvent />;
  if (!o) return <EmptyState testID={`archive-detail-${state}`}>{tr(state === 'offline' ? 'calendar.archive.detailOffline' : 'calendar.archive.error', { events: E.other })}</EmptyState>;
  const sameDay = localDate(o.start_at) === localDate(o.end_at);
  const until = sameDay ? tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.untilDay', { day: fmtDay(o.end_at, dl), time: fmtTime(o.end_at, dl) });
  const groups = eventGroups({ groups: JSON.stringify(o.groups ?? []) });
  const count = o.going + o.guests;
  return (
    <Screen>
      <View testID="archived-occurrence" style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <History size={15} color={t.muted} strokeWidth={2} />
          <Text testID="archived-note" style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('calendar.archive.note')}
          </Text>
        </View>
        <GroupChips testID="occ-groups" groups={groups} />
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: t.text }}>
          {o.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
          <Text
            style={{
              fontFamily: FAMILY.display,
              fontSize: 48,
              lineHeight: 48,
              color: t.muted,
              fontVariant: ['tabular-nums'],
              textDecorationLine: o.cancelled_at ? 'line-through' : 'none',
            }}
          >
            {fmtTime(o.start_at, dl)}
          </Text>
          <View style={{ paddingBottom: 2, flexShrink: 1 }}>
            <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{fmtDayLong(o.start_at, dl)}</Text>
            <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{until}</Text>
          </View>
        </View>
        {o.cancelled_at ? (
          <View style={{ alignSelf: 'flex-start' }}>
            <StatusPill label={o.cancel_reason ? tr('calendar.cancelledReason', { reason: o.cancel_reason }) : tr('calendar.cancelled')} color={t.danger} />
          </View>
        ) : null}
        {o.location ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 }}>
            <MapPin size={18} color={t.muted} strokeWidth={2} />
            <Text style={{ flex: 1, fontSize: FS.md, color: t.text }}>{o.location}</Text>
          </View>
        ) : null}
        {o.description ? <Body style={{ marginTop: 4 }}>{o.description}</Body> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
          {o.my_status ? <Tag testID={`archived-status-${o.my_status}`} tone={o.my_status === 'going' ? 'chip' : 'outline'} label={statusLabel(o.my_status, locale)} /> : null}
          {count && !o.cancelled_at ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.goingCount', { count })}</Text> : null}
        </View>
      </View>
    </Screen>
  );
}
