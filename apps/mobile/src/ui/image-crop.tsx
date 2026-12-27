/**
 * Bild quadratisch zuschneiden, bevor es hochgeladen wird (Gruppenbild, F-RUD-05 AK5): ziehen, kneifen oder über die Knöpfe
 * vergrößern, im Web auch mit Pfeiltasten, Plus und Minus. Der Rahmen bleibt immer ganz gefüllt; ohne Zutun gilt die Mitte.
 */
import { clampCrop, cropRect, fitCover, msg, type Msg, MsgError, type Point, type Zoom, ZOOM_MAX, ZOOM_NONE, zoomAt } from '@clubforge/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type GestureResponderEvent, Image, PanResponder, Platform, View } from 'react-native';

import type { PickedFile } from '../files';
import { useI18n } from '../i18n';
import { cropSquare, type CropSource, openForCrop } from '../image-prepare';
import { FS } from './fonts';
import { Minus, Plus } from './icons';
import { Button, IconButton, Loading, Text } from './kit';
import { Sheet } from './sheet';
import { RADIUS, useTheme } from './theme';

const FRAME_MAX = 320;
const STEP = 1.25;
/** Pfeiltaste: Weg in px */
const NUDGE = 12;
const CENTRE: Point = { x: 0, y: 0 };

export function ImageCrop({ file, title, onDone, onClose }: { file: PickedFile; title: string; onDone: (cropped: PickedFile) => void; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [source, setSource] = useState<CropSource | null>(null);
  const [problem, setProblem] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState(0);
  const [zoom, setZoom] = useState<Zoom>(ZOOM_NONE);

  useEffect(() => {
    let live = true;
    let opened: CropSource | null = null;
    openForCrop(file).then(
      (s) => {
        if (!live) return s.close();
        opened = s;
        setSource(s);
      },
      (e: unknown) => live && setProblem(e instanceof MsgError ? e.msg : msg('attachments.crop.unreadable')),
    );
    return () => {
      live = false;
      opened?.close();
    };
  }, [file]);

  const frame = useRef<View>(null);
  const latest = useRef({ zoom, side, source, centre: CENTRE });
  latest.current = { ...latest.current, zoom, side, source };
  const put = (z: Zoom) => {
    const { side: s, source: img } = latest.current;
    if (!img || !s) return;
    latest.current.zoom = clampCrop(z, s, img);
    setZoom(latest.current.zoom);
  };
  const by = (factor: number) => put(zoomAt(latest.current.zoom, Math.min(ZOOM_MAX, Math.max(1, latest.current.zoom.scale * factor)), CENTRE));
  const move = (dx: number, dy: number) => put({ ...latest.current.zoom, x: latest.current.zoom.x + dx, y: latest.current.zoom.y + dy });

  const pan = useMemo(() => {
    // Stand beim Aufsetzen oder Abheben eines Fingers; Bewegungen zählen ab hier
    let base = { zoom: ZOOM_NONE, focus: CENTRE, spread: 0, fingers: 0 };
    const fingers = (e: GestureResponderEvent): Point[] => {
      const { touches, pageX, pageY } = e.nativeEvent;
      const list = touches?.length ? touches : [{ pageX, pageY }];
      return list.map((f) => ({ x: f.pageX - latest.current.centre.x, y: f.pageY - latest.current.centre.y }));
    };
    const focusOf = (f: Point[]): Point => (f.length > 1 ? { x: (f[0].x + f[1].x) / 2, y: (f[0].y + f[1].y) / 2 } : f[0]);
    const spreadOf = (f: Point[]) => (f.length > 1 ? Math.max(1, Math.hypot(f[0].x - f[1].x, f[0].y - f[1].y)) : 0);
    const rebase = (f: Point[]) => {
      base = { zoom: latest.current.zoom, focus: focusOf(f), spread: spreadOf(f), fingers: f.length };
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => rebase(fingers(e)),
      onPanResponderMove: (e) => {
        const f = fingers(e);
        if (f.length !== base.fingers) return rebase(f);
        const to = focusOf(f);
        const scale = base.spread ? Math.min(ZOOM_MAX, Math.max(1, (base.zoom.scale * spreadOf(f)) / base.spread)) : base.zoom.scale;
        put(zoomAt(base.zoom, scale, base.focus, to));
      },
    });
    // `put` liest nur aus `latest`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const keys = (e: { key: string; preventDefault: () => void }) => {
    const step: Record<string, () => void> = {
      ArrowLeft: () => move(NUDGE, 0),
      ArrowRight: () => move(-NUDGE, 0),
      ArrowUp: () => move(0, NUDGE),
      ArrowDown: () => move(0, -NUDGE),
      '+': () => by(STEP),
      '-': () => by(1 / STEP),
    };
    if (!step[e.key]) return;
    e.preventDefault();
    step[e.key]();
  };

  const done = async () => {
    if (!source || !side) return;
    setBusy(true);
    try {
      onDone(await cropSquare(source, cropRect(zoom, side, source)));
    } catch (e) {
      setProblem(e instanceof MsgError ? e.msg : msg('attachments.crop.unreadable'));
      setBusy(false);
    }
  };

  const full = source && side ? fitCover(side, source) : null;
  return (
    <Sheet
      testID="image-crop"
      title={title}
      onClose={onClose}
      dragContent={false}
      footer={
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button testID="image-crop-cancel" kind="secondary" label={tr('common.cancel')} onPress={onClose} />
          <Button testID="image-crop-done" label={tr('attachments.crop.use')} disabled={!full || busy || !!problem} style={{ flex: 1 }} onPress={() => void done()} />
        </View>
      }
    >
      {problem ? (
        <Text testID="image-crop-problem" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>
          {tr(problem.key, problem.vars)}
        </Text>
      ) : (
        <>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attachments.crop.help')}</Text>
          <View
            ref={frame}
            testID="image-crop-frame"
            collapsable={false}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={tr('attachments.crop.frame')}
            accessibilityValue={{ min: 100, max: ZOOM_MAX * 100, now: Math.round(zoom.scale * 100), text: `${Math.round(zoom.scale * 100)} %` }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => by(e.nativeEvent.actionName === 'increment' ? STEP : 1 / STEP)}
            onLayout={(e) => {
              setSide(e.nativeEvent.layout.width);
              // Dieselben Koordinaten wie `pageX`/`pageY` der Finger
              frame.current?.measure((_x, _y, w, h, px, py) => (latest.current.centre = { x: px + w / 2, y: py + h / 2 }));
            }}
            style={[
              // iOS leitet die Höhe aus der vollen Breite ab, erst danach greift `maxWidth`: ohne `maxHeight` kein Quadrat
              { width: '100%', maxWidth: FRAME_MAX, maxHeight: FRAME_MAX, aspectRatio: 1, alignSelf: 'center', overflow: 'hidden', borderRadius: RADIUS, backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center' },
              Platform.OS === 'web' && ({ touchAction: 'none', cursor: 'grab', userSelect: 'none' } as object),
            ]}
            {...pan.panHandlers}
            {...((Platform.OS === 'web' ? { onKeyDown: keys, tabIndex: 0 } : {}) as object)}
          >
            {full && source ? (
              <View pointerEvents="none" style={{ width: full.width, height: full.height, flexShrink: 0, transform: [{ translateX: zoom.x }, { translateY: zoom.y }, { scale: zoom.scale }] }}>
                <Image source={{ uri: source.uri }} style={{ width: full.width, height: full.height }} resizeMode="stretch" alt="" />
              </View>
            ) : (
              <Loading spinner />
            )}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 16 }}>
            <IconButton testID="image-crop-out" icon={Minus} label={tr('attachments.crop.zoomOut')} disabled={zoom.scale <= 1} onPress={() => by(1 / STEP)} />
            <IconButton testID="image-crop-in" icon={Plus} label={tr('attachments.crop.zoomIn')} disabled={zoom.scale >= ZOOM_MAX} onPress={() => by(STEP)} />
          </View>
        </>
      )}
    </Sheet>
  );
}
