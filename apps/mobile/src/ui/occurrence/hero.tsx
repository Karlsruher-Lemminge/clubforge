/** Kopf der Terminseite: Titel und Zeit. */
import { dateLocale, fmtDay, fmtDayLong, fmtTime, lastDayOf, localDate } from '@clubforge/core';
import { View } from 'react-native';

import { type OccurrenceRow, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { daysBetween } from '../dates';
import { FAMILY, FS } from '../fonts';
import { CHROME_TEXT_MAX, Text } from '../kit';
import { useTheme } from '../theme';

export function OccurrenceHero({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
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
  const struck = o.cancelled_at ? 'line-through' : 'none';
  return (
    <View testID="occ-hero" style={{ gap: 4, paddingBottom: 4 }}>
      <Text
        accessibilityRole="header"
        // Der Kopf steht fest: Unbegrenzt füllte er bei der größten Schrift den Bildschirm, die Antwort war nicht erreichbar
        maxFontSizeMultiplier={CHROME_TEXT_MAX}
        style={{ fontFamily: FAMILY.display, fontSize: 29, lineHeight: 34, color: t.onNavy, textDecorationLine: struck }}
      >
        {o.title}
      </Text>
      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} testID="occ-when" style={{ fontSize: FS.lg, color: t.onNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck }}>
        <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontWeight: '700', color: t.onNavy }}>{`${near ?? date}, ${fmtTime(o.start_at, dl)}`}</Text>
        {` ${until}`}
      </Text>
      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.mutedOnNavy }}>{second}</Text>
    </View>
  );
}
