import { useState } from 'react';
import { View } from 'react-native';

import { Search } from './icons';
import { TextInput } from './kit';
import { CARD_RADIUS, focusRing, markInk, useTheme } from './theme';

/** Suchfeld mit Lupe; die Beschriftung liest nur der Screenreader (Entwurf: verstecktes Label). */
export function SearchField({ testID, value, onChange, label, placeholder }: { testID: string; value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, borderRadius: CARD_RADIUS, borderWidth: 1, backgroundColor: t.surface },
        { borderColor: focused ? markInk(t) : t.border },
        focused && focusRing(t),
      ]}
    >
      <Search size={20} color={t.muted} strokeWidth={2} />
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.faint}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[{ flex: 1, minWidth: 0, minHeight: 46, fontSize: 17, color: t.text }, { outlineStyle: 'none' } as object]}
      />
    </View>
  );
}
