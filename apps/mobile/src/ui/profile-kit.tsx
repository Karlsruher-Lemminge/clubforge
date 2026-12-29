/**
 * Bausteine der Profilseiten im Entwurf „Startblock“: Menüzeile mit Symbol-Kachel, Abschnittsüberschrift in gedämpfter
 * Schrift und die Wahl in einem Formular (Radio). Gehören eigentlich ins kit; bis dahin hier, damit Profil und
 * Unterseiten gleich aussehen.
 */
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { FS } from './fonts';
import { ChevronRight, type IconType } from './icons';
import { CONTROL_TEXT_MAX, Text } from './kit';
import { CARD_RADIUS, choiceLook, focusRing, RADIUS, useSectionSurface, useTheme } from './theme';

type PressState = { pressed: boolean; focused?: boolean };

/** Quadrat mit Symbol in Textfarbe (Entwurf: 36 px auf der Fläche). */
export function IconTile({ icon: Icon, size = 36, filled }: { icon: IconType; size?: number; filled?: boolean }) {
  const t = useTheme();
  const bg = filled ? t.primary : t.surface;
  const ink = filled ? t.onPrimary : t.text;
  return (
    <View style={[styles.tile, { width: size, height: size, backgroundColor: bg }]}>
      <Icon size={Math.round(size * 0.55)} color={ink} strokeWidth={2} />
    </View>
  );
}

/** Liste im Profil: Überschrift und eine Fläche mit den Zeilen, optional mit Hinweis. */
export function MenuSection({ title, note, testID, children }: { title: string; note?: string; testID?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {title}
      </Text>
      {note ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{note}</Text> : null}
      <Panel style={styles.menu}>
        {/* Der Trenner der letzten Zeile verschwindet unter dem Rand der Fläche */}
        <View style={{ marginBottom: -1 }}>{children}</View>
      </Panel>
    </View>
  );
}

/** Zeile einer Liste: Kachel, Titel, Hinweis, Pfeil; Trenner unten wie im Entwurf. */
export function MenuRow({
  icon,
  title,
  hint,
  onPress,
  testID,
  trailing,
  danger,
  action,
}: {
  icon?: IconType;
  title: string;
  hint?: string;
  onPress?: () => void;
  testID?: string;
  trailing?: ReactNode;
  danger?: boolean;
  /** Tut gleich etwas, statt eine Seite zu öffnen: ohne Pfeil */
  action?: boolean;
}) {
  const t = useTheme();
  const body = (
    <>
      {icon ? <IconTile icon={icon} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: danger ? t.danger : t.text }}>{title}</Text>
        {hint ? <Text style={{ fontSize: FS.sm, lineHeight: 18, color: t.muted }}>{hint}</Text> : null}
      </View>
      {trailing}
      {onPress && !action ? <ChevronRight size={18} color={t.faint} strokeWidth={2.2} /> : null}
    </>
  );
  const base: ViewStyle = { ...styles.row, borderBottomColor: t.divider };
  if (!onPress) return <View testID={testID} style={base}>{body}</View>;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      style={(s) => {
        const st = s as PressState;
        return [base, st.focused ? focusRing(t) : null, { opacity: st.pressed ? 0.8 : 1 }];
      }}
    >
      {body}
    </Pressable>
  );
}

/** Fläche des Entwurfs (Karte), im Hellen mit feinem Rahmen. */
export function Panel({ children, testID, style, dashed }: { children: ReactNode; testID?: string; style?: ViewStyle; dashed?: boolean }) {
  const t = useTheme();
  // Innenabstand aus `styles.panel`: Nativ überschreibt auch ein `undefined`, deshalb herausnehmen statt leeren
  const { padding: _own, ...surface } = useSectionSurface();
  const look: ViewStyle = dashed ? { borderWidth: 1, borderStyle: 'dashed', borderColor: t.border } : surface;
  return (
    <View testID={testID} style={[styles.panel, look, style]}>
      {children}
    </View>
  );
}

export interface Choice<K extends string> {
  key: K;
  label: string;
  testID?: string;
}

/**
 * Eine Wahl in einem Formular (Freigabe, Zeitraum, Häufigkeit): Marken nebeneinander, die gewählte dunkel gefüllt. Filter
 * über Listen sind `Segmented`, Bereiche einer Seite `Tabs`. Für Screenreader eine Radiogruppe.
 */
export function ChoiceGrid<K extends string>({ options, value, onChange, label }: { options: Choice<K>[]; value: K | null; onChange: (k: K) => void; label?: string }) {
  const t = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choices}>
      {options.map((o) => {
        const on = o.key === value;
        const look = choiceLook(t, on);
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            onPress={() => onChange(o.key)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            // react-native-web gibt accessibilityState nicht als aria-* aus
            aria-checked={on}
            style={(s) => [styles.choice, look.box, (s as PressState).focused ? focusRing(t) : null, { opacity: s.pressed ? 0.8 : 1 }]}
          >
            <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, fontWeight: on ? look.weight : '400', color: look.ink, textAlign: 'center', flexShrink: 1 }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderBottomWidth: 1 },
  panel: { borderRadius: CARD_RADIUS, padding: 16, gap: 12 },
  menu: { paddingVertical: 0, paddingHorizontal: 14, gap: 0, overflow: 'hidden' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, maxWidth: '100%', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
