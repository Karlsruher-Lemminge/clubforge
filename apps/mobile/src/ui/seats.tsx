/** Belegung als Balken mit Text (core `seats`): grün, gelb bis zur Mindestzahl (Strich), grau wenn voll. */
import { type Seats } from '@clubforge/core';
import { View } from 'react-native';

import { FS } from './fonts';
import { CONTROL_TEXT_MAX, Text } from './kit';
import { useTheme } from './theme';

export function SeatsBar({ a, wide = false }: { a: Seats; wide?: boolean }) {
  const t = useTheme();
  if (!a.bar) return null;
  const h = wide ? 10 : 6;
  const color = a.tone === 'short' ? t.maybeInk : a.tone === 'full' ? t.muted : t.going;
  return (
    <View testID="seats-bar" aria-hidden importantForAccessibility="no-hide-descendants" style={{ width: wide ? '100%' : 64, height: h, borderRadius: h / 2, backgroundColor: t.rail, flexShrink: 0 }}>
      <View style={{ width: `${a.bar.fill * 100}%`, height: h, borderRadius: h / 2, backgroundColor: color }} />
      {a.bar.mark !== null ? <View style={{ position: 'absolute', left: `${a.bar.mark * 100}%`, top: -3, bottom: -3, width: 2, backgroundColor: t.text }} /> : null}
    </View>
  );
}

/** Zeile in Listen; ohne Grenzen steht die Zahl schon in der Zeile darüber. */
export function SeatsLine({ a }: { a: Seats | null }) {
  const t = useTheme();
  if (!a?.bar) return null;
  return (
    <View testID="seats" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 1 }}>
      <SeatsBar a={a} />
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexShrink: 1, fontSize: FS.sm, lineHeight: 19, fontWeight: a.tone === 'plain' ? '400' : '700', color: a.tone === 'short' ? t.maybeInk : t.muted }}>{a.text}</Text>
    </View>
  );
}
