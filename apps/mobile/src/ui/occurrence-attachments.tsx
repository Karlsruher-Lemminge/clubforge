/**
 * Strecken und Anhänge im Termin-Detail (F-EVT-10/11): Anhänge des Events und des Termins, eigene Strecken des Termins
 * ersetzen die des Events. Wer den Termin bearbeiten darf, hängt Dateien an den Termin (owner `occurrence`).
 *
 * Entwurf „Startblock“: Die Strecke steht als eigene Fläche (Karte oben, Kennzahlen groß in der
 * Titel-Schrift, Höhenprofil), mit dem Treffpunkt in derselben Karte, die übrigen Dateien weiter unten als Kacheln. Die Strecke baut deshalb hier auf denselben
 * Bausteinen wie `RouteView` (attachments.tsx) auf, mit denselben testIDs.
 */
import {
  addAttachments,
  ATTACH_LIMITS,
  boundsWithPlace,
  dateLocale,
  dropAttachmentLocal,
  fmtBytes,
  fmtDistance,
  type LonLat,
  msg,
  parseLine,
  parseProfile,
  routeSummary,
  type UploadResult,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAttachmentsEnabled, useGetFileUrl } from '../attachment-context';
import { type AttachmentRow, useOccurrenceAttachments, useUploads } from '../attachments';
import { useAllTerms } from '../club-config';
import { saveFile } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { ImageGallery, ImageRemoveRow, RouteProfile, StagedList } from './attachments';
import { FAMILY, FS } from './fonts';
import { FileText, RouteIcon } from './icons';
import { Photo } from './image-viewer';
import { Button, Card, Tag, Text, TextField } from './kit';
import { PlaceMap, RouteMap } from './route-map';
import { focusRing, RADIUS, useTheme } from './theme';

/** API-Fehler erst beim Anzeigen übersetzen; selbst gesetzte Texte sind schon in der Sprache. */
function shown(problem: unknown, errorText: (e: unknown) => string): string | null {
  if (problem == null) return null;
  return typeof problem === 'string' ? problem : errorText(problem);
}

/** Entfernen (online-only) mit Rückfrage wie in attachments.tsx; danach auch lokal ausblenden. */
function RemoveButton({ att, onError, testID = 'attachment-remove' }: { att: AttachmentRow; onError: (e: unknown) => void; testID?: string }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const db = usePowerSync();
  const [armed, setArmed] = useState(false);
  const remove = async () => {
    await runOnline(auth, 'attachment.remove', { attachment_id: att.id });
    await dropAttachmentLocal(db, att.id);
  };
  return (
    <>
      <Button
        testID={testID}
        kind={armed ? 'danger' : 'ghost'}
        label={armed ? tr('attachments.removeConfirm') : tr('attachments.remove')}
        onPress={() => (armed ? void remove().catch(onError) : setArmed(true))}
      />
      {armed ? <Button testID={`${testID}-keep`} kind="ghost" label={tr('common.cancel')} onPress={() => setArmed(false)} /> : null}
    </>
  );
}

/** Treffpunkt des Termins mit Koordinaten. */
export interface MeetingPlace {
  name: string;
  at: LonLat;
}

/**
 * Karte des Termins: Strecken (eigene ersetzen die des Events), je eine Fläche. Der Treffpunkt steht mit in der Karte der
 * ersten Strecke, wenn er in deren Nähe liegt, sonst in einer eigenen.
 */
export function OccurrenceMaps({ occurrenceId, eventId, canEdit, place }: { occurrenceId: string; eventId: string; canEdit: boolean; place: MeetingPlace | null }) {
  const { data } = useOccurrenceAttachments(occurrenceId, eventId);
  const routes = data.filter((r) => r.kind === 'gpx');
  const host = place ? routes.find((r) => r.route_id && r.route_status !== 'failed' && boundsWithPlace(parseLine(r.line), place.at)) : undefined;
  if (routes.length === 0 && !place) return null;
  return (
    <View style={{ gap: 14 }}>
      {place && !host ? <PlaceMap testID="occurrence-map" plan={false} name={place.name} lat={place.at[1]} lon={place.at[0]} /> : null}
      {routes.map((r) => (
        <RouteCard key={r.id} att={r} canEdit={canEdit} place={r === host ? place : null} />
      ))}
    </View>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  const t = useTheme();
  return (
    <View>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 26, lineHeight: 28, color: t.text, fontVariant: ['tabular-nums'] }}>{value}</Text>
      <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{label}</Text>
    </View>
  );
}

/** Strecke: Karte oben, Name, Kennzahlen, Höhenprofil mit Punkt auf der Karte; für Bearbeitende Name, Enden, Entfernen. */
function RouteCard({ att, canEdit, place }: { att: AttachmentRow; canEdit: boolean; place: MeetingPlace | null }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const getUrl = useGetFileUrl();
  const [name, setName] = useState<string | null>(null);
  const [trimArmed, setTrimArmed] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [cursorM, setCursorM] = useState<number | null>(null);
  const error = shown(problem, errorText);

  // Noch keine Strecke vom Server (frisch angehängt): wie eine Datei zeigen
  if (!att.route_id) return <FileTile att={att} canEdit={canEdit} testID="route-pending" />;

  const title = att.route_name || att.name;
  const failed = att.route_status === 'failed';
  const hasProfile = parseProfile(att.profile).length >= 2;
  const nf = new Intl.NumberFormat(dateLocale(locale));
  const download = () => void getUrl?.(att.id, 'full', true).then((url) => saveFile(url, att.name)).catch(() => setProblem(tr('attachments.downloadFailed')));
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
    <View testID="route-view" style={{ borderRadius: RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }}>
      {failed ? null : <RouteMap line={att.line} profile={att.profile} trimmed={!!att.trimmed_m} title={title} cursorM={cursorM} height={190} place={place?.at} bare />}
      <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <RouteIcon size={18} color={t.muted} strokeWidth={2} />
          <Text testID="route-name-text" numberOfLines={2} accessibilityRole="header" style={{ flex: 1, color: t.text, fontSize: FS.md, fontWeight: '700' }}>
            {title}
          </Text>
        </View>
        {failed ? (
          <Text testID="route-failed" style={{ color: t.danger, fontSize: FS.md }}>
            {tr('attachments.routeFailed')}
          </Text>
        ) : (
          <>
            <View testID="route-stats" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 20, rowGap: 6 }}>
              <Stat value={fmtDistance(att.distance_m ?? 0, locale)} label={tr('maps.distance')} />
              {hasProfile ? <Stat value={`${nf.format(Math.round(att.ascent_m ?? 0))} m`} label={tr('maps.ascent')} /> : null}
              {att.is_loop ? <Tag tone="outline" label={tr('attachments.loop')} /> : null}
            </View>
            <RouteProfile profile={att.profile} cursorM={cursorM} onCursor={setCursorM} />
            {hasProfile ? <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('maps.profileHint')}</Text> : null}
            {att.trimmed_m ? <Text style={{ color: t.muted, fontSize: FS.xs }}>{tr('attachments.endsHidden')}</Text> : null}
          </>
        )}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button testID="route-download" kind="secondary" label={tr('attachments.downloadGpx')} onPress={download} />
          {canEdit ? <RemoveButton att={att} onError={setProblem} /> : null}
        </View>
        {canEdit && !failed ? (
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
      </View>
    </View>
  );
}

/** Kurzform des Dateityps für die Kachel („PDF“), aus der Endung oder dem MIME-Typ. */
const typeLabel = (a: AttachmentRow) => (/\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1] ?? a.mime.split('/')[1] ?? '').toUpperCase().slice(0, 5);

/** Datei als Kachel (Entwurf „Startblock“): Vorschau oder Typ, Name, Typ und Größe; Tippen lädt herunter. */
function FileTile({ att, canEdit, testID = 'att-file' }: { att: AttachmentRow; canEdit: boolean; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const getUrl = useGetFileUrl();
  const [problem, setProblem] = useState<unknown>(null);
  const error = shown(problem, errorText);
  const kind = typeLabel(att);
  return (
    <View style={{ flexGrow: 1, flexBasis: 160, minWidth: 0, gap: 4 }}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={tr('attachments.downloadLabel', { name: att.name, size: fmtBytes(att.size, locale) })}
        onPress={() => getUrl?.(att.id, 'full', true).then((url) => saveFile(url, att.name)).catch(() => setProblem(tr('attachments.fileUnavailable')))}
        style={({ pressed, ...st }) => [
          { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, minHeight: 64, borderRadius: RADIUS, backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 },
          (st as { focused?: boolean }).focused && focusRing(t),
          pressed && { opacity: 0.8 },
        ]}
      >
        {att.has_preview ? (
          <View testID="file-preview" style={{ borderRadius: 3, overflow: 'hidden', borderWidth: 1, borderColor: t.border }}>
            <Photo att={att} variant="preview" style={{ width: 36, height: 48, backgroundColor: 'white' }} resizeMode="contain" />
          </View>
        ) : (
          <View style={{ width: 36, height: 44, borderRadius: 3, backgroundColor: t.divider, alignItems: 'center', justifyContent: 'center' }}>
            <FileText size={20} color={t.muted} strokeWidth={1.8} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
            {att.name}
          </Text>
          <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.sm - 1 }}>
            {[kind, fmtBytes(att.size, locale), att.pending > 0 ? tr('attachments.sending') : null].filter(Boolean).join(', ')}
          </Text>
        </View>
      </Pressable>
      {canEdit ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <RemoveButton att={att} onError={setProblem} />
        </View>
      ) : null}
      {error ? <Text style={{ color: t.danger, fontSize: FS.sm }}>{error}</Text> : null}
    </View>
  );
}

/** Bilder und Dateien des Termins (ohne Strecken, die stehen in `OccurrenceMaps`) und das Anhängen (im Menü der Terminseite). */
export function useOccurrenceFiles({ occurrenceId, eventId, canEdit }: { occurrenceId: string; eventId: string; canEdit: boolean }) {
  const db = usePowerSync();
  const me = useMe();
  const enabled = useAttachmentsEnabled();
  const E = useAllTerms().event;
  const { data } = useOccurrenceAttachments(occurrenceId, eventId);
  const uploads = useUploads();
  // Dateien mit Zeitstempeln hängen erst nach Bestätigung an (F-EVT-11 AK5)
  const [confirm, setConfirm] = useState<UploadResult[]>([]);

  const own = data.filter((r) => r.owner_type === 'occurrence');
  const ownRoutes = own.filter((r) => r.kind === 'gpx').length;
  const images = data.filter((r) => r.kind === 'image');
  const files = data.filter((r) => r.kind !== 'image' && r.kind !== 'gpx');

  // Bilder warten auf „Anhängen“, damit der Moment für „Originalgröße“ bleibt (F-CHAT-03 AK7); alles andere hängt sofort an
  const waiting = uploads.items.filter((i) => i.status !== 'error');
  const attachWaiting = () => {
    const done = uploads.items.filter((i) => i.status === 'done');
    void addAttachments(db, me, 'occurrence', occurrenceId, uploads.uploaded);
    for (const i of done) uploads.remove(i.key);
  };
  const free = ATTACH_LIMITS.occurrence - own.length - confirm.length - waiting.length;

  const attach = async () => {
    const results = await uploads.pick({ slots: free, hold: true });
    uploads.dropDone();
    // Höchstens 5 Strecken je Termin; mehr würde der Server abweisen
    let gpx = ownRoutes + confirm.filter((r) => r.kind === 'gpx').length;
    const fit = results.filter((r) => r.kind !== 'gpx' || gpx++ < ATTACH_LIMITS.occurrenceGpx);
    if (fit.length < results.length) uploads.setNotice(msg('attachments.tooManyRoutes', { where: E.this.dat }));
    const direct = fit.filter((r) => !r.had_timestamps);
    if (direct.length) await addAttachments(db, me, 'occurrence', occurrenceId, direct);
    const later = fit.filter((r) => r.had_timestamps);
    if (later.length) setConfirm((c) => [...c, ...later]);
  };

  return {
    occurrenceId, canEdit, images, files, waiting, uploads, confirm, setConfirm, attachWaiting,
    canAttach: canEdit && enabled && uploads.canPick,
    blocked: free <= 0 || uploads.busy,
    attach: () => void attach(),
  };
}

export type OccurrenceFiles = ReturnType<typeof useOccurrenceFiles>;

/** Bilder und Dateien am Termin; ohne sie nichts. */
export function OccurrenceAttachments({ f }: { f: OccurrenceFiles }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { canEdit, images, files } = f;
  if (!images.length && !files.length) return null;
  return (
    <View testID="occurrence-attachments" style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
        {tr('calendar.detail.attachments')}
      </Text>
      {images.length ? <ImageGallery images={images} testID="att-image" size={104} /> : null}
      {files.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {files.map((f) => (
            <FileTile key={f.id} att={f} canEdit={canEdit} />
          ))}
        </View>
      ) : null}
      {canEdit ? images.map((i) => <ImageRemoveRow key={i.id} att={i} />) : null}
    </View>
  );
}

/** Laufende Uploads und was noch zu bestätigen ist. Steht oben auf der Seite: Angehängt wird aus dem Menü im Kopf. */
export function AttachmentsInProgress({ f }: { f: OccurrenceFiles }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { occurrenceId, canEdit, waiting, uploads, confirm, setConfirm, attachWaiting } = f;
  if (!uploads.items.length && !uploads.notice && !confirm.length) return null;
  return (
    <View testID="attachments-in-progress" style={{ gap: 8 }}>
      <StagedList uploads={uploads} original />
      {canEdit && waiting.some((i) => i.original !== undefined) ? (
        <View testID="attach-waiting" style={{ gap: 8 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attachments.notYetAttached')}</Text>
          <View style={{ flexDirection: 'row' }}>
            <Button testID="attach-images" label={tr('attachments.attach')} disabled={uploads.busy} onPress={attachWaiting} />
          </View>
        </View>
      ) : null}
      {confirm.length ? (
        <Card testID="attach-timestamps" style={{ gap: 10 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{confirm.map((c) => c.name).join(', ')}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attachments.timestamps')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button
              testID="attach-confirm"
              label={tr('attachments.attach')}
              onPress={() => {
                const files = confirm;
                setConfirm([]);
                void addAttachments(db, me, 'occurrence', occurrenceId, files);
              }}
            />
            <Button testID="attach-discard" kind="ghost" label={tr('attachments.discard')} onPress={() => setConfirm([])} />
          </View>
        </Card>
      ) : null}
    </View>
  );
}

/** Kennzahlen der Strecke in der Terminliste („84 km · 1.150 hm · Rundkurs“). */
export function RouteBadge({ o }: { o: { id: string; route_badge?: string | null } }) {
  const t = useTheme();
  const { locale } = useI18n();
  if (!o.route_badge) return null;
  let text: string;
  try {
    const r = JSON.parse(o.route_badge) as { distance_m: number; ascent_m: number; is_loop: number; has_profile: number };
    text = routeSummary(r, !!r.has_profile, locale);
  } catch {
    return null;
  }
  return (
    <View testID={`occ-route-${o.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <RouteIcon size={14} color={t.muted} strokeWidth={2} />
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{text}</Text>
    </View>
  );
}
