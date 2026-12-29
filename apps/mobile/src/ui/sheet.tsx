/**
 * Blatt von unten: Griff und Titel mit „Schließen“ stehen fest, der Inhalt scrollt, der Fuß bleibt unten. In der App
 * schließt es auch durch Herunterziehen, am Kopf immer, am Inhalt nur, wenn er ganz oben steht. Im Web ohne Griff und Geste.
 */
import { isSheetPull, SHEET_OVERSCROLL, sheetCloses } from '@clubforge/core';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Animated, Keyboard, type NativeScrollEvent, type NativeSyntheticEvent, PanResponder, Platform, Pressable, StyleSheet, TextInput, type TextStyle, View, type ViewStyle } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { X } from './icons';
import { useSafeAreaInsets } from './insets';
import { Button, IconButton, KeyboardRoom, SheetScroll, Text, useReduceMotion } from './kit';
import { AppModal, useTopModal } from './modal';
import { FONT, RADIUS, useTheme } from './theme';

const NATIVE = Platform.OS !== 'web';

export interface SheetProps {
  /** `<testID>-close` heißt der Knopf zum Schließen */
  testID: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
  visible?: boolean;
  /** Vor dem Titel, etwa ein Symbol */
  leading?: ReactNode;
  titleStyle?: TextStyle;
  /** Bleibt unter dem scrollenden Inhalt stehen */
  footer?: ReactNode;
  /** Fläche; Standard `surface` */
  background?: string;
  contentStyle?: ViewStyle;
  /** Aus, wenn der Inhalt selbst senkrecht gezogen wird (Rad für die Uhrzeit); der Kopf zieht weiter */
  dragContent?: boolean;
  /** Ungespeicherte Eingaben: Schließen fragt erst nach. Im Fuß statt als eigenes Fenster, das iOS über einem Blatt nicht zeigt */
  dirty?: boolean;
}

export function Sheet({ visible, dirty = false, ...props }: SheetProps) {
  const [asked, setAsked] = useState(false);
  const asking = asked && dirty;
  const close = dirty ? () => setAsked(true) : props.onClose;
  return (
    <AppModal visible={visible} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <Frame {...props} onClose={close} held={dirty} footer={asking ? <AskDiscard onStay={() => setAsked(false)} onDiscard={props.onClose} /> : props.footer} />
    </AppModal>
  );
}

function AskDiscard({ onStay, onDiscard }: { onStay: () => void; onDiscard: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID="sheet-leave" accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ gap: 8 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('nav.leave.title')}</Text>
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('nav.leave.body')}</Text>
      <Button testID="sheet-stay" label={tr('nav.leave.stay')} onPress={onStay} />
      <Button testID="sheet-discard" kind="ghost" color={t.danger} label={tr('nav.leave.discard')} onPress={onDiscard} />
    </View>
  );
}

/** Erst im Modal, damit jedes Öffnen wieder an seinem Platz beginnt */
function Frame({ testID, title, onClose, children, leading, titleStyle, footer, background, contentStyle, dragContent = true, held }: Omit<SheetProps, 'visible' | 'dirty'> & { /** Bleibt beim Herunterziehen stehen; `onClose` fragt dann */ held: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const onTop = useTopModal();
  const y = useRef(new Animated.Value(0)).current;
  const height = useRef(0);
  const atTop = useRef(true);
  const closing = useRef(false);
  const latest = useRef({ onClose, reduce, dragContent, onTop, held });
  latest.current = { onClose, reduce, dragContent, onTop, held };

  const { head, body, close } = useMemo(() => {
    const settle = () => Animated.spring(y, { toValue: 0, useNativeDriver: NATIVE, bounciness: 0 }).start();
    const shut = () => {
      if (closing.current) return;
      Keyboard.dismiss();
      if (latest.current.held) {
        settle();
        return latest.current.onClose();
      }
      closing.current = true;
      if (latest.current.reduce) return latest.current.onClose();
      Animated.timing(y, { toValue: height.current || 600, duration: 160, useNativeDriver: NATIVE }).start(() => latest.current.onClose());
    };
    const pan = (claim: boolean, may: () => boolean) =>
      PanResponder.create({
        // Der Kopf meldet sich sofort: Sonst nähme das Modal selbst die Berührung, und das Blatt erführe nichts vom Ziehen
        onStartShouldSetPanResponder: () => claim,
        onMoveShouldSetPanResponderCapture: (_e, g) => g.numberActiveTouches === 1 && isSheetPull(g.dx, g.dy) && may() && latest.current.onTop(),
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_e, g) => {
          if (!closing.current) y.setValue(Math.max(0, g.dy));
        },
        onPanResponderRelease: (_e, g) => (sheetCloses(g.dy, g.vy, height.current) ? shut() : closing.current ? undefined : settle()),
        onPanResponderTerminate: () => (closing.current ? undefined : settle()),
      });
    return {
      head: NATIVE ? pan(true, () => true).panHandlers : null,
      body: NATIVE ? pan(false, () => latest.current.dragContent && atTop.current).panHandlers : null,
      close: shut,
    };
  }, [y]);

  const scrolled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    atTop.current = e.nativeEvent.contentOffset.y <= 0;
  };
  return (
    <KeyboardRoom sheet backdrop={<Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />}>
      <View pointerEvents="box-none" style={{ flex: 1, paddingLeft: insets.left, paddingRight: insets.right }}>
        <Animated.View
          testID={testID}
          accessibilityViewIsModal
          onLayout={(e) => (height.current = e.nativeEvent.layout.height)}
          style={[styles.sheet, { backgroundColor: background ?? t.surface, paddingBottom: Math.max(insets.bottom, 16), transform: [{ translateY: y }] }]}
        >
          <View collapsable={false} {...head}>
            {NATIVE ? <View testID={`${testID}-grip`} style={[styles.grip, { backgroundColor: t.border }]} /> : null}
            <View style={styles.head}>
              {leading}
              <Text accessibilityRole="header" numberOfLines={2} style={[FONT.heading, { flex: 1, fontSize: FS.xl, color: t.text }, titleStyle]}>
                {title}
              </Text>
              <IconButton testID={`${testID}-close`} icon={X} label={tr('common.close')} onPress={onClose} />
            </View>
          </View>
          <View collapsable={false} style={styles.shrink} {...body}>
            <SheetScroll
              alwaysBounceVertical={dragContent}
              onScrollBeginDrag={() => (atTop.current = false)}
              onScrollEndDrag={(e) => {
                scrolled(e);
                // War iOS mit dem Scrollen schneller als die Geste, zählt, wie weit der Inhalt gezogen wurde
                if (Platform.OS === 'ios' && dragContent && e.nativeEvent.contentOffset.y < SHEET_OVERSCROLL) close();
              }}
              onMomentumScrollEnd={scrolled}
            >
              {/* Nimmt die Berührung an, aus demselben Grund wie der Kopf; bei offener Tastatur nicht, dann schließt ein Tipp sie */}
              <View style={[styles.content, contentStyle]} onStartShouldSetResponder={NATIVE ? () => !TextInput.State.currentlyFocusedInput() : undefined}>
                {children}
              </View>
            </SheetScroll>
          </View>
          {footer ? <View style={[styles.footer, { borderTopColor: t.divider }]}>{footer}</View> : null}
        </Animated.View>
      </View>
    </KeyboardRoom>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS * 2, borderTopRightRadius: RADIUS * 2, width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto', maxHeight: '92%' },
  grip: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 20, paddingRight: 10, paddingTop: 10, paddingBottom: 6 },
  shrink: { flexShrink: 1 },
  content: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 14 },
  footer: { gap: 4, borderTopWidth: 1, paddingHorizontal: 20, paddingTop: 12 },
});
