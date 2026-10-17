/**
 * UI-Bausteine. Bildschirme bauen nur hieraus und aus RN-Grundelementen.
 *
 * Neu: ScreenHeader, NavyHeader, Section, Group, ListRow, Chip, Segmented, IconButton, RsvpBar, Badge, TextField, SwitchRow,
 * EmptyState. Die älteren Namen (Screen, Title, Muted, Body, Card, Button, Pill, Avatar, Loading, Empty, Row) bleiben als
 * dünne Hüllen bestehen, damit vorhandener Code unverändert kompiliert und im neuen Stil erscheint.
 *
 * `Text` und `TextInput` ersetzen die aus react-native: sie wählen aus `fontWeight` den passenden Lato-Schnitt (ein
 * `fontWeight` auf einer geladenen Einzelschrift würde im Web Kunst-Fett erzeugen) und lassen `fontFamily` unberührt.
 */
import { avatarColor, type CommitmentStatus, ensureContrast, mixHex, statusLabel } from '@clubforge/core';
import { router } from 'expo-router';
import { Children, createContext, Fragment, isValidElement, type ReactNode, useContext, useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Image,
  Pressable,
  type PressableProps,
  ScrollView,
  StyleSheet,
  Switch,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  View,
  type ViewStyle,
  type StyleProp,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useFileUrl, useMemberPhoto } from '../attachment-context';
import { useI18n } from '../i18n';
import { FAMILY, familyFor, FS, SERIF } from './fonts';
import { Check, ChevronLeft, ChevronRight, type IconType, Plus } from './icons';
import { focusRing, statusColor, statusDot, type Theme, useTheme } from './theme';

// ------------------------------------------------------------------------------------------------- Schrift

const InText = createContext(false);

/** Vom Rahmen (Handy): Sync-Status, Suche und Glocke, die jede Navy-Kopfzeile rechts zeigt. */
export const HeaderExtras = createContext<ReactNode>(null);

/** Wählt aus dem Gewicht den Schnitt; Fjalla One (eigene `fontFamily`) bekommt nie ein Gewicht. */
function fontStyle(style: StyleProp<TextStyle>, nested: boolean): TextStyle {
  const flat = StyleSheet.flatten(style) ?? {};
  const { fontWeight, fontFamily, ...rest } = flat;
  // Systemschrift (clubforge-Serif) trägt ihr Gewicht selbst; nur die gebündelten Einzelschnitte bekommen keins
  if (fontFamily) return fontFamily === SERIF ? { ...rest, fontFamily, fontWeight } : { ...rest, fontFamily };
  // Verschachtelter Text erbt die Familie, solange er kein eigenes Gewicht setzt
  if (nested && fontWeight == null) return rest;
  return { ...rest, fontFamily: familyFor(fontWeight) };
}

export function Text({ style, ...props }: TextProps) {
  const nested = useContext(InText);
  return (
    <InText.Provider value>
      <RNText {...props} style={fontStyle(style, nested)} />
    </InText.Provider>
  );
}

export function TextInput({ style, ...props }: TextInputProps) {
  return <RNTextInput {...props} style={fontStyle(style as StyleProp<TextStyle>, false)} />;
}

/** Schwarz oder Weiß, je nachdem, was auf `bg` besser lesbar ist. */
export function readableOn(bg: string, t: Theme): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg);
  if (!m) return t.onPrimary;
  const lin = (i: number) => {
    const c = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  const navy = t.dark ? t.bg : t.navy;
  return (L + 0.05) / 0.06 > 1.05 / (L + 0.05) ? navy : '#ffffff';
}

/** Gedrückt, Fokus (Web) und Reduced-Motion an einer Stelle. */
function usePressStyle(t: Theme, onNavy = false) {
  return (state: { pressed: boolean; focused?: boolean }) => ({
    ...(state.focused ? focusRing(t, onNavy) : {}),
    opacity: state.pressed ? 0.8 : 1,
  });
}

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

// ------------------------------------------------------------------------------------------------- Seite

export function Screen({ children, scroll = true, testID }: { children: ReactNode; scroll?: boolean; testID?: string }) {
  const t = useTheme();
  const inner = <View style={styles.inner}>{children}</View>;
  return scroll ? (
    <ScrollView testID={testID} style={{ backgroundColor: t.bg }} contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      {inner}
    </ScrollView>
  ) : (
    <View testID={testID} style={[styles.fill, { backgroundColor: t.bg }]}>
      {inner}
    </View>
  );
}

/** Seitenkopf: Titel in Fjalla One, Untertitel, Aktionen rechts. */
export function ScreenHeader({ title, subtitle, actions, testID }: { title: string; subtitle?: string; actions?: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View style={styles.screenHeader}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 160 }}>
        <Text accessibilityRole="header" testID={testID} style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 34, color: t.text }}>
          {title}
        </Text>
        {subtitle ? <Text style={{ fontSize: FS.sm, color: t.muted, marginTop: 2 }}>{subtitle}</Text> : null}
      </View>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

/**
 * Kopf der Detailseiten auf Navy: Zurück, Aktionen rechts, darunter Inhalt (Rudel-Chip, Titel, Hinweise).
 * Die Statusleiste oben deckt der Rahmen (Shell) ab.
 */
export function NavyHeader({
  onBack,
  backLabel,
  actions,
  children,
  testID,
  title,
  subtitle,
}: {
  onBack?: () => void;
  backLabel?: string;
  actions?: ReactNode;
  children?: ReactNode;
  testID?: string;
  /** Kurzform: Titel in Fjalla 28 und optionaler Untertitel. */
  title?: string;
  subtitle?: string;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const extras = useContext(HeaderExtras);
  const backText = backLabel ?? tr('common.back');
  return (
    <View testID={testID} style={{ backgroundColor: t.navy }}>
      <View style={styles.navyInner}>
        <View style={styles.navyBar}>
          {onBack ? <IconButton icon={ChevronLeft} label={backText} onPress={onBack} onNavy testID="back" size={24} /> : <View style={{ width: 8 }} />}
          <View style={{ flex: 1 }} />
          {actions}
          {extras}
        </View>
        {title || subtitle || children ? (
          <View style={styles.navyBody}>
            {title ? (
              <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 33, color: t.onNavy }}>
                {title}
              </Text>
            ) : null}
            {subtitle ? <Text style={{ fontSize: FS.md, color: t.mutedOnNavy }}>{subtitle}</Text> : null}
            {children}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Detailseite: Navy-Kopf mit Zurück und Titel, darunter scrollender Inhalt. `back` ist das Ziel, wenn es keinen Verlauf gibt. */
export function DetailScreen({
  title,
  subtitle,
  back,
  actions,
  headerChildren,
  testID,
  children,
}: {
  title: string;
  subtitle?: string;
  back: string;
  actions?: ReactNode;
  headerChildren?: ReactNode;
  testID?: string;
  children: ReactNode;
}) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={title} subtitle={subtitle} actions={actions} onBack={() => (router.canGoBack() ? router.back() : router.replace(back as never))}>
        {headerChildren}
      </NavyHeader>
      <Screen>{children}</Screen>
    </View>
  );
}

/** Abschnitt: Überschrift in Fjalla One 17, Satzschreibung. */
export function Section({ title, action, children, testID }: { title?: string; action?: ReactNode; children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: 8 }}>
      {title || action ? (
        <View style={styles.sectionHead}>
          {title ? (
            <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.text, flex: 1 }}>
              {title}
            </Text>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {action}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** Zusammengehörige Zeilen in einer Fläche mit Trennern innen. */
export function Group({ children, style, testID }: { children: ReactNode; style?: ViewStyle; testID?: string }) {
  const t = useTheme();
  const items: ReactNode[] = [];
  const walk = (nodes: ReactNode) =>
    Children.forEach(nodes, (c) => {
      if (c == null || c === false) return;
      if (isValidElement(c) && c.type === Fragment) walk((c.props as { children?: ReactNode }).children);
      else items.push(c);
    });
  walk(children);
  return (
    <View testID={testID} style={[styles.group, { backgroundColor: t.surface, borderColor: t.border, borderWidth: t.dark ? 1 : 0 }, t.shadow, style]}>
      {items.map((c, i) => (
        <View key={isValidElement(c) && c.key != null ? c.key : i} style={i > 0 ? { borderTopWidth: 1, borderTopColor: t.divider } : undefined}>
          {c}
        </View>
      ))}
    </View>
  );
}

export function ListRow({
  title,
  subtitle,
  leading,
  icon: Icon,
  trailing,
  chevron,
  stripe,
  onPress,
  testID,
  titleStyle,
  accessibilityLabel,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  icon?: IconType;
  trailing?: ReactNode;
  chevron?: boolean;
  /** Farbstreifen links (Rudel-Farbe). */
  stripe?: string;
  onPress?: () => void;
  testID?: string;
  titleStyle?: TextStyle;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const press = usePressStyle(t);
  const body = (
    <>
      {stripe ? <View style={[styles.stripe, { backgroundColor: stripe }]} /> : null}
      {leading ?? (Icon ? <Icon size={20} color={t.primary} strokeWidth={1.8} /> : null)}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        {typeof title === 'string' ? (
          <Text style={[{ fontSize: FS.md, fontWeight: '700', color: t.text }, titleStyle]}>{title}</Text>
        ) : (
          title
        )}
        {typeof subtitle === 'string' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : subtitle}
      </View>
      {trailing ? <View style={{ alignSelf: 'center' }}>{trailing}</View> : null}
      {chevron ?? !!onPress ? <ChevronRight size={18} color={t.muted} strokeWidth={1.8} /> : null}
    </>
  );
  if (!onPress) return <View testID={testID} style={styles.row}>{body}</View>;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={(s) => [styles.row, press(s as never)]}
    >
      {body}
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------- Bedienelemente

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'toggle';

export function Button({
  label,
  onPress,
  kind = 'primary',
  active,
  disabled,
  testID,
  color,
  onNavy,
  style,
  a11yLabel,
}: {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  active?: boolean;
  disabled?: boolean;
  testID?: string;
  /** Eigene Farbe (Rahmen/Füllung), z. B. Statusfarbe oder Gefahr. */
  color?: string;
  /** Auf Navy: helle Umrandung statt Vereinsblau. */
  onNavy?: boolean;
  style?: ViewStyle;
  /** Für Screenreader, wenn `label` nur ein Zeichen ist (z. B. „↑“) */
  a11yLabel?: string;
}) {
  const t = useTheme();
  const press = usePressStyle(t, onNavy);
  const base = kind === 'danger' ? t.danger : (color ?? (onNavy ? t.accent : t.primary));
  const filled = kind === 'primary' || kind === 'danger' || (kind === 'toggle' && active);
  const bg = filled ? base : 'transparent';
  const fg = filled ? readableOn(base, t) : onNavy ? t.onNavy : base;
  const border = kind === 'ghost' ? 'transparent' : onNavy && !filled ? 'rgba(255,255,255,0.4)' : base;
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      style={(s) => [styles.button, { backgroundColor: bg, borderColor: border }, press(s as never), disabled && { opacity: 0.5 }, style]}
    >
      <Text style={{ color: fg, fontWeight: '700', fontSize: FS.md }}>{label}</Text>
    </Pressable>
  );
}

/** Knopf, der vor einer endgültigen Aktion (Löschen, Absagen) einmal nachfragt: `confirm` bestätigt, „Abbrechen“ nicht. */
export function ConfirmButton({ label, confirm, onPress, disabled, testID }: { label: string; confirm: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [armed, setArmed] = useState(false);
  return armed ? (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      <Button testID={testID && `${testID}-confirm`} kind="danger" label={confirm} disabled={disabled} onPress={() => (setArmed(false), onPress())} />
      <Button testID={testID && `${testID}-cancel`} kind="ghost" label={tr('common.cancel')} onPress={() => setArmed(false)} />
    </View>
  ) : (
    <Button testID={testID} kind="ghost" color={t.danger} label={label} disabled={disabled} onPress={() => setArmed(true)} />
  );
}

/** Hauptaktion einer Seite: am Desktop Textknopf, am Handy runder „+“-Knopf (44 px) mit `label` für Screenreader. */
export function PrimaryAction({ label, onPress, testID, icon }: { label: string; onPress: () => void; testID?: string; icon?: IconType }) {
  const wide = useWindowDimensions().width >= 900;
  return wide ? <Button testID={testID} label={label} onPress={onPress} /> : <IconButton testID={testID} icon={icon ?? Plus} label={label} filled onPress={onPress} />;
}

/** Runder 44-px-Knopf mit Symbol; `label` ist Pflicht (Screenreader). */
export function IconButton({
  icon: Icon,
  label,
  onPress,
  testID,
  count,
  onNavy,
  size = 22,
  active,
  filled,
}: {
  icon: IconType;
  label: string;
  onPress: () => void;
  testID?: string;
  count?: number;
  onNavy?: boolean;
  size?: number;
  active?: boolean;
  /** Vollfarbiger Kreis in Vereinsblau (eine Hauptaktion je Seite). */
  filled?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const press = usePressStyle(t, onNavy);
  const color = filled ? t.onPrimary : onNavy ? t.onNavy : t.text;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={count ? tr('maintenance.countNew', { label, count }) : label}
      style={(s) => [styles.iconButton, press(s as never), active && { backgroundColor: onNavy ? 'rgba(255,255,255,0.14)' : t.surface2 }, filled && { backgroundColor: t.primary }]}
    >
      <Icon size={size} color={color} strokeWidth={active ? 2 : 1.8} />
      {count ? <Badge count={count} style={{ position: 'absolute', top: 5, right: 4 }} /> : null}
    </Pressable>
  );
}

/** Zähler in Signalfarbe (nur für Ungelesenes) oder Text-Marke. */
export function Badge({ count, label, testID, style, muted }: { count?: number; label?: string; testID?: string; style?: ViewStyle; muted?: boolean }) {
  const t = useTheme();
  const text = label ?? (count && count > 99 ? '99+' : String(count ?? ''));
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: muted ? t.surface2 : t.signal }, style]}>
      <Text style={{ color: muted ? t.muted : t.onSignal, fontSize: 11, lineHeight: 14, fontWeight: '900' }}>{text}</Text>
    </View>
  );
}

/** Filter mit optionalem Farbpunkt. */
export function Chip({
  label,
  selected,
  onPress,
  dot,
  testID,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  dot?: string;
  testID?: string;
}) {
  const t = useTheme();
  const press = usePressStyle(t);
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      style={(s) => [
        styles.chip,
        { backgroundColor: selected ? t.primary : t.surface, borderColor: selected ? t.primary : t.border },
        press(s as never),
      ]}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: selected ? t.onPrimary : t.text }}>{label}</Text>
      {selected ? <Check size={14} color={t.onPrimary} strokeWidth={2.4} /> : null}
    </Pressable>
  );
}

export function Segmented<K extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: K; label: string; testID?: string }[];
  value: K;
  onChange: (k: K) => void;
}) {
  const t = useTheme();
  const press = usePressStyle(t);
  return (
    <View accessibilityRole="tablist" style={[styles.segmented, { backgroundColor: t.surface2 }]}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            onPress={() => onChange(o.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            style={(s) => [styles.segment, on && { backgroundColor: t.surface }, on && t.shadow, press(s as never)]}
          >
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: on ? t.text : t.muted }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Dabei / Vielleicht / Nein, groß und in Statusfarben. testIDs wie `rsvp-going`. */
export function RsvpBar({
  options,
  value,
  onSelect,
  disabled,
  isDisabled,
}: {
  options: CommitmentStatus[];
  value?: string | null;
  onSelect: (s: CommitmentStatus) => void;
  disabled?: boolean;
  isDisabled?: (s: CommitmentStatus) => boolean;
}) {
  const t = useTheme();
  const { locale } = useI18n();
  const press = usePressStyle(t);
  return (
    <View style={styles.rsvp}>
      {options.map((s) => {
        const on = value === s || (s === 'going' && value === 'waitlist');
        const off = disabled || !!isDisabled?.(s);
        const c = statusColor(t, s);
        return (
          <Pressable
            key={s}
            testID={`rsvp-${s}`}
            disabled={off}
            onPress={() => onSelect(s)}
            accessibilityRole="button"
            accessibilityState={{ selected: on, disabled: off }}
            style={(st) => [
              styles.rsvpButton,
              { backgroundColor: on ? c : t.surface, borderColor: c },
              press(st as never),
              off && { opacity: 0.45 },
            ]}
          >
            <View style={{ height: 18, justifyContent: 'center' }}>
              {on ? <Check size={18} color={t.onStatus} strokeWidth={2.4} /> : <View style={[styles.dot, { backgroundColor: statusDot(t, s) }]} />}
            </View>
            <Text style={{ fontSize: FS.md, fontWeight: '900', color: on ? t.onStatus : t.text }}>{statusLabel(s, locale)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function TextField({
  label,
  help,
  error,
  errorTestID,
  testID,
  ...input
}: TextInputProps & { label: string; help?: string; error?: string | null; errorTestID?: string; testID?: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        placeholderTextColor={t.muted}
        {...input}
        onFocus={(e) => {
          setFocused(true);
          input.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          input.onBlur?.(e);
        }}
        style={[
          styles.input,
          { color: t.text, backgroundColor: t.surface, borderColor: error ? t.danger : focused ? t.primary : t.border },
          focused && focusRing(t),
          input.multiline && { minHeight: 96, textAlignVertical: 'top', paddingTop: 12 },
          input.style as TextStyle,
        ]}
      />
      {error ? <Text testID={errorTestID} style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
    </View>
  );
}

export function SwitchRow({
  label,
  help,
  value,
  onChange,
  testID,
}: {
  label: string;
  help?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{label}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onValueChange={onChange}
        trackColor={{ true: t.primary, false: t.border }}
        thumbColor="#ffffff"
      />
    </View>
  );
}

/** Leerer Zustand: ein Satz und, wenn möglich, die nächste Aktion. */
export function EmptyState({ children, action, testID }: { children: ReactNode; action?: { label: string; onPress: () => void; testID?: string }; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={styles.empty}>
      <Text style={{ fontSize: FS.md, color: t.muted, textAlign: 'center', maxWidth: 360 }}>{children}</Text>
      {action ? <Button kind="secondary" label={action.label} onPress={action.onPress} testID={action.testID} /> : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Anzeige

/** Statusmarke in Vollfarbe (Text mit AA-Kontrast). */
export function StatusPill({ label, color, testID }: { label: string; color: string; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.pill, { backgroundColor: color }]}>
      <Text style={{ color: readableOn(color, t), fontSize: FS.xs, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}
export const Pill = StatusPill;

/**
 * Kleine Chips mit den Rudeln/Gruppen eines Termins in deren Farbe: getönte Fläche, Schrift auf AA gebracht.
 * `onNavy` für die Kopfzeile der Detailseite (dort bleibt die Schrift weiß, nur der Punkt trägt die Farbe).
 */
export function GroupChips({ groups, onNavy, testID }: { groups: { id: string; name: string; color: string | null }[]; onNavy?: boolean; testID?: string }) {
  const t = useTheme();
  if (!groups.length) return null;
  return (
    <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {groups.map((g) => {
        const color = /^#[0-9a-f]{6}$/i.test(g.color ?? '') ? (g.color as string) : t.primary;
        const bg = onNavy ? 'rgba(255,255,255,0.14)' : mixHex(t.surface, color, t.dark ? 0.28 : 0.14);
        const fg = onNavy ? t.onNavy : ensureContrast(color, bg, 4.5, t.dark ? 1 : -1);
        return (
          <View key={g.id} testID={`${testID ?? 'group-chip'}-${g.id}`} style={[styles.groupChip, { backgroundColor: bg }]}>
            <View style={[styles.groupDot, { backgroundColor: color }]} />
            <Text numberOfLines={1} style={{ color: fg, fontSize: 11, lineHeight: 14, fontWeight: '700', flexShrink: 1 }}>
              {g.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Profilbild, wenn das Mitglied eines hat (Variante 128, ab 64 px 512), sonst Initialen auf der gespeicherten Farbe; ohne
 * sie leitet sich die Farbe aus der ID ab (F-MEM-04 AK2). Auch bei fehlender oder fehlerhafter Datei bleiben die Initialen.
 */
export function Avatar({ name, color, size = 32, id, icon: Icon }: { name?: string | null; color?: string | null; size?: number; id?: string | null; icon?: IconType }) {
  const t = useTheme();
  const photoId = useMemberPhoto(Icon ? null : id);
  const { url } = useFileUrl(photoId, size > 64 ? '512' : '128');
  const [broken, setBroken] = useState<string | null>(null);
  const initials = (name ?? '?')
    .split(/\s+/)
    .map((p) => /[\p{L}\p{N}]/u.exec(p)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: id || color ? avatarColor(id, color) : '#7a8a9a', alignItems: 'center', justifyContent: 'center' }}
    >
      {Icon ? <Icon size={size * 0.5} color={readableOn(avatarColor(id, color), t)} strokeWidth={2} /> : <Text style={{ color: '#fff', fontWeight: '900', fontSize: size * 0.38 }}>{initials || '?'}</Text>}
      {url && broken !== url ? (
        <Image testID="avatar-photo" source={{ uri: url }} onError={() => setBroken(url)} style={{ position: 'absolute', width: size, height: size }} resizeMode="cover" alt="" />
      ) : null}
    </View>
  );
}

export function Loading({ label }: { label?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={styles.center}>
      <ActivityIndicator color={t.primary} />
      <Muted style={{ marginTop: 8 }}>{label ?? tr('common.loading')}</Muted>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Hüllen für den älteren Stand

export function Title({ children, style, testID }: { children: ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" testID={testID} style={[{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text }, style]}>
      {children}
    </Text>
  );
}

export function Muted({ children, style, testID, numberOfLines }: { children: ReactNode; style?: TextStyle; testID?: string; numberOfLines?: number }) {
  const t = useTheme();
  return (
    <Text testID={testID} numberOfLines={numberOfLines} style={[{ color: t.muted, fontSize: FS.sm }, style]}>
      {children}
    </Text>
  );
}

export function Body({ children, style, testID }: { children: ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} style={[{ color: t.text, fontSize: FS.md, lineHeight: 22 }, style]}>
      {children}
    </Text>
  );
}

/** Eigenständige Fläche (Gruppe mit einem Inhalt). */
export function Card({ children, style, onPress, testID }: { children: ReactNode; style?: ViewStyle; onPress?: () => void; testID?: string }) {
  const t = useTheme();
  const press = usePressStyle(t);
  const base = [styles.card, { backgroundColor: t.surface, borderColor: t.border, borderWidth: t.dark ? 1 : 0 }, t.shadow, style];
  if (!onPress) return <View testID={testID} style={base}>{children}</View>;
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" style={(s) => [...base, press(s as never)]}>
      {children}
    </Pressable>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <EmptyState>{children}</EmptyState>;
}

export const Row = ({ children, style }: { children: ReactNode; style?: ViewStyle }) => (
  <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, style]}>{children}</View>
);

/** Waagerecht scrollende Leiste (Filter, Aktionen), ohne sichtbare Scrollleiste. */
export function HScroll({ children, contentStyle }: { children: ReactNode; contentStyle?: ViewStyle }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={[{ gap: 8, alignItems: 'center' }, contentStyle]}>
      {children}
    </ScrollView>
  );
}

export type { PressableProps };
export { useSafeAreaInsets };

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  inner: { flex: 1, width: '100%', maxWidth: 960, alignSelf: 'center', padding: 16, gap: 16 },
  // Reicht der Platz nicht, rutschen die Aktionen unter den Titel (nativ würde der Titel sonst auf ein Zeichen Breite schrumpfen)
  screenHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 8, minHeight: 44 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  navyInner: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 8, paddingBottom: 16 },
  navyBar: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
  navyBody: { paddingHorizontal: 8, gap: 8, marginTop: 2 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  group: { borderRadius: 14, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 56 },
  stripe: { width: 4, alignSelf: 'stretch', borderRadius: 2, marginVertical: 2 },
  button: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  groupChip: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 20, maxWidth: 220, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  groupDot: { width: 7, height: 7, borderRadius: 3.5 },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  chip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1.5 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  segmented: { flexDirection: 'row', borderRadius: 10, padding: 3 },
  segment: { flexGrow: 1, minHeight: 38, minWidth: 64, paddingHorizontal: 14, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  rsvp: { flexDirection: 'row', gap: 8 },
  rsvpButton: { flex: 1, minHeight: 56, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4 },
  input: { minHeight: 48, borderRadius: 10, borderWidth: 1.5, paddingHorizontal: 14, fontSize: FS.md },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 24 },
  card: { borderRadius: 14, padding: 14, gap: 6 },
  pill: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, alignSelf: 'flex-start' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
