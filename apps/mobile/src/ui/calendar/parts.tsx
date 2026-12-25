/** Gemeinsames der Kalenderansichten und der Startseite: Zeitwörter, eigene Antwort, Hinweis auf Tage vor dem Sync-Fenster. */
import { answerWord, fmtDayLong, localDate } from '@clubforge/core';

import { type ArchiveState } from '../../archive';
import { useAllTerms } from '../../club-config';
import { type UpcomingRow } from '../../data';
import { useI18n } from '../../i18n';
import { dayParts, daysBetween, untilStart } from '../dates';
import { FS } from '../fonts';
import { AnswerMark, Text } from '../kit';
import { focusRing, type Theme, useTheme } from '../theme';

export const DAY = 86_400_000;

/** Filter des Kalenders: alle, eigene Zusagen und Fahrten, ohne eigene Antwort. */
export type CalendarOnly = 'all' | 'mine' | 'open';
/** Welche Termine der Filter zeigt; `null` alle. */
export type OccurrenceFilter = ((o: UpcomingRow) => boolean) | null;

type Tr = ReturnType<typeof useI18n>['t'];

/** Gedrückt und Fokus (Web) wie die Bausteine im Kit. */
export const pressed = (t: Theme) => (s: { pressed: boolean; focused?: boolean }) => [s.focused ? focusRing(t) : null, s.pressed ? { opacity: 0.8 } : null];

/** „heute“, „morgen“, Wochentag (bis in 6 Tagen) oder das Datum. */
export function dayWord(tr: Tr, iso: string, nowIso: string, fmtLocale: string): string {
  const diff = daysBetween(localDate(nowIso), localDate(iso));
  if (diff <= 0) return tr('calendar.home.todayWord');
  if (diff === 1) return tr('calendar.home.tomorrowWord');
  if (diff < 7) return dayParts(iso, fmtLocale).weekday;
  return fmtDayLong(iso, fmtLocale, 'other');
}

export function untilText(tr: Tr, o: UpcomingRow, nowIso: string): string {
  const u = untilStart(o.start_at, o.end_at, new Date(nowIso).getTime());
  if (u.kind === 'running') return tr('calendar.home.running');
  if (u.kind === 'minutes') return tr('calendar.home.inMinutes', { count: u.count });
  if (u.kind === 'hours') return tr('calendar.home.inHours', { count: u.count });
  return tr('calendar.home.inDays', { count: u.count });
}

export function attendanceLabel(tr: Tr, o: UpcomingRow): string {
  const count = (o.going ?? 0) + (o.guests ?? 0);
  const going = o.capacity ? tr('calendar.goingOf', { count, capacity: o.capacity }) : tr('calendar.goingCount', { count });
  if (!o.waitlist) return going;
  return tr('calendar.goingWithWaitlist', { going, waitlist: o.waitlist });
}

/**
 * Rechts in der Zeile und unten in der Wochenkachel: die eigene Antwort in Worten, „Antworten“, solange eine fehlt und noch
 * möglich ist, sonst Absage oder ausstehendes Senden.
 */
export function MyStatus({ o, now, size = FS.sm }: { o: UpcomingRow; now: string; size?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const word = (testID: string, label: string, color: string) => (
    <Text testID={testID} style={{ fontSize: size, fontWeight: '700', color }}>
      {label}
    </Text>
  );
  if (o.pending > 0) return word('pill-pending', tr('calendar.sending'), t.muted);
  if (o.cancelled_at) return word('pill-cancelled', tr('calendar.cancelled'), t.danger);
  const answer = o.archived ? (o.my_status ?? 'none') : answerWord(o, now);
  if (answer === 'none') return null;
  return <AnswerMark testID={`pill-${answer}`} status={o.my_status} waitlistPos={o.my_waitlist_pos} ask={answer === 'open'} size={size} />;
}

/** Zeile über Termintagen vor dem Sync-Fenster: lädt, nur mit Verbindung oder Fehler; geladen nichts. */
export function ArchiveNote({ state }: { state: ArchiveState }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  if (state === 'none' || state === 'ready') return null;
  return (
    <Text testID={`archive-${state}`} accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: state === 'error' ? t.danger : t.muted, maxWidth: 720 }}>
      {tr(`calendar.archive.${state}`, { events: E.other })}
    </Text>
  );
}
