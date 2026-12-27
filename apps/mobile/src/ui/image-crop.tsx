/**
 * Bild quadratisch zuschneiden, bevor es hochgeladen wird (Gruppenbild, F-RUD-05 AK5; Profilbild, F-MEM-04): ziehen, kneifen
 * oder über Regler und Knöpfe vergrößern, im Web auch mit Pfeiltasten, Plus und Minus. Der Rahmen bleibt immer ganz gefüllt;
 * ohne Zutun gilt die Mitte. Beim Profilbild (`portrait`) ist er rund und beginnt auf dem Gesicht, wenn der Server eines
 * findet; ein Hinweis zum Gesicht hält nie auf.
 */
import { clampCrop, cropRect, type FaceBox, type FaceRating, faceAdvice, faceZoom, fitCover, msg, type Msg, MsgError, type Point, type Size, type Zoom, ZOOM_MAX, ZOOM_NONE, zoomAt } from '@clubforge/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type GestureResponderEvent, Image, PanResponder, Platform, useWindowDimensions, View } from 'react-native';

import type { PickedFile } from '../files';
import { useI18n } from '../i18n';
import { cropSquare, type CropSource, openForCrop } from '../image-prepare';
import { afterSheet } from './after-sheet';
import { FS } from './fonts';
import { Minus, Plus } from './icons';
import { Button, IconButton, Loading, Text, useTextScale } from './kit';
import { Sheet } from './sheet';
import { RADIUS, useTheme } from './theme';

const FRAME_MAX = 320;
const STEP = 1.25;
/** Pfeiltaste: Weg in px */
const NUDGE = 12;
const CENTRE: Point = { x: 0, y: 0 };

/** Profilbild statt Gruppenbild */
export interface Portrait {
  name?: string | null;
  /** Sucht das Gesicht; `undefined` heißt unbekannt. Fehlt es, kennt der Server die Prüfung nicht. */
  find?: (source: CropSource) => Promise<FaceBox | null | undefined>;
  /** Anderes Foto wählen, nachdem das Blatt zu ist */
  onOther: () => void;
}

interface Props {
  file: PickedFile;
  title: string;
  portrait?: Portrait;
  /** `rating`: wie gut das Gesicht zuletzt zu sehen war; `null` ohne Prüfung */
  onDone: (cropped: PickedFile, rating: FaceRating | null) => void;
  onClose: () => void;
}

export function ImageCrop({ file, title, portrait, onDone, onClose }: Props) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [source, setSource] = useState<CropSource | null>(null);
  const [problem, setProblem] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState(0);
  const { height } = useWindowDimensions();
  const textScale = useTextScale();
  const [zoom, setZoom] = useState<Zoom>(ZOOM_NONE);
  const [face, setFace] = useState<FaceBox | null | undefined>(undefined);
  // Wer schon selbst schiebt, dem springt der Vorschlag nicht dazwischen
  const touched = useRef(false);
  const find = useRef(portrait?.find);

  useEffect(() => {
    let live = true;
    let opened: CropSource | null = null;
    openForCrop(file).then(
      (s) => {
        if (!live) return s.close();
        opened = s;
        setSource(s);
        void find.current?.(s).then((f) => live && setFace(f));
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
  const user = (z: Zoom) => {
    touched.current = true;
    put(z);
  };
  const to = (scale: number) => user(zoomAt(latest.current.zoom, Math.min(ZOOM_MAX, Math.max(1, scale)), CENTRE));
  const by = (factor: number) => to(latest.current.zoom.scale * factor);
  const move = (dx: number, dy: number) => user({ ...latest.current.zoom, x: latest.current.zoom.x + dx, y: latest.current.zoom.y + dy });

  const suggested = useRef(false);
  useEffect(() => {
    if (!face || !side || !source || suggested.current) return;
    suggested.current = true;
    if (!touched.current) put(faceZoom(face, side, source));
    // `put` liest nur aus `latest`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [face, side, source]);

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
        user(zoomAt(base.zoom, scale, base.focus, to));
      },
    });
    // `user` liest nur aus `latest`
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

  const advice = face !== undefined && source && side ? faceAdvice(face, zoom, side, source) : null;
  const done = async () => {
    if (!source || !side) return;
    setBusy(true);
    try {
      onDone(await cropSquare(source, cropRect(zoom, side, source)), advice?.rating ?? null);
    } catch (e) {
      setProblem(e instanceof MsgError ? e.msg : msg('attachments.crop.unreadable'));
      setBusy(false);
    }
  };

  const full = source && side ? fitCover(side, source) : null;
  // Beim Profilbild soll der Hinweis zum Gesicht ohne Scrollen zu sehen sein, auch auf kleinen Geräten und mit großer Schrift
  const most = portrait ? Math.min(FRAME_MAX, Math.round(height * (textScale >= 1.5 ? 0.3 : 0.4))) : FRAME_MAX;
  return (
    <Sheet
      testID="image-crop"
      title={title}
      onClose={onClose}
      dragContent={false}
      footer={
        <Button testID="image-crop-done" label={tr('attachments.crop.use')} disabled={!full || busy || !!problem} onPress={() => void done()} />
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
            aria-valuemin={100}
            aria-valuemax={ZOOM_MAX * 100}
            aria-valuenow={Math.round(zoom.scale * 100)}
            aria-valuetext={`${Math.round(zoom.scale * 100)} %`}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => by(e.nativeEvent.actionName === 'increment' ? STEP : 1 / STEP)}
            onLayout={(e) => {
              setSide(e.nativeEvent.layout.width);
              // Dieselben Koordinaten wie `pageX`/`pageY` der Finger
              frame.current?.measure((_x, _y, w, h, px, py) => (latest.current.centre = { x: px + w / 2, y: py + h / 2 }));
            }}
            style={[
              // iOS leitet die Höhe aus der vollen Breite ab, erst danach greift `maxWidth`: ohne `maxHeight` kein Quadrat
              { width: '100%', maxWidth: most, maxHeight: most, aspectRatio: 1, alignSelf: 'center', overflow: 'hidden', borderRadius: RADIUS, backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center' },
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
            {portrait && side ? <Ring side={side} /> : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 12 }}>
            <IconButton testID="image-crop-out" icon={Minus} label={tr('attachments.crop.zoomOut')} disabled={zoom.scale <= 1} onPress={() => by(1 / STEP)} />
            <ZoomBar scale={zoom.scale} onChange={to} />
            <IconButton testID="image-crop-in" icon={Plus} label={tr('attachments.crop.zoomIn')} disabled={zoom.scale >= ZOOM_MAX} onPress={() => by(STEP)} />
          </View>
          {portrait && advice && advice.rating !== 'good' ? (
            <FaceNote rating={advice.rating} onCloser={advice.closer ? () => user(advice.closer!) : null} onOther={() => afterSheet(onClose, portrait.onOther)} />
          ) : null}
          {portrait && full && source ? <Preview uri={source.uri} name={portrait.name} full={full} zoom={zoom} side={side} /> : null}
        </>
      )}
    </Sheet>
  );
}

/** Dunkelt die Ecken ab, die im runden Bild wegfallen: ein Ring, dessen Rand bis in die Ecken reicht. */
function Ring({ side }: { side: number }) {
  const edge = Math.ceil(side * 0.22);
  const outer = side + 2 * edge;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: side, height: side }}>
      <View style={{ position: 'absolute', left: -edge, top: -edge, width: outer, height: outer, borderRadius: outer / 2, borderWidth: edge, borderColor: 'rgba(11, 18, 32, 0.6)' }} />
      <View style={{ width: side, height: side, borderRadius: side / 2, borderWidth: 2, borderColor: '#fff' }} />
    </View>
  );
}

/** Regler für die Vergrößerung. Für Hilfsmittel ist der Rahmen selbst der Regler (`adjustable`). */
function ZoomBar({ scale, onChange }: { scale: number; onChange: (scale: number) => void }) {
  const t = useTheme();
  const bar = useRef<View>(null);
  const place = useRef({ left: 0, width: 1 });
  const change = useRef(onChange);
  change.current = onChange;
  const measure = () => bar.current?.measure((_x, _y, w, _h, px) => (place.current = { left: px, width: Math.max(1, w) }));
  const pan = useMemo(() => {
    // logarithmisch: Jeder Weg auf dem Regler vergrößert um denselben Faktor
    const at = (e: GestureResponderEvent) => change.current(ZOOM_MAX ** Math.min(1, Math.max(0, (e.nativeEvent.pageX - place.current.left) / place.current.width)));
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: at,
      onPanResponderMove: at,
    });
  }, []);
  const share = Math.log(scale) / Math.log(ZOOM_MAX);
  return (
    <View
      ref={bar}
      testID="image-crop-zoom"
      collapsable={false}
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      onLayout={measure}
      style={[{ flex: 1, maxWidth: 200, height: 44, justifyContent: 'center' }, Platform.OS === 'web' && ({ touchAction: 'none', cursor: 'pointer' } as object)]}
      {...pan.panHandlers}
    >
      <View pointerEvents="none" style={{ height: 4, borderRadius: 2, backgroundColor: t.border }} />
      <View pointerEvents="none" style={{ position: 'absolute', left: `${share * 100}%`, marginLeft: -12, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: t.text, backgroundColor: t.surface }} />
    </View>
  );
}

const SMALL = 44;

/** So groß steht das Bild in Listen und Chats. */
function Preview({ uri, name, full, zoom, side }: { uri: string; name?: string | null; full: Size; zoom: Zoom; side: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const k = SMALL / side;
  return (
    <View testID="image-crop-preview" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: SMALL, height: SMALL, borderRadius: SMALL / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: t.surface2 }}>
        <View style={{ width: full.width * k, height: full.height * k, flexShrink: 0, transform: [{ translateX: zoom.x * k }, { translateY: zoom.y * k }, { scale: zoom.scale }] }}>
          <Image source={{ uri }} style={{ width: full.width * k, height: full.height * k }} resizeMode="stretch" alt="" />
        </View>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        {name ? <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{name}</Text> : null}
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attachments.crop.preview')}</Text>
      </View>
    </View>
  );
}

function FaceNote({ rating, onCloser, onOther }: { rating: 'small' | 'none'; onCloser: (() => void) | null; onOther: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const stack = useTextScale() >= 1.5;
  return (
    <View
      testID={`image-crop-face-${rating}`}
      accessibilityLiveRegion="polite"
      style={{ flexDirection: stack ? 'column' : 'row', alignItems: stack ? 'stretch' : 'center', gap: 12, padding: 12, borderRadius: RADIUS, backgroundColor: t.surface2 }}
    >
      <View style={stack ? null : { flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(rating === 'small' ? 'attachments.crop.faceSmall' : 'attachments.crop.faceNone')}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(rating === 'small' ? 'attachments.crop.faceSmallHelp' : 'attachments.crop.faceNoneHelp')}</Text>
      </View>
      {onCloser ? (
        <Button testID="image-crop-closer" kind="secondary" label={tr('attachments.crop.closer')} onPress={onCloser} />
      ) : (
        <Button testID="image-crop-other" kind="secondary" label={tr('attachments.crop.other')} onPress={onOther} />
      )}
    </View>
  );
}
