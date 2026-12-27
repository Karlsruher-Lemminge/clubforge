/**
 * Chatzeile nach links wischen (nur App): legt Knöpfe frei, ausgelöst wird erst mit dem Tipp darauf. Höchstens eine Zeile ist
 * offen. Ein `PanResponder` für die ganze Liste, die Zeile meldet sich beim Aufsetzen des Fingers; die Knöpfe gibt es nur an
 * der offenen Zeile. So kostet die Geste bei Hunderten Zeilen fast nichts, und Öffnen zeichnet nur diese eine neu.
 */
import { isRowSwipe, rowOffset, rowStaysOpen, SWIPE_ACTION_WIDTH, undoMillis } from '@clubforge/core';
import { createContext, type ReactNode, type Ref, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, PanResponder, type PanResponderInstance, Platform, Pressable, StyleSheet, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { CONTROL_TEXT_MAX, Text, useReduceMotion } from './kit';
import { modalOpen } from './modal';
import { CARD_RADIUS, useTheme } from './theme';

export const ROW_SWIPE = Platform.OS !== 'web';

interface SwipeRowHandle {
  x: Animated.Value;
  width: number;
  show: (on: boolean) => void;
}

export interface RowSwipe {
  arm: (row: SwipeRowHandle) => void;
  drop: (row: SwipeRowHandle) => void;
  /** Schließt die offene Zeile; `true`, wenn eine offen war (der Tipp gilt dann nur dem Schließen) */
  close: () => boolean;
  handlers: PanResponderInstance['panHandlers'];
}

const SwipeContext = createContext<RowSwipe | null>(null);

export function useRowSwipe(): RowSwipe {
  const reduce = useReduceMotion();
  const calm = useRef(reduce);
  calm.current = reduce;
  return useMemo(() => {
    let touched: SwipeRowHandle | null = null;
    let active: SwipeRowHandle | null = null;
    let open: SwipeRowHandle | null = null;
    let from = 0;
    const settle = (row: SwipeRowHandle, stay: boolean) => {
      open = stay ? row : open === row ? null : open;
      const toValue = stay ? -row.width : 0;
      if (calm.current) {
        row.x.setValue(toValue);
        if (!stay) row.show(false);
      } else Animated.spring(row.x, { toValue, useNativeDriver: true, bounciness: 0 }).start(({ finished }) => finished && !stay && row.show(false));
    };
    const close = () => {
      if (!open) return false;
      settle(open, false);
      return true;
    };
    const { panHandlers } = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_e, g) => g.numberActiveTouches === 1 && !!touched && isRowSwipe(g.dx, g.dy, touched === open) && !modalOpen(),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        active = touched;
        if (!active) return;
        if (open && open !== active) close();
        from = active === open ? -active.width : 0;
        active.show(true);
      },
      onPanResponderMove: (_e, g) => active?.x.setValue(rowOffset(from, g.dx, active.width)),
      onPanResponderRelease: (_e, g) => {
        if (active) settle(active, rowStaysOpen(from, g.dx, g.vx, active.width));
        active = null;
      },
      onPanResponderTerminate: () => {
        if (active) settle(active, false);
        active = null;
      },
    });
    return {
      arm: (row) => (touched = row),
      drop: (row) => {
        if (touched === row) touched = null;
        if (active === row) active = null;
        if (open === row) open = null;
      },
      close,
      handlers: panHandlers,
    };
  }, []);
}

/** Rahmen um die Zeilen. */
export function SwipeList({ swipe, children }: { swipe: RowSwipe; children: ReactNode }) {
  if (!ROW_SWIPE) return <>{children}</>;
  return (
    <SwipeContext.Provider value={swipe}>
      <View collapsable={false} {...swipe.handlers}>
        {children}
      </View>
    </SwipeContext.Provider>
  );
}

export interface SwipeAction {
  /** zugleich der Name der Aktion für VoiceOver und TalkBack */
  name: string;
  testID: string;
  label: string;
  /** Die Aktion, die die Zeile verschwinden lässt, trägt die Vereinsfarbe */
  strong?: boolean;
  run: () => void;
}

/** Dieselben Aktionen für VoiceOver und TalkBack, an der Zeile selbst. */
export const rowA11yActions = (actions: readonly SwipeAction[]) =>
  ROW_SWIPE
    ? {
        accessibilityActions: actions.map(({ name, label }) => ({ name, label })),
        onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => actions.find((a) => a.name === e.nativeEvent.actionName)?.run(),
      }
    : null;

export function SwipeRow(props: { actions: readonly SwipeAction[]; children: ReactNode }) {
  return ROW_SWIPE ? <Row {...props} /> : <>{props.children}</>;
}

function Row({ actions, children }: { actions: readonly SwipeAction[]; children: ReactNode }) {
  const t = useTheme();
  const swipe = useContext(SwipeContext);
  const [on, setOn] = useState(false);
  const width = actions.length * SWIPE_ACTION_WIDTH;
  const [row] = useState<SwipeRowHandle>(() => ({ x: new Animated.Value(0), width, show: setOn }));
  row.width = width;
  useEffect(() => () => swipe?.drop(row), [swipe, row]);
  return (
    <View style={styles.row} onTouchStart={() => swipe?.arm(row)}>
      {on ? (
        <View style={[styles.actions, { width }]}>
          {actions.map((a) => (
            <Pressable
              key={a.name}
              testID={a.testID}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              onPress={() => {
                swipe?.close();
                a.run();
              }}
              style={({ pressed }) => [styles.action, { backgroundColor: a.strong ? t.primary : t.rail }, pressed && { opacity: 0.8 }]}
            >
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: a.strong ? t.onPrimary : t.text, fontSize: FS.sm, fontWeight: '700' }}>
                {a.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {/* Deckt die Knöpfe zu, solange die Zeile noch nicht weit genug gezogen ist */}
      <Animated.View style={[styles.front, on && { backgroundColor: t.bg }, { transform: [{ translateX: row.x }] }]}>{children}</Animated.View>
    </View>
  );
}

export interface UndoHintHandle {
  show: (text: string, undo: () => void) => void;
}

/** Hinweis mit „Rückgängig“ am unteren Rand der Liste. Eigener Zustand, damit die Liste dafür nicht neu zeichnet. */
export function UndoHint({ ref }: { ref: Ref<UndoHintHandle> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [hint, setHint] = useState<{ text: string; undo: () => void } | null>(null);
  const reader = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => (reader.current = on));
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', (on) => (reader.current = on));
    return () => sub.remove();
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      show: (text, undo) => {
        setHint({ text, undo });
        // Android liest die Live-Region selbst vor
        if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
      },
    }),
    [],
  );
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), undoMillis(reader.current));
    return () => clearTimeout(timer);
  }, [hint]);
  if (!hint) return null;
  return (
    <View pointerEvents="box-none" style={styles.hintWrap}>
      <View testID="chat-undo-hint" accessibilityLiveRegion="polite" style={[styles.hint, { backgroundColor: t.text }]}>
        <Text numberOfLines={2} style={{ flex: 1, color: t.bg, fontSize: FS.md }}>
          {hint.text}
        </Text>
        <Pressable
          testID="chat-undo"
          accessibilityRole="button"
          onPress={() => {
            setHint(null);
            hint.undo();
          }}
          style={({ pressed }) => [styles.undo, pressed && { opacity: 0.7 }]}
        >
          <Text style={{ color: t.bg, fontSize: FS.md, fontWeight: '700', textDecorationLine: 'underline' }}>{tr('chat.swipe.undo')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Bis an den Rand der Seite (`Screen` hat 16 Innenabstand), die Zeile selbst bleibt an ihrem Platz
  row: { marginHorizontal: -16, overflow: 'hidden' },
  front: { paddingHorizontal: 16 },
  actions: { position: 'absolute', right: 0, top: 0, bottom: 0, flexDirection: 'row' },
  action: { width: SWIPE_ACTION_WIDTH, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  hintWrap: { position: 'absolute', left: 12, right: 12, bottom: 12, alignItems: 'center' },
  hint: { width: '100%', maxWidth: 520, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 4, paddingVertical: 4, borderRadius: CARD_RADIUS },
  undo: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12 },
});
