/**
 * Großansicht für Bilder und Videos (F-CHAT-03 AK7). Bilder lassen sich blättern: Pfeile, Wischen, Pfeiltasten. Welche
 * dazugehören, sagt eine `ImageList`, die der Ort des Bildes füllt (Neuigkeit und Termin ihre eigenen Bilder, der Chat
 * alle der Unterhaltung). Sie ändert sich, während die Ansicht offen ist: Gelöschtes und Gemeldetes fällt heraus, ältere
 * Bilder kommen vorn dazu.
 */
import { StatusBar } from 'expo-status-bar';
import { dateLocale, fmtDayLong, fmtTime } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, Image, PanResponder, Platform, Pressable, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from './insets';

import { useFileUrl, useGetFileUrl } from '../attachment-context';
import type { AttachmentRow } from '../attachments';
import { saveFile } from '../files';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { ChevronLeft, ChevronRight, Download, Flag, type IconType, ImageIcon, X } from './icons';
import { ZoomStage } from './image-zoom';
import { Text, useReduceMotion } from './kit';
import { AppModal } from './modal';
import { ReportDialog } from './report';
import { focusRing, useTheme } from './theme';
import { VideoPlayer } from './video';

const NATIVE = Platform.OS !== 'web';

export interface ViewerImage {
  att: AttachmentRow;
  /** Nachricht, an der das Bild hängt (nur im Chat) */
  from?: { messageId: string; name: string; at: string };
}

interface ListState {
  /** Rechts ist neuer */
  images: ViewerImage[];
  /** Gibt es vor dem ersten Bild noch ältere? `none`: nein */
  older: 'none' | 'idle' | 'loading' | 'offline';
  loadOlder?: () => void;
  goTo?: (messageId: string) => void;
}

const EMPTY: ListState = { images: [], older: 'none' };

/** Bilder, durch die die Großansicht blättert. `onToggle` erfährt, wann sie offen ist: Der Chat sammelt erst dann. */
export class ImageList {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  constructor(readonly onToggle?: (open: boolean) => void) {}
  get = () => this.state;
  set = (state: ListState | null) => {
    this.state = state ?? EMPTY;
    for (const l of this.listeners) l();
  };
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
}

/**
 * Bild eines Anhangs in einer Variante; solange die URL fehlt, ein ruhiger Platzhalter. Bilder und Videos heißen in der
 * App überall nur „Bild“ und „Video“: Ist eines gemeldet, fehlt der Dateiname in der eigenen Zeile, und der Unterschied
 * verriete die Meldung.
 */
export function Photo({ att, variant, style, resizeMode = 'cover', onDark = false }: { att: Pick<AttachmentRow, 'id' | 'name' | 'kind'>; variant: 'preview' | 'full' | '128' | '512'; style: ViewStyle; resizeMode?: 'cover' | 'contain'; onDark?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const name = att.kind === 'image' ? tr('moderation.image') : att.kind === 'video' ? tr('attachments.video.name') : att.name;
  const { url, failed } = useFileUrl(att.id, variant);
  if (!url)
    return (
      <View style={[style, { backgroundColor: onDark ? undefined : t.surface2, alignItems: 'center', justifyContent: 'center' }]}>
        {failed ? <ImageIcon size={24} color={onDark ? '#fff' : t.muted} strokeWidth={1.6} /> : null}
      </View>
    );
  return <Image source={{ uri: url }} style={style as never} resizeMode={resizeMode} alt={name} accessibilityLabel={name} />;
}

/** Runder Knopf auf dunklem Grund, 44 × 44 */
function DarkButton({ testID, label, icon: Icon, size = 22, onPress, style }: { testID: string; label: string; icon: IconType; size?: number; onPress: () => void; style?: ViewStyle }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed, ...st }) => [{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, style, (st as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
    >
      <Icon size={size} color="#fff" strokeWidth={1.8} />
    </Pressable>
  );
}

function DarkLink({ testID, label, onPress }: { testID: string; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed, ...st }) => [{ minHeight: 44, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
    >
      <Text style={{ color: '#fff', fontSize: FS.md, fontWeight: '700', textDecorationLine: 'underline' }}>{label}</Text>
    </Pressable>
  );
}

/**
 * Das gezeigte Bild samt Platz in der Liste (`index` −1: noch oder nicht mehr darin, dann ohne Nachbarn). Verschwindet es,
 * rückt das nächste nach; `hold` hält es fest, solange der Melde-Dialog offen ist („Danke“ gehört noch zu diesem Bild).
 */
function useCurrent(first: AttachmentRow, list: ImageList, hold: boolean) {
  const state = useSyncExternalStore(list.subscribe, list.get, list.get);
  const [id, setId] = useState(first.id);
  const last = useRef<{ image: ViewerImage; index: number }>({ image: { att: first }, index: -1 });
  const { images } = state;
  let index = images.findIndex((i) => i.att.id === id);
  let gone = false;
  if (index < 0 && !hold && last.current.index >= 0) {
    index = Math.min(last.current.index, images.length - 1);
    gone = index < 0;
  }
  const image = images[index] ?? last.current.image;
  useEffect(() => {
    if (index >= 0) last.current = { image, index };
    if (index >= 0 && image.att.id !== id) setId(image.att.id);
  }, [image, index, id]);
  return { ...state, index, image, gone, setId };
}

export function ImageViewer({ att: first, list, onClose }: { att: AttachmentRow; list: ImageList; onClose: () => void }) {
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const getUrl = useGetFileUrl();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reporting, setReporting] = useState(false);
  const { images, older, loadOlder, goTo, index, image, gone, setId } = useCurrent(first, list, reporting);
  const { att, from } = image;
  const video = att.kind === 'video';
  const label = tr(video ? 'attachments.video.name' : 'moderation.image'); // nie der Dateiname, siehe `Photo`
  const prev = index > 0 ? images[index - 1] : undefined;
  const next = index >= 0 ? images[index + 1] : undefined;
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  useEffect(() => setError(null), [att.id]);
  // Am ältesten Bild von selbst weiter zurück
  useEffect(() => {
    if (index === 0 && older === 'idle') loadOlder?.();
  }, [index, older, loadOlder]);

  const step = useCallback((dir: -1 | 1) => {
    const to = dir < 0 ? prev : next;
    if (to) setId(to.att.id);
  }, [prev, next, setId]);
  useEffect(() => {
    if (Platform.OS !== 'web' || reporting || video) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, reporting, video]);

  // Die App lädt die Datei selbst, das dauert bei Videos; im Web übernimmt der Browser sofort
  const save = () => {
    if (!getUrl || saving) return;
    setError(null);
    setSaving(NATIVE);
    getUrl(att.id, 'full', true)
      .then((url) => saveFile(url, att.name))
      .catch(() => setError(tr('attachments.downloadFailed')))
      .finally(() => setSaving(false));
  };

  const insets = useSafeAreaInsets();
  const dl = dateLocale(locale);
  let detail: string | null = null;
  if (from) detail = `${fmtDayLong(from.at, dl, 'other')}, ${fmtTime(from.at, dl)}`;
  else if (index >= 0 && images.length > 1) detail = tr('attachments.viewer.count', { n: index + 1, count: images.length });
  return (
    <AppModal transparent animationType="fade" onRequestClose={onClose} visible>
      <View testID={video ? 'video-viewer' : 'image-viewer'} style={{ flex: 1, backgroundColor: NATIVE ? '#000' : 'rgba(0,0,0,0.9)', padding: 12, paddingLeft: 12 + insets.left, paddingRight: 12 + insets.right, paddingTop: 12 + insets.top, paddingBottom: 12 + insets.bottom, gap: 6 }}>
        {NATIVE ? <StatusBar style="light" /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {/* Beim Blättern sagt der Screenreader das neue Bild an */}
          <View testID="image-viewer-title" accessibilityLiveRegion="polite" style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: '#fff', fontSize: FS.md, fontWeight: from ? '700' : undefined }}>
              {from ? from.name : label}
            </Text>
            {detail ? (
              <Text testID="image-viewer-detail" numberOfLines={1} style={{ color: '#fff', fontSize: FS.sm }}>
                {detail}
              </Text>
            ) : null}
          </View>
          <DarkButton
            testID="image-viewer-download"
            label={tr('attachments.download')}
            icon={Download}
            onPress={save}
          />
          {att.created_by !== me ? (
            <DarkButton testID="image-viewer-report" label={tr(video ? 'attachments.video.report' : 'attachments.reportImage')} icon={Flag} size={20} onPress={() => setReporting(true)} />
          ) : null}
          <DarkButton testID="image-viewer-close" label={tr('common.close')} icon={X} size={24} onPress={onClose} />
        </View>
        {error || saving ? (
          <Text testID="image-viewer-note" accessibilityLiveRegion="polite" style={{ color: '#fff', fontSize: FS.sm }}>
            {error ?? tr('common.loading')}
          </Text>
        ) : null}
        {video ? <VideoStage att={att} /> : <Slides prev={prev?.att} current={att} next={next?.att} onStep={step} onClose={onClose} />}
        {index === 0 && (older === 'loading' || older === 'offline') ? (
          <View testID={`image-viewer-${older}`} accessibilityLiveRegion="polite" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', minHeight: 44 }}>
            <Text style={{ color: '#fff', fontSize: FS.sm }}>{tr(`attachments.viewer.${older}`)}</Text>
            {older === 'offline' && loadOlder ? <DarkLink testID="image-viewer-retry" label={tr('attachments.viewer.retry')} onPress={loadOlder} /> : null}
          </View>
        ) : null}
        {from && goTo ? (
          <View style={{ alignItems: 'center' }}>
            <DarkLink
              testID="image-viewer-goto"
              label={tr('attachments.viewer.goTo')}
              onPress={() => {
                onClose();
                goTo(from.messageId);
              }}
            />
          </View>
        ) : null}
      </View>
      {reporting ? (
        <ReportDialog
          target={{ type: 'attachment', id: att.id, authorId: att.created_by, label }}
          onClose={() => {
            setReporting(false);
            if (video) onClose();
          }}
        />
      ) : null}
    </AppModal>
  );
}

const HIDDEN = { 'aria-hidden': true, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' } as const;
const ARROW: ViewStyle = { position: 'absolute', top: '50%', marginTop: -22, borderRadius: 22, backgroundColor: 'rgba(0,0,0,0.55)' };

function Arrows({ prev, next, onStep }: { prev: boolean; next: boolean; onStep: (dir: -1 | 1) => void }) {
  const { t: tr } = useI18n();
  return (
    <>
      {prev ? <DarkButton testID="image-viewer-prev" label={tr('attachments.viewer.prev')} icon={ChevronLeft} size={26} onPress={() => onStep(-1)} style={{ ...ARROW, left: 4 }} /> : null}
      {next ? <DarkButton testID="image-viewer-next" label={tr('attachments.viewer.next')} icon={ChevronRight} size={26} onPress={() => onStep(1)} style={{ ...ARROW, right: 4 }} /> : null}
    </>
  );
}

function Slides(props: { prev?: AttachmentRow; current: AttachmentRow; next?: AttachmentRow; onStep: (dir: -1 | 1) => void; onClose: () => void }) {
  if (!NATIVE) return <WebSlides {...props} />;
  return (
    <ZoomStage
      {...props}
      photo={(att) => <Photo att={att} variant="full" resizeMode="contain" onDark style={{ flex: 1, width: '100%' }} />}
      arrows={<Arrows prev={!!props.prev} next={!!props.next} onStep={props.onStep} />}
    />
  );
}

/**
 * Das Bild und seine Nachbarn nebeneinander: Beim Wischen folgt es dem Finger, und die Nachbarn sind schon geladen (nur
 * diese zwei, das spart Datenvolumen). Ein Klick auf das Bild schließt. Nur im Web, die App nimmt `ZoomStage`.
 */
function WebSlides({ prev, current, next, onStep, onClose }: { prev?: AttachmentRow; current: AttachmentRow; next?: AttachmentRow; onStep: (dir: -1 | 1) => void; onClose: () => void }) {
  const { t: tr } = useI18n();
  const [width, setWidth] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  // Erst nach dem Wechsel zurück auf die Mitte, sonst blitzt für ein Bild das alte auf
  useLayoutEffect(() => x.setValue(0), [current.id, x]);
  const reduce = useReduceMotion();
  const latest = useRef({ prev, next, width, reduce, onStep });
  latest.current = { prev, next, width, reduce, onStep };
  const pan = useMemo(() => {
    const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: false, bounciness: 4 }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => g.numberActiveTouches < 2 && Math.abs(g.dx) > 10 && Math.abs(g.dx) > 1.5 * Math.abs(g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_e, g) => {
        const end = g.dx > 0 ? !latest.current.prev : !latest.current.next;
        x.setValue(end ? g.dx * 0.25 : g.dx);
      },
      onPanResponderRelease: (_e, g) => {
        const w = latest.current.width;
        const dir = g.dx < -w * 0.22 || g.vx < -0.4 ? 1 : g.dx > w * 0.22 || g.vx > 0.4 ? -1 : 0;
        if (!dir || !(dir < 0 ? latest.current.prev : latest.current.next)) return back();
        if (latest.current.reduce) return latest.current.onStep(dir);
        Animated.timing(x, { toValue: -dir * w, duration: 140, useNativeDriver: false }).start(({ finished }) => finished && latest.current.onStep(dir));
      },
      onPanResponderTerminate: back,
    });
  }, [x]);
  const shown = [
    { att: prev, at: -1 },
    { att: current, at: 0 },
    { att: next, at: 1 },
  ];
  return (
    <View
      testID="image-viewer-stage"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[{ flex: 1, overflow: 'hidden' }, { touchAction: 'pan-y pinch-zoom' } as object]}
      {...pan.panHandlers}
    >
      <Animated.View style={{ flex: 1, transform: [{ translateX: x }] }}>
        {shown.map(({ att, at }) =>
          att && (at === 0 || width) ? (
            <View key={att.id} testID={at === 0 ? 'image-viewer-current' : undefined} pointerEvents={at === 0 ? 'auto' : 'none'} style={{ position: 'absolute', top: 0, bottom: 0, left: at * width, right: -at * width }} {...(at === 0 ? {} : HIDDEN)}>
              <Pressable accessibilityLabel={tr('attachments.closeImage')} onPress={onClose} focusable={at === 0} style={{ flex: 1 }}>
                <Photo att={att} variant="full" resizeMode="contain" onDark style={{ flex: 1, width: '100%' } as ViewStyle} />
              </Pressable>
            </View>
          ) : null,
        )}
      </Animated.View>
      <Arrows prev={!!prev} next={!!next} onStep={onStep} />
    </View>
  );
}

function VideoStage({ att }: { att: AttachmentRow }) {
  const { t: tr } = useI18n();
  const { url, failed } = useFileUrl(att.id, 'full');
  const { url: poster } = useFileUrl(att.id, 'preview');
  if (url) return <VideoPlayer url={url} poster={poster} name={tr('attachments.video.name')} autoPlay onDark />;
  return failed ? <Text style={{ color: '#fff', fontSize: FS.md, textAlign: 'center', padding: 24 }}>{tr('attachments.video.playFailed')}</Text> : null;
}

// ------------------------------------------------------------------------------------------------- Öffnen

type Open = (att: AttachmentRow, list?: ImageList) => void;
const ImageViewerContext = createContext<Open>(() => undefined);
export const useOpenViewer = () => useContext(ImageViewerContext);

/** Liste für alle Galerien darunter (der Chat); ohne sie blättert jede Galerie nur durch ihre eigenen Bilder. */
export const ImageListContext = createContext<ImageList | null>(null);

/**
 * Großansicht oberhalb der Inhalte (einmal im Layout): Meldet man ein Bild, wird es für einen selbst ausgeblendet
 * (F-CHAT-08 AK2) und Galerie oder Nachricht verschwinden. Hinge die Großansicht samt Melde-Dialog an der Galerie,
 * verschwänden sie mit, bevor „Danke“ und „Fertig“ erscheinen.
 */
export function ImageViewerHost({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ att: AttachmentRow; list: ImageList } | null>(null);
  const show = useCallback<Open>((att, list = new ImageList()) => {
    list.onToggle?.(true);
    setOpen({ att, list });
  }, []);
  const close = useCallback(() => {
    open?.list.onToggle?.(false);
    setOpen(null);
  }, [open]);
  return (
    <ImageViewerContext.Provider value={show}>
      {children}
      {open ? <ImageViewer att={open.att} list={open.list} onClose={close} /> : null}
    </ImageViewerContext.Provider>
  );
}
