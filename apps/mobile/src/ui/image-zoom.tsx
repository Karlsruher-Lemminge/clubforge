/**
 * Bühne der Großansicht in der App: Kneifen und Doppeltipp vergrößern, ein Finger verschiebt das vergrößerte Bild. Ohne
 * Zoom blättert Wischen, und Herunterziehen schließt. Eine Lösung für iOS und Android, weil Android in `ScrollView` keinen
 * Zoom kennt. Ein Tipp auf das Bild tut nichts, weil daraus ein Doppeltipp werden kann; daneben schließt er.
 */
import { clampZoom, fitContain, onImage, type Point, type Size, type Zoom, ZOOM_MAX, ZOOM_NONE, ZOOM_TAP, zoomAt } from '@clubforge/core';
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, type GestureResponderEvent, PanResponder, View } from 'react-native';

import type { AttachmentRow } from '../attachments';
import { useReduceMotion } from './kit';

const HIDDEN = { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } as const;
const SLOP = 8;
const DOUBLE_MS = 300;
const CLOSE_AT = 100;
/** Widerstand über den Rand hinaus */
const RUBBER = 0.35;

interface Props {
  prev?: AttachmentRow;
  current: AttachmentRow;
  next?: AttachmentRow;
  onStep: (dir: -1 | 1) => void;
  onClose: () => void;
  photo: (att: AttachmentRow) => ReactNode;
  /** Pfeile; vergrößert lägen sie über dem Bild */
  arrows: ReactNode;
}

export function ZoomStage({ prev, current, next, onStep, onClose, photo, arrows }: Props) {
  const stage = useRef<View>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [zoomed, setZoomed] = useState(false);
  const reduce = useReduceMotion();
  const [slide] = useState(() => new Animated.ValueXY());
  const [zoom] = useState(() => ({ scale: new Animated.Value(1), x: new Animated.Value(0), y: new Animated.Value(0) }));
  /** `view`: was gerade zu sehen ist; `rest`: wohin es sich beruhigt */
  const at = useRef({ view: ZOOM_NONE, rest: ZOOM_NONE, centre: { x: 0, y: 0 } });
  const latest = useRef({ prev, next, current, box, reduce, onStep, onClose });
  latest.current = { prev, next, current, box, reduce, onStep, onClose };

  // Erst nach dem Wechsel zurück auf die Mitte, sonst blitzt für ein Bild das alte auf
  useLayoutEffect(() => {
    slide.setValue({ x: 0, y: 0 });
    at.current.view = at.current.rest = ZOOM_NONE;
    zoom.scale.setValue(1);
    zoom.x.setValue(0);
    zoom.y.setValue(0);
    setZoomed(false);
  }, [current.id, slide, zoom]);

  const pan = useMemo(() => {
    let mode: 'none' | 'swipe' | 'close' | 'zoom' = 'none';
    let still = true;
    let started = 0;
    let tap: { t: number; p: Point } | null = null;
    // Stand beim Aufsetzen oder Abheben eines Fingers; Bewegungen zählen ab hier
    let base = { view: ZOOM_NONE, focus: { x: 0, y: 0 }, spread: 0, fingers: 0 };

    const fitted = () => fitContain(latest.current.box, latest.current.current);
    const put = (z: Zoom) => {
      at.current.view = z;
      zoom.scale.setValue(z.scale);
      zoom.x.setValue(z.x);
      zoom.y.setValue(z.y);
    };
    const settle = (z: Zoom) => {
      at.current.rest = z;
      setZoomed(z.scale > 1);
      if (latest.current.reduce) return put(z);
      at.current.view = z;
      // Ohne nativen Treiber: `stopAnimation` meldet den Stand dann sofort
      const to = (v: Animated.Value, toValue: number) => Animated.timing(v, { toValue, duration: 180, useNativeDriver: false });
      Animated.parallel([to(zoom.scale, z.scale), to(zoom.x, z.x), to(zoom.y, z.y)]).start();
    };
    const back = () => Animated.spring(slide, { toValue: { x: 0, y: 0 }, useNativeDriver: true, bounciness: 4 }).start();

    const fingers = (e: GestureResponderEvent) => e.nativeEvent.touches.map((f) => ({ x: f.pageX - at.current.centre.x, y: f.pageY - at.current.centre.y }));
    const focusOf = (f: Point[]) => (f.length > 1 ? { x: (f[0].x + f[1].x) / 2, y: (f[0].y + f[1].y) / 2 } : f[0]);
    const spreadOf = (f: Point[]) => (f.length > 1 ? Math.max(1, Math.hypot(f[0].x - f[1].x, f[0].y - f[1].y)) : 0);
    const rebase = (f: Point[]) => {
      if (!f.length) return;
      base = { view: at.current.view, focus: focusOf(f), spread: spreadOf(f), fingers: f.length };
      if (f.length > 1) still = false;
    };
    const tapped = (p: Point) => {
      const { rest } = at.current;
      const now = Date.now();
      if (tap && now - tap.t < DOUBLE_MS && Math.hypot(p.x - tap.p.x, p.y - tap.p.y) < 40) {
        tap = null;
        return settle(rest.scale > 1 ? ZOOM_NONE : clampZoom(zoomAt(at.current.view, ZOOM_TAP, p), latest.current.box, fitted()));
      }
      if (rest.scale === 1 && !onImage(p, fitted())) return latest.current.onClose();
      tap = { t: now, p };
      if (at.current.view !== rest) settle(rest); // der Tipp hat die Bewegung angehalten
    };

    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const now = { ...at.current.view };
        zoom.scale.stopAnimation((v) => (now.scale = v));
        zoom.x.stopAnimation((v) => (now.x = v));
        zoom.y.stopAnimation((v) => (now.y = v));
        const { rest } = at.current;
        at.current.view = now.scale === rest.scale && now.x === rest.x && now.y === rest.y ? rest : now;
        mode = 'none';
        still = true;
        started = Date.now();
        rebase(fingers(e));
      },
      onPanResponderStart: (e) => rebase(fingers(e)),
      onPanResponderEnd: (e) => rebase(fingers(e)),
      onPanResponderMove: (e, g) => {
        const f = fingers(e);
        if (!f.length) return;
        if (f.length !== base.fingers) rebase(f);
        if (mode === 'none') {
          if (f.length > 1) mode = 'zoom';
          else {
            if (Math.hypot(g.dx, g.dy) < SLOP) return;
            still = false;
            if (at.current.view.scale > 1) mode = 'zoom';
            else if (Math.abs(g.dx) > 1.2 * Math.abs(g.dy)) mode = 'swipe';
            else if (g.dy > 0) mode = 'close';
            else return;
          }
        }
        if (mode === 'swipe') {
          const end = g.dx > 0 ? !latest.current.prev : !latest.current.next;
          slide.setValue({ x: end ? g.dx * 0.25 : g.dx, y: 0 });
        } else if (mode === 'close') {
          slide.setValue({ x: 0, y: Math.max(0, g.dy) });
        } else {
          const p = focusOf(f);
          const from = base.view;
          if (f.length > 1) return put(zoomAt(from, Math.min(ZOOM_MAX * 1.3, Math.max(0.6, (from.scale * spreadOf(f)) / base.spread)), base.focus, p));
          if (from.scale <= 1) return; // ein Finger liegt nach dem Kneifen noch
          const free = { scale: from.scale, x: from.x + p.x - base.focus.x, y: from.y + p.y - base.focus.y };
          const kept = clampZoom(free, latest.current.box, fitted());
          if (free.scale > ZOOM_MAX) return put(free);
          put({ scale: free.scale, x: kept.x + (free.x - kept.x) * RUBBER, y: kept.y + (free.y - kept.y) * RUBBER });
        }
      },
      onPanResponderRelease: (_e, g) => {
        const { box: { width: w, height: h }, reduce: calm } = latest.current;
        if (mode === 'swipe') {
          const dir = g.dx < -w * 0.22 || g.vx < -0.4 ? 1 : g.dx > w * 0.22 || g.vx > 0.4 ? -1 : 0;
          if (!dir || !(dir < 0 ? latest.current.prev : latest.current.next)) return back();
          if (calm) return latest.current.onStep(dir);
          Animated.timing(slide, { toValue: { x: -dir * w, y: 0 }, duration: 140, useNativeDriver: true }).start(({ finished }) => finished && latest.current.onStep(dir));
        } else if (mode === 'close') {
          if (g.dy < CLOSE_AT && g.vy < 0.8) return back();
          if (calm) return latest.current.onClose();
          Animated.timing(slide, { toValue: { x: 0, y: h }, duration: 160, useNativeDriver: true }).start(() => latest.current.onClose());
        } else if (mode === 'zoom') {
          const { view } = at.current;
          const thrown = base.fingers === 1 && view.scale > 1 ? { ...view, x: view.x + g.vx * 120, y: view.y + g.vy * 120 } : view;
          const near = view.scale > ZOOM_MAX ? zoomAt(view, ZOOM_MAX, base.focus) : thrown;
          settle(clampZoom(near.scale < 1.05 ? ZOOM_NONE : near, latest.current.box, fitted()));
        } else if (still && Date.now() - started < 400) tapped(base.focus);
        else if (at.current.view !== at.current.rest) settle(at.current.rest);
      },
      onPanResponderTerminate: () => {
        back();
        settle(clampZoom(at.current.view, latest.current.box, fitted()));
      },
    });
  }, [slide, zoom]);

  const { width } = box;
  const shown = [
    { att: prev, pos: -1 },
    { att: current, pos: 0 },
    { att: next, pos: 1 },
  ];
  return (
    <View
      ref={stage}
      testID="image-viewer-stage"
      collapsable={false}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setBox({ width: w, height: h });
        // Dieselben Koordinaten wie `pageX`/`pageY` der Finger
        stage.current?.measure((_x, _y, mw, mh, px, py) => (at.current.centre = { x: px + mw / 2, y: py + mh / 2 }));
        // Gedreht: Die alte Lage passt nicht mehr
        if (at.current.rest.scale > 1) {
          at.current.view = at.current.rest = ZOOM_NONE;
          zoom.scale.setValue(1);
          zoom.x.setValue(0);
          zoom.y.setValue(0);
          setZoomed(false);
        }
      }}
      style={{ flex: 1, overflow: 'hidden' }}
      {...pan.panHandlers}
    >
      <Animated.View style={{ flex: 1, transform: [{ translateX: slide.x }, { translateY: slide.y }] }}>
        {shown.map(({ att, pos }) =>
          att && (pos === 0 || width) ? (
            <View key={att.id} testID={pos === 0 ? 'image-viewer-current' : undefined} pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: pos * width, right: -pos * width }} {...(pos === 0 ? {} : HIDDEN)}>
              <Animated.View style={{ flex: 1, transform: pos === 0 ? [{ translateX: zoom.x }, { translateY: zoom.y }, { scale: zoom.scale }] : [] }}>{photo(att)}</Animated.View>
            </View>
          ) : null,
        )}
      </Animated.View>
      {zoomed ? null : arrows}
    </View>
  );
}
