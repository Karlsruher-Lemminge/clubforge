/** Kalender in der Ansicht „Minimalistisch“ (F-DAR-04): Liste nach Tagen, Zeile, Kachel der Woche und Vorschau. */
import { seats, dateLocale, fmtTime, isoWeek, localDate, placeLabel, statusLabel } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { eventGroups, type UpcomingRow, useNowIso } from '../../data';
import { useGroupTone } from '../../group-tones';
import { useI18n } from '../../i18n';
import { CalmDayHead, CalmLine, CalmMark, CalmTile, occurrenceColor } from '../calm';
import { dayParts, daysBetween, untilStart } from '../dates';
import { type PreviewRow } from '../event-preview';
import { FS } from '../fonts';
import { Text } from '../kit';
import { useWidthClass } from '../layout';
import { useCompactPane, useSelectedOccurrence } from '../split';
import { useTheme } from '../theme';
import { weekMonday } from '../week-nav';
import { untilText } from './parts';

/**
 * Liste der Ansicht „Minimalistisch“ (F-DAR-04): je Tag ein Kopf mit großer Ziffer, darunter die Termine als farbige Zeilen.
 * Aufeinanderfolgende Tage ohne Termin stehen als eine leise Zeile da, ein neuer Wochenbeginn als schmale Trennzeile.
 * Ab Tablet steht der Tageskopf links neben den Terminen.
 */
export function CalmDays({ days }: { days: [string, { items: UpcomingRow[]; previews: PreviewRow[] }][] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const compact = useCompactPane();
  const side = useWidthClass() !== 'phone' && !compact;
  const opened = useSelectedOccurrence();
  const nowIso = useNowIso(60_000);
  const todayKey = localDate(nowIso);
  const thisWeek = isoWeek(todayKey);
  const out: ReactNode[] = [];
  let prevWeek = thisWeek.week;
  for (let i = 0; i < days.length; i++) {
    const [key, d] = days[i];
    const wk = isoWeek(key);
    if (wk.week !== prevWeek && i > 0) {
      const next = daysBetween(weekMonday(todayKey, 0), key) < 14;
      out.push(
        <Text key={`w-${key}`} testID={`calm-week-${key}`} style={[styles.calmWeek, { color: t.muted, borderTopColor: t.divider }]}>
          {next ? tr('calendar.calm.nextWeek') : tr('calendar.weekNav.kw', { week: wk.week })}
        </Text>,
      );
    }
    prevWeek = wk.week;
    const empty = !d.items.length && !d.previews.length;
    if (empty && key !== todayKey) {
      // Leere Tage derselben Woche zusammenfassen
      let j = i;
      while (j + 1 < days.length && !days[j + 1][1].items.length && !days[j + 1][1].previews.length && isoWeek(days[j + 1][0]).week === wk.week) j++;
      const short = (k: string) => {
        const p = dayParts(`${k}T12:00:00.000Z`, fmtLocale);
        return tr('calendar.calm.short', { weekday: p.weekdayShort, day: p.day });
      };
      const range = j === i ? short(key) : tr('calendar.calm.range', { from: short(key), to: short(days[j][0]) });
      out.push(
        <View key={key} testID={`day-free-${key}`} style={[styles.calmFree, side && { gap: 24 }]}>
          <Text style={{ minWidth: side ? 136 : 96, fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{range}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.weekNav.free')}</Text>
        </View>,
      );
      i = j;
      continue;
    }
    const p = dayParts(`${key}T12:00:00.000Z`, fmtLocale);
    const diff = daysBetween(todayKey, key);
    const line1 = diff === 0 ? tr('calendar.today') : diff === 1 ? tr('calendar.calm.tomorrow') : p.weekday;
    const line2 = diff <= 1 ? p.weekday : i === 0 || p.day === '1' ? p.month : undefined;
    out.push(
      <View key={key} testID={`day-${key}`} style={[styles.calmDay, side && { flexDirection: 'row', gap: 24, alignItems: 'flex-start' }]}>
        <View style={side ? { width: 136 } : null}>
          <CalmDayHead day={p.day} line1={line1} line2={line2} today={diff === 0} side={side} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
          {empty ? <Text style={{ fontSize: FS.sm, color: t.muted, paddingVertical: 4 }}>{tr('calendar.weekNav.free')}</Text> : null}
          {/* Vorschauen nach der Uhrzeit zwischen den eigenen Terminen */}
          {[...d.items.map((o) => ({ at: o.start_at, node: <CalmOccurrence key={o.id} o={o} nowIso={nowIso} opened={opened === o.id} /> })), ...d.previews.map((pr) => ({ at: pr.start_at, node: <CalmPreview key={pr.id} p={pr} opened={opened === pr.id} /> }))]
            .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
            .map((x) => x.node)}
        </View>
      </View>,
    );
  }
  return (
    <View testID="calm-days" style={{ maxWidth: side ? 860 : 720, width: '100%', gap: 22, paddingTop: 6 }}>
      {out}
    </View>
  );
}

/** Zeile eines Termins: Uhrzeit, Titel, darunter nur, was gerade zutrifft (bald, Ort, Plätze, Mindestzahl). */
export function CalmOccurrence({ o, nowIso, prefix = 'occ', opened }: { o: UpcomingRow; nowIso: string; prefix?: string; opened?: boolean }) {
  const tone = useGroupTone();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const color = occurrenceColor(o, tone);
  const now = new Date(nowIso).getTime();
  const soon =
    !cancelled && localDate(o.start_at) === localDate(nowIso) && new Date(o.end_at).getTime() > now && untilStart(o.start_at, o.end_at, now).kind !== 'days'
      ? untilText(tr, o, nowIso)
      : '';
  const places = !cancelled && (o.capacity || o.waitlist || o.min_participants) ? (seats(o, locale)?.text ?? '') : '';
  const sub = [soon, placeLabel(o, tr('calendar.video.name')) ?? '', places].filter(Boolean).join(', ');
  return (
    <CalmLine
      testID={`${prefix}-${o.id}`}
      current={opened}
      color={color}
      kind={cancelled || o.my_status === 'declined' ? 'quiet' : 'strong'}
      time={fmtTime(o.start_at, fmtLocale)}
      title={o.title}
      sub={sub}
      struck={cancelled}
      onPress={() => router.push(`/termin/${o.id}`)}
      mark={(ink, fill) => <CalmMark status={o.my_status} waitlistPos={o.my_waitlist_pos} pending={o.pending > 0} cancelled={cancelled} ink={ink} fill={fill} />}
    />
  );
}

/**
 * Termin in der Woche am Desktop („Minimalistisch“): Fläche in der Gruppenfarbe. In der schmalen Spalte nur Marken ohne
 * Wort; „Nicht dabei“ und Absage zeigt der Rahmen statt der Fläche, ausgeschrieben im Screenreader-Text.
 */
export function CalmWeekItem({ o }: { o: UpcomingRow }) {
  const tone = useGroupTone();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!o.cancelled_at;
  const time = fmtTime(o.start_at, fmtLocale);
  const status = cancelled ? null : o.my_status;
  const place = placeLabel(o, tr('calendar.video.name'));
  const label = [time, o.title, place, status ? statusLabel(status, locale) : null].filter(Boolean).join(', ');
  return (
    <CalmTile
      testID={`week-item-${o.id}`}
      color={occurrenceColor(o, tone)}
      kind={cancelled || o.my_status === 'declined' ? 'quiet' : 'strong'}
      accessibilityLabel={label}
      time={time}
      title={o.title}
      sub={place}
      struck={cancelled}
      onPress={() => router.push(`/termin/${o.id}`)}
      mark={status && status !== 'declined' ? (ink, fill) => <CalmMark status={status} waitlistPos={o.my_waitlist_pos} ink={ink} fill={fill} /> : undefined}
    />
  );
}

/** Vorschau eines Termins anderer Gruppen (Migration 0032): gestrichelt, mit den Gruppen, Tippen öffnet die Vorschau. */
function CalmPreview({ p, opened }: { p: PreviewRow; opened?: boolean }) {
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!p.cancelled_at;
  const names = eventGroups(p)
    .map((g) => g.name)
    .join(', ');
  return (
    <CalmLine
      testID={`preview-${p.id}`}
      current={opened}
      kind="preview"
      color={null}
      time={p.all_day ? tr('calendar.allDay') : fmtTime(p.start_at, fmtLocale)}
      title={p.title}
      sub={[cancelled ? tr('calendar.previewCancelled') : tr('calendar.preview'), names].filter(Boolean).join(', ')}
      struck={cancelled}
      onPress={() => router.push(`/vorschau/${p.id}`)}
    />
  );
}

const styles = StyleSheet.create({
  calmDay: { gap: 10 },
  calmFree: { flexDirection: 'row', alignItems: 'baseline', gap: 12, paddingVertical: 2 },
  calmWeek: { paddingTop: 8, borderTopWidth: 1, fontSize: FS.sm, fontWeight: '700' },
});
