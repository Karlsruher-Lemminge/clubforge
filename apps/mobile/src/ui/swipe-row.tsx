/**
 * Terminzeile zur Seite wischen (iOS, Android): rechts „Dabei“ bzw. „Warteliste“, links „Nicht dabei“. Der Hintergrund ist
 * blass, bis das Loslassen antwortet. Nur eine Abkürzung zu den Knöpfen; Schwellen und Richtung stehen in core
 * (`row-gestures.ts`). Im Web nur der Inhalt.
 */
import { isRowSwipe, type RowAnswer, rowShift, statusLabel, swipeArmed } from '@clubforge/core';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, StyleSheet, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Check, Clock, X } from './icons';
import { CONTROL_TEXT_MAX, Text, useReduceMotion } from './kit';
import { modalOpen } from './modal';
import { statusColor, useTheme } from './theme';

export interface SwipeSides {
  right?: RowAnswer | null;
  left?: RowAnswer | null;
  onAnswer?: (a: RowAnswer) => void;
}

/** `background`: Fläche hinter der Zeile, damit die Antwort beim Wischen nicht durchscheint. */
export function SwipeRow({ children, ...props }: SwipeSides & { background: string; children: ReactNode }) {
  return Platform.OS === 'web' ? <>{children}</> : <Swipe {...props}>{children}</Swipe>;
}

type Side = -1 | 0 | 1;

function Swipe({ right, left, onAnswer, background, children }: SwipeSides & { background: string; children: ReactNode }) {
  const reduce = useReduceMotion();
  const x = useRef(new Animated.Value(0)).current;
  const [view, setView] = useState<{ side: Side; armed: boolean }>({ side: 0, armed: false });
  const latest = useRef({ right, left, onAnswer, reduce });
  latest.current = { right, left, onAnswer, reduce };
  const pan = useMemo(() => {
    const show = (side: Side, armed: boolean) => setView((v) => (v.side === side && v.armed === armed ? v : { side, armed }));
    const target = (dx: number) => (dx > 0 ? latest.current.right : latest.current.left) ?? null;
    const settle = () => {
      const done = () => show(0, false);
      if (latest.current.reduce) {
        x.setValue(0);
        return done();
      }
      Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start(({ finished }) => finished && done());
    };
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.numberActiveTouches === 1 && isRowSwipe(g.dx, g.dy) && !modalOpen(),
      onPanResponderGrant: () => x.stopAnimation(),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_e, g) => {
        const a = target(g.dx);
        x.setValue(rowShift(g.dx, !!a));
        show(a ? (g.dx > 0 ? 1 : -1) : 0, swipeArmed(g.dx, !!a));
      },
      onPanResponderRelease: (_e, g) => {
        const a = target(g.dx);
        settle();
        if (a && swipeArmed(g.dx, true)) latest.current.onAnswer?.(a);
      },
      // Hat iOS inzwischen gescrollt, war es kein Wischen
      onPanResponderTerminate: settle,
    });
  }, [x]);
  // Beim Zurückgleiten steht die neue Antwort schon in der Zeile: Der Hintergrund behält, was er beim Ziehen zeigte
  const answer = view.side > 0 ? right : view.side < 0 ? left : null;
  const last = useRef<RowAnswer | null>(null);
  if (answer) last.current = answer;
  return (
    <View collapsable={false} style={view.side ? styles.clip : undefined} {...pan.panHandlers}>
      {view.side && last.current ? <Behind answer={last.current} side={view.side} armed={view.armed} /> : null}
      <Animated.View style={[view.side ? { backgroundColor: background } : null, { transform: [{ translateX: x }] }]}>{children}</Animated.View>
    </View>
  );
}

function Behind({ answer, side, armed }: { answer: RowAnswer; side: Side; armed: boolean }) {
  const t = useTheme();
  const { locale } = useI18n();
  const Icon = answer.word === 'waitlist' ? Clock : answer.word === 'declined' ? X : Check;
  const ink = armed ? t.onStatus : t.text;
  return (
    <View
      testID={`swipe-${answer.word}${armed ? '-armed' : ''}`}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.behind, { flexDirection: side > 0 ? 'row' : 'row-reverse', backgroundColor: armed ? statusColor(t, answer.word) : t.surface2 }]}
    >
      <Icon size={20} color={ink} strokeWidth={2.4} />
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: ink }}>
        {statusLabel(answer.word, locale)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  behind: { ...StyleSheet.absoluteFill, alignItems: 'center', gap: 8, paddingHorizontal: 16 },
});
