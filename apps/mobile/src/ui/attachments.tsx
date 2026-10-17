/**
 * Anhänge anzeigen und verwalten (F-CHAT-03 AK7, F-EVT-10/11, F-NEWS-01 AK1): Bilder als Galerie mit Großansicht,
 * Dateien als Zeile (PDF mit Vorschau der ersten Seite), GPX als Strecke (Karte bzw. Linie ohne Hintergrund, Kennzahlen,
 * Höhenprofil mit Punkt auf der Karte). Alles liest aus der lokalen Datenbank; Hochladen und Abruf-URLs kommen aus
 * `src/files.ts`.
 */
import {
  dropAttachmentLocal,
  fmtAscent,
  fmtBytes,
  fmtDistance,
  type Locale,
  parseProfile,
  profileAt,
  profileShape,
  translate,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { Image, Modal, Platform, Pressable, View, type ViewStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { useAttachmentsEnabled, useFileUrl, useGetFileUrl } from '../attachment-context';
import type { AttachmentRow, Staged, Uploads } from '../attachments';
import { useReportedTargets } from '../data';
import { canPickFiles, openUrl } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { FS } from './fonts';
import { Download, FileText, Flag, ImageIcon, Paperclip, RouteIcon, X } from './icons';
import { Button, Card, Text, TextField } from './kit';
import { ReportDialog } from './report';
import { RouteLine, RouteMap } from './route-map';
import { focusRing, useTheme } from './theme';

/** Hinweis vor dem Anhängen, wenn die GPX-Datei Zeitstempel enthielt (F-EVT-11 AK5). Anzeige über `attachments.timestamps`. */
export const TIMESTAMP_NOTICE =
  'Die Datei enthielt Zeitstempel einer aufgezeichneten Aktivität (wann du wo warst). Der Server hat sie entfernt, nur die Strecke bleibt.';

type Tr = ReturnType<typeof useI18n>['t'];

/** Kennzahlen wie `routeSummary`. „keine Höhendaten“ und „Rundkurs“ folgen der Sprache; Zahlen bleiben de-DE. */
export function routeCaption(r: { distance_m: number; ascent_m: number; is_loop: number | boolean | null }, hasElevation: boolean, locale: Locale = 'de'): string {
  const elevation = hasElevation ? fmtAscent(r.ascent_m) : translate(locale, 'attachments.noElevation');
  const loop = r.is_loop ? translate(locale, 'attachments.loop') : null;
  return [fmtDistance(r.distance_m), elevation, loop].filter(Boolean).join(' · ');
}

function routeStats(a: AttachmentRow, locale: Locale): string {
  return routeCaption({ distance_m: a.distance_m ?? 0, ascent_m: a.ascent_m ?? 0, is_loop: a.is_loop }, parseProfile(a.profile).length >= 2, locale);
}

/** Bekannte deutsche Hinweise aus dem Upload (core und `useUploads`), zur Anzeige in der aktuellen Sprache. */
const KNOWN_NOTICE: Record<string, string> = {
  'Die Datei ist leer.': 'attachments.err.empty',
  'Das Bild ist zu groß (höchstens 10 MB).': 'attachments.err.imageTooBig',
  'Die Datei ist zu groß (höchstens 20 MB).': 'attachments.err.fileTooBig',
  'Auf diesem Server sind Anhänge ausgeschaltet.': 'attachments.err.off',
  'Die Datei ist zu groß (Dateien bis 20 MB, Bilder bis 10 MB).': 'attachments.err.tooLarge',
  'Dieser Dateityp wird nicht unterstützt. Erlaubt sind Bilder, PDF, ZIP, Office-Dateien und GPX.': 'attachments.err.type',
  'Die Datei ist beschädigt oder kann nicht gelesen werden.': 'attachments.err.invalid',
  'Das Bild hat zu viele Pixel (höchstens 25 Megapixel).': 'attachments.err.pixels',
  'Die Strecke hat zu viele Punkte (höchstens 100.000).': 'attachments.err.points',
  'Du hast in den letzten 24 Stunden viele Dateien hochgeladen, ohne sie anzuhängen. Bitte versuche es später noch einmal.': 'attachments.err.quota',
  'Zum Hochladen brauchst du eine Verbindung.': 'attachments.err.offline',
  'Die Auswahl hat nicht geklappt.': 'attachments.err.pickFailed',
  'Es sind keine weiteren Anhänge möglich.': 'attachments.err.noMore',
  'Es passt nur noch ein weiterer Anhang dazu.': 'attachments.err.oneMore',
  'Für Fotos braucht die App Zugriff auf die Kamera. Das lässt sich in den Einstellungen erlauben.': 'attachments.err.camera',
};

function noticeText(tr: Tr, notice: string): string {
  const key = KNOWN_NOTICE[notice];
  if (key) return tr(key);
  const slots = /^Es passen nur noch (\d+) weitere Anhänge dazu\.$/.exec(notice);
  if (slots) return tr('attachments.err.slots', { count: Number(slots[1]) });
  const failed = /^Das Hochladen ist fehlgeschlagen \(Fehler (\d+)\)\.$/.exec(notice);
  if (failed) return tr('attachments.err.uploadFailed', { status: Number(failed[1]) });
  const routes = /^Mehr als 5 Strecken sind an (.+) nicht möglich\.$/.exec(notice);
  if (routes) return tr('attachments.tooManyRoutes', { where: routes[1] });
  return notice;
}

/** API-Fehler erst beim Anzeigen übersetzen; selbst gesetzte Texte sind schon in der Sprache. */
function shownProblem(problem: unknown, errorText: (e: unknown) => string): string | null {
  if (problem == null) return null;
  if (typeof problem === 'string') return problem;
  return errorText(problem);
}

const GALLERY_GAP = 8;

// ------------------------------------------------------------------------------------------------- Bilder

/** Bild eines Anhangs in einer Variante; solange die URL fehlt, ein ruhiger Platzhalter. */
export function Photo({ att, variant, style, resizeMode = 'cover' }: { att: Pick<AttachmentRow, 'id' | 'name'>; variant: 'preview' | 'full' | '128' | '512'; style: ViewStyle; resizeMode?: 'cover' | 'contain' }) {
  const t = useTheme();
  const { url, failed } = useFileUrl(att.id, variant);
  if (!url)
    return (
      <View style={[style, { backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center' }]}>
        {failed ? <ImageIcon size={24} color={t.muted} strokeWidth={1.6} /> : null}
      </View>
    );
  return <Image source={{ uri: url }} style={style as never} resizeMode={resizeMode} alt={att.name} accessibilityLabel={att.name} />;
}

export function ImageViewer({ att, onClose }: { att: AttachmentRow; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const getUrl = useGetFileUrl();
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} visible>
      <View testID="image-viewer" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', padding: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: '#fff', fontSize: FS.md }}>
            {att.name}
          </Text>
          <Pressable
            testID="image-viewer-download"
            accessibilityRole="button"
            accessibilityLabel={tr('attachments.download')}
            onPress={() => getUrl?.(att.id, 'full', true).then(openUrl).catch(() => setError(tr('attachments.downloadFailed')))}
            style={({ pressed, ...st }) => [{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
          >
            <Download size={22} color="#fff" strokeWidth={1.8} />
          </Pressable>
          {att.created_by !== me ? (
            <Pressable
              testID="image-viewer-report"
              accessibilityRole="button"
              accessibilityLabel={tr('attachments.reportImage')}
              onPress={() => setReporting(true)}
              style={({ pressed, ...st }) => [{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
            >
              <Flag size={20} color="#fff" strokeWidth={1.8} />
            </Pressable>
          ) : null}
          <Pressable
            testID="image-viewer-close"
            accessibilityRole="button"
            accessibilityLabel={tr('common.close')}
            onPress={onClose}
            style={({ pressed, ...st }) => [{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
          >
            <X size={24} color="#fff" strokeWidth={1.8} />
          </Pressable>
        </View>
        {error ? <Text style={{ color: '#fff', fontSize: FS.sm }}>{error}</Text> : null}
        <Pressable accessibilityLabel={tr('attachments.closeImage')} onPress={onClose} style={{ flex: 1 }}>
          <Photo att={att} variant="full" resizeMode="contain" style={{ flex: 1, width: '100%' } as ViewStyle} />
        </Pressable>
      </View>
      {reporting ? (
        <ReportDialog
          target={{ type: 'attachment', id: att.id, authorId: att.created_by, label: tr('attachments.reportImageNamed', { name: att.name }) }}
          onClose={() => {
            setReporting(false);
            onClose();
          }}
        />
      ) : null}
    </Modal>
  );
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
  const host = useContext(ImageViewerContext);
  const [local, setLocal] = useState<AttachmentRow | null>(null); // ohne ImageViewerHost (z. B. außerhalb des Layouts)
  const reported = useReportedTargets('attachment');
  const images = useMemo(() => all.filter((a) => !reported.has(a.id)), [all, reported]);
  const setOpen = host ?? setLocal;
  if (images.length === 0) return local ? <ImageViewer att={local} onClose={() => setLocal(null)} /> : null;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: GALLERY_GAP }}>
        {images.map((a) => (
          <Pressable
            key={a.id}
            testID={testID ?? 'att-image'}
            accessibilityRole="imagebutton"
            accessibilityLabel={a.name}
            accessibilityHint={tr('attachments.openFull')}
            onPress={() => setOpen(a)}
            style={({ pressed, ...st }) => [{ borderRadius: 10, overflow: 'hidden' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.85 }]}
          >
            <Photo att={a} variant="preview" style={{ width: size, height: size }} />
          </Pressable>
        ))}
      </View>
      {local ? <ImageViewer att={local} onClose={() => setLocal(null)} /> : null}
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

/** Datei als Zeile: Symbol, Name, Größe; Tippen lädt herunter. */
export function FileRow({ att, testID, canEdit }: { att: AttachmentRow; testID?: string; canEdit?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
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
          accessibilityLabel={tr('attachments.downloadLabel', { name: att.name, size: fmtBytes(att.size) })}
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
            <FileText size={20} color={t.primary} strokeWidth={1.8} />
          )}
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
              {att.name}
            </Text>
            <Text style={{ color: t.muted, fontSize: FS.xs }}>{[fmtBytes(att.size), att.pending > 0 ? tr('attachments.sending') : null].filter(Boolean).join(' · ')}</Text>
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
  const { t: tr } = useI18n();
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
          <Text testID="profile-cursor" style={{ fontSize: FS.xs, color: t.text, fontWeight: '700' }}>{`${fmtDistance(cursor.distance)} · ${Math.round(cursor.ele)} m`}</Text>
        ) : (
          <Text style={{ fontSize: FS.xs, color: t.muted }}>{`${Math.round(shape.minEle)}–${Math.round(shape.maxEle)} m`}</Text>
        )}
        <Text style={{ fontSize: FS.xs, color: t.muted }}>{fmtDistance(shape.totalM)}</Text>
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
        <RouteIcon size={20} color={t.primary} strokeWidth={1.8} />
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
}

/** Alle Anhänge eines Besitzers: Bilder als Galerie, Strecken, übrige Dateien. */
export function AttachmentBlock({ rows, testIDs, canEdit, compact, imageSize }: { rows: AttachmentRow[]; testIDs?: BlockTestIDs; canEdit?: boolean; compact?: boolean; imageSize?: number }) {
  const images = rows.filter((r) => r.kind === 'image');
  const routes = rows.filter((r) => r.kind === 'gpx');
  const files = rows.filter((r) => r.kind !== 'image' && r.kind !== 'gpx');
  if (rows.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <ImageGallery images={images} testID={testIDs?.image} size={imageSize} />
      {routes.map((r) => (compact ? <RouteCompact key={r.id} att={r} testID={testIDs?.route} /> : <RouteView key={r.id} att={r} canEdit={canEdit} />))}
      {files.map((f) => (
        <FileRow key={f.id} att={f} testID={testIDs?.file} canEdit={canEdit} />
      ))}
      {canEdit
        ? images.map((i) => (
            <View key={i.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm }}>
                {i.name}
              </Text>
              <RemoveButton att={i} onError={() => undefined} testID="attachment-remove-image" />
            </View>
          ))
        : null}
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
  if (item.status === 'uploading') return tr('attachments.uploading');
  if (item.status === 'error') return item.error ? noticeText(tr, item.error) : tr('attachments.failed');
  const route = item.result?.route;
  const summary = route && route.status === 'ok' ? routeCaption({ distance_m: route.distance_m, ascent_m: route.ascent_m, is_loop: route.is_loop }, true, locale) : null;
  return [fmtBytes(item.size), summary].filter(Boolean).join(' · ');
}

function StagedRow({ item, onRemove, testID }: { item: Staged; onRemove: () => void; testID: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const r = item.result;
  const meta = stagedMeta(tr, item, locale);
  return (
    <View testID={testID} style={{ gap: 2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <FileText size={16} color={item.status === 'error' ? t.danger : t.muted} strokeWidth={1.8} />
        <Text numberOfLines={1} style={{ flex: 1, color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
          {item.name}
        </Text>
        <Pressable testID="staged-remove" accessibilityRole="button" accessibilityLabel={tr('attachments.removeNamed', { name: item.name })} onPress={onRemove} style={{ width: 44, height: 36, alignItems: 'center', justifyContent: 'center' }}>
          <X size={16} color={t.muted} strokeWidth={1.8} />
        </Pressable>
      </View>
      <Text style={{ color: item.status === 'error' ? t.danger : t.muted, fontSize: FS.xs, marginLeft: 24 }}>{meta}</Text>
      {r?.had_timestamps ? (
        <Text testID="staged-timestamps" style={{ color: t.muted, fontSize: FS.xs, marginLeft: 24 }}>
          {tr('attachments.timestamps')}
        </Text>
      ) : null}
    </View>
  );
}

/** Gewählte Dateien mit Stand (Hochladen, fertig, Fehler) und Entfernen; dazu der Hinweis „Verbindung nötig“. */
export function StagedList({ uploads, testID = 'staged-list' }: { uploads: Uploads; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (uploads.items.length === 0 && !uploads.notice) return null;
  return (
    <View testID={testID} style={{ gap: 6 }}>
      {uploads.items.map((i) => (
        <StagedRow key={i.key} item={i} testID="staged-file" onRemove={() => uploads.remove(i.key)} />
      ))}
      {uploads.notice ? (
        <Text testID="upload-notice" style={{ color: t.danger, fontSize: FS.sm }}>
          {noticeText(tr, uploads.notice)}
        </Text>
      ) : null}
    </View>
  );
}
