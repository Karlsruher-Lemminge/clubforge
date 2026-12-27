/**
 * Monatsraster zur Seite wischen (iOS, Android): nach links der nächste, nach rechts der vorige Monat, zugeklappt die Woche.
 * Dasselbe tun die Pfeile darüber. Der neue Monat gleitet erst herein, wenn er gerendert ist; am Ende des Kalenders
 * gibt das Raster nur nach.
 */
import { isRowSwipe, pageStep } from '@clubforge/core';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { Animated, PanResponder, Platform, type StyleProp, View, type ViewStyle } from 'react-native';

import { useReduceMotion } from '../kit';
import { modalOpen } from '../modal';

interface Props {
  /** Gezeigter Monat bzw. gezeigte Woche */
  page: string;
  prev: boolean;
  next: boolean;
  onStep: (dir: -1 | 1) => void;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

export function MonthSwipe(props: Props) {
  return Platform.OS === 'web' ? <View style={props.style}>{props.children}</View> : <Swipe {...props} />;
}

function Swipe({ page, prev, next, onStep, style, children }: Props) {
  const reduce = useReduceMotion();
  const x = useRef(new Animated.Value(0)).current;
  const width = useRef(0);
  const from = useRef<-1 | 0 | 1>(0);
  const latest = useRef({ prev, next, onStep, reduce });
  latest.current = { prev, next, onStep, reduce };
  useLayoutEffect(() => {
    const dir = from.current;
    from.current = 0;
    x.setValue(dir * width.current * 0.4);
    if (dir) Animated.timing(x, { toValue: 0, duration: 160, useNativeDriver: true }).start();
  }, [page, x]);
  const pan = useMemo(() => {
    const back = () => (latest.current.reduce ? x.setValue(0) : Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start());
    const may = (dir: -1 | 1) => (dir < 0 ? latest.current.prev : latest.current.next);
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.numberActiveTouches === 1 && isRowSwipe(g.dx, g.dy) && !modalOpen(),
      onPanResponderGrant: () => x.stopAnimation(),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_e, g) => {
        if (!latest.current.reduce) x.setValue(may(g.dx < 0 ? 1 : -1) ? g.dx : g.dx * 0.25);
      },
      onPanResponderRelease: (_e, g) => {
        const dir = pageStep(g.dx, g.vx, width.current);
        if (!dir || !may(dir)) return back();
        if (latest.current.reduce) return latest.current.onStep(dir);
        Animated.timing(x, { toValue: -dir * width.current, duration: 140, useNativeDriver: true }).start(({ finished }) => {
          if (!finished || !may(dir)) return back();
          from.current = dir;
          latest.current.onStep(dir);
        });
      },
      onPanResponderTerminate: back,
    });
  }, [x]);
  return (
    <View testID="month-swipe" collapsable={false} style={{ overflow: 'hidden' }} onLayout={(e) => (width.current = e.nativeEvent.layout.width)} {...pan.panHandlers}>
      <Animated.View style={[style, { transform: [{ translateX: x }] }]}>{children}</Animated.View>
    </View>
  );
}
