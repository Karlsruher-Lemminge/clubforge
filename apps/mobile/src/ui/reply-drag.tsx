/**
 * Nachricht nach rechts ziehen = antworten (nur App). Ein `PanResponder` außen um die Liste statt einer je Zeile: Bei offener
 * Tastatur gehört die Berührung der Liste, und nur wer außen liegt, wird danach noch gefragt. Die Zeile meldet sich beim
 * Aufsetzen des Fingers. Die Randgeste (`edge-back.tsx`) liegt noch weiter außen und geht deshalb vor.
 */
import { isReplyDrag, REPLY_AT, replyCommits, replyShift } from '@clubforge/core';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, StyleSheet, View } from 'react-native';

import { CornerUpLeft } from './icons';
import { useReduceMotion } from './kit';
import { modalOpen } from './modal';
import { useTheme } from './theme';

const NATIVE = Platform.OS !== 'web';

interface DragRow {
  x: Animated.Value;
  /** Pfeil nur, solange gezogen wird: sonst trüge jede Zeile ihn mit */
  show: (on: boolean) => void;
  enabled: () => boolean;
  reply: () => void;
}

interface Drag {
  arm: (row: DragRow) => void;
  /** Der Finger liegt auf etwas, das selbst waagrecht scrollt */
  keepOff: () => void;
  drop: (row: DragRow) => void;
}

const DragContext = createContext<Drag | null>(null);

export function ReplyDragArea({ children }: { children: ReactNode }) {
  return NATIVE ? <Area>{children}</Area> : <>{children}</>;
}

function Area({ children }: { children: ReactNode }) {
  const reduce = useReduceMotion();
  const calm = useRef(reduce);
  calm.current = reduce;
  const { drag, handlers, release } = useMemo(() => {
    let touched: DragRow | null = null;
    let off = false;
    let active: DragRow | null = null;
    const settle = () => {
      const row = active;
      active = null;
      if (!row) return;
      if (calm.current) {
        row.x.setValue(0);
        row.show(false);
      } else Animated.spring(row.x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start(({ finished }) => finished && row.show(false));
    };
    const pan = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_e, g) => g.numberActiveTouches === 1 && !!touched && !off && isReplyDrag(g.dx, g.dy) && touched.enabled() && !modalOpen(),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        active = touched;
        active?.show(true);
      },
      onPanResponderMove: (_e, g) => active?.x.setValue(replyShift(g.dx)),
      onPanResponderRelease: (_e, g) => {
        const row = active;
        settle();
        if (row?.enabled() && replyCommits(g.dx, g.vx)) row.reply();
      },
      onPanResponderTerminate: settle,
    });
    const api: Drag = {
      arm: (row) => (touched = row),
      keepOff: () => (off = true),
      drop: (row) => {
        if (touched === row) touched = null;
        if (active === row) active = null;
      },
    };
    return {
      drag: api,
      handlers: pan.panHandlers,
      release: () => {
        touched = null;
        off = false;
      },
    };
  }, []);
  return (
    <DragContext.Provider value={drag}>
      <View collapsable={false} style={styles.fill} onTouchEnd={release} onTouchCancel={release} {...handlers}>
        {children}
      </View>
    </DragContext.Provider>
  );
}

/** Für Bausteine in einer Nachricht, die selbst waagrecht scrollen: `onTouchStart={…}`. */
export const useKeepReplyDragOff = () => useContext(DragContext)?.keepOff;

export function ReplyDragRow(props: { enabled: boolean; onReply: () => void; children: ReactNode }) {
  return NATIVE ? <Row {...props} /> : <>{props.children}</>;
}

function Row({ enabled, onReply, children }: { enabled: boolean; onReply: () => void; children: ReactNode }) {
  const t = useTheme();
  const drag = useContext(DragContext);
  const reduce = useReduceMotion();
  const [on, setOn] = useState(false);
  const latest = useRef({ enabled, onReply });
  latest.current = { enabled, onReply };
  const [row] = useState<DragRow>(() => ({ x: new Animated.Value(0), show: setOn, enabled: () => latest.current.enabled, reply: () => latest.current.onReply() }));
  useEffect(() => () => drag?.drop(row), [drag, row]);
  const shown = useMemo(() => row.x.interpolate({ inputRange: [0, REPLY_AT], outputRange: [0, 1], extrapolate: 'clamp' }), [row]);
  return (
    <View onTouchStart={() => drag?.arm(row)}>
      <Animated.View style={reduce ? null : { transform: [{ translateX: row.x }] }}>{children}</Animated.View>
      {on ? (
        <Animated.View
          testID="reply-drag-arrow"
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.arrow, { backgroundColor: t.chip, opacity: shown }]}
        >
          <CornerUpLeft size={18} color={t.onChip} strokeWidth={2.2} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  arrow: { position: 'absolute', left: 4, top: '50%', marginTop: -17, width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
