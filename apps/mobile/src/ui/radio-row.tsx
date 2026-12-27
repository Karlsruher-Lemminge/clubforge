/** Wahl in einem Blatt: Zeilen mit Kreis in einer Karte (`Group` mit `accessibilityRole="radiogroup"` außen herum). */
import { Pressable, View } from 'react-native';

import { FS } from './fonts';
import { Text } from './kit';
import { focusRing, useTheme } from './theme';

export function RadioRow({ testID, label, help, on, disabled, onPress }: { testID: string; label: string; help?: string; on: boolean; disabled?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ checked: on, disabled }}
      aria-checked={on}
      disabled={disabled}
      onPress={onPress}
      style={(s) => [
        { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 8, paddingHorizontal: 14 },
        on && { backgroundColor: t.surface2 },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <View style={[{ width: 20, height: 20, borderRadius: 10, flexShrink: 0 }, on ? { borderWidth: 6, borderColor: t.text } : { borderWidth: 2, borderColor: t.faint }]} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: on ? '700' : '400', color: t.text }}>{label}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
      </View>
    </Pressable>
  );
}
