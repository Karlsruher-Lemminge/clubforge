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
    <Text testID={testID} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: t.onNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck ? 'line-through' : 'none' }}>
      {children}
    </Text>
  );
}

const BYDAY = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** „Jeden Dienstag und Donnerstag“; alles andere als wöchentlich bleibt „Teil einer Terminserie“. */
export function useSeriesText(o: OccurrenceRow): string {
  const { t: tr, locale } = useI18n();
  const p = Object.fromEntries((o.rrule ?? '').split(';').map((x) => x.split('=') as [string, string]));
  if (p.FREQ !== 'WEEKLY' || Number(p.INTERVAL ?? 1) !== 1) return tr('calendar.seriesPart');
  const name = (at: string) => new Intl.DateTimeFormat(dateLocale(locale), { weekday: 'long', timeZone: 'Europe/Berlin' }).format(new Date(at));
  // 5. Januar 2026 ist ein Montag
  const days = (p.BYDAY ?? '').split(',').map((d) => BYDAY.indexOf(d)).filter((i) => i >= 0).sort((a, b) => a - b).map((i) => name(`2026-01-${String(5 + i).padStart(2, '0')}T12:00:00.000Z`));
  const list = days.length ? days : [name(o.start_at)];
  if (list.length === 7) return tr('calendar.seriesDaily');
  return tr('calendar.seriesWeekly', { days: list.length > 1 ? tr('calendar.seriesAnd', { first: list.slice(0, -1).join(', '), last: list[list.length - 1] }) : list[0] });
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
