/** Kleine UI-Bausteine. Bildschirme bauen nur hieraus und aus RN-Grundelementen. */
import { avatarColor } from '@clubforge/core';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, type TextStyle, View, type ViewStyle } from 'react-native';

import { FONT, useTheme } from './theme';

export function Screen({ children, scroll = true, testID }: { children: ReactNode; scroll?: boolean; testID?: string }) {
  const t = useTheme();
  const inner = <View style={styles.inner}>{children}</View>;
  return scroll ? (
    <ScrollView testID={testID} style={{ backgroundColor: t.bg }} contentContainerStyle={styles.scroll}>
      {inner}
    </ScrollView>
  ) : (
    <View testID={testID} style={[styles.fill, { backgroundColor: t.bg }]}>
      {inner}
    </View>
  );
}

export function Title({ children, style, testID }: { children: ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  return <Text testID={testID} style={[styles.title, FONT.heading, { color: t.text }, style]}>{children}</Text>;
}

export function Muted({ children, style, testID, numberOfLines }: { children: ReactNode; style?: TextStyle; testID?: string; numberOfLines?: number }) {
  const t = useTheme();
  return <Text testID={testID} numberOfLines={numberOfLines} style={[{ color: t.muted, fontSize: 14 }, style]}>{children}</Text>;
}

export function Body({ children, style, testID }: { children: ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  return <Text testID={testID} style={[{ color: t.text, fontSize: 16, lineHeight: 22 }, style]}>{children}</Text>;
}

export function Card({ children, style, onPress, testID }: { children: ReactNode; style?: ViewStyle; onPress?: () => void; testID?: string }) {
  const t = useTheme();
  const base = [styles.card, { backgroundColor: t.surface, borderColor: t.border }, style];
  if (!onPress) return <View testID={testID} style={base}>{children}</View>;
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" style={({ pressed }) => [base, pressed && { opacity: 0.85 }]}>
      {children}
    </Pressable>
  );
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  active,
  disabled,
  testID,
  color,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'toggle';
  active?: boolean;
  disabled?: boolean;
  testID?: string;
  color?: string;
}) {
  const t = useTheme();
  const filled = kind === 'primary' || (kind === 'toggle' && active);
  const bg = filled ? (color ?? t.primary) : 'transparent';
  const fg = filled ? (kind === 'toggle' ? '#fff' : t.onPrimary) : (color ?? t.primary);
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: color ?? t.primary, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 },
      ]}
    >
      <Text style={{ color: fg, fontWeight: '700', fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

export function Pill({ label, color, testID }: { label: string; color: string; testID?: string }) {
  return (
    <View testID={testID} style={[styles.pill, { backgroundColor: color }]}>
      <Text style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

/** Initialen auf der gespeicherten Farbe; ohne sie leitet sich die Farbe aus der ID ab (F-MEM-04 AK2). */
export function Avatar({ name, color, size = 32, id }: { name?: string | null; color?: string | null; size?: number; id?: string | null }) {
  const initials = (name ?? '?')
    .split(/\s+/)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: id || color ? avatarColor(id, color) : '#7a8a9a', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.4 }}>{initials}</Text>
    </View>
  );
}

export function Loading({ label = 'Lädt …' }: { label?: string }) {
  const t = useTheme();
  return (
    <View style={styles.center}>
      <ActivityIndicator color={t.primary} />
      <Muted style={{ marginTop: 8 }}>{label}</Muted>
    </View>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <View style={[styles.center, { paddingVertical: 48 }]}>
      <Muted>{children}</Muted>
    </View>
  );
}

export const Row = ({ children, style }: { children: ReactNode; style?: ViewStyle }) => (
  <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, style]}>{children}</View>
);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  inner: { flex: 1, width: '100%', maxWidth: 960, alignSelf: 'center', padding: 16, gap: 12 },
  title: { fontSize: 24 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 14, gap: 6 },
  button: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, alignSelf: 'flex-start' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
