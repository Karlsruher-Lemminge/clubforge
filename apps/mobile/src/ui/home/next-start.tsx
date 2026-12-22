/** „Dein nächster Start“: Karte des nächsten zugesagten Termins. */
import { dateLocale, fmtTime } from '@clubforge/core';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { eventGroups, type UpcomingRow, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { attendanceLabel, dayWord, pressed, StatusTag, untilText } from '../calendar/parts';
import { FAMILY, FS } from '../fonts';
import { Check } from '../icons';
import { GroupChips, Text } from '../kit';
import { accentText, RADIUS, useTheme } from '../theme';

/**
 * Karte „Dein nächster Start“: der nächste Termin mit eigener Zusage „Dabei“, der noch nicht vorbei ist. Ohne Zusage im
 * Zeitraum der nächste sichtbare Termin, auf den ich nicht abgesagt habe („Als Nächstes“). Abgesagte Termine zählen nicht.
 * Ohne passenden Termin entfällt die Karte. Bewusst ohne Mitfahrt- und Strecken-Hinweis: die Zeile in der Liste hat sie.
 */
export function NextStart({ rows }: { rows: UpcomingRow[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const nowIso = useNowIso(60_000);
  const nowMs = new Date(nowIso).getTime();
  const live = rows.filter((o) => !o.cancelled_at && new Date(o.end_at).getTime() > nowMs);
  const o = live.find((r) => r.my_status === 'going') ?? live.find((r) => r.my_status !== 'declined');
  if (!o) return null;
  const mine = o.my_status === 'going';
  const when = dayWord(tr, o.start_at, nowIso, fmtLocale);
  const accent = accentText(t);
  const groups = eventGroups(o);
  return (
    <Pressable
      testID="next-start"
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.next, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }, ...pressed(t)(s as never)]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, flexShrink: 1 }}>
          {mine ? tr('calendar.home.nextStart', { when }) : tr('calendar.home.upNext', { when })}
        </Text>
        <Text testID="next-start-until" style={{ fontSize: FS.md - 1, fontWeight: '700', color: accent }}>
          {untilText(tr, o, nowIso)}
        </Text>
      </View>
      {/* Reicht der Platz neben der großen Uhrzeit nicht (breite Schrift, „Gut lesbar“), rutscht der Titel darunter */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 14, rowGap: 4 }}>
        <Text numberOfLines={1} style={{ fontFamily: FAMILY.display, fontSize: 76, lineHeight: 72, color: accent, letterSpacing: -1, fontVariant: ['tabular-nums'] }}>
          {fmtTime(o.start_at, fmtLocale)}
        </Text>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0, gap: 2, paddingBottom: 4 }}>
          <Text numberOfLines={2} style={{ fontSize: FS.xl, fontWeight: '700', lineHeight: 25, color: t.text }}>
            {o.title}
          </Text>
          {o.location ? (
            <Text numberOfLines={1} style={{ fontSize: FS.md - 1, color: t.muted }}>
              {o.location}
            </Text>
          ) : groups.length ? (
            <GroupChips groups={groups} />
          ) : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
        {mine ? (
          <View style={[styles.mark, { backgroundColor: t.primary }]}>
            <Check size={14} color={t.onPrimary} strokeWidth={3} />
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.onPrimary }}>{tr('calendar.home.youreIn')}</Text>
          </View>
        ) : o.my_status ? (
          <StatusTag o={o} plain />
        ) : null}
        <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{attendanceLabel(tr, o)}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  next: { padding: 16, paddingTop: 14, borderRadius: RADIUS, gap: 6, maxWidth: 720 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 10, borderRadius: RADIUS },
});
