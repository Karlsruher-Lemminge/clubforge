/** Zeit des Termins unter dem Titel im Seitenkopf, dazu, ob er läuft oder vorbei ist. */
import { dateLocale, fmtNear, fmtTime, fmtWhen, lastDayOf } from '@clubforge/core';

import { type OccurrenceRow, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { FS } from '../fonts';
import { CONTROL_TEXT_MAX, Text } from '../kit';
import { useTheme } from '../theme';

/** Zeile unter dem Titel; eigene Komponente, weil die Farben des Kopfs (`NavyHeader`) erst innerhalb gelten. */
export function HeaderWhen({ children, struck, testID }: { children: string; struck?: boolean; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.mutedOnNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck ? 'line-through' : 'none' }}>
      {children}
    </Text>
  );
}

export function OccurrenceWhen({ o }: { o: OccurrenceRow }) {
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const now = useNowIso(60_000);
  const at = new Date(now);
  const until = lastDayOf(o) ? tr('calendar.detail.untilDay', { day: fmtNear(o.end_at, dl, at), time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) });
  const state = now >= o.end_at ? tr('calendar.detail.past') : now >= o.start_at ? tr('calendar.detail.running') : null;
  const when = o.all_day ? [fmtNear(o.start_at, dl, at), lastDayOf(o) ? tr('calendar.detail.untilOnly', { day: fmtNear(o.end_at, dl, at) }) : tr('calendar.allDay')].join(', ') : `${fmtWhen(o.start_at, dl, at)} ${until}`;
  return (
    <HeaderWhen testID="occ-when" struck={!!o.cancelled_at}>
      {[when, state].filter(Boolean).join(', ')}
    </HeaderWhen>
  );
}
