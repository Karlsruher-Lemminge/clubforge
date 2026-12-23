/**
 * UI-Bausteine. Bildschirme bauen nur hieraus und aus RN-Grundelementen.
 *
 * Neu: ScreenHeader, NavyHeader, Section, Group, ListRow, Chip, Segmented, IconButton, RsvpBar, Badge, TextField, SwitchRow,
 * EmptyState. Die älteren Namen (Screen, Title, Muted, Body, Card, Button, Pill, Avatar, Loading, Empty, Row) bleiben als
 * dünne Hüllen bestehen, damit vorhandener Code unverändert kompiliert und im neuen Stil erscheint.
 *
 * `Text` und `TextInput` ersetzen die aus react-native: sie setzen aus `fontWeight` bzw. den logischen Namen in `FAMILY`
 * die Schrift des Vereins ein (ein `fontWeight` auf einer geladenen Einzelschrift würde im Web Kunst-Fett erzeugen) und
 * rechnen bei „Gut lesbar“ die Größe hoch. Fremde Familien (clubforge-Serif, Monospace) bleiben unberührt.
 *
 * Gestaltung nach dem Entwurf „Startblock“ (2026-10-22): flache Flächen ohne Schatten, eine Rundung (`RADIUS`),
 * Seitentitel in der Titel-Schrift in Großbuchstaben, Hauptaktion in der Primärfarbe, Nebenaktionen mit Rahmen.
 * Farben, Schrift und hell/dunkel kommen aus der Marke des Vereins, nie aus diesem Code.
 */
import { avatarColor, type CommitmentStatus, contrast, DESKTOP_MIN, statusLabel, textScaleFromRootPx } from '@clubforge/core';
import { router } from 'expo-router';
import { Children, createContext, Fragment, isValidElement, type ReactNode, type Ref, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Image,
  Keyboard,
  type KeyboardEvent,
  LayoutAnimation,
  Platform,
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
import { useBranding } from '../clubs/branding';
import { READABLE_SCALE, useCalm, useDisplay } from '../display';
import { useI18n } from '../i18n';
import { FAMILY, FS, resolveFont, useFaces } from './fonts';
import { Check, ChevronLeft, ChevronRight, type IconType, Plus } from './icons';
import { choiceLook, focusRing, FONT, headerBg, markInk, PatchTheme, RADIUS, type Theme, useCalmPatch, useTheme } from './theme';
import { scrollMemory } from './remember';

// ------------------------------------------------------------------------------------------------- Schrift

const InText = createContext(false);

/** Vom Rahmen (Handy): Sync-Status, Suche und Glocke, die jede Kopfzeile rechts zeigt. */
export const HeaderExtras = createContext<ReactNode>(null);
/** Such-Knopf im Kopf der Reiter-Seiten am Desktop (Shell); Detailseiten zeigen ihn nicht. */
export const HeaderSearch = createContext<ReactNode>(null);
/** Vom Rahmen (Handy): Logo des Vereins links im Kopf der Reiter-Seiten, mit Vereinswechsel bei mehreren Vereinen. */
export const HeaderBrand = createContext<ReactNode>(null);
/** Schmale Spalte (Liste links in der zweispaltigen Ansicht, `split.tsx`): Kopfzeilen rechnen mit wenig Platz. */
export const NarrowPane = createContext(false);

let rootScale: number | null = null;
/**
 * Basis-Schriftgröße des Browsers als Faktor (Einstellung „Schriftgröße“, 16 px = 1). react-native-web rechnet in px, die
 * Einstellung wirkte sonst nicht. Einmal beim ersten Text gelesen; eine Änderung gilt nach dem Neuladen. Nativ skaliert
 * das System die Schrift selbst (`allowFontScaling`, begrenzt über `maxFontSizeMultiplier`).
 */
export function browserTextScale(): number {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return 1;
  rootScale ??= textScaleFromRootPx(parseFloat(getComputedStyle(document.documentElement).fontSize));
  return rootScale;
}

/**
 * Schnitte und Größenfaktor für Text: Schriftpaar der Marke, auf dem Gerät ggf. „Gut lesbar“ und die Textgröße im Browser.
 * `calm`: Ansicht „Minimalistisch“, Titel ohne Großbuchstaben.
 */
function useTextFonts() {
  const { font, customFont } = useBranding();
  const { readable, view } = useDisplay().prefs;
  const faces = useFaces(readable ? 'readable' : font, customFont);
  return { faces, scale: readable ? READABLE_SCALE : 1, system: browserTextScale(), calm: view === 'calm' };
}

/**
 * Logische Familie und Gewicht in die geladene Schrift übersetzen; Größen bei „Gut lesbar“ und nach der Textgröße des
 * Browsers hochrechnen, Letzteres höchstens bis `maxFontSizeMultiplier` (wie die Systemschrift nativ).
 */
function fontStyle(style: StyleProp<TextStyle>, nested: boolean, fonts: ReturnType<typeof useTextFonts>, max?: number | null): TextStyle {
  const flat = StyleSheet.flatten(style) ?? {};
  const system = max && max >= 1 ? Math.min(fonts.system, max) : fonts.system;
  const resolved = resolveFont(flat as never, fonts.faces, fonts.scale * system, nested);
  if (!resolved) return flat;
  const { fontWeight: _w, fontFamily: _f, ...rest } = flat;
  const out: TextStyle = { ...rest };
  // Ansicht „Minimalistisch“ (F-DAR-04): Titel in der Titel-Schrift ohne Großbuchstaben (`FONT.title`), sonst unverändert
  if (fonts.calm && flat.textTransform === 'uppercase' && flat.fontFamily === FAMILY.display) out.textTransform = 'none';
  if (resolved.fontFamily) out.fontFamily = resolved.fontFamily;
  if (resolved.fontSize != null) out.fontSize = resolved.fontSize;
  if (resolved.lineHeight != null) out.lineHeight = resolved.lineHeight;
  return out;
}

export function Text({ style, ...props }: TextProps) {
  const nested = useContext(InText);
  const fonts = useTextFonts();
  return (
    <InText.Provider value>
      <RNText {...props} style={fontStyle(style, nested, fonts, props.maxFontSizeMultiplier)} />
    </InText.Provider>
  );
}

export function TextInput({ style, ...props }: TextInputProps & { ref?: Ref<RNTextInput> }) {
  const fonts = useTextFonts();
  return <RNTextInput {...props} style={fontStyle(style as StyleProp<TextStyle>, false, fonts, props.maxFontSizeMultiplier)} />;
}

/**
 * Obergrenze der System- bzw. Browserschrift für Text in Flächen fester Größe (Reiterleiste, Zähler, Wochenleiste) und
 * für Titel und große Zahlen, die schon groß sind: Bei 200 % würden sie abgeschnitten oder ließen dem Inhalt keinen
 * Platz. Fließtext, Beschriftungen und Knöpfe wachsen unbegrenzt mit.
 */
export const CHROME_TEXT_MAX = 1.3;


/** Dunkle oder weiße Schrift, je nachdem, was auf `bg` besser lesbar ist. */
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

/**
 * Scrollflächen mit Eingabefeldern: Unter iOS weicht die Fläche der Tastatur aus und scrollt das aktive Feld ins Bild
 * (in Bildschirmkoordinaten, also auch mit Kopf und Reiterleiste richtig). Android verkleinert das Fenster selbst.
 */
/**
 * Kompakte Knöpfe: 34 px sichtbar, Tippfläche 44 px (NF-A11Y-01). `hitSlop` reicht dafür nicht, react-native-web
 * kennt es nicht; der Knopf ist deshalb 44 px hoch und zeichnet Rahmen und Fläche mit `CompactFace` dahinter.
 */
export const COMPACT_TARGET = { minHeight: 44, flexDirection: 'row', alignItems: 'center' } as const;
export const COMPACT_INSET = 5;

export function CompactFace({ style }: { style: StyleProp<ViewStyle> }) {
  return <View pointerEvents="none" style={[{ position: 'absolute', left: 0, right: 0, top: COMPACT_INSET, bottom: COMPACT_INSET, borderWidth: 1 }, style]} />;
}

export const KEYBOARD_SCROLL =
  Platform.OS === 'ios' ? ({ keyboardShouldPersistTaps: 'handled', automaticallyAdjustKeyboardInsets: true } as const) : ({ keyboardShouldPersistTaps: 'handled' } as const);

/**
 * Seiten mit festem Bereich unten (Eingabe im Chat, Knopf „Chat öffnen“): lässt unter iOS so viel Platz, wie die
 * Tastatur von dieser Fläche verdeckt. Gemessen in Bildschirmkoordinaten; `KeyboardAvoidingView` rechnet mit der Lage
 * im übergeordneten Element und gibt unter Kopfzeile und über der Reiterleiste zu wenig Platz.
 */
export function KeyboardSafe({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const ref = useRef<View>(null);
  const [pad, setPad] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const apply = (next: number, e: KeyboardEvent) => {
      if (e.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      setPad(next);
    };
    const change = Keyboard.addListener('keyboardWillChangeFrame', (e) => {
      // Der eigene Rahmen ändert sich durch das Padding nicht, nur der Inhalt rückt nach oben
      ref.current?.measureInWindow((_x, y, _w, h) => apply(Math.max(0, Math.round(y + h - e.endCoordinates.screenY)), e));
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => apply(0, e));
    return () => {
      change.remove();
      hide.remove();
    };
  }, []);
  return (
    <View ref={ref} testID={testID} style={[styles.fill, style, pad ? { paddingBottom: pad } : null]}>
      {children}
    </View>
  );
}

/**
 * Scrollt die Seite so, dass der Abschnitt oben steht (Kalender: Tipp auf einen Tag der Wochenleiste). Im Web über das
 * DOM, nativ relativ zum Inhalt der ScrollView gemessen; ohne beides passiert nichts.
 */
export const ScreenScroll = createContext<(node: View | null) => void>(() => undefined);

/**
 * `wide`: breiter als der Lesesatz, für Raster mit Seitenleiste (Woche und Monat im Kalender am Desktop).
 * `remember`: Scrollstand unter diesem Schlüssel merken und beim Zurückkommen wiederherstellen, sobald der Inhalt
 * (nach den Abfragen) hoch genug ist; scrollt man vorher selbst oder reicht er nach 2 s nicht, bleibt es dabei.
 */
export function Screen({ children, scroll = true, testID, wide, remember }: { children: ReactNode; scroll?: boolean; testID?: string; wide?: boolean; remember?: string }) {
  const t = useTheme();
  const ref = useRef<ScrollView>(null);
  const restore = useRef(remember ? (scrollMemory.get(remember) ?? 0) : 0);
  const viewport = useRef(0);
  useEffect(() => {
    if (!restore.current) return;
    const timer = setTimeout(() => (restore.current = 0), 2000);
    return () => clearTimeout(timer);
  }, []);
  const onContentSize = (_w: number, h: number) => {
    const y = restore.current;
    if (!y || !viewport.current || h < y + viewport.current) return;
    restore.current = 0;
    ref.current?.scrollTo({ y, animated: false });
  };
  const remembering = remember
    ? {
        scrollEventThrottle: 100,
        onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
          if (!restore.current) scrollMemory.set(remember, e.nativeEvent.contentOffset.y);
        },
        onScrollBeginDrag: () => (restore.current = 0),
        onLayout: (e: { nativeEvent: { layout: { height: number } } }) => (viewport.current = e.nativeEvent.layout.height),
        onContentSizeChange: onContentSize,
      }
    : {};
  const scrollTo = useCallback((node: View | null) => {
    if (!node) return;
    if (Platform.OS === 'web') {
      (node as unknown as { scrollIntoView?: (o: object) => void }).scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      return;
    }
    const inner = (ref.current as unknown as { getInnerViewNode?: () => number } | null)?.getInnerViewNode?.();
    if (inner == null) return;
    node.measureLayout(
      inner,
      (_x, y) => ref.current?.scrollTo({ y: Math.max(0, y - 8), animated: true }),
      () => undefined,
    );
  }, []);
  const inner = <View style={[styles.inner, wide && { maxWidth: 1320 }]}>{children}</View>;
  return scroll ? (
    <ScrollView ref={ref} testID={testID} style={{ backgroundColor: t.bg }} contentContainerStyle={styles.scroll} {...KEYBOARD_SCROLL} {...remembering}>
      <ScreenScroll.Provider value={scrollTo}>{inner}</ScreenScroll.Provider>
    </ScrollView>
  ) : (
    <View testID={testID} style={[styles.fill, { backgroundColor: t.bg }]}>
      {inner}
    </View>
  );
}

/**
 * Seitenkopf der Reiter-Seiten: am Handy Logo des Vereins, Titel in Großbuchstaben, Aktionen und rechts Sync-Status,
 * Suche und Glocke (vom Rahmen über `HeaderBrand`/`HeaderExtras`); am Desktop Titel, Aktionen und der Knopf der
 * Schnellsuche (`HeaderSearch`).
 */
export function ScreenHeader({ title, subtitle, actions, testID }: { title: string; subtitle?: string; actions?: ReactNode; testID?: string }) {
  const t = useTheme();
  const brand = useContext(HeaderBrand);
  const extras = useContext(HeaderExtras);
  const search = useContext(HeaderSearch);
  // Am Handy teilen sich Logo, Titel und bis zu vier Knöpfe die Zeile: lange Titel („Benachrichtigungen“) kleiner
  const pane = useContext(NarrowPane);
  const narrow = useWindowDimensions().width < 600 || pane;
  const size = narrow && title.length > 14 ? FS.xl - 2 : narrow && title.length > 10 ? FS.xl + 2 : FS.xxl;
  // Ansicht „Minimalistisch“: Titel ohne Großbuchstaben
  const calm = useCalm();
  return (
    <View style={styles.screenHeader}>
      {brand}
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 120, minWidth: 100 }}>
        <Text accessibilityRole="header" testID={testID} numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[calm ? FONT.heading : FONT.title, { fontSize: size, lineHeight: 34, color: t.text }]}>
          {title}
        </Text>
        {subtitle ? <Text style={{ fontSize: FS.sm, color: t.muted, marginTop: 2 }}>{subtitle}</Text> : null}
      </View>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
      {extras ? <View style={styles.extras}>{extras}</View> : null}
      {search}
    </View>
  );
}

interface NavyHeaderProps {
  onBack?: () => void;
  backLabel?: string;
  actions?: ReactNode;
  children?: ReactNode;
  testID?: string;
  /** Kurzform: Titel in der Titel-Schrift und optionaler Untertitel. */
  title?: string;
  subtitle?: string;
  /**
   * Ansicht „Minimalistisch“: Farbe des Termins bzw. der Gruppe; der Kopf steht dann in deren kräftiger Farbe mit weißer Schrift
   * (`null`: Primärfarbe). Ohne Angabe liegt der Kopf dort auf dem Seitenhintergrund.
   */
  tint?: string | null;
}

/**
 * Kopf der Detailseiten: Zurück, Aktionen rechts, darunter Inhalt (Gruppen-Chip, Titel, Hinweise). Im Dunkeln auf dem
 * Seitenhintergrund, im Hellen in der Kopffarbe des Vereins (`headerBg`); Inhalt darauf in `onNavy`. In der Ansicht
 * „Minimalistisch“ auf dem Seitenhintergrund bzw. in der Farbe aus `tint` (`useCalmPatch`).
 * Die Statusleiste oben deckt der Rahmen (Shell) ab.
 */
export function NavyHeader(props: NavyHeaderProps) {
  const patch = useCalmPatch(props.tint);
  return (
    <PatchTheme patch={patch}>
      <NavyHeaderInner {...props} />
    </PatchTheme>
  );
}

function NavyHeaderInner({ onBack, backLabel, actions, children, testID, title, subtitle }: NavyHeaderProps) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const extras = useContext(HeaderExtras);
  const backText = backLabel ?? tr('common.back');
  return (
    <View testID={testID} style={{ backgroundColor: headerBg(t) }}>
      <View style={styles.navyInner}>
        <View style={styles.navyBar}>
          {onBack ? <IconButton icon={ChevronLeft} label={backText} onPress={onBack} onNavy testID="back" size={24} /> : <View style={{ width: 8 }} />}
          {/* Mit großer Schrift umbrechen statt aus dem Fenster ragen (rechtsbündig unter die erste Zeile) */}
          <View style={styles.navyActions}>
            {actions}
            {extras}
          </View>
        </View>
        {title || subtitle || children ? (
          <View style={styles.navyBody}>
            {title ? (
              <Text accessibilityRole="header" maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[calm ? FONT.heading : FONT.title, { fontSize: FS.xxl, lineHeight: 32, color: t.onNavy }]}>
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

/** Detailseite: Kopf mit Zurück und Titel, darunter scrollender Inhalt. `back` ist das Ziel, wenn es keinen Verlauf gibt. */
/**
 * Fester Fuß einer Detailseite (Termin anlegen: Zusammenfassung und „Anlegen“ bleiben stehen, während der Inhalt scrollt).
 * Ohne `DetailScreen` drumherum ist der Wert `null`; dann rendert der Inhalt seinen Fuß selbst.
 */
export const ScreenFooter = createContext<((node: ReactNode) => void) | null>(null);

export function DetailScreen({
  title,
  subtitle,
  back,
  actions,
  headerChildren,
  testID,
  children,
  tint,
}: {
  title: string;
  subtitle?: string;
  back: string;
  actions?: ReactNode;
  headerChildren?: ReactNode;
  testID?: string;
  children: ReactNode;
  tint?: string | null;
}) {
  const t = useTheme();
  const [footer, setFooter] = useState<ReactNode>(null);
  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader tint={tint} title={title} subtitle={subtitle} actions={actions} onBack={() => (router.canGoBack() ? router.back() : router.replace(back as never))}>
        {headerChildren}
      </NavyHeader>
      <ScreenFooter.Provider value={setFooter}>
        <Screen>{children}</Screen>
      </ScreenFooter.Provider>
      {footer ? (
        <View style={[styles.detailFooter, { backgroundColor: t.bg, borderTopColor: t.divider }]}>
          <View style={styles.detailFooterInner}>{footer}</View>
        </View>
      ) : null}
    </View>
  );
}

/** Abschnitt: Überschrift in der Textschrift, halbfett (Entwurf: „Deine Antwort“, „Mit wem?“). */
export function Section({ title, action, children, testID }: { title?: string; action?: ReactNode; children: ReactNode; testID?: string }) {
  const t = useTheme();
  // Ansicht „Minimalistisch“: kleine, kräftige Überschrift, mehr Luft zum Inhalt davor (Entwurf „Ruhige Ansicht“)
  const calm = useCalm();
  return (
    <View testID={testID} style={{ gap: 8, marginTop: calm ? 6 : 0 }}>
      {title || action ? (
        <View style={styles.sectionHead}>
          {title ? (
            <Text accessibilityRole="header" style={{ fontSize: calm ? FS.md : FS.lg, fontWeight: calm ? '900' : '700', color: t.text, flexGrow: 1, flexShrink: 1 }}>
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

/** Zusammengehörige Zeilen in einer Fläche mit Trennern innen; in der Ansicht „Minimalistisch“ ohne Fläche, nur mit Linien. */
export function Group({ children, style, testID }: { children: ReactNode; style?: ViewStyle; testID?: string }) {
  const t = useTheme();
  const calm = useCalm();
  const items: ReactNode[] = [];
  const walk = (nodes: ReactNode) =>
    Children.forEach(nodes, (c) => {
      if (c == null || c === false) return;
      if (isValidElement(c) && c.type === Fragment) walk((c.props as { children?: ReactNode }).children);
      else items.push(c);
    });
  walk(children);
  return (
    <View
      testID={testID}
      style={[
        styles.group,
        calm
          ? { borderRadius: 0, borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.divider }
          : { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 },
        style,
      ]}
    >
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
  selected,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  icon?: IconType;
  trailing?: ReactNode;
  chevron?: boolean;
  /** Farbmarke links (Gruppen- bzw. Terminfarbe). */
  stripe?: string;
  onPress?: () => void;
  testID?: string;
  titleStyle?: TextStyle;
  accessibilityLabel?: string;
  /** Gewählt (zweispaltige Ansicht: die Seite rechts gehört zu dieser Zeile). */
  selected?: boolean;
}) {
  const t = useTheme();
  const calm = useCalm();
  const press = usePressStyle(t);
  const body = (
    <>
      {stripe ? <View style={[styles.stripe, { backgroundColor: stripe }]} /> : null}
      {/* „Minimalistisch“: Symbole leise, die Vereinsfarbe bleibt der Hauptaktion */}
      {leading ?? (Icon ? <Icon size={20} color={calm ? t.muted : t.dark ? t.accent : t.primary} strokeWidth={2} /> : null)}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {typeof title === 'string' ? (
          <Text style={[{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }, titleStyle]}>{title}</Text>
        ) : (
          title
        )}
        {typeof subtitle === 'string' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : subtitle}
      </View>
      {trailing ? <View style={{ alignSelf: 'center' }}>{trailing}</View> : null}
      {chevron ?? !!onPress ? <ChevronRight size={18} color={t.muted} strokeWidth={2.2} /> : null}
    </>
  );
  if (!onPress) return <View testID={testID} style={styles.row}>{body}</View>;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={selected ? { selected } : undefined}
      style={(s) => [styles.row, selected && { backgroundColor: t.surface2 }, press(s as never)]}
    >
      {body}
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------- Bedienelemente

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'toggle';

/**
 * Knopf: `primary` gefüllt in der Primärfarbe (eine Hauptaktion je Bereich), `secondary` mit Rahmen und Textfarbe,
 * `ghost` als Textknopf in der Akzentfarbe, `danger` gefüllt rot, `toggle` wie secondary und gefüllt, wenn aktiv.
 */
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
  icon: Icon,
  grey,
}: {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  active?: boolean;
  disabled?: boolean;
  testID?: string;
  /** Eigene Farbe (Rahmen/Füllung), z. B. Statusfarbe oder Gefahr. */
  color?: string;
  /** Auf der Kopffarbe: Rahmen und Schrift hell. */
  onNavy?: boolean;
  style?: ViewStyle;
  /** Für Screenreader, wenn `label` nur ein Zeichen ist (z. B. „↑“) */
  a11yLabel?: string;
  /** Symbol vor dem Text (z. B. „+“ bei „Neuer Chat“). */
  icon?: IconType;
  /** Gesperrt grau wie in „Minimalistisch“, auch im Standard (Fuß „Termin anlegen“: der Grund steht darüber) */
  grey?: boolean;
}) {
  const t = useTheme();
  const calm = useCalm();
  const press = usePressStyle(t, onNavy);
  // „Minimalistisch“: Umschalter ohne Vereinsfarbe, gewählt mit dunklem Rahmen und Haken (`choiceLook`)
  const choice = kind === 'toggle' && calm && !onNavy && !color ? choiceLook(t, !!active, true) : null;
  const base = kind === 'danger' ? t.danger : (color ?? t.primary);
  const filled = !choice && (kind === 'primary' || kind === 'danger' || (kind === 'toggle' && active));
  const link = onNavy ? t.accent : markInk(t);
  // „Minimalistisch“: gesperrte Hauptaktion grau statt blass in der Vereinsfarbe
  const greyed = (calm || grey) && filled && disabled && !color && kind !== 'danger';
  const bg = greyed ? t.divider : filled ? base : 'transparent';
  const fg = greyed ? t.muted : choice ? choice.ink : filled ? readableOn(base, t) : onNavy ? t.onNavy : kind === 'ghost' ? (color ?? link) : color ?? t.text;
  const border = kind === 'ghost' ? 'transparent' : greyed ? t.divider : filled ? base : onNavy ? 'rgba(255,255,255,0.4)' : (color ?? t.border);
  const ChoiceIcon = choice && active && !Icon ? Check : Icon;
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      style={(s) => [styles.button, kind === 'ghost' && styles.ghost, { backgroundColor: bg, borderColor: border }, choice?.box, press(s as never), disabled && !greyed && { opacity: 0.5 }, style]}
    >
      {ChoiceIcon ? <ChoiceIcon size={18} color={fg} strokeWidth={2.5} /> : null}
      <Text style={{ color: fg, fontWeight: choice?.weight ?? '700', fontSize: FS.md, flexShrink: 1, textAlign: 'center' }}>{label}</Text>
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

/** Hauptaktion einer Seite: Knopf mit „+“ und Text (Entwurf: „Neuer Chat“); am Handy bei wenig Platz nur das Symbol. */
export function PrimaryAction({ label, onPress, testID, icon, compact }: { label: string; onPress: () => void; testID?: string; icon?: IconType; compact?: boolean }) {
  const wide = useWindowDimensions().width >= DESKTOP_MIN;
  return compact && !wide ? (
    <IconButton testID={testID} icon={icon ?? Plus} label={label} filled onPress={onPress} />
  ) : (
    <Button testID={testID} label={label} icon={icon ?? Plus} onPress={onPress} />
  );
}

/** 44-px-Knopf mit Symbol; `label` ist Pflicht (Screenreader). */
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
  disabled,
}: {
  icon: IconType;
  label: string;
  onPress: () => void;
  testID?: string;
  count?: number;
  onNavy?: boolean;
  size?: number;
  active?: boolean;
  /** Gefüllt in der Primärfarbe (eine Hauptaktion je Seite). */
  filled?: boolean;
  disabled?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const press = usePressStyle(t, onNavy);
  const color = filled ? t.onPrimary : onNavy ? t.onNavy : t.text;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={disabled ? { disabled } : undefined}
      accessibilityLabel={count ? tr('maintenance.countNew', { label, count }) : label}
      style={(s) => [styles.iconButton, press(s as never), active && { backgroundColor: onNavy ? 'rgba(255,255,255,0.12)' : t.surface2 }, filled && { backgroundColor: t.primary }, disabled && { opacity: 0.35 }]}
    >
      <Icon size={size} color={color} strokeWidth={2} />
      {count ? <Badge count={count} style={{ position: 'absolute', top: 4, right: 2 }} /> : null}
    </Pressable>
  );
}

/** Zähler in Signalfarbe (nur für Ungelesenes) oder Text-Marke; in der Ansicht „Minimalistisch“ dunkel in Textfarbe. */
export function Badge({ count, label, testID, style, muted }: { count?: number; label?: string; testID?: string; style?: ViewStyle; muted?: boolean }) {
  const t = useTheme();
  const calm = useCalm();
  const text = label ?? (count && count > 99 ? '99+' : String(count ?? ''));
  const [bg, fg] = muted ? [t.surface2, t.muted] : calm ? [t.text, t.bg] : [t.signal, t.onSignal];
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: bg }, style]}>
      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ color: fg, fontSize: 12, lineHeight: 15, fontWeight: '900' }}>{text}</Text>
    </View>
  );
}

/** Auswahl oder Filter (Entwurf: Erinnerung, Rudel wählen): gewählt mit Fläche und Rahmen in der Akzentfarbe. */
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
  const calm = useCalm();
  const press = usePressStyle(t);
  const ring = calm ? t.text : t.dark ? t.accent : t.primary;
  // „Minimalistisch“: gewählt hell mit dunklem Rahmen wie alle Wahl-Knöpfe (`choiceLook`)
  const look = calm ? choiceLook(t, !!selected, true).box : { backgroundColor: selected ? t.chip : 'transparent', borderColor: selected ? ring : t.border };
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      style={(s) => [styles.chip, look, press(s as never)]}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <Text style={{ fontSize: FS.md - 1, fontWeight: selected ? (calm ? '900' : '700') : '400', color: selected || !calm ? t.text : t.muted }}>{label}</Text>
      {selected ? <Check size={14} color={ring} strokeWidth={2.6} /> : null}
    </Pressable>
  );
}

/** Umschalter (Entwurf: Filter der Chats): gewählt gefüllt in Textfarbe, sonst mit Rahmen. */
/**
 * `compact`: niedriger und kleiner gesetzt für Filterzeilen über Listen (Chats, Suche); die Tippfläche bleibt bei
 * 44 px (`COMPACT_TARGET`).
 */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  compact,
}: {
  options: { key: K; label: string; testID?: string }[];
  value: K;
  onChange: (k: K) => void;
  compact?: boolean;
}) {
  const t = useTheme();
  const calm = useCalm();
  const press = usePressStyle(t);
  // „Minimalistisch“: Reiter mit Unterstrich statt gefüllter Knöpfe (Vereinsfarbe nur für die Hauptaktion)
  if (calm)
    return (
      <View accessibilityRole="tablist" style={[styles.tabsCalm, { borderColor: t.divider }]}>
        {options.map((o) => {
          const on = o.key === value;
          return (
            <Pressable
              key={o.key}
              testID={o.testID}
              onPress={() => onChange(o.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              aria-selected={on}
              style={(s) => [styles.tabCalm, { borderBottomColor: on ? t.text : 'transparent' }, (s as { focused?: boolean }).focused && focusRing(t), (s as { pressed?: boolean }).pressed && { opacity: 0.7 }]}
            >
              <Text style={{ fontSize: compact ? FS.sm + 1 : FS.md - 1, fontWeight: on ? '900' : '400', color: on ? t.text : t.muted }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    );
  return (
    <View accessibilityRole="tablist" style={[styles.segmented, compact && { gap: 4 }]}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            onPress={() => onChange(o.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            // react-native-web gibt accessibilityState nicht als aria-selected aus; Screenreader im Browser brauchen es
            aria-selected={on}
            style={(s) =>
              compact
                ? [COMPACT_TARGET, styles.segmentCompact, (s as { pressed?: boolean }).pressed && { opacity: 0.85 }]
                : [styles.segment, on ? { backgroundColor: t.text, borderColor: t.text } : { borderColor: t.border }, press(s as never)]
            }
          >
            {(s) => (
              <>
                {compact ? (
                  <CompactFace
                    style={[{ borderRadius: RADIUS }, on ? { backgroundColor: t.text, borderColor: t.text } : { borderColor: t.border }, (s as { focused?: boolean }).focused && focusRing(t)]}
                  />
                ) : null}
                <Text style={{ fontSize: compact ? FS.sm : FS.md - 1, fontWeight: '700', color: on ? t.bg : t.text }}>{o.label}</Text>
              </>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Dabei / Vielleicht / Nein als gleich breite Knöpfe (Entwurf: „Deine Antwort“): gewählt in der Primärfarbe mit Haken
 * (in der Ansicht „Minimalistisch“ hell mit dunklem Rahmen, `choiceLook`),
 * sonst mit Rahmen. Bei „Gut lesbar“ höher. testIDs wie `rsvp-going`.
 */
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
  const readable = useDisplay().prefs.readable;
  const calm = useCalm();
  const press = usePressStyle(t);
  return (
    <View accessibilityRole="radiogroup" style={styles.rsvp}>
      {options.map((s) => {
        const on = value === s || (s === 'going' && value === 'waitlist');
        const off = disabled || !!isDisabled?.(s);
        const look = choiceLook(t, on, calm);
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
              readable && { minHeight: 60 },
              look.box,
              press(st as never),
              off && { opacity: 0.45 },
            ]}
          >
            {on ? <Check size={16} color={look.ink} strokeWidth={3} /> : null}
            <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: look.weight, color: look.ink }}>
              {statusLabel(s, locale)}
            </Text>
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
  // Hilfe und Fehler gehören für Screenreader zum Feld: im Web über die Verknüpfung, nativ als Hinweis
  const noteId = useId();
  const note = error || help;
  const linked = Platform.OS === 'web' ? { 'aria-describedby': note ? noteId : undefined, 'aria-invalid': error ? true : undefined } : { accessibilityHint: note || undefined };
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        {...linked}
        placeholderTextColor={t.faint}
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
          { color: t.text, backgroundColor: t.surface, borderColor: error ? t.danger : focused ? markInk(t) : t.dark ? t.surface : t.border },
          // Ring über dem Rahmen statt daneben: sonst zwei Linien
          focused && { ...focusRing(t), outlineOffset: -1 },
          input.multiline && { minHeight: 96, textAlignVertical: 'top', paddingTop: 12 },
          input.style as TextStyle,
        ]}
      />
      {error ? <Text nativeID={noteId} testID={errorTestID} style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : help ? <Text nativeID={noteId} style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
    </View>
  );
}

export function SwitchRow({
  label,
  help,
  value,
  onChange,
  disabled,
  testID,
}: {
  label: string;
  help?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  /** Gesperrt; `help` nennt den Grund. */
  disabled?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const calm = useCalm();
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{label}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        // „Minimalistisch“: an in Textfarbe statt in der Vereinsfarbe
        trackColor={{ true: calm ? t.text : t.primary, false: t.border }}
        thumbColor={value && (t.dark || calm) ? t.bg : '#ffffff'}
        // react-native-web nimmt für „an“ einen eigenen Knopf (Vorgabe Türkis, nicht aus dem Theme)
        {...({ activeThumbColor: t.dark || calm ? t.bg : '#ffffff' } as object)}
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
  // „Minimalistisch“: keine Fläche, die Farbe nur als kleine Marke vor dem Wort
  if (useCalm())
    return (
      <View testID={testID} style={[styles.pill, styles.pillCalm]}>
        <View style={[styles.pillDot, { backgroundColor: color }]} />
        <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
      </View>
    );
  return (
    <View testID={testID} style={[styles.pill, { backgroundColor: color }]}>
      <Text numberOfLines={1} style={{ color: readableOn(color, t), fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}
export const Pill = StatusPill;

/**
 * Marke im Ton der Fläche (Entwurf: „Dabei“, „Vielleicht“, „Offen“): `chip` ruhig auf Chip-Fläche, `signal` als Rahmen in
 * Signalfarbe (offen, Handlungsbedarf), `outline` neutral mit Rahmen, `dashed` gestrichelt (Warteliste).
 */
export function Tag({ label, tone = 'chip', testID }: { label: string; tone?: 'chip' | 'muted' | 'signal' | 'outline' | 'dashed'; testID?: string }) {
  const t = useTheme();
  const calm = useCalm();
  // „Minimalistisch“: Marken („Admin“, „Dabei“, „Eskaliert“) als Text ohne Fläche und Rahmen, Signal in der
  // Signalfarbe; gestrichelt (Warteliste) und neutral gerahmt bleiben, der Rahmen trägt dort die Bedeutung
  if (calm && (tone === 'chip' || tone === 'muted' || tone === 'signal'))
    return (
      <View testID={testID} style={[styles.pill, styles.pillCalm]}>
        <Text numberOfLines={1} style={{ color: tone === 'signal' ? t.signal : t.muted, fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
      </View>
    );
  const look: ViewStyle =
    tone === 'chip'
      ? { backgroundColor: t.chip }
      : tone === 'muted'
        ? { backgroundColor: t.divider }
        : { borderWidth: 1, borderColor: tone === 'signal' ? t.signal : t.border, borderStyle: tone === 'dashed' ? 'dashed' : 'solid' };
  const color = tone === 'chip' ? t.onChip : tone === 'signal' ? t.signal : tone === 'muted' ? t.text : t.muted;
  return (
    <View testID={testID} style={[styles.pill, look]}>
      <Text numberOfLines={1} style={{ color, fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

/**
 * Gruppen eines Termins in deren Farbe (Entwurf: kleines Quadrat vor dem Namen, gedämpfte Schrift).
 * `onNavy` für die Kopfzeile der Detailseite.
 */
export function GroupChips({ groups, onNavy, testID }: { groups: { id: string; name: string; color: string | null }[]; onNavy?: boolean; testID?: string }) {
  const t = useTheme();
  if (!groups.length) return null;
  return (
    <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, columnGap: 12, rowGap: 4 }}>
      {groups.map((g) => {
        const color = /^#[0-9a-f]{6}$/i.test(g.color ?? '') ? (g.color as string) : t.primary;
        return (
          <View key={g.id} testID={`${testID ?? 'group-chip'}-${g.id}`} style={styles.groupChip}>
            <View style={[styles.groupDot, { backgroundColor: color }]} />
            <Text numberOfLines={1} style={{ color: onNavy ? t.mutedOnNavy : t.muted, fontSize: FS.sm, flexShrink: 1 }}>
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
 * Form wie im Entwurf: Quadrat mit der gemeinsamen Rundung, Initialen in der Titel-Schrift.
 */
/** Quadrat mit Initialen, Foto oder Icon; `round` für Personen in Listen, in denen auch Gruppen stehen (Chats). */
export function Avatar({ name, color, size = 32, id, icon: Icon, round }: { name?: string | null; color?: string | null; size?: number; id?: string | null; icon?: IconType; round?: boolean }) {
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
  const bg = id || color ? avatarColor(id, color) : t.divider;
  // Selbst gewählte Farben können dem Seitenhintergrund gleichen: dann trägt das Quadrat einen Rahmen
  const framed = contrast(bg, t.bg) < 1.4;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: round ? size / 2 : Math.min(RADIUS, size / 4),
        overflow: 'hidden',
        backgroundColor: bg,
        alignItems: 'center',
        justifyContent: 'center',
        ...(framed && { borderWidth: 1, borderColor: t.border }),
      }}
    >
      {Icon ? (
        <Icon size={size * 0.5} color={readableOn(bg, t)} strokeWidth={2} />
      ) : (
        // Initialen wachsen mit dem Quadrat, nicht mit der Systemschrift
        <Text maxFontSizeMultiplier={1} style={{ fontFamily: FAMILY.display, color: readableOn(bg, t), fontSize: size * 0.42, lineHeight: size * 0.5 }}>{initials || '?'}</Text>
      )}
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
    <View style={[styles.center, { backgroundColor: t.bg }]}>
      <ActivityIndicator color={markInk(t)} />
      <Muted style={{ marginTop: 8 }}>{label ?? tr('common.loading')}</Muted>
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Hüllen für den älteren Stand

export function Title({ children, style, testID }: { children: ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" testID={testID} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text }, style]}>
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
    <Text testID={testID} style={[{ color: t.text, fontSize: FS.md, lineHeight: 23 }, style]}>
      {children}
    </Text>
  );
}

/** Eigenständige Fläche (Gruppe mit einem Inhalt). */
export function Card({ children, style, onPress, testID }: { children: ReactNode; style?: ViewStyle; onPress?: () => void; testID?: string }) {
  const t = useTheme();
  const press = usePressStyle(t);
  const base = [styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }, style];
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
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={[{ gap: 6, alignItems: 'center' }, contentStyle]}>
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
  detailFooter: { borderTopWidth: 1 },
  detailFooterInner: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  // Reicht der Platz nicht, rutschen die Aktionen unter den Titel (nativ würde der Titel sonst auf ein Zeichen Breite schrumpfen)
  screenHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 8, minHeight: 44 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  extras: { flexDirection: 'row', alignItems: 'center', marginRight: -10 },
  navyInner: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 4, paddingBottom: 12 },
  navyBar: { flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: 4 },
  navyActions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 4 },
  navyBody: { paddingHorizontal: 12, gap: 8, marginTop: 2 },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 32 },
  group: { borderRadius: RADIUS, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 56 },
  stripe: { width: 9, height: 9, borderRadius: 2, alignSelf: 'center' },
  button: { maxWidth: '100%', flexDirection: 'row', gap: 6, paddingVertical: 8, paddingHorizontal: 14, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  ghost: { paddingHorizontal: 8 },
  iconButton: { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  groupChip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 20, maxWidth: 260, flexShrink: 1 },
  groupDot: { width: 9, height: 9, borderRadius: 2 },
  badge: { minWidth: 20, minHeight: 20, borderRadius: RADIUS, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  chip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1 },
  dot: { width: 9, height: 9, borderRadius: 2 },
  segmented: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, gap: 6 },
  segment: { minHeight: 44, minWidth: 64, paddingHorizontal: 14, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  segmentCompact: { justifyContent: 'center', paddingHorizontal: 10 },
  tabsCalm: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, columnGap: 18, borderBottomWidth: 1 },
  tabCalm: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, borderBottomWidth: 3, marginBottom: -1 },
  rsvp: { flexDirection: 'row', gap: 6 },
  rsvpButton: { flex: 1, flexDirection: 'row', minHeight: 48, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 4 },
  input: { minHeight: 48, borderRadius: RADIUS, borderWidth: 1, paddingHorizontal: 14, fontSize: FS.md },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 24 },
  card: { borderRadius: RADIUS, padding: 14, gap: 8 },
  pill: { minHeight: 26, justifyContent: 'center', paddingHorizontal: 9, borderRadius: RADIUS, alignSelf: 'flex-start' },
  pillCalm: { paddingHorizontal: 0, flexDirection: 'row', alignItems: 'center', gap: 5 },
  pillDot: { width: 8, height: 8, borderRadius: 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
