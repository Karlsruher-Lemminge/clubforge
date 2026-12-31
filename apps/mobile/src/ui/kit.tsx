/**
 * UI-Bausteine. Bildschirme bauen nur hieraus und aus RN-Grundelementen.
 *
 * Neu: ScreenHeader, NavyHeader, Section, Group, ListRow, Chip, Segmented, IconButton, AnswerBar, AnswerMark, Switch, Badge, TextField, SwitchRow,
 * EmptyState. Die älteren Namen (Screen, Title, Muted, Body, Card, Button, Pill, Avatar, Loading, Empty, Row) bleiben als
 * dünne Hüllen bestehen, damit vorhandener Code unverändert kompiliert und im neuen Stil erscheint.
 *
 * `Text` und `TextInput` ersetzen die aus react-native: sie setzen aus `fontWeight` bzw. den logischen Namen in `FAMILY`
 * die Schrift des Vereins ein (ein `fontWeight` auf einer geladenen Einzelschrift würde im Web Kunst-Fett erzeugen) und
 * rechnen bei „Gut lesbar“ die Größe hoch. Fremde Familien (clubforge-Serif, Monospace) bleiben unberührt.
 *
 * Jede Art hat ihre eigene Form (Umbau 0.8.3): Aktion (`Button`) gefüllt oder getönt in der Vereinsfarbe, Auswahl
 * (`Segmented`) als gemeinsame Schiene, Antwort (`AnswerBar`) in Statusfarben, Ein/Aus (`Switch`), Mehrfachauswahl (`Chip`)
 * als runde Marke mit Haken. Die Vereinsfarbe heißt „hier tippen“ oder „hier fehlt etwas“; Uhrzeiten, Etiketten und
 * Überschriften stehen in Textfarbe.
 * Farben, Schrift und hell/dunkel kommen aus der Marke des Vereins, nie aus diesem Code.
 */
import { avatarColor, caretShare, type CommitmentStatus, contrast, DESKTOP_MIN, ensureContrast, GRID_MAX, mixHex, restoreOffset, revealMove, statusLabel, textScaleFromRootPx } from '@clubforge/core';
import { router } from 'expo-router';
import { Children, createContext, Fragment, isValidElement, type ReactNode, type Ref, type RefObject, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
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
  type ScrollViewProps,
  StyleSheet,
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
import { useSafeAreaInsets } from './insets';

import { useFileUrl, useMemberPhoto } from '../attachment-context';
import { useBranding } from '../clubs/branding';
import { READABLE_SCALE, useDisplay } from '../display';
import { useGroupTone } from '../group-tones';
import { useI18n } from '../i18n';
import { FAMILY, FS, resolveFont, useFaces } from './fonts';
import { Check, ChevronLeft, ChevronRight, type IconType, Plus, X } from './icons';
import { ACTION_RADIUS, CARD_RADIUS, choiceLook, focusRing, FONT, headerBg, INPUT_RADIUS, markInk, onFill, PatchTheme, RADIUS, RAIL_RADIUS, ringInside, statusColor, type Theme, usePaperPatch, useTheme } from './theme';
import { leave, useBackTarget } from './back';
import { scrollMemory } from './remember';
import { useTabAgain } from './tab-again';
import { useReserveToastSpace } from './toast-space';

// ------------------------------------------------------------------------------------------------- Schrift

const InText = createContext(false);

/** Vom Rahmen (Handy): Sync-Status, Suche und Glocke, die jede Kopfzeile rechts zeigt. */
export const HeaderExtras = createContext<ReactNode>(null);
/** Nur der Sync-Status: Unterseiten haben Suche und Glocke nicht, sie stehen auf den Hauptseiten (Handy) */
export const HeaderSync = createContext<ReactNode>(null);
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
 */
function useTextFonts() {
  const { font, customFont } = useBranding();
  const { readable } = useDisplay().prefs;
  const faces = useFaces(readable ? 'readable' : font, customFont);
  return { faces, scale: readable ? READABLE_SCALE : 1, system: browserTextScale() };
}

/**
 * Logische Familie und Gewicht in die geladene Schrift übersetzen; Größen bei „Gut lesbar“ und nach der Textgröße des
 * Browsers hochrechnen, Letzteres höchstens bis `maxFontSizeMultiplier` (wie die Systemschrift nativ).
 */
function fontStyle(style: StyleProp<TextStyle>, nested: boolean, fonts: ReturnType<typeof useTextFonts>, max?: number | null): TextStyle {
  const flat = StyleSheet.flatten(style) ?? {};
  const system = max && max >= 1 ? Math.min(fonts.system, max) : fonts.system;
  const resolved = resolveFont(flat as never, fonts.faces, fonts.scale * system, nested);
  // Fremde Familien sind Code und Schlüssel: nie trennen
  if (!resolved) return Platform.OS === 'web' ? ({ ...flat, hyphens: 'manual' } as TextStyle) : flat;
  const { fontWeight: _w, fontFamily: _f, ...rest } = flat;
  const out: TextStyle = { ...rest };
  if (resolved.fontFamily) out.fontFamily = resolved.fontFamily;
  if (resolved.fontSize != null) out.fontSize = resolved.fontSize;
  if (resolved.lineHeight != null) out.lineHeight = resolved.lineHeight;
  return out;
}

/**
 * Systemschrift, einmal an der Wurzel gelesen. Ändert sie sich bei laufender App, zeichnet iOS stehende Texte größer, ohne
 * sie neu zu messen, und schneidet sie ab: `Text` entsteht dann über seinen Schlüssel neu.
 */
const FontScale = createContext(1);
export function FontScaleProvider({ children }: { children: ReactNode }) {
  const { fontScale } = useWindowDimensions();
  return <FontScale.Provider value={Platform.OS === 'ios' ? fontScale : 1}>{children}</FontScale.Provider>;
}

export function Text({ style, ...props }: TextProps) {
  const scale = useContext(FontScale);
  const nested = useContext(InText);
  const fonts = useTextFonts();
  return (
    <InText.Provider value>
      {/* Silbentrennung: im Web über `hyphens` (public/index.html), iOS bietet React Native keine */}
      <RNText key={scale} {...(Platform.OS === 'android' ? { android_hyphenationFrequency: 'normal' as const } : {})} {...props} style={fontStyle(style, nested, fonts, props.maxFontSizeMultiplier)} />
    </InText.Provider>
  );
}

/**
 * Android: Kommt der Fokusring (`outline*`) erst mit dem Fokus dazu, tauscht React Native 0.86 den Hintergrund des Feldes
 * aus und mit ihm den Innenabstand gegen den des Systems; der Text klebt dann am Rand. Von Anfang an vorhanden, bleibt er.
 */
const OUTLINED = Platform.OS === 'android' ? ({ outlineWidth: 0, outlineOffset: 2 } as object) : null;

export function TextInput({ style, ...props }: TextInputProps & { ref?: Ref<RNTextInput> }) {
  const fonts = useTextFonts();
  const follow = useCaretEvents(props);
  const own = OUTLINED ? [OUTLINED, style] : style;
  // Android legte im Querformat sonst ein eigenes Eingabefeld über die ganze Seite, bei der Suche auch über die Treffer
  return <RNTextInput disableFullscreenUI {...props} {...follow} style={fontStyle(own as StyleProp<TextStyle>, false, fonts, props.maxFontSizeMultiplier)} />;
}

interface Caret {
  text: string;
  index: number;
}
interface CaretFollow {
  /** Feld bekommt oder verliert den Fokus (`null`) */
  set: (c: Caret | null) => void;
  /** Cursor bewegt oder Feld gewachsen */
  moved: () => void;
}
/** Die Seite, die dem Cursor mehrzeiliger Felder folgt (`useCaretScroll`) */
const CaretScroll = createContext<CaretFollow | null>(null);

/** iOS holt nur beim Öffnen der Tastatur die Cursorzeile ins Bild und lässt ein wachsendes Feld dahinter verschwinden. */
function useCaretEvents(props: TextInputProps): TextInputProps | null {
  const follow = useContext(CaretScroll);
  const caret = useRef<Caret>({ text: '', index: Infinity }).current;
  caret.text = props.value ?? props.defaultValue ?? '';
  if (Platform.OS !== 'ios' || !props.multiline || !follow) return null;
  return {
    onFocus: (e) => {
      follow.set(caret);
      props.onFocus?.(e);
    },
    onBlur: (e) => {
      follow.set(null);
      props.onBlur?.(e);
    },
    onSelectionChange: (e) => {
      const { start, end } = e.nativeEvent.selection;
      if (start === end) {
        caret.index = end;
        follow.moved();
      }
      props.onSelectionChange?.(e);
    },
    onContentSizeChange: (e) => {
      follow.moved();
      props.onContentSizeChange?.(e);
    },
  };
}

/**
 * Obergrenze der System- bzw. Browserschrift für Text in Flächen fester Größe (Reiterleiste, Zähler, Wochenleiste) und
 * für Titel und große Zahlen, die schon groß sind: Bei 200 % würden sie abgeschnitten oder ließen dem Inhalt keinen
 * Platz. Fließtext und Beschriftungen wachsen unbegrenzt mit.
 */
export const CHROME_TEXT_MAX = 1.3;

/**
 * Obergrenze für Knöpfe, Auswahl, Marken und Zeilentitel: 200 % (WCAG 1.4.4). iOS geht bis 310 %, dann bricht am
 * schmalen Handy schon „bearbeiten“ mitten im Wort, und die Bedienung verdrängt den Inhalt.
 */
export const CONTROL_TEXT_MAX = 2;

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

/** Knöpfe geben beim Drücken leicht nach; bei reduzierter Bewegung werden sie nur blasser. */
function usePressFeel(t: Theme, onNavy = false) {
  const still = useReduceMotion();
  const press = usePressStyle(t, onNavy);
  return (state: { pressed: boolean; focused?: boolean }) =>
    still ? press(state) : { ...press(state), opacity: state.pressed ? 0.92 : 1, transform: [{ scale: state.pressed ? 0.97 : 1 }] };
}

// Eine Anmeldung für alle Knöpfe statt einer je Knopf
let reduceMotion = false;
const motionListeners = new Set<() => void>();
let motionStarted = false;
function subscribeMotion(l: () => void) {
  motionListeners.add(l);
  if (!motionStarted) {
    motionStarted = true;
    const set = (v: boolean) => {
      reduceMotion = v;
      motionListeners.forEach((f) => f());
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(set);
    AccessibilityInfo.addEventListener('reduceMotionChanged', set);
  }
  return () => void motionListeners.delete(l);
}

export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribeMotion, () => reduceMotion, () => false);
}

/** Faktor der Textgröße insgesamt (System bzw. Browser und „Gut lesbar“): ab etwa 1,5 stapeln Bauteile, statt zu quetschen. */
export function useTextScale(): number {
  const { fontScale } = useWindowDimensions();
  const { readable } = useDisplay().prefs;
  return (Platform.OS === 'web' ? browserTextScale() : fontScale) * (readable ? READABLE_SCALE : 1);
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
  Platform.OS === 'ios' ? ({ keyboardShouldPersistTaps: 'handled', automaticallyAdjustKeyboardInsets: true, keyboardDismissMode: 'on-drag' } as const) : ({ keyboardShouldPersistTaps: 'handled' } as const);

/**
 * Wie viel die Tastatur von dieser Fläche verdeckt. Gemessen in Bildschirmkoordinaten; `KeyboardAvoidingView` rechnet
 * mit der Lage im übergeordneten Element und gibt unter Kopfzeile und über der Reiterleiste zu wenig Platz.
 */
function useKeyboardOverlap(ref: RefObject<View | null>, on: boolean) {
  const [pad, setPad] = useState(0);
  useEffect(() => {
    if (!on) return;
    const ios = Platform.OS === 'ios';
    const apply = (next: number, e: KeyboardEvent) => {
      // Android meldet keine Dauer
      if (e.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      setPad(next);
    };
    let open = false;
    const show = Keyboard.addListener(ios ? 'keyboardWillChangeFrame' : 'keyboardDidShow', (e) => {
      open = true;
      // Der eigene Rahmen ändert sich durch das Padding nicht, nur der Inhalt rückt nach oben
      ref.current?.measureInWindow((_x, y, _w, h) => {
        if (open) apply(Math.max(0, Math.round(y + h - e.endCoordinates.screenY)), e);
      });
    });
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', (e) => {
      open = false;
      apply(0, e);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, [ref, on]);
  return pad;
}

/**
 * Kurze Formulare mit einem Knopf unter dem Feld (Verein verbinden, Anmeldung). iOS und Android holen nur das aktive Feld
 * ins Bild, der Knopf bliebe unter der Tastatur; beim Code aus der Mail hat der Ziffernblock unter iOS nicht einmal eine
 * Eingabetaste. Deshalb scrollt die Seite so weit, dass auch der Knopf aus `KeyboardAction` darüber steht.
 */
const KeyboardActionRef = createContext<RefObject<View | null> | null>(null);

export function KeyboardFormScroll({ children, ...props }: ScrollViewProps) {
  const scroll = useRef<ScrollView>(null);
  const action = useRef<View>(null);
  const keyboardTop = useRef<number | null>(null);
  const settled = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reveal = () => {
    const top = keyboardTop.current;
    const area = scroll.current as unknown as { getNativeScrollRef?: () => View | null; getInnerViewRef?: () => View | null } | null;
    const frame = area?.getNativeScrollRef?.();
    const content = area?.getInnerViewRef?.();
    if (top === null || !frame || !content) return;
    // Scrollstand messen statt aus `onScroll` merken: Läuft noch eine Bewegung, wäre der gemerkte veraltet
    frame.measureInWindow((_fx, frameTop) =>
      content.measureInWindow((_cx, contentTop) =>
        action.current?.measureInWindow((_x, y, _w, h) => {
          const hidden = y + h + 12 - top;
          if (hidden > 0) scroll.current?.scrollTo({ y: frameTop - contentTop + hidden, animated: true });
        }),
      ),
    );
  };
  // Auf langsamen Geräten kommt `scrollTo` unter Android vor der neuen Größe an, danach scrollt das System nur bis zum Feld.
  // Deshalb noch einmal nachsehen, wenn die Seite ruht; wer selbst scrollt, behält seine Stelle.
  const recheck = () => {
    if (keyboardTop.current === null) return;
    clearTimeout(settled.current);
    settled.current = setTimeout(reveal, 120);
  };
  const release = () => {
    keyboardTop.current = null;
    clearTimeout(settled.current);
  };
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e.endCoordinates.screenY;
      reveal();
    });
    // `keyboardWillHide` gibt es nur unter iOS
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', release);
    return () => {
      show.remove();
      hide.remove();
      release();
    };
  }, []);
  return (
    <KeyboardActionRef.Provider value={action}>
      {/* onLayout: Unter Android macht `KeyboardRoom` die Fläche erst nach `keyboardDidShow` kleiner und damit scrollbar */}
      <ScrollView
        ref={scroll}
        scrollEventThrottle={16}
        onScroll={recheck}
        onScrollBeginDrag={release}
        onLayout={() => {
          reveal();
          recheck();
        }}
        onContentSizeChange={reveal}
        {...KEYBOARD_SCROLL}
        {...props}
      >
        {children}
      </ScrollView>
    </KeyboardActionRef.Provider>
  );
}

/**
 * Hält das Feld mit dem Cursor über der Tastatur, beim Öffnen und während der Text wächst (nur iOS, Android tut es selbst).
 * `reveal` misst alles neu, statt mitzuzählen: Einzug der Tastatur und Seite ändern sich unabhängig davon.
 */
function useCaretScroll(scroll: RefObject<ScrollView | null>): { follow: CaretFollow; reveal: () => void } {
  const caret = useRef<Caret | null>(null);
  const scale = useRef(1);
  scale.current = useTextScale();
  const [{ follow, reveal }] = useState(() => {
    const run = () => {
      const input = RNTextInput.State.currentlyFocusedInput();
      const area = scroll.current as unknown as { getNativeScrollRef?: () => View | null; getInnerViewRef?: () => View | null } | null;
      const frame = area?.getNativeScrollRef?.();
      const content = area?.getInnerViewRef?.();
      if (Platform.OS !== 'ios' || !input || !frame || !content) return;
      frame.measureInWindow((_x, top, _w, height) =>
        content.measureInWindow((_cx, contentTop) =>
          input.measureInWindow((_ix, y, w, h) => {
            const bottom = Math.min(top + height, Keyboard.metrics()?.screenY ?? Infinity);
            const c = caret.current;
            const share = c ? caretShare(c.text, c.index, (w - 24) / (8 * scale.current)) : 1;
            const move = revealMove({ top: y, height: h }, share, 24 * scale.current, { top, bottom });
            if (Math.abs(move) >= 1) scroll.current?.scrollTo({ y: Math.max(0, top - contentTop + move), animated: true });
          }),
        ),
      );
    };
    const set = (c: Caret | null) => {
      caret.current = c;
    };
    // Erst nach dem Zeichnen steht die neue Höhe fest
    const moved = () => void requestAnimationFrame(() => caret.current && run());
    return { follow: { set, moved }, reveal: run };
  });
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardDidShow', follow.moved);
    return () => show.remove();
  }, [follow]);
  return { follow, reveal };
}

/** Scrollfläche mit Eingabefeldern für Seiten mit eigenem festem Kopf; sonst `Screen`. */
export function FormScroll({ children, ...props }: ScrollViewProps) {
  const scroll = useRef<ScrollView>(null);
  const scrollTo = useScrollTo(scroll);
  const { follow } = useCaretScroll(scroll);
  return (
    <ScrollView ref={scroll} {...KEYBOARD_SCROLL} {...props}>
      <ScreenScroll.Provider value={scrollTo}>
        <CaretScroll.Provider value={follow}>{children}</CaretScroll.Provider>
      </ScreenScroll.Provider>
    </ScrollView>
  );
}

/** Der Knopf, der bei offener Tastatur sichtbar bleiben soll; außerhalb von `KeyboardFormScroll` ohne Wirkung. */
export function KeyboardAction({ children }: { children: ReactNode }) {
  return (
    <View ref={useContext(KeyboardActionRef)} collapsable={false}>
      {children}
    </View>
  );
}

/** Ist die Tastatur offen und das Fenster niedrig (Telefon)? Dann machen Leisten über dem Chat Platz für die Nachrichten. */
export function useTightForKeyboard(): boolean {
  const { height } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const ios = Platform.OS === 'ios';
    const subs = [Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setOpen(true)), Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setOpen(false))];
    return () => subs.forEach((s) => s.remove());
  }, []);
  return open && height < 1000;
}

/** Seiten mit festem Bereich unten (Eingabe im Chat, Knopf „Chat öffnen“): bleibt unter iOS über der Tastatur. */
export function KeyboardSafe({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const ref = useRef<View>(null);
  const pad = useKeyboardOverlap(ref, Platform.OS === 'ios');
  return (
    <View ref={ref} testID={testID} style={[styles.fill, style, pad ? { paddingBottom: pad } : null]}>
      {children}
    </View>
  );
}

/**
 * Rahmen um ganze Seiten und um den Inhalt von Dialogen mit Eingabefeldern: endet unter Android über der Tastatur. Das
 * Fenster reicht dort bis zum Bildschirmrand (edge-to-edge) und wird deshalb nicht mehr vom System verkleinert.
 * Scrollflächen holen das aktive Feld selbst ins Bild. Ein `Modal` hat ein eigenes Fenster und braucht einen eigenen Rahmen;
 * mit `sheet` gilt er auch unter iOS, sonst liegt der Knopf im Fuß des Blatts unter der Tastatur. Das Blatt bleibt dann
 * unter der Statusleiste, sein Inhalt gehört in `SheetScroll`. Die dunkle Fläche dahinter ist `backdrop`: Als Kind bliebe
 * sie im Padding und ließe Statusleiste und Rand der Tastatur hell.
 */
export function KeyboardRoom({ children, style, sheet, backdrop }: { children: ReactNode; style?: StyleProp<ViewStyle>; sheet?: boolean; backdrop?: ReactNode }) {
  const ref = useRef<View>(null);
  const insets = useSafeAreaInsets();
  const ios = Platform.OS === 'ios' && !!sheet;
  const overlap = useKeyboardOverlap(ref, Platform.OS === 'android' || ios);
  // Das Blatt hält unten schon den Abstand zum Home-Balken, der liegt jetzt unter der Tastatur
  const pad = ios ? Math.max(0, overlap - insets.bottom) : overlap;
  return (
    <View ref={ref} collapsable={false} style={[styles.fill, style, ios ? { paddingTop: insets.top } : null, pad ? { paddingBottom: pad } : null]}>
      {backdrop}
      {/* Eigene Ebene: absolut platzierte Hinweise (Toasts) beachten das Padding sonst nicht */}
      <View style={styles.fill} pointerEvents={backdrop ? 'box-none' : undefined}>
        {/* Felder in einem Dialog gehen die Seite dahinter nichts an */}
        <CaretScroll.Provider value={null}>{children}</CaretScroll.Provider>
      </View>
    </View>
  );
}

/**
 * Inhalt eines Blatts in `KeyboardRoom sheet`. Das Blatt wird mit der Tastatur kleiner; der automatische Einzug von iOS
 * rechnet mit der alten Höhe und ließe das aktive Feld hinter dem Fuß stehen. Deshalb holt es diese Fläche selbst ins Bild.
 */
export function SheetScroll({ children, ...props }: ScrollViewProps) {
  const scroll = useRef<ScrollView>(null);
  const { follow, reveal } = useCaretScroll(scroll);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const show = Keyboard.addListener('keyboardDidShow', reveal);
    return () => show.remove();
  }, [reveal]);
  return (
    <View collapsable={false} onLayout={reveal} style={{ flexShrink: 1 }}>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'ios' ? 'on-drag' : 'none'} {...props}>
        <CaretScroll.Provider value={follow}>{children}</CaretScroll.Provider>
      </ScrollView>
    </View>
  );
}

/**
 * Scrollt die Seite so, dass der Abschnitt oben steht (Kalender: Tipp auf einen Tag der Wochenleiste). Im Web über das
 * DOM, nativ relativ zum Inhalt der ScrollView gemessen; ohne beides passiert nichts.
 */
export const ScreenScroll = createContext<(node: View | null) => void>(() => undefined);

/** `ScreenScroll` für eine Scrollfläche. */
function useScrollTo(ref: RefObject<ScrollView | null>): (node: View | null) => void {
  return useCallback((node: View | null) => {
    if (!node) return;
    if (Platform.OS === 'web') {
      (node as unknown as { scrollIntoView?: (o: object) => void }).scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      return;
    }
    // `measureLayout` mit der Nummer des Inhalts gibt es in der neuen Architektur nicht mehr; Bildschirmkoordinaten gehen überall
    const area = ref.current as unknown as { getInnerViewRef?: () => View | null } | null;
    area?.getInnerViewRef?.()?.measureInWindow((_cx, top) => node.measureInWindow((_x, y) => ref.current?.scrollTo({ y: Math.max(0, y - top - 8), animated: true })));
  }, [ref]);
}

/**
 * Suchfeld mitten auf der Seite: Bei offener Tastatur rückt es nach oben, sonst lägen die Treffer darunter hinter ihr. `hits`
 * ändert sich mit den Treffern, denn weiter als bis ans Ende des Inhalts rollt die Seite nicht. `children` bekommt, was das Feld braucht.
 */
export function SearchToTop({ hits, children }: { hits: string; children: (field: { onFocus: () => void; onBlur: () => void }) => ReactNode }) {
  const scrollTo = useContext(ScreenScroll);
  const node = useRef<View>(null);
  const [focused, setFocused] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subs = [Keyboard.addListener('keyboardDidShow', () => setKeyboard(true)), Keyboard.addListener('keyboardDidHide', () => setKeyboard(false))];
    return () => subs.forEach((s) => s.remove());
  }, []);
  useEffect(() => {
    if (!focused || !keyboard) return;
    const frame = requestAnimationFrame(() => scrollTo(node.current));
    return () => cancelAnimationFrame(frame);
  }, [focused, keyboard, hits, scrollTo]);
  return (
    <View ref={node} collapsable={false}>
      {children({ onFocus: () => setFocused(true), onBlur: () => setFocused(false) })}
    </View>
  );
}

/** Nativ: rollt nur so weit, dass der Abschnitt ganz zu sehen ist, höchstens bis sein Anfang oben steht (Aufklappen). `end`: Er reicht bis ans Ende dieses Rahmens. */
export const ScreenReveal = createContext<(node: View | null, end?: View | null) => void>(() => undefined);

/**
 * `wide`: breiter als der Lesesatz, für Raster mit Seitenleiste (Woche und Monat im Kalender am Desktop).
 * `remember`: Scrollstand unter diesem Schlüssel merken und beim Zurückkommen wiederherstellen, sobald der Inhalt
 * (nach den Abfragen) hoch genug ist; scrollt man vorher selbst oder reicht er nach 2 s nicht, bleibt es dabei.
 */
export function Screen({ children, scroll = true, testID, wide, remember, onScrollStart }: { children: ReactNode; scroll?: boolean; testID?: string; wide?: boolean; remember?: string; onScrollStart?: () => void }) {
  const t = useTheme();
  const ref = useRef<ScrollView>(null);
  const restore = useRef(remember ? (scrollMemory.get(remember) ?? 0) : 0);
  const viewport = useRef(0);
  useEffect(() => {
    if (!restore.current) return;
    const timer = setTimeout(() => (restore.current = 0), 2000);
    return () => clearTimeout(timer);
  }, []);
  const content = useRef(0);
  const tryRestore = () => {
    const y = restoreOffset(restore.current, content.current, viewport.current);
    if (y === null) return;
    restore.current = 0;
    ref.current?.scrollTo({ y, animated: false });
  };
  const remembering = remember
    ? {
        scrollEventThrottle: 100,
        onScroll: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
          if (!restore.current) scrollMemory.set(remember, e.nativeEvent.contentOffset.y);
        },
        onLayout: (e: { nativeEvent: { layout: { height: number } } }) => {
          viewport.current = e.nativeEvent.layout.height;
          tryRestore();
        },
        onContentSizeChange: (_w: number, h: number) => {
          content.current = h;
          tryRestore();
        },
      }
    : {};
  const dragStarts = () => {
    restore.current = 0;
    onScrollStart?.();
  };
  const scrollTo = useScrollTo(ref);
  const reduce = useReduceMotion();
  useTabAgain(useContext(NarrowPane), () => {
    restore.current = 0;
    ref.current?.scrollTo({ y: 0, animated: !reduce });
  });
  const { follow } = useCaretScroll(ref);
  const still = useReduceMotion();
  const revealNode = useCallback((node: View | null, end: View | null = node) => {
    const area = ref.current as unknown as { getNativeScrollRef?: () => View | null; getInnerViewRef?: () => View | null } | null;
    const frame = area?.getNativeScrollRef?.();
    const content = area?.getInnerViewRef?.();
    if (Platform.OS === 'web' || !node || !end || !frame || !content) return;
    frame.measureInWindow((_x, top, _w, height) =>
      content.measureInWindow((_cx, contentTop) =>
        node.measureInWindow((_nx, y) =>
          end.measureInWindow((_ex, endY, _ew, endH) => {
            const bottom = Math.min(top + height, Keyboard.metrics()?.screenY ?? Infinity);
            const move = Math.min(endY + endH + 12 - bottom, y - 8 - top);
            if (move > 0) ref.current?.scrollTo({ y: top - contentTop + move, animated: !still });
          }),
        ),
      ),
    );
  }, [still]);
  const inner = <View style={[styles.inner, wide && { maxWidth: GRID_MAX }]}>{children}</View>;
  return scroll ? (
    <ScrollView ref={ref} testID={testID} style={{ backgroundColor: t.bg }} contentContainerStyle={styles.scroll} {...KEYBOARD_SCROLL} {...remembering} onScrollBeginDrag={dragStarts}>
      <ScreenScroll.Provider value={scrollTo}>
        <ScreenReveal.Provider value={revealNode}>
          <CaretScroll.Provider value={follow}>{inner}</CaretScroll.Provider>
        </ScreenReveal.Provider>
      </ScreenScroll.Provider>
    </ScrollView>
  ) : (
    <View testID={testID} style={[styles.fill, { backgroundColor: t.bg }]}>
      {inner}
    </View>
  );
}

/**
 * Seitenkopf der Reiter-Seiten: am Handy Logo des Vereins, Titel, Aktionen und rechts Sync-Status,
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
  return (
    <View style={[styles.screenHeader, narrow && { columnGap: 8 }]}>
      {brand}
      {/* Im Fenster am Rechner rutschen eher die Knöpfe in die nächste Zeile, als dass der Titel gekürzt wird. Schmal genug, dass am Handy auch mit Vereinswechsel und vier Knöpfen (Kalender) alles in einer Zeile bleibt */}
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: narrow ? 88 : Platform.OS === 'web' ? 'auto' : 120, minWidth: narrow ? 88 : 100 }}>
        <Text accessibilityRole="header" testID={testID} numberOfLines={1} {...(Platform.OS === 'web' ? null : { adjustsFontSizeToFit: true, minimumFontScale: 0.7 })} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[FONT.title, { fontSize: size, lineHeight: 34, color: t.text }]}>
          {title}
        </Text>
        {subtitle ? <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted, marginTop: 2 }}>{subtitle}</Text> : null}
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
  title?: string;
  subtitle?: ReactNode;
  titleStyle?: TextStyle;
  /** Bild vor dem Titel (Gruppe, Person) */
  leading?: ReactNode;
  /** Gruppenfarbe als Streifen über dem Kopf */
  stripe?: string | null;
}

/**
 * Kopf aller Detailseiten: Zurück, Titel und Aktionen in einer Zeile auf dem Seitenhintergrund; Schrift immer in `onNavy`.
 * Die Statusleiste oben deckt der Rahmen (Shell) ab.
 */
export function NavyHeader(props: NavyHeaderProps) {
  const patch = usePaperPatch();
  return (
    <PatchTheme patch={patch}>
      <NavyHeaderInner {...props} />
    </PatchTheme>
  );
}

function NavyHeaderInner({ onBack, backLabel, actions, children, testID, title, subtitle, titleStyle, leading, stripe }: NavyHeaderProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const extras = useContext(HeaderSync);
  const pane = useContext(NarrowPane);
  const { width } = useWindowDimensions();
  const narrow = width < 600 || pane;
  const size = narrow && (title?.length ?? 0) > 18 ? FS.xl - 2 : narrow ? FS.xl + 2 : FS.xxl;
  const heading = title ? (
    <Text accessibilityRole="header" maxFontSizeMultiplier={CHROME_TEXT_MAX} style={[FONT.title, { fontSize: size, lineHeight: size + 5, color: t.onNavy }, titleStyle]}>
      {title}
    </Text>
  ) : null;
  const sub = typeof subtitle === 'string' && subtitle ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.mutedOnNavy }}>{subtitle}</Text> : (subtitle ?? null);
  const backText = backLabel ?? tr('common.back');
  useBackTarget(onBack);
  return (
    <View testID={testID} style={{ backgroundColor: headerBg(t) }}>
      {stripe ? <View testID="header-stripe" style={{ height: 6, backgroundColor: stripe }} /> : null}
      {/* Am Rechner liegt keine Statusleiste darüber: Luft zum Fensterrand */}
      <View style={[styles.navyInner, width >= DESKTOP_MIN && { paddingTop: 12 }]}>
        <View style={styles.navyBar}>
          {onBack ? <IconButton icon={ChevronLeft} label={backText} onPress={() => leave(onBack)} onNavy testID="back" size={24} /> : <View style={{ width: 8 }} />}
          {leading ? <View style={{ marginRight: 8 }}>{leading}</View> : null}
          {heading || sub ? (
            <View style={styles.navyTitle}>
              {heading}
              {sub}
            </View>
          ) : null}
          {/* Mit großer Schrift umbrechen statt aus dem Fenster ragen (rechtsbündig unter die erste Zeile) */}
          <View style={[styles.navyActions, heading || sub ? { flex: 0, flexGrow: 0, flexShrink: 1, flexBasis: 'auto' } : null]}>
            {actions}
            {extras}
          </View>
        </View>
        {children ? <View style={styles.navyBody}>{children}</View> : null}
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
  const [footer, setFooter] = useState<ReactNode>(null);
  // Bei großer Schrift nähme der feste Fuß die halbe Seite ein: Dann steht er am Ende des Inhalts
  const inline = useTextScale() >= 1.5;
  const reserve = useReserveToastSpace(!!footer && !inline);
  return (
    <View testID={testID} style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={title} subtitle={subtitle} actions={actions} onBack={() => (router.canGoBack() ? router.back() : router.replace(back as never))}>
        {headerChildren}
      </NavyHeader>
      <ScreenFooter.Provider value={setFooter}>
        <Screen>
          {children}
          {footer && inline ? <View style={{ gap: 8 }}>{footer}</View> : null}
        </Screen>
      </ScreenFooter.Provider>
      {footer && !inline ? (
        <View onLayout={reserve} style={[styles.detailFooter, { backgroundColor: t.bg, borderTopColor: t.divider }]}>
          <View style={styles.detailFooterInner}>{footer}</View>
        </View>
      ) : null}
    </View>
  );
}

/** Abschnitt: Überschrift in der Textschrift, halbfett (Entwurf: „Deine Antwort“, „Mit wem?“). */
export function Section({ title, action, children, testID }: { title?: string; action?: ReactNode; children: ReactNode; testID?: string }) {
  const t = useTheme();
  // `flexWrap` reicht nicht: Auf iOS bleibt die Zeile bei großer Schrift einzeilig, die Überschrift bricht dann mitten im Wort
  const stack = useTextScale() >= 1.5 && !!action;
  return (
    <View testID={testID} style={{ gap: 8 }}>
      {title || action ? (
        <View style={[styles.sectionHead, stack && { flexDirection: 'column', alignItems: 'flex-start', gap: 0 }]}>
          {title ? (
            <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text, flexGrow: 1, flexShrink: 1 }}>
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
    <View
      testID={testID}
      {...ringInside}
      style={[
        styles.group,
        { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 },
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
  const press = usePressStyle(t);
  const body = (
    <>
      {stripe ? <View style={[styles.stripe, { backgroundColor: stripe }]} /> : null}
      {/* Symbole ohne Vereinsfarbe, die bleibt den Aktionen */}
      {leading ?? (Icon ? <Icon size={20} color={t.text} strokeWidth={2} /> : null)}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {typeof title === 'string' ? (
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={[{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }, titleStyle]}>{title}</Text>
        ) : (
          title
        )}
        {typeof subtitle === 'string' ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : subtitle}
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
 * Aktion: `primary` gefüllt in der Primärfarbe (eine je Seite), `secondary` als ruhige Fläche mit Rahmen, `ghost`
 * als Textknopf, `danger` gefüllt rot. Gesperrt grau; den Grund nennt die Umgebung.
 * `toggle` gibt es nur noch für ältere Aufrufe, es sieht aus wie `Chip` (Neues: `Switch`,
 * `Segmented` oder `Chip`).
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
}: {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  active?: boolean;
  disabled?: boolean;
  testID?: string;
  /** Eigene Farbe (Füllung, Tönung bzw. Schrift), z. B. Statusfarbe oder Gefahr. */
  color?: string;
  /** Auf der Kopffarbe: Fläche und Schrift hell. */
  onNavy?: boolean;
  style?: ViewStyle;
  /** Für Screenreader, wenn `label` nur ein Zeichen ist (z. B. „↑“) */
  a11yLabel?: string;
  /** Symbol vor dem Text (z. B. „+“ bei „Neuer Chat“). */
  icon?: IconType;
  /** Ohne Wirkung: gesperrte Aktionen sind überall grau. */
  grey?: boolean;
}) {
  const t = useTheme();
  const press = usePressFeel(t, onNavy);
  const toggle = kind === 'toggle';
  const chip = toggle ? chipLook(t, !!active) : null;
  const look = chip ? { bg: undefined, fg: chip.ink } : actionLook(t, { kind, disabled, color, onNavy });
  const ButtonIcon = chip && active && !Icon ? Check : Icon;
  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityState={{ selected: !!active, disabled: !!disabled }}
      {...(toggle || active != null ? { 'aria-pressed': !!active } : {})}
      style={(s) => [
        styles.button,
        kind === 'ghost' && styles.ghost,
        chip ? chip.box : { backgroundColor: look.bg, borderColor: 'line' in look ? look.line : look.bg },
        press(s as never),
        chip && disabled && { opacity: 0.5 },
        style,
      ]}
    >
      {ButtonIcon ? <ButtonIcon size={18} color={look.fg} strokeWidth={2.5} /> : null}
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: look.fg, fontWeight: chip?.weight ?? '700', fontSize: FS.md, flexShrink: 1, textAlign: 'center' }}>{label}</Text>
    </Pressable>
  );
}

/** Fläche, Rand und Schrift einer Aktion. */
function actionLook(t: Theme, o: { kind: ButtonKind; disabled?: boolean; color?: string; onNavy?: boolean }): { bg: string; line: string; fg: string } {
  const none = 'transparent';
  const base = o.kind === 'danger' ? t.danger : (o.color ?? t.primary);
  if (o.kind === 'ghost') {
    const fg = o.disabled ? (o.onNavy ? t.mutedOnNavy : t.muted) : (o.color ?? (o.onNavy ? t.accent : markInk(t)));
    return { bg: none, line: none, fg };
  }
  if (o.onNavy && o.kind === 'secondary') {
    return { bg: 'rgba(255,255,255,0.14)', line: none, fg: o.disabled ? t.mutedOnNavy : t.onNavy };
  }
  if (o.disabled) return { bg: t.rail, line: t.rail, fg: t.onRail };
  if (o.kind !== 'secondary') return { bg: base, line: base, fg: readableOn(base, t) };
  if (!o.color) return { bg: t.surface, line: t.border, fg: t.text };
  const bg = mixHex(t.surface, o.color, t.dark ? 0.2 : 0.11);
  return { bg, line: none, fg: ensureContrast(o.color, bg, 4.5, t.dark ? 1 : -1) };
}

/** Knopf, der vor einer endgültigen Aktion (Löschen, Absagen) einmal nachfragt: `confirm` bestätigt, „Abbrechen“ nicht. */
export function ConfirmButton({ label, confirm, onPress, disabled, testID }: { label: string; confirm: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [armed, setArmed] = useState(false);
  return armed ? (
    // Neben anderen Knöpfen sonst so breit wie beide zusammen: „Abbrechen“ ragte aus der Karte
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1, maxWidth: '100%' }}>
      <Button testID={testID && `${testID}-confirm`} kind="danger" label={confirm} disabled={disabled} onPress={() => (setArmed(false), onPress())} />
      <Button testID={testID && `${testID}-cancel`} kind="ghost" label={tr('common.cancel')} onPress={() => setArmed(false)} />
    </View>
  ) : (
    <Button testID={testID} kind="ghost" color={t.danger} label={label} disabled={disabled} onPress={() => setArmed(true)} />
  );
}

/** Hauptaktion einer Seite: Knopf mit „+“ und Text (Entwurf: „Neuer Chat“); am Handy bei wenig Platz nur das Symbol. */
export function PrimaryAction({ label, onPress, testID, icon, compact }: { label: string; onPress: () => void; testID?: string; icon?: IconType; compact?: boolean }) {
  // In der schmalen Listenspalte wie am Handy: Der volle Knopf schöbe die Suche in eine zweite Zeile
  const pane = useContext(NarrowPane);
  const wide = useWindowDimensions().width >= DESKTOP_MIN && !pane;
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

/** Zähler in Signalfarbe (nur für Ungelesenes) oder Text-Marke. */
export function Badge({ count, label, testID, style, muted }: { count?: number; label?: string; testID?: string; style?: ViewStyle; muted?: boolean }) {
  const t = useTheme();
  const text = label ?? (count && count > 99 ? '99+' : String(count ?? ''));
  const [bg, fg] = muted ? [t.surface2, t.muted] : [t.signal, t.onSignal];
  return (
    <View testID={testID} style={[styles.badge, { backgroundColor: bg }, style]}>
      <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ color: fg, fontSize: 12, lineHeight: 15, fontWeight: '900' }}>{text}</Text>
    </View>
  );
}

/**
 * Runde Marke mit Haken; gewählt mit Rahmen in Textfarbe. Ohne Vereinsfarbe, damit sie nicht wie eine Aktion wirkt.
 */
function chipLook(t: Theme, on: boolean) {
  const look = choiceLook(t, on);
  return { ...look, box: { ...look.box, borderRadius: 22, borderWidth: 1 } };
}

/** Mehrfachauswahl (Gruppen, Tage, Rechte): jede Marke für sich an oder aus. Eine von mehreren: `Segmented`. */
export function Chip({
  label,
  selected,
  onPress,
  dot,
  testID,
  disabled,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  dot?: string;
  testID?: string;
  disabled?: boolean;
}) {
  const t = useTheme();
  const press = usePressStyle(t);
  const look = chipLook(t, !!selected);
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      aria-pressed={!!selected}
      style={(s) => [styles.chip, look.box, press(s as never), disabled && { opacity: 0.5 }]}
    >
      {selected ? <Check size={15} color={look.ink} strokeWidth={2.8} /> : null}
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, fontWeight: selected ? look.weight : '400', color: look.ink, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

/**
 * Eine Auswahl aus mehreren (Filter, Ansichten): gemeinsame Schiene, das Gewählte hell mit leichtem Schatten. Ist sie zu
 * breit, scrollt sie und holt das Gewählte ins Bild. `compact`: kleinere Schrift über Listen, die Tippfläche bleibt 44 px.
 * `stretch`: gleich breite Teile über die ganze Breite (zwei oder drei kurze Wörter).
 */
export function Segmented<K extends string>({
  options,
  value,
  onChange,
  compact,
  stretch,
  label,
  radio,
}: {
  options: { key: K; label: string; testID?: string }[];
  value: K;
  onChange: (k: K) => void;
  compact?: boolean;
  stretch?: boolean;
  /** Wofür die Auswahl steht (Screenreader). */
  label?: string;
  /** Eine Einstellung statt eines Filters oder einer Ansicht: Screenreader hören Optionsfelder, keine Reiter. */
  radio?: boolean;
}) {
  const t = useTheme();
  const role = radio ? ('radio' as const) : ('tab' as const);
  const chosen = (on: boolean) => (radio ? { accessibilityState: { checked: on }, 'aria-checked': on } : { accessibilityState: { selected: on }, 'aria-selected': on });
  const scroller = useRef<ScrollView>(null);
  const width = useRef(0);
  const spots = useRef(new Map<K, { x: number; width: number }>());
  const reveal = useCallback((k: K, animated: boolean) => {
    const at = spots.current.get(k);
    if (!at || !width.current) return;
    scroller.current?.scrollTo({ x: Math.max(0, at.x + at.width / 2 - width.current / 2), animated });
  }, []);
  const still = useReduceMotion();
  useEffect(() => reveal(value, !still), [value, still, reveal]);
  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityRole={radio ? 'radiogroup' : 'tablist'}
      accessibilityLabel={label}
      onLayout={(e) => {
        width.current = e.nativeEvent.layout.width;
        reveal(value, false);
      }}
      style={[styles.rail, { backgroundColor: t.rail }, stretch && { alignSelf: 'stretch' }]}
      contentContainerStyle={stretch ? { flexGrow: 1 } : undefined}
    >
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            testID={o.testID}
            onPress={() => onChange(o.key)}
            onLayout={(e) => {
              const { x, width: w } = e.nativeEvent.layout;
              spots.current.set(o.key, { x, width: w });
              if (on) reveal(o.key, false);
            }}
            accessibilityRole={role}
            // react-native-web gibt accessibilityState nicht als aria-* aus; Screenreader im Browser brauchen es
            {...chosen(on)}
            style={(s) => [styles.segment, compact && { paddingHorizontal: 12 }, stretch && { flexGrow: 1, flexBasis: 0 }, (s as { pressed?: boolean }).pressed && { opacity: 0.8 }, { outlineStyle: 'none' as never }]}
          >
            {(s) => (
              <>
                <View
                  pointerEvents="none"
                  style={[styles.segmentFace, on && { backgroundColor: t.thumb }, on && t.thumbShadow, (s as { focused?: boolean }).focused && { ...focusRing(t), outlineOffset: -2 }]}
                />
                <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: compact ? FS.sm + 1 : FS.md - 1, fontWeight: '700', color: t.text, textAlign: 'center' }}>{o.label}</Text>
              </>
            )}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/**
 * Bereiche einer Seite (Gruppe, Verwaltung): Unterstrich in der Vereinsfarbe. `value` null: gerade keiner, etwa weil die
 * Suche über alle geht. Passen sie nicht nebeneinander, scrollt die Leiste.
 */
export function Tabs<K extends string>({ options, value, onChange, label }: { options: { key: K; label: string; count?: number; testID?: string }[]; value: K | null; onChange: (k: K) => void; label?: string }) {
  const t = useTheme();
  const accent = markInk(t);
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: t.divider }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" accessibilityRole="tablist" accessibilityLabel={label} style={{ flexGrow: 0, width: '100%', maxWidth: 960, alignSelf: 'center' }} contentContainerStyle={{ flexGrow: 1 }}>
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
              accessibilityLabel={o.count === undefined ? o.label : `${o.label}, ${o.count}`}
              style={(s) => [
                styles.tab,
                { borderBottomColor: on ? accent : 'transparent' },
                (s as { focused?: boolean }).focused && { ...focusRing(t), outlineOffset: -2 },
                s.pressed && { opacity: 0.8 },
              ]}
            >
              <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: on ? accent : t.muted }}>{o.label}</Text>
              {o.count !== undefined ? <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>{o.count}</Text> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Antworten, die `AnswerBar` anbietet; `waitlist` als eigener Teil anstelle von „Dabei“, wenn der Termin voll ist. */
export type AnswerOption = CommitmentStatus | 'waitlist';

/**
 * Die eigene Antwort: ein breites Feld mit zwei oder drei Teilen. Vor der Antwort neutral, danach in der Statusfarbe, die
 * in jedem Verein gleich ist. `size="small"`: zwei Knöpfe mit Haken und Kreuz für Listen, der Name steht für Screenreader in
 * `a11yLabels`. Bei großer Schrift stehen die Teile untereinander.
 *
 * Zustände: `full` (voll: „Dabei“ heißt „Warteliste“, gewählt wird weiter `going`, den Platz vergibt der Server),
 * `closed` (Frist vorbei: nur noch „Nicht dabei“, der Grund steht darunter), `disabled` (gesperrt, z. B. abgesagt),
 * `note` (eigener Grund darunter). Auf der Warteliste trägt der erste Teil deren Farbe und Namen.
 *
 * Kennungen: `<testIDPrefix>-<option>`, Vorgabe `rsvp-going`. Gewählt meldet das Web als `aria-pressed`.
 */
export function AnswerBar({
  options,
  value,
  onSelect,
  size = 'large',
  full,
  closed,
  disabled,
  isDisabled,
  note,
  label,
  labels,
  a11yLabels,
  testIDPrefix = 'rsvp',
  testID,
}: {
  options: AnswerOption[];
  value?: string | null;
  onSelect: (s: AnswerOption) => void;
  size?: 'large' | 'small';
  full?: boolean;
  closed?: boolean;
  disabled?: boolean;
  isDisabled?: (s: AnswerOption) => boolean;
  note?: string;
  /** Name der Gruppe für Screenreader, Vorgabe „Deine Antwort“. */
  label?: string;
  labels?: Partial<Record<AnswerOption, string>>;
  a11yLabels?: Partial<Record<AnswerOption, string>>;
  testIDPrefix?: string;
  testID?: string;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const readable = useDisplay().prefs.readable;
  const press = usePressStyle(t);
  const scale = useTextScale();
  const small = size === 'small';
  const stack = !small && Math.min(useWindowDimensions().width, 600) / scale < 260;
  const reason = note ?? (closed ? tr('errors.rsvp_closed') : '');
  const bar = (
    <View
      testID={testID}
      role="group"
      aria-label={label ?? tr('calendar.yourAnswer')}
      style={[styles.answer, small ? styles.answerSmall : { backgroundColor: t.rail }, stack && { flexDirection: 'column' }]}
    >
      {options.map((s) => {
        const on = value === s || (s === 'going' && value === 'waitlist');
        const off = disabled || (closed && s !== 'declined') || !!isDisabled?.(s);
        const waiting = s === 'waitlist' || (s === 'going' && (value === 'waitlist' || (!!full && value !== 'going')));
        const text = labels?.[s] ?? statusLabel(waiting ? 'waitlist' : s, locale);
        const fill = statusColor(t, waiting ? 'waitlist' : s);
        const ink = on ? t.onStatus : off ? t.onRail : t.text;
        // Der Haken heißt „gewählt“. Nur in der kleinen Fassung ohne Text steht das Zeichen für die Antwort selbst
        const Icon = !small ? (on ? Check : null) : s === 'declined' ? X : s === 'maybe' ? null : Check;
        return (
          <Pressable
            key={s}
            testID={`${testIDPrefix}-${s}`}
            disabled={off}
            onPress={() => onSelect(s)}
            accessibilityRole="button"
            accessibilityLabel={a11yLabels?.[s] ?? (small ? text : undefined)}
            accessibilityState={{ selected: on, disabled: !!off }}
            aria-pressed={on}
            style={(st) => [
              styles.answerPart,
              !small && !(off && !on) && { backgroundColor: t.thumb },
              small && { borderColor: t.border, backgroundColor: off ? t.rail : t.surface },
              on && { backgroundColor: fill, borderColor: fill },
              readable && !small && { minHeight: 60 },
              stack && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
              small && styles.answerPartSmall,
              press(st as never),
            ]}
          >
            {Icon ? <Icon size={small ? 20 : 18} color={ink} strokeWidth={2.6} /> : null}
            {!small ? (
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: ink, textAlign: 'center', flexShrink: 1 }}>{text}</Text>
            ) : s === 'maybe' ? (
              <Text maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ fontSize: FS.lg, fontWeight: '700', color: ink }}>?</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
  if (!reason) return bar;
  return (
    <View style={{ gap: 6 }}>
      {bar}
      <Text testID={`${testIDPrefix}-note`} style={{ fontSize: FS.sm, color: t.muted }}>{reason}</Text>
    </View>
  );
}

/** Älterer Name von `AnswerBar` ohne deren Zustände; Neues nimmt `AnswerBar`. */
export function RsvpBar(props: {
  options: CommitmentStatus[];
  value?: string | null;
  onSelect: (s: CommitmentStatus) => void;
  disabled?: boolean;
  isDisabled?: (s: CommitmentStatus) => boolean;
}) {
  return <AnswerBar {...props} onSelect={(s) => props.onSelect(s as CommitmentStatus)} isDisabled={(s) => !!props.isDisabled?.(s as CommitmentStatus)} />;
}

/**
 * Die eigene Antwort in Worten für Zeilen und Kacheln: „Dabei“ grün mit Haken, „Vielleicht“, „Nicht dabei“ und Warteliste
 * gedämpft. Ohne Antwort „Antworten“ in der Aktionsfarbe (`ask`), sonst nichts.
 */
export function AnswerMark({ status, waitlistPos, ask, size = FS.sm, testID }: { status?: string | null; waitlistPos?: number | null; ask?: boolean; size?: number; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  if (!status && !ask) return null;
  const going = status === 'going';
  const label = !status ? tr('calendar.answerNow') : status === 'waitlist' && waitlistPos ? tr('calendar.waitlistPos', { pos: waitlistPos }) : statusLabel(status, locale);
  return (
    <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {going ? <Check size={size + 3} color={t.goingInk} strokeWidth={2.6} /> : null}
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: size, fontWeight: '700', color: going ? t.goingInk : status ? t.muted : markInk(t) }}>{label}</Text>
    </View>
  );
}

/**
 * Der eine Schalter für Ein und Aus. Gezeichnet statt des Bauteils des Systems, damit er überall gleich aussieht; an grün. Neben einem Text lieber `SwitchRow`, dort ist die ganze Zeile antippbar.
 */
export function Switch({ value, onChange, label, disabled, testID }: { value: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; testID?: string }) {
  const toggle = () => onChange(!value);
  // react-native-web löst die Leertaste nur bei der Rolle „button“ aus, ein Schalter braucht sie auch
  const keys = Platform.OS === 'web' ? { onKeyDown: (e: { key: string; preventDefault: () => void }) => e.key === ' ' && !disabled && (e.preventDefault(), toggle()) } : {};
  return (
    <Pressable testID={testID} role="switch" aria-checked={value} aria-label={label} aria-disabled={!!disabled} disabled={disabled} onPress={toggle} {...(keys as object)} style={[styles.switch, disabled && { opacity: 0.5 }, { outlineStyle: 'none' as never }]}>
      {(s) => (
        <SwitchFace value={value} focused={(s as { focused?: boolean }).focused} />
      )}
    </Pressable>
  );
}

/** Nur das Bild des Schalters, für Flächen, die als Ganzes die Rolle `switch` tragen. */
export function SwitchFace({ value, focused }: { value: boolean; focused?: boolean }) {
  const t = useTheme();
  return (
    <View style={[styles.switchTrack, { backgroundColor: value ? onFill(t).bg : t.switchOff }, focused && focusRing(t)]}>
      <View style={[styles.switchThumb, { backgroundColor: value ? onFill(t).fg : t.switchThumb, left: value ? 22 : 3 }]} />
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
          { color: t.text, backgroundColor: t.surface, borderColor: error ? t.danger : focused ? markInk(t) : t.border },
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
  return (
    // Die ganze Zeile schaltet; für Tastatur und Screenreader zählt nur der Schalter
    <Pressable accessible={false} tabIndex={-1} disabled={disabled} onPress={() => onChange(!value)} style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{label}</Text>
        {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
      </View>
      <Switch testID={testID} label={label} value={value} disabled={disabled} onChange={onChange} />
    </Pressable>
  );
}

/**
 * Leerer Zustand: Symbol, eine klare Aussage (`title`), ein Satz, wie es weitergeht, und, wo es hilft, ein Knopf.
 * Nur mit `children`: kurzer Hinweis innerhalb einer Seite.
 */
export function EmptyState({ icon: Icon, title, children, action, testID }: { icon?: IconType; title?: string; children?: ReactNode; action?: { label: string; onPress: () => void; testID?: string }; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={styles.empty}>
      {Icon ? (
        <View style={[styles.emptyIcon, { backgroundColor: t.surface2 }]}>
          <Icon size={28} color={t.muted} strokeWidth={1.8} />
        </View>
      ) : null}
      {title ? <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text, textAlign: 'center', maxWidth: 360 }}>{title}</Text> : null}
      {children ? <Text style={{ fontSize: FS.md, color: t.muted, textAlign: 'center', maxWidth: 360 }}>{children}</Text> : null}
      {action ? <Button kind={title ? 'primary' : 'secondary'} label={action.label} onPress={action.onPress} testID={action.testID} /> : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Anzeige

/** Statusmarke in Vollfarbe (Text mit AA-Kontrast). */
export function StatusPill({ label, color, testID }: { label: string; color: string; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.pill, { backgroundColor: color }]}>
      <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: readableOn(color, t), fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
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
  const look: ViewStyle =
    tone === 'chip'
      ? { backgroundColor: t.chip }
      : tone === 'muted'
        ? { backgroundColor: t.divider }
        : { borderWidth: 1, borderColor: tone === 'signal' ? t.signal : t.border, borderStyle: tone === 'dashed' ? 'dashed' : 'solid' };
  const color = tone === 'chip' ? t.onChip : tone === 'signal' ? t.signal : tone === 'muted' ? t.text : t.muted;
  return (
    <View testID={testID} style={[styles.pill, look]}>
      <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color, fontSize: FS.sm - 1, fontWeight: '700' }}>{label}</Text>
    </View>
  );
}

/**
 * Gruppen eines Termins in deren Farbe (Entwurf: kleines Quadrat vor dem Namen, gedämpfte Schrift).
 * `onNavy` für die Kopfzeile der Detailseite.
 */
export function GroupChips({ groups, onNavy, testID }: { groups: { id: string; name: string; color: string | null }[]; onNavy?: boolean; testID?: string }) {
  const t = useTheme();
  const tone = useGroupTone();
  if (!groups.length) return null;
  return (
    <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, columnGap: 12, rowGap: 4 }}>
      {groups.map((g) => {
        const shown = tone(g.id, g.color) ?? '';
        const color = /^#[0-9a-f]{6}$/i.test(shown) ? shown : t.muted;
        return (
          <View key={g.id} testID={`${testID ?? 'group-chip'}-${g.id}`} style={styles.groupChip}>
            <View style={[styles.groupDot, { backgroundColor: color }]} />
            <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={1} style={{ color: onNavy ? t.mutedOnNavy : t.muted, fontSize: FS.sm, flexShrink: 1 }}>
              {g.name}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * Profilbild, wenn das Mitglied eines hat (Variante 128, ab 64 px 512), sonst Initialen im Ton des Vereins, mit
 * `vivid` auf der gespeicherten Farbe oder der aus der ID (F-MEM-04 AK2). Auch bei fehlender oder fehlerhafter Datei bleiben die Initialen.
 * Personen sind rund. Eckig (`square`) sind Gruppen, von selbst alles mit Icon (Termin, Neuigkeit, Programm).
 */
export function Avatar({ name, color, size = 32, id, icon: Icon, iconScale = 0.5, square = !!Icon, vivid, imageId, imageUri }: {
  name?: string | null;
  color?: string | null;
  size?: number;
  id?: string | null;
  icon?: IconType;
  iconScale?: number;
  square?: boolean;
  /** Person in kräftiger Farbe: nur in Unterhaltungen, wo die Farbe zeigt, wer schreibt */
  vivid?: boolean;
  /** Anhang-ID eines eigenen Bildes (Gruppe), auch über einem Icon; `null`: keines */
  imageId?: string | null;
  /** Bild auf dem Gerät, noch nicht gespeichert */
  imageUri?: string | null;
}) {
  const t = useTheme();
  const memberPhoto = useMemberPhoto(Icon || imageId !== undefined ? null : id);
  const file = useFileUrl(imageUri ? null : (imageId ?? memberPhoto), size > 64 ? '512' : '128');
  const url = imageUri ?? file.url;
  const [broken, setBroken] = useState<string | null>(null);
  // Erst mit dem fertigen Bild weichen Icon und Initialen: Durch ein Logo mit durchsichtigem Grund sähe man sie sonst
  const [ready, setReady] = useState<string | null>(null);
  const initials = (name ?? '?')
    .split(/\s+/)
    .map((p) => /[\p{L}\p{N}]/u.exec(p)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  // In Listen tragen nur Gruppen (Quadrat) kräftige Farben; Personen ohne Foto stehen ruhig im Ton des Vereins
  const person = !square && !Icon && !vivid;
  const bg = person ? mixHex(t.surface, t.primary, t.dark ? 0.42 : 0.24) : id || color ? avatarColor(id, color) : t.divider;
  const ink = person ? ensureContrast(t.dark ? '#ffffff' : t.primary, bg, 4.5) : readableOn(bg, t);
  // Selbst gewählte Farben können dem Seitenhintergrund gleichen: dann trägt das Quadrat einen Rahmen
  const framed = !person && contrast(bg, t.bg) < 1.4;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: square ? Math.min(RADIUS, size / 4) : size / 2,
        overflow: 'hidden',
        backgroundColor: bg,
        alignItems: 'center',
        justifyContent: 'center',
        ...(framed && { borderWidth: 1, borderColor: t.border }),
      }}
    >
      {url && ready === url && broken !== url ? null : Icon ? (
        <Icon size={size * iconScale} color={readableOn(bg, t)} strokeWidth={2} />
      ) : (
        // Initialen wachsen mit dem Quadrat, nicht mit der Systemschrift
        <Text maxFontSizeMultiplier={1} style={{ fontFamily: FAMILY.display, color: ink, fontSize: size * 0.42, lineHeight: size * 0.5 }}>{initials || '?'}</Text>
      )}
      {url && broken !== url ? (
        <Image testID="avatar-photo" source={{ uri: url }} onLoad={() => setReady(url)} onError={() => setBroken(url)} style={{ position: 'absolute', width: size, height: size }} resizeMode="cover" alt="" />
      ) : null}
    </View>
  );
}

/** Laden: Umrisse der Seite. `spinner`, wo keine Seite folgt (Start der App, Bild, Suche läuft). */
export function Loading({ label, spinner }: { label?: string; spinner?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (!spinner) return <Skeleton label={label} />;
  return (
    <View style={[styles.center, { backgroundColor: t.bg }]}>
      <ActivityIndicator color={markInk(t)} />
      <Muted style={{ marginTop: 8 }}>{label ?? tr('common.loading')}</Muted>
    </View>
  );
}

/** Umrisse, bis die Daten da sind; ruhig stehend, damit kurzes Laden nicht flackert. */
export function Skeleton({ rows = 4, label }: { rows?: number; label?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const bar = (width: ViewStyle['width'], height: number) => <View style={{ width, height, borderRadius: 6, backgroundColor: t.surface2 }} />;
  return (
    <View testID="skeleton" accessible accessibilityRole="progressbar" accessibilityLabel={label ?? tr('common.loading')} style={{ width: '100%', maxWidth: 960, alignSelf: 'center', padding: 16, gap: 22 }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ gap: 10 }}>
          {bar((['40%', '55%', '30%', '48%'] as const)[i % 4], 14)}
          {bar('100%', 48)}
        </View>
      ))}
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
  navyInner: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 4, paddingBottom: 4 },
  navyBar: { flexDirection: 'row', alignItems: 'center', minHeight: 52, gap: 4 },
  navyTitle: { flex: 1, minWidth: 0, paddingVertical: 10 },
  navyActions: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 4 },
  navyBody: { paddingHorizontal: 12, gap: 8, marginTop: 2 },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minHeight: 32 },
  group: { borderRadius: CARD_RADIUS, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 56 },
  stripe: { width: 9, height: 9, borderRadius: 2, alignSelf: 'center' },
  button: { maxWidth: '100%', flexDirection: 'row', gap: 6, paddingVertical: 8, paddingHorizontal: 16, borderRadius: ACTION_RADIUS, borderWidth: 1, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  ghost: { paddingHorizontal: 8 },
  iconButton: { width: 44, height: 44, borderRadius: ACTION_RADIUS, alignItems: 'center', justifyContent: 'center' },
  groupChip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 20, maxWidth: 260, flexShrink: 1 },
  groupDot: { width: 9, height: 9, borderRadius: 2 },
  badge: { minWidth: 20, minHeight: 20, borderRadius: RADIUS, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  chip: { minHeight: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1 },
  dot: { width: 9, height: 9, borderRadius: 2 },
  rail: { flexGrow: 0, flexShrink: 1, maxWidth: '100%', alignSelf: 'flex-start', borderRadius: RAIL_RADIUS },
  segment: { minHeight: 44, minWidth: 44, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  segmentFace: { position: 'absolute', top: 3, bottom: 3, left: 3, right: 3, borderRadius: RAIL_RADIUS - 3 },
  answer: { flexDirection: 'row', gap: 2, padding: 4, borderRadius: RAIL_RADIUS },
  answerSmall: { padding: 0, gap: 6, alignSelf: 'center' },
  answerPart: { flexGrow: 1, flexShrink: 1, flexBasis: 0, flexDirection: 'row', minHeight: 46, borderRadius: RAIL_RADIUS - 3, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 4 },
  answerPartSmall: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', width: 44, minHeight: 44, borderRadius: 12, borderWidth: 1, paddingHorizontal: 0 },
  tab: { flexGrow: 1, minHeight: 48, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderBottomWidth: 3 },
  switch: { width: 52, height: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  switchTrack: { width: 46, height: 27, borderRadius: 14 },
  switchThumb: { position: 'absolute', top: 3, width: 21, height: 21, borderRadius: 11 },
  input: { minHeight: 48, borderRadius: INPUT_RADIUS, borderWidth: 1, paddingHorizontal: 14, fontSize: FS.md },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 24 },
  emptyIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: CARD_RADIUS, padding: 14, gap: 8 },
  pill: { minHeight: 26, justifyContent: 'center', paddingHorizontal: 9, borderRadius: RADIUS, alignSelf: 'flex-start' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
