/** „Dein nächster Start“: Karte des nächsten zugesagten Termins. */
import { dateLocale, fmtTime } from '@clubforge/core';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { eventGroups, type UpcomingRow } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { attendanceLabel, dayWord, pressed, untilText } from '../calendar/parts';
import { FAMILY, FS } from '../fonts';
import { Check } from '../icons';
import { GroupChips, Tag, Text } from '../kit';
import { accentText, RADIUS, useTheme } from '../theme';

/**
 * Karte „Dein nächster Start“ (Auswahl in `HomeScreen`). Bewusst ohne Mitfahrt- und Strecken-Hinweis: die Terminseite hat
 * sie. „Minimalistisch“ ohne Fläche und ohne Vereinsfarbe.
 */
export function NextStart({ o, nowIso }: { o: UpcomingRow; nowIso: string }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const when = dayWord(tr, o.start_at, nowIso, fmtLocale);
  const accent = calm ? t.text : accentText(t);
  const groups = eventGroups(o);
  return (
    <Pressable
      testID="next-start"
      accessibilityRole="button"
      onPress={() => router.push(`/termin/${o.id}`)}
      style={(s) => [styles.next, calm ? styles.calm : { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }, ...pressed(t)(s as never)]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, flexShrink: 1 }}>
          {tr('calendar.home.nextStart', { when })}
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
        {calm ? (
          <Tag tone="chip" label={tr('calendar.home.youreIn')} />
        ) : (
          <View style={[styles.mark, { backgroundColor: t.primary }]}>
            <Check size={14} color={t.onPrimary} strokeWidth={3} />
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.onPrimary }}>{tr('calendar.home.youreIn')}</Text>
          </View>
        )}
        <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{attendanceLabel(tr, o)}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  calm: { paddingHorizontal: 0, paddingTop: 0 },
  next: { padding: 16, paddingTop: 14, borderRadius: RADIUS, gap: 6, maxWidth: 720 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 10, borderRadius: RADIUS },
});
