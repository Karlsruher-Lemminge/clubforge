/**
 * Zurückwischen vom linken Rand (nur iOS). Die Seiten liegen in einem `Slot` ohne Verlauf im Hintergrund, die Geste des
 * Systems gibt es dort nicht. Sie tut dasselbe wie der Zurück-Pfeil (`back.ts`); ohne Pfeil passiert nichts. Neben Liste
 * oder Seitenleiste beginnt sie an der linken Kante der Seite.
 */
import { DESKTOP_MIN, edgeCommits, edgeShift, isEdgeSwipe, startsAtEdge } from '@clubforge/core';
import { usePathname } from 'expo-router';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { Animated, Keyboard, PanResponder, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';

import { canPressBack, pressBack } from './back';
import { useSafeAreaInsets } from './insets';
import { useReduceMotion } from './kit';
import { modalOpen } from './modal';
import { useInSplit } from './split';

export function EdgeBack({ children }: { children: ReactNode }) {
  return Platform.OS === 'ios' ? <Swipe>{children}</Swipe> : <>{children}</>;
}

function Swipe({ children }: { children: ReactNode }) {
  const path = usePathname();
  const reduce = useReduceMotion();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Quer hält der Rahmen links Platz für die Aussparung: Der Finger kommt trotzdem vom Rand des Bildschirms
  const inset = useInSplit() || width >= DESKTOP_MIN ? 0 : insets.left;
  const box = useRef<View>(null);
  const left = useRef(0);
  const start = useRef(-1);
  const x = useRef(new Animated.Value(0)).current;
  // Mit der neuen Seite zurück auf den Platz, sonst käme sie versetzt
  useLayoutEffect(() => x.setValue(0), [path, x]);
  const latest = useRef({ reduce, inset });
  latest.current = { reduce, inset };
  const pan = useMemo(() => {
    const settle = () => Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start();
    return PanResponder.create({
      // Nur den Anfang merken: Tippen und Scrollen gehören der Seite
      onStartShouldSetPanResponderCapture: (e) => {
        start.current = e.nativeEvent.touches.length === 1 ? e.nativeEvent.pageX : -1;
        return false;
      },
      onMoveShouldSetPanResponderCapture: (_e, g) =>
        g.numberActiveTouches === 1 && start.current >= 0 && startsAtEdge(start.current, left.current, latest.current.inset) && isEdgeSwipe(g.dx, g.dy) && canPressBack() && !modalOpen(),
      onPanResponderGrant: () => Keyboard.dismiss(),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_e, g) => {
        if (!latest.current.reduce) x.setValue(edgeShift(g.dx));
      },
      onPanResponderRelease: (_e, g) => {
        settle();
        if (edgeCommits(g.dx, g.vx)) pressBack();
      },
      onPanResponderTerminate: settle,
    });
  }, [x]);
  return (
    <View
      ref={box}
      testID="edge-back"
      collapsable={false}
      style={[styles.fill, { marginLeft: -inset, paddingLeft: inset }]}
      onLayout={() => box.current?.measureInWindow((wx) => (left.current = wx))}
      {...pan.panHandlers}
    >
      <Animated.View style={[styles.fill, { transform: [{ translateX: x }] }]}>{children}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
