/**
 * Anhänge anzeigen und verwalten (F-CHAT-03 AK7, F-EVT-10/11, F-NEWS-01 AK1): Bilder als Galerie mit Großansicht,
 * Videos als Standbild mit ▶, Dateien als Zeile (PDF mit Vorschau der ersten Seite), GPX als Strecke (Karte bzw. Linie ohne Hintergrund, Kennzahlen,
 * Höhenprofil mit Punkt auf der Karte). Alles liest aus der lokalen Datenbank; Hochladen und Abruf-URLs kommen aus
 * `src/files.ts`.
 */
import {
  dropAttachmentLocal,
  fmtBytes,
  fmtDistance,
  fmtClock,
  isHeld,
  isWaiting,
  type Locale,
  parseProfile,
  profileAt,
  profileShape,
  routeSummary,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Modal, Platform, Pressable, ScrollView, View, type ViewStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { useAttachmentsEnabled, useFileUrl, useGetFileUrl } from '../attachment-context';
import { type AttachmentRow, type Staged, type Uploads } from '../attachments';
import { useReportedTargets } from '../data';
import { canPickFiles, openUrl } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { FS } from './fonts';
import { Download, FileText, Flag, ImageIcon, Paperclip, RouteIcon, VideoIcon, X } from './icons';
import { Button, Card, Text, TextField } from './kit';
import { ReportDialog } from './report';
import { RouteLine, RouteMap } from './route-map';
import { focusRing, onFill, useTheme } from './theme';
import { PlayBadge, VideoPlayer } from './video';

type Tr = ReturnType<typeof useI18n>['t'];

function routeStats(a: AttachmentRow, locale: Locale): string {
  return routeSummary({ distance_m: a.distance_m ?? 0, ascent_m: a.ascent_m ?? 0, is_loop: a.is_loop }, parseProfile(a.profile).length >= 2, locale);
}

/** API-Fehler erst beim Anzeigen übersetzen; selbst gesetzte Texte sind schon in der Sprache. */
function shownProblem(problem: unknown, errorText: (e: unknown) => string): string | null {
  if (problem == null) return null;
  if (typeof problem === 'string') return problem;
  return errorText(problem);
}

const GALLERY_GAP = 8;

// ------------------------------------------------------------------------------------------------- Bilder

/**
 * Bild eines Anhangs in einer Variante; solange die URL fehlt, ein ruhiger Platzhalter. Bilder und Videos heißen in der
 * App überall nur „Bild“ und „Video“: Ist eines gemeldet, fehlt der Dateiname in der eigenen Zeile, und der Unterschied
 * verriete die Meldung.
 */
export function Photo({ att, variant, style, resizeMode = 'cover' }: { att: Pick<AttachmentRow, 'id' | 'name' | 'kind'>; variant: 'preview' | 'full' | '128' | '512'; style: ViewStyle; resizeMode?: 'cover' | 'contain' }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const name = att.kind === 'image' ? tr('moderation.image') : att.kind === 'video' ? tr('attachments.video.name') : att.name;
  const { url, failed } = useFileUrl(att.id, variant);
  if (!url)
    return (
      <View style={[style, { backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center' }]}>
        {failed ? <ImageIcon size={24} color={t.muted} strokeWidth={1.6} /> : null}
      </View>
    );
  return <Image source={{ uri: url }} style={style as never} resizeMode={resizeMode} alt={name} accessibilityLabel={name} />;
}

/** Großansicht: Kopf mit Name, Herunterladen, Melden und Schließen, darunter das Bild oder Video. */
export function ImageViewer({ att, onClose }: { att: AttachmentRow; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const getUrl = useGetFileUrl();
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const video = att.kind === 'video';
  const button = ({ pressed, ...st }: { pressed: boolean }) => [
    { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' } as const,
    (st as { focused?: boolean }).focused && focusRing(t, true),
    pressed && { opacity: 0.7 },
  ];
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} visible>
      <View testID={video ? 'video-viewer' : 'image-viewer'} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', padding: 12, gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: '#fff', fontSize: FS.md }}>
            {tr(video ? 'attachments.video.name' : 'moderation.image')}
          </Text>
          <Pressable
            testID="image-viewer-download"
            accessibilityRole="button"
            accessibilityLabel={tr('attachments.download')}
            onPress={() => getUrl?.(att.id, 'full', true).then(openUrl).catch(() => setError(tr('attachments.downloadFailed')))}
            style={button}
          >
            <Download size={22} color="#fff" strokeWidth={1.8} />
          </Pressable>
          {att.created_by !== me ? (
            <Pressable testID="image-viewer-report" accessibilityRole="button" accessibilityLabel={tr(video ? 'attachments.video.report' : 'attachments.reportImage')} onPress={() => setReporting(true)} style={button}>
              <Flag size={20} color="#fff" strokeWidth={1.8} />
            </Pressable>
          ) : null}
          <Pressable testID="image-viewer-close" accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} style={button}>
            <X size={24} color="#fff" strokeWidth={1.8} />
          </Pressable>
        </View>
        {error ? <Text style={{ color: '#fff', fontSize: FS.sm }}>{error}</Text> : null}
        {video ? (
          <VideoStage att={att} />
        ) : (
          <Pressable accessibilityLabel={tr('attachments.closeImage')} onPress={onClose} style={{ flex: 1 }}>
            <Photo att={att} variant="full" resizeMode="contain" style={{ flex: 1, width: '100%' } as ViewStyle} />
          </Pressable>
        )}
      </View>
      {reporting ? (
        <ReportDialog
          target={{ type: 'attachment', id: att.id, authorId: att.created_by, label: tr(video ? 'attachments.video.name' : 'moderation.image') }}
          onClose={() => {
            setReporting(false);
            onClose();
          }}
        />
      ) : null}
    </Modal>
  );
}

function VideoStage({ att }: { att: AttachmentRow }) {
  const { t: tr } = useI18n();
  const { url, failed } = useFileUrl(att.id, 'full');
  const { url: poster } = useFileUrl(att.id, 'preview');
  if (url) return <VideoPlayer url={url} poster={poster} name={tr('attachments.video.name')} autoPlay onDark />;
  return failed ? <Text style={{ color: '#fff', fontSize: FS.md, textAlign: 'center', padding: 24 }}>{tr('attachments.video.playFailed')}</Text> : null;
}

const ImageViewerContext = createContext<((att: AttachmentRow) => void) | null>(null);

/**
 * Großansicht oberhalb der Inhalte (einmal im Layout): Meldet man ein Bild, wird es für einen selbst ausgeblendet
 * (F-CHAT-08 AK2) und Galerie oder Nachricht verschwinden. Hinge die Großansicht samt Melde-Dialog an der Galerie,
 * verschwänden sie mit, bevor „Danke“ und „Fertig“ erscheinen.
 */
export function ImageViewerHost({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<AttachmentRow | null>(null);
  return (
    <ImageViewerContext.Provider value={setOpen}>
      {children}
      {open ? <ImageViewer att={open} onClose={() => setOpen(null)} /> : null}
    </ImageViewerContext.Provider>
  );
}

/** Vorschau-Galerie; Tippen öffnet die volle Größe. Selbst gemeldete Bilder sind für mich ausgeblendet (F-CHAT-08 AK2). */
export function ImageGallery({ images: all, testID, size = 120 }: { images: AttachmentRow[]; testID?: string; size?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const host = useContext(ImageViewerContext);
  const [local, setLocal] = useState<AttachmentRow | null>(null); // ohne ImageViewerHost (z. B. außerhalb des Layouts)
  const reported = useReportedTargets('attachment');
  const images = useMemo(() => all.filter((a) => !reported.has(a.id)), [all, reported]);
  const setOpen = host ?? setLocal;
  if (images.length === 0) return local ? <ImageViewer att={local} onClose={() => setLocal(null)} /> : null;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GALLERY_GAP }}>
        {images.map((a) =>
          isHeld(a) && a.created_by !== me ? (
            // Ausgeblendet: Der Server gibt die Datei nicht heraus, deshalb gar nicht erst anfragen
            <View key={a.id} testID="att-image-held" style={{ width: size, height: size, borderRadius: 10, backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center', gap: 6, padding: 8 }}>
              <ImageIcon size={24} color={t.muted} strokeWidth={1.6} />
              <Text style={{ fontSize: FS.sm, color: t.muted, textAlign: 'center' }}>{tr('content.held')}</Text>
            </View>
          ) : (
          <Pressable
            key={a.id}
            testID={testID ?? 'att-image'}
            accessibilityRole="imagebutton"
            accessibilityLabel={tr('moderation.image')}
            accessibilityHint={tr('attachments.openFull')}
            onPress={() => setOpen(a)}
            style={({ pressed, ...st }) => [{ borderRadius: 10, overflow: 'hidden' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.85 }]}
          >
            <Photo att={a} variant="preview" style={{ width: size, height: size }} />
            {isWaiting(a) ? (
              <Text testID="att-image-held-mine" style={{ width: size, padding: 6, fontSize: FS.xs, color: t.text, backgroundColor: t.surface2 }}>
                {tr('content.heldMine')}
              </Text>
            ) : null}
          </Pressable>
          ),
        )}
      </View>
      {local ? <ImageViewer att={local} onClose={() => setLocal(null)} /> : null}
    </>
  );
}

// ------------------------------------------------------------------------------------------------- Videos

const VIDEO_W = 240;

/**
 * Video im Chat: Standbild mit ▶ und Dauer, Tippen spielt es ab. Bis der Server es umgewandelt hat, steht dort der
 * Stand; scheitert es, der Grund (für alle sichtbar, sonst wartet die Unterhaltung auf ein Video, das nie kommt). Der
 * Dateiname steht nirgends (siehe `Photo`).
 */
export function VideoTile({ att, testID = 'att-video' }: { att: AttachmentRow; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const host = useContext(ImageViewerContext);
  const [local, setLocal] = useState(false); // ohne ImageViewerHost (z. B. außerhalb des Layouts)
  const box = { width: VIDEO_W, maxWidth: '100%', borderRadius: 10, overflow: 'hidden' } as const;
  if (isHeld(att) && att.created_by !== me)
    return (
      <View testID="att-video-held" style={[box, { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: t.surface2 }]}>
        <VideoIcon size={22} color={t.muted} strokeWidth={1.8} />
        <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{tr('content.heldVideo')}</Text>
      </View>
    );
  if (att.video_status !== 'ok') {
    const failed = att.video_status === 'failed' || att.video_status === 'too_long';
    return (
      <View testID={testID} accessibilityLiveRegion="polite" style={[box, { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, backgroundColor: t.surface2 }]}>
        <VideoIcon size={22} color={failed ? t.danger : t.muted} strokeWidth={1.8} />
        <View style={{ flex: 1 }}>
          <Text testID="video-state" style={{ color: failed ? t.danger : t.text, fontSize: FS.sm, fontWeight: '700' }}>
            {tr(att.video_status === 'too_long' ? 'attachments.video.tooLong' : failed ? 'attachments.video.failed' : 'attachments.video.converting')}
          </Text>
          {failed ? null : <Text style={{ color: t.muted, fontSize: FS.xs }}>{tr('attachments.video.convertingHelp')}</Text>}
          {isWaiting(att) ? (
            <Text testID="att-video-held-mine" style={{ color: t.muted, fontSize: FS.xs }}>
              {tr('content.heldMine')}
            </Text>
          ) : null}
        </View>
      </View>
    );
  }
  // Hochkant nicht höher als ein Bildschirm voller Text
  const ratio = Math.min(2, Math.max(0.8, (att.width || 16) / (att.height || 9)));
  const duration = fmtClock(att.duration_ms ?? 0);
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={tr('attachments.video.play', { duration })}
        onPress={() => (host ? host(att) : setLocal(true))}
        style={({ pressed, ...st }) => [box, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.85 }]}
      >
        <Photo att={att} variant="preview" style={{ width: '100%', aspectRatio: ratio, backgroundColor: '#000' }} />
        <PlayBadge />
        <View style={{ position: 'absolute', right: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: 'rgba(0,0,0,0.65)' }}>
          <Text testID="video-duration" style={{ color: '#fff', fontSize: FS.xs, fontWeight: '700' }}>
            {duration}
          </Text>
        </View>
      </Pressable>
      {isWaiting(att) ? (
        <Text testID="att-video-held-mine" style={{ width: VIDEO_W, maxWidth: '100%', padding: 6, fontSize: FS.xs, color: t.text, backgroundColor: t.surface2 }}>
          {tr('content.heldMine')}
        </Text>
      ) : null}
      {local ? <ImageViewer att={att} onClose={() => setLocal(false)} /> : null}
    </>
  );
}

// ------------------------------------------------------------------------------------------------- Dateien

/** Entfernen eines Anhangs (online-only) mit Rückfrage; danach auch lokal ausblenden. */
function useRemoveAttachment() {
  const { auth } = useSession();
  const db = usePowerSync();
  return async (id: string) => {
    await runOnline(auth, 'attachment.remove', { attachment_id: id });
    await dropAttachmentLocal(db, id);
  };
}

function RemoveButton({ att, onError, testID = 'attachment-remove' }: { att: AttachmentRow; onError: (e: unknown) => void; testID?: string }) {
  const { t: tr } = useI18n();
  const [armed, setArmed] = useState(false);
  const remove = useRemoveAttachment();
  return (
    <Button
      testID={testID}
      kind={armed ? 'danger' : 'ghost'}
      label={armed ? tr('attachments.removeConfirm') : tr('attachments.remove')}
      onPress={() => (armed ? void remove(att.id).catch(onError) : setArmed(true))}
    />
  );
}

/** Bild beim Bearbeiten: kleine Vorschau statt des Dateinamens (siehe `Photo`) und „Entfernen“. */
export function ImageRemoveRow({ att }: { att: AttachmentRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const errorText = useErrorText();
  const [problem, setProblem] = useState<unknown>(null);
  const error = shownProblem(problem, errorText); // z. B. „in Prüfung“ mit Verweis auf die Prüfansicht (409)
  const hidden = isHeld(att) && att.created_by !== me;
  return (
    <View testID="attachment-image-row" style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {hidden ? null : <Photo att={att} variant="preview" style={{ width: 40, height: 40, borderRadius: 4 }} />}
        <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>
          {hidden ? tr('content.held') : tr('moderation.image')}
        </Text>
        <RemoveButton att={att} onError={setProblem} testID="attachment-remove-image" />
      </View>
      {error ? (
        <Text testID="attachment-image-error" style={{ color: t.danger, fontSize: FS.sm }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Datei als Zeile: Symbol, Name, Größe; Tippen lädt herunter. */
export function FileRow({ att, testID, canEdit }: { att: AttachmentRow; testID?: string; canEdit?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const getUrl = useGetFileUrl();
  const [problem, setProblem] = useState<unknown>(null);
  const error = shownProblem(problem, errorText);
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Pressable
          testID={testID ?? 'att-file'}
          accessibilityRole="button"
          accessibilityLabel={tr('attachments.downloadLabel', { name: att.name, size: fmtBytes(att.size, locale) })}
          onPress={() => getUrl?.(att.id, 'full', true).then(openUrl).catch(() => setProblem(tr('attachments.fileUnavailable')))}
          style={({ pressed, ...st }) => [
            { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 10, borderRadius: 10, backgroundColor: t.surface2, flexShrink: 1 },
            (st as { focused?: boolean }).focused && focusRing(t),
            pressed && { opacity: 0.8 },
          ]}
        >
          {att.has_preview ? (
            <View testID="file-preview" style={{ marginVertical: 6, borderRadius: 4, overflow: 'hidden', borderWidth: 1, borderColor: t.border }}>
              <Photo att={att} variant="preview" style={{ width: 60, height: 80, backgroundColor: '#fff' }} resizeMode="contain" />
            </View>
          ) : (
            <FileText size={20} color={onFill(t).bg} strokeWidth={1.8} />
          )}
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
              {att.name}
            </Text>
            <Text style={{ color: t.muted, fontSize: FS.xs }}>{[fmtBytes(att.size, locale), att.pending > 0 ? tr('attachments.sending') : null].filter(Boolean).join(' · ')}</Text>
          </View>
        </Pressable>
        {canEdit ? <RemoveButton att={att} onError={setProblem} /> : null}
      </View>
      {error ? <Text style={{ color: t.danger, fontSize: FS.sm }}>{error}</Text> : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Strecken

const PROFILE_W = 320;
const PROFILE_H = 90;

const PROFILE_PAD = 4;

/**
 * Höhenprofil als Fläche unter der Linie; ohne Profil der Text „keine Höhendaten“. Mit `onCursor` zeigt Tippen,
 * Ziehen oder (im Browser) Zeigen eine Stelle an: Distanz und Höhe darunter, der Punkt erscheint auf der Karte.
 */
export function RouteProfile({ profile, cursorM, onCursor }: { profile: string | null; cursorM?: number | null; onCursor?: (m: number) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [width, setWidth] = useState(0);
  const points = parseProfile(profile);
  const shape = profileShape(points, PROFILE_W, PROFILE_H, PROFILE_PAD);
  const at = (x: number) => {
    const hit = width > 0 ? profileAt(points, ((x / width) * PROFILE_W - PROFILE_PAD) / (PROFILE_W - 2 * PROFILE_PAD)) : null;
    if (hit) onCursor?.(hit.distance);
  };
  const cursor = shape && cursorM != null && shape.totalM > 0 ? profileAt(points, cursorM / shape.totalM) : null;
  const cursorX = cursor && shape ? PROFILE_PAD + (cursor.distance / shape.totalM) * (PROFILE_W - 2 * PROFILE_PAD) : null;
  if (!shape)
    return (
      <Text testID="route-profile" style={{ fontSize: FS.sm, color: t.muted }}>
        {tr('attachments.noElevation')}
      </Text>
    );
  return (
    <View testID="route-profile" style={{ gap: 2 }}>
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => !!onCursor}
        onResponderGrant={(e) => at(e.nativeEvent.locationX)}
        onResponderMove={(e) => at(e.nativeEvent.locationX)}
        onPointerMove={Platform.OS === 'web' && onCursor ? (e) => e.nativeEvent.pointerType === 'mouse' && at(e.nativeEvent.offsetX) : undefined}
      >
        <Svg width="100%" height={PROFILE_H} viewBox={`0 0 ${PROFILE_W} ${PROFILE_H}`} accessibilityLabel={tr('attachments.profileLabel', { min: Math.round(shape.minEle), max: Math.round(shape.maxEle) })}>
          <Path d={shape.area} fill={t.primary} fillOpacity={0.18} />
          <Path d={shape.d} stroke={t.primary} strokeWidth={2} strokeLinejoin="round" fill="none" />
          {cursorX !== null ? <Line x1={cursorX} x2={cursorX} y1={0} y2={PROFILE_H} stroke={t.text} strokeWidth={1.5} /> : null}
        </Svg>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {cursor ? (
          <Text testID="profile-cursor" style={{ fontSize: FS.xs, color: t.text, fontWeight: '700' }}>{`${fmtDistance(cursor.distance, locale)} · ${Math.round(cursor.ele)} m`}</Text>
        ) : (
          <Text style={{ fontSize: FS.xs, color: t.muted }}>{`${Math.round(shape.minEle)}–${Math.round(shape.maxEle)} m`}</Text>
        )}
        <Text style={{ fontSize: FS.xs, color: t.muted }}>{fmtDistance(shape.totalM, locale)}</Text>
      </View>
    </View>
  );
}

/** Strecke eines GPX-Anhangs: Linie, Kennzahlen, Höhenprofil, Download; für Bearbeitende Name, Start/Ziel ausblenden, Entfernen. */
export function RouteView({ att, canEdit, testID = 'route-view' }: { att: AttachmentRow; canEdit?: boolean; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const getUrl = useGetFileUrl();
  const [name, setName] = useState<string | null>(null);
  const [trimArmed, setTrimArmed] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const error = shownProblem(problem, errorText);
  const [busy, setBusy] = useState(false);
  const [cursorM, setCursorM] = useState<number | null>(null);

  // Noch keine Strecke vom Server (frisch angehängt): wie eine Datei zeigen
  if (!att.route_id) return <FileRow att={att} canEdit={canEdit} testID="route-pending" />;

  const title = att.route_name || att.name;
  const download = () => void getUrl?.(att.id, 'full', true).then(openUrl).catch(() => setProblem(tr('attachments.downloadFailed')));
  const update = (payload: { name?: string; trim_ends?: true }) => {
    setBusy(true);
    setProblem(null);
    runOnline(auth, 'route.update', { route_id: att.route_id, ...payload })
      .then(() => {
        setName(null);
        setTrimArmed(false);
      })
      .catch((e) => setProblem(e))
      .finally(() => setBusy(false));
  };

  return (
    <Card testID={testID} style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <RouteIcon size={20} color={onFill(t).bg} strokeWidth={1.8} />
        <Text testID="route-name-text" numberOfLines={2} accessibilityRole="header" style={{ flex: 1, color: t.text, fontSize: FS.lg, fontWeight: '700' }}>
          {title}
        </Text>
      </View>
      {att.route_status === 'failed' ? (
        <Text testID="route-failed" style={{ color: t.danger, fontSize: FS.md }}>
          {tr('attachments.routeFailed')}
        </Text>
      ) : (
        <>
          <RouteMap line={att.line} profile={att.profile} trimmed={!!att.trimmed_m} title={title} cursorM={cursorM} />
          <Text testID="route-stats" style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
            {routeStats(att, locale)}
          </Text>
          <RouteProfile profile={att.profile} cursorM={cursorM} onCursor={setCursorM} />
          {att.trimmed_m ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{tr('attachments.endsHidden')}</Text> : null}
        </>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button testID="route-download" kind="secondary" label={tr('attachments.downloadGpx')} onPress={download} />
        {canEdit ? <RemoveButton att={att} onError={setProblem} /> : null}
      </View>
      {canEdit && att.route_status !== 'failed' ? (
        <View style={{ gap: 8 }}>
          <TextField testID="route-name" label={tr('attachments.routeName')} value={name ?? title} onChangeText={setName} maxLength={120} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button testID="route-name-save" kind="secondary" label={tr('attachments.saveName')} disabled={busy || !name?.trim() || name.trim() === title} onPress={() => update({ name: name?.trim() })} />
            <Button
              testID="route-trim"
              kind={trimArmed ? 'danger' : 'ghost'}
              label={trimArmed ? tr('attachments.hideEndsConfirm') : tr('attachments.hideEnds')}
              disabled={busy}
              onPress={() => (trimArmed ? update({ trim_ends: true }) : setTrimArmed(true))}
            />
          </View>
          {trimArmed ? <Text style={{ color: t.muted, fontSize: FS.sm }}>{tr('attachments.hideEndsHelp')}</Text> : null}
        </View>
      ) : null}
      {error ? (
        <Text testID="route-error" style={{ color: t.danger, fontSize: FS.sm }}>
          {error}
        </Text>
      ) : null}
    </Card>
  );
}

/** Strecke in einer Chat-Nachricht: kleine Linie mit Kennzahlen; Tippen klappt die ganze Strecke auf. */
export function RouteCompact({ att, testID = 'msg-route' }: { att: AttachmentRow; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const title = att.route_name || att.name;
  const stats = routeStats(att, locale);
  if (!att.route_id || att.route_status === 'failed') return <RouteView att={att} testID="route-view" />;
  if (open) return <RouteView att={att} testID="route-view" />;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={tr('attachments.showRouteLabel', { title, stats })}
      onPress={() => setOpen(true)}
      style={({ pressed, ...st }) => [
        { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8, borderRadius: 10, backgroundColor: t.surface2, width: 260, maxWidth: '100%' },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.85 },
      ]}
    >
      <View style={{ width: 72 }}>
        <RouteLine line={att.line} height={54} label={tr('maps.routeOf', { title })} markers={!att.trimmed_m} />
      </View>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
          {att.route_name || att.name}
        </Text>
        <Text style={{ color: t.muted, fontSize: FS.xs }}>{stats}</Text>
      </View>
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------- Zusammenstellung

export interface BlockTestIDs {
  image?: string;
  file?: string;
  route?: string;
  video?: string;
}

/** Alle Anhänge eines Besitzers: Bilder als Galerie, Videos (nur im Chat), Strecken, übrige Dateien. */
export function AttachmentBlock({ rows, testIDs, canEdit, compact, imageSize }: { rows: AttachmentRow[]; testIDs?: BlockTestIDs; canEdit?: boolean; compact?: boolean; imageSize?: number }) {
  const images = rows.filter((r) => r.kind === 'image');
  const routes = rows.filter((r) => r.kind === 'gpx');
  const reported = useReportedTargets('attachment'); // selbst gemeldete sind für mich ausgeblendet (F-CHAT-08 AK2)
  const videos = rows.filter((r) => r.kind === 'video' && !reported.has(r.id));
  const files = rows.filter((r) => r.kind === 'file');
  if (rows.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <ImageGallery images={images} testID={testIDs?.image} size={imageSize} />
      {videos.map((v) => (
        <VideoTile key={v.id} att={v} testID={testIDs?.video} />
      ))}
      {routes.map((r) => (compact ? <RouteCompact key={r.id} att={r} testID={testIDs?.route} /> : <RouteView key={r.id} att={r} canEdit={canEdit} />))}
      {files.map((f) => (
        <FileRow key={f.id} att={f} testID={testIDs?.file} canEdit={canEdit} />
      ))}
      {canEdit ? images.map((i) => <ImageRemoveRow key={i.id} att={i} />) : null}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------- Auswahl

/** Knopf „Datei anhängen“; erscheint nur, wenn der Server Anhänge annimmt und die Plattform eine Dateiauswahl hat. */
export function AttachButton({ label, onPress, testID, disabled, kind = 'secondary' }: { label?: string; onPress: () => void; testID?: string; disabled?: boolean; kind?: 'secondary' | 'ghost' }) {
  const { t: tr } = useI18n();
  const enabled = useAttachmentsEnabled();
  if (!enabled || !canPickFiles) return null;
  return <Button testID={testID} kind={kind} label={label ?? tr('attachments.attachFile')} disabled={disabled} onPress={onPress} />;
}

/** Runder Büroklammer-Knopf für das Eingabefeld im Chat. */
export function AttachIconButton({ onPress, testID, disabled, label }: { onPress: () => void; testID?: string; disabled?: boolean; label?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const enabled = useAttachmentsEnabled();
  if (!enabled || !canPickFiles) return null;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label ?? tr('attachments.attachFile')}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, ...st }) => [{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }, disabled && { opacity: 0.4 }]}
    >
      <Paperclip size={22} color={t.muted} strokeWidth={1.8} />
    </Pressable>
  );
}

function stagedMeta(tr: Tr, item: Staged, locale: Locale): string {
  if (item.status === 'uploading') return item.progress ? tr('attachments.uploadingPercent', { percent: Math.floor(item.progress * 100) }) : tr('attachments.uploading');
  if (item.status === 'error') return item.error ? tr(item.error.key, item.error.vars) : tr('attachments.failed');
  const route = item.result?.route;
  const summary = route && route.status === 'ok' ? routeSummary({ distance_m: route.distance_m, ascent_m: route.ascent_m, is_loop: route.is_loop }, true, locale) : null;
  return [fmtBytes(item.size, locale), summary, item.original ? tr('attachments.originalKept') : null, item.video ? tr('attachments.video.afterSend') : null].filter(Boolean).join(' · ');
}

const THUMB = 40;
const RING = 4;

/** Schalter „Originalgröße“ unter einem Bild vor dem Senden. */
function OriginalSwitch({ item, onChange }: { item: Staged; onChange: (on: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const on = !!item.original;
  const fill = onFill(t);
  return (
    <Pressable
      testID="staged-original"
      accessibilityRole="switch"
      accessibilityLabel={tr('attachments.originalNamed', { name: item.name })}
      accessibilityState={{ checked: on }}
      aria-checked={on}
      onPress={() => onChange(!on)}
      style={({ pressed, ...st }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 4, borderRadius: 8 }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      <Text style={{ color: t.text, fontSize: FS.sm }}>{tr('attachments.original')}</Text>
      <View style={{ width: 38, height: 22, borderRadius: 11, backgroundColor: on ? fill.bg : t.border, justifyContent: 'center' }}>
        <View style={{ position: 'absolute', left: on ? 19 : 3, width: 16, height: 16, borderRadius: 8, backgroundColor: on ? fill.fg : t.text }} />
      </View>
    </Pressable>
  );
}

function StagedRow({ item, onRemove, onOriginal, testID }: { item: Staged; onRemove: () => void; onOriginal?: (on: boolean) => void; testID: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const r = item.result;
  const meta = stagedMeta(tr, item, locale);
  const indent = item.preview ? THUMB + 8 : 24;
  return (
    <View testID={testID} style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {item.preview ? (
          <Image testID="staged-preview" source={{ uri: item.preview }} accessibilityIgnoresInvertColors style={{ width: THUMB, height: THUMB, borderRadius: 4, backgroundColor: t.surface2 }} />
        ) : item.video ? (
          <VideoIcon size={16} color={item.status === 'error' ? t.danger : t.muted} strokeWidth={1.8} />
        ) : (
          <FileText size={16} color={item.status === 'error' ? t.danger : t.muted} strokeWidth={1.8} />
        )}
        <Text numberOfLines={1} style={{ flex: 1, color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
          {item.name}
        </Text>
        <Pressable testID="staged-remove" accessibilityRole="button" accessibilityLabel={tr('attachments.removeNamed', { name: item.name })} onPress={onRemove} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <X size={16} color={t.muted} strokeWidth={1.8} />
        </Pressable>
      </View>
      {/* Fehlertexte sind lang: dann der Schalter darunter statt daneben */}
      <View style={[{ marginLeft: indent }, item.status === 'error' ? { alignItems: 'flex-end' } : { flexDirection: 'row', alignItems: 'center', gap: 8 }]}>
        <Text style={{ ...(item.status === 'error' ? { alignSelf: 'stretch' } : { flex: 1 }), color: item.status === 'error' ? t.danger : t.muted, fontSize: FS.xs }}>{meta}</Text>
        {/* Nach einem Fehler nur noch zum Ausschalten */}
        {onOriginal && item.original !== undefined && (item.status !== 'error' || item.original) ? <OriginalSwitch item={item} onChange={onOriginal} /> : null}
      </View>
      {item.note ? (
        <Text testID="staged-note" accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: FS.xs, marginLeft: indent }}>
          {tr(item.note.key, item.note.vars)}
        </Text>
      ) : null}
      {r?.had_timestamps ? (
        <Text testID="staged-timestamps" style={{ color: t.muted, fontSize: FS.xs, marginLeft: 24 }}>
          {tr('attachments.timestamps')}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Gewählte Dateien mit Stand (Hochladen, fertig, Fehler) und Entfernen; dazu der Hinweis „Verbindung nötig“. `original`
 * bietet bei Bildern „Originalgröße“ an; über `maxHeight` rollt die Liste (im Chat bleibt sonst das Feld nicht im Bild).
 */
export function StagedList({ uploads, testID = 'staged-list', original, maxHeight }: { uploads: Uploads; testID?: string; original?: boolean; maxHeight?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const list = useRef<ScrollView>(null);
  const count = uploads.items.length;
  const before = useRef(count);
  useEffect(() => {
    if (maxHeight && count > before.current) list.current?.scrollToEnd({ animated: false }); // Neues steht unten
    before.current = count;
  }, [count, maxHeight]);
  if (count === 0 && !uploads.notice) return null;
  return (
    <View testID={testID} style={{ gap: 6 }}>
      {/* Rand nach innen: Die rollende Fläche schnitte sonst den Fokusrahmen ab */}
      <ScrollView ref={list} style={{ maxHeight, flexGrow: 0, margin: -RING }} contentContainerStyle={{ gap: 6, padding: RING }} keyboardShouldPersistTaps="handled">
        {uploads.items.map((i) => (
          <StagedRow key={i.key} item={i} testID="staged-file" onRemove={() => uploads.remove(i.key)} onOriginal={original ? (on) => void uploads.setOriginal(i.key, on) : undefined} />
        ))}
      </ScrollView>
      {uploads.notice ? (
        <Text testID="upload-notice" accessibilityLiveRegion="polite" style={{ color: t.danger, fontSize: FS.sm }}>
          {tr(uploads.notice.key, uploads.notice.vars)}
        </Text>
      ) : null}
    </View>
  );
}
