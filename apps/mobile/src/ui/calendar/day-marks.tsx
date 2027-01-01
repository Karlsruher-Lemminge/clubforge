/** Was an einem Tag los ist, unter der Zahl des Tags: ein Punkt je Termin, ab fünf die Anzahl. */
import { StyleSheet, View } from 'react-native';

import { occurrenceColors, type UpcomingRow } from '../../data';
import { useGroupTone } from '../../group-tones';
import { FS } from '../fonts';
import { Text } from '../kit';
import { useTheme } from '../theme';

/** So viele Punkte passen in die schmalste Spalte; mehr zählt niemand auf einen Blick */
const DOTS = 4;

/** `previews`: Termine anderer Gruppen, als Ring. `ink`: eine Farbe für alles, auf dunklem Grund. */
export function DayMarks({ items, previews = 0, ink, small }: { items: UpcomingRow[]; previews?: number; ink?: string; small?: boolean }) {
  const t = useTheme();
  const tone = useGroupTone();
  const count = items.length + previews;
  if (count > DOTS)
    return (
      <View style={styles.dots}>
        {/* Feste Höhe wie die Punkte, der Tag steht mit der Anzahl im Screenreader-Text */}
        <Text maxFontSizeMultiplier={1} style={[styles.count, { color: ink ?? t.text }]}>{count}</Text>
      </View>
    );
  const size = small ? styles.small : styles.dot;
  return (
    <View style={styles.dots}>
      {items.map((o) => (
        <View key={o.id} style={[size, { backgroundColor: ink ?? occurrenceColors(o, tone)[0] ?? t.muted }]} />
      ))}
      {Array.from({ length: previews }, (_, i) => (
        <View key={i} style={[size, { borderWidth: 1, borderColor: t.muted }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  // So hoch wie die Zahl, damit alle Tage gleich hoch bleiben
  dots: { flexDirection: 'row', gap: 3, height: 11, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 6, height: 6, borderRadius: 1 },
  small: { width: 4, height: 4, borderRadius: 1 },
  count: { lineHeight: 11, fontSize: FS.xs - 1, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
