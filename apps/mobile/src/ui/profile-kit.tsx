/**
 * Bausteine der Profilseiten im Entwurf „Startblock“: Menüzeile mit Symbol-Kachel, Abschnittsüberschrift in gedämpfter
 * Schrift und Auswahl als gleich breite Knöpfe (Radio). Gehören eigentlich ins kit; bis dahin hier, damit Profil und
 * Unterseiten gleich aussehen.
 */
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { useCalm } from '../display';
import { FS } from './fonts';
import { Check, ChevronRight, type IconType } from './icons';
import { Text } from './kit';
import { ChoiceLine } from './select-line';
import { accentText, focusRing, RADIUS, useChoiceLook, useSectionSurface, useTheme } from './theme';

type PressState = { pressed: boolean; focused?: boolean };

/** Quadrat mit Symbol in der Akzentfarbe (Entwurf: 36 px auf der Fläche). */
export function IconTile({ icon: Icon, size = 36, filled }: { icon: IconType; size?: number; filled?: boolean }) {
  const t = useTheme();
  // „Minimalistisch“: Symbole in Textfarbe, die Vereinsfarbe bleibt der Hauptaktion
  const calm = useCalm();
  const bg = filled ? (calm ? t.text : t.primary) : t.surface;
  const ink = filled ? (calm ? t.bg : t.onPrimary) : calm ? t.text : accentText(t);
  return (
    <View style={[styles.tile, { width: size, height: size, backgroundColor: bg }]}>
      <Icon size={Math.round(size * 0.55)} color={ink} strokeWidth={2} />
    </View>
  );
}

/** Überschrift einer Liste im Profil (Entwurf: „Einstellungen“, 15 px halbfett, gedämpft), optional mit Hinweis. */
export function MenuSection({ title, note, testID, children }: { title: string; note?: string; testID?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View testID={testID}>
      <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginBottom: note ? 2 : 4 }}>
        {title}
      </Text>
      {note ? <Text style={{ fontSize: FS.sm, color: t.muted, marginBottom: 6 }}>{note}</Text> : null}
      {children}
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
}: {
  icon?: IconType;
  title: string;
  hint?: string;
  onPress?: () => void;
  testID?: string;
  trailing?: ReactNode;
  danger?: boolean;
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
      {onPress ? <ChevronRight size={18} color={t.faint} strokeWidth={2.2} /> : null}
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
  const surface = useSectionSurface();
  // Ansicht „Minimalistisch“: ohne Fläche (`useSectionSurface`), die Abstände innen bleiben
  const look: ViewStyle = dashed ? { borderWidth: 1, borderStyle: 'dashed', borderColor: t.border } : { ...surface, padding: undefined, paddingTop: surface.paddingTop };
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
 * Auswahl aus wenigen Werten als gleich breite Knöpfe (Entwurf: „Wer darf das sehen?“, Mail-Zusammenfassung):
 * gewählt gefüllt in der Primärfarbe mit Haken, sonst mit Rahmen. Für Screenreader eine Radiogruppe.
 */
export function ChoiceGrid<K extends string>({
  options,
  value,
  onChange,
  label,
  compact,
}: {
  options: Choice<K>[];
  value: K | null;
  onChange: (k: K) => void;
  label?: string;
  /** Niedriger und kleinere Schrift (z. B. drei Freigaben nebeneinander). */
  compact?: boolean;
}) {
  const t = useTheme();
  const choice = useChoiceLook();
  // „Minimalistisch“: Wörter mit Unterstrich statt gerahmter Knöpfe
  if (useCalm()) return <ChoiceLine value={value} options={options} onChange={onChange} label={label} />;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.grid}>
      {options.map((o) => {
        const on = o.key === value;
        const look = choice(on);
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            onPress={() => onChange(o.key)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, selected: on }}
            style={(s) => {
              const st = s as PressState;
              return [
                styles.choice,
                compact && { minHeight: 44 },
                look.box,
                st.focused ? focusRing(t) : null,
                { opacity: st.pressed ? 0.8 : 1 },
              ];
            }}
          >
            {on ? <Check size={14} color={look.ink} strokeWidth={3} /> : null}
            <Text numberOfLines={2} style={{ fontSize: compact ? FS.sm : FS.md - 1, fontWeight: look.weight, textAlign: 'center', color: look.ink, flexShrink: 1 }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderBottomWidth: 1 },
  panel: { borderRadius: RADIUS, padding: 16, gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 88,
    minHeight: 44,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: RADIUS,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
