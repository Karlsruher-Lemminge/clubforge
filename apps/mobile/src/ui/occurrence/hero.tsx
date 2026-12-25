/** Kopf der Terminseite: Titel und Zeit, in „Minimalistisch“ dazu die Gruppen auf der Farbe des Termins. */
import { dateLocale, fmtDay, fmtDayLong, fmtTime, lastDayOf, localDate } from '@clubforge/core';
import { View } from 'react-native';

import { eventGroups, type OccurrenceRow, useNowIso } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { daysBetween } from '../dates';
import { FAMILY, FS } from '../fonts';
import { Text } from '../kit';
import { useTheme } from '../theme';

export function OccurrenceHero({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const now = useNowIso(60_000);
  const days = daysBetween(localDate(now), localDate(o.start_at));
  const until = lastDayOf(o) ? tr('calendar.detail.untilDay', { day: fmtDay(o.end_at, dl), time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) });
  const state = now >= o.end_at ? tr('calendar.detail.past') : now >= o.start_at ? tr('calendar.detail.running') : null;
  const near = days === 0 ? tr('calendar.detail.headToday') : days === 1 ? tr('calendar.detail.headTomorrow') : null;
  const date = fmtDayLong(o.start_at, dl, 'always');
  // Unter „Heute“ und „Morgen“ das volle Datum, sonst, wie lange es noch hin ist
  const second = near ? [date, state].filter(Boolean).join(', ') : (state ?? tr('calendar.detail.inDays', { count: days }));
  const groups = eventGroups(o)
    .map((g) => g.name)
    .join(', ');
  const struck = o.cancelled_at ? 'line-through' : 'none';
  return (
    <View testID="occ-hero" style={{ gap: 4, paddingBottom: 4 }}>
      {calm && groups ? (
        <Text testID="occ-groups" style={{ fontSize: FS.sm, fontWeight: '700', color: t.mutedOnNavy }}>
          {groups}
        </Text>
      ) : null}
      <Text
        accessibilityRole="header"
        style={{ fontFamily: FAMILY.display, fontSize: calm ? FS.xxxl : 29, lineHeight: calm ? 40 : 34, color: t.onNavy, textDecorationLine: struck }}
      >
        {o.title}
      </Text>
      <Text testID="occ-when" style={{ fontSize: FS.lg, color: t.onNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck }}>
        <Text style={{ fontWeight: calm ? '900' : '700', color: t.onNavy }}>{`${near ?? date}, ${fmtTime(o.start_at, dl)}`}</Text>
        {` ${until}`}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.mutedOnNavy }}>{second}</Text>
    </View>
  );
}
