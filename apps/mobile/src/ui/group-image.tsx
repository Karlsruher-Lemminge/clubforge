/**
 * Eigenes Bild einer Gruppe (F-RUD-05 AK5). Im Formular wird es gewählt, zugeschnitten und gleich hochgeladen; an der
 * Gruppe hängt oder verschwindet es erst mit „Speichern“ (`saveGroupImage`). Verworfenes räumt der Server sofort weg.
 */
import { ACCEPT_IMAGES, addAttachments, checkUploadSize, isHeld, looksLikeImage, type Msg, msg, MsgError, removeAttachment, type UploadResult } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled, useGroupImage } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { useTerms } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { canPickFiles, discardUpload, IMAGE_SOURCE_BYTES, type PickedFile, pickFiles } from '../files';
import { useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { StagedList } from './attachments';
import { FS } from './fonts';
import { ImageCrop } from './image-crop';
import { Button, Text } from './kit';
import { ReportDialog } from './report';
import { useTheme } from './theme';

export type GroupImageChange = { kind: 'new'; upload: UploadResult } | { kind: 'remove' } | null;

/** Was das Formular über das Bild weiß; `uri` und `hidden` für die Vorschau. */
export function useGroupImageEdit(rudelId?: string) {
  const { auth } = useSession();
  const saved = useGroupImage(rudelId);
  const [change, setChange] = useState<GroupImageChange>(null);
  const [uri, setUri] = useState<string | null>(null);
  // Nicht gespeichert: Upload verwerfen und die Vorschau freigeben, auch beim Verlassen der Seite
  const open = useRef<{ fileId?: string; url?: string }>({});
  const drop = useCallback(() => {
    if (open.current.fileId) discardUpload(auth, open.current.fileId);
    if (open.current.url) URL.revokeObjectURL(open.current.url);
    open.current = {};
  }, [auth]);
  useEffect(() => drop, [drop]);
  return {
    change,
    uri,
    /** Zeigt die Gruppe nach dem Speichern ein eigenes Bild? */
    has: change ? change.kind === 'new' : !!saved,
    hidden: change?.kind === 'remove',
    use: (upload: UploadResult, file: PickedFile) => {
      drop();
      const url = file.file ? URL.createObjectURL(file.file) : undefined;
      open.current = { fileId: upload.file_id, url };
      setUri(url ?? file.uri ?? null);
      setChange({ kind: 'new', upload });
    },
    remove: () => {
      drop();
      setUri(null);
      setChange(saved ? { kind: 'remove' } : null);
    },
    /** Das Bild gehört ab jetzt zur Gruppe: beim Verlassen nicht mehr verwerfen */
    keep: () => {
      open.current.fileId = undefined;
    },
  };
}

export type GroupImageEdit = ReturnType<typeof useGroupImageEdit>;

/** Nach dem Anlegen oder Ändern der Gruppe: Die Queue arbeitet beides in dieser Reihenfolge ab. */
export function useSaveGroupImage() {
  const db = usePowerSync();
  const me = useMe();
  return async (rudelId: string, change: GroupImageChange, current: string | null) => {
    if (change?.kind === 'new') await addAttachments(db, me, 'rudel', rudelId, [change.upload]);
    else if (change?.kind === 'remove' && current) await removeAttachment(db, current);
  };
}

export function GroupImageField({ rudelId, edit, onBusy }: { rudelId?: string; edit: GroupImageEdit; onBusy: (busy: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const me = useMe();
  const enabled = useAttachmentsEnabled();
  const supported = useClubs().active?.manifest?.group_images === true;
  const held = useOwnerAttachments('rudel', rudelId ?? '').data.find(isHeld);
  const uploads = useUploads();
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [problem, setProblem] = useState<Msg | null>(null);
  const { busy } = uploads;
  useEffect(() => onBusy(busy), [busy, onBusy]);
  if (!enabled || !supported || !canPickFiles) return null;
  // Gemeldet: Bis zur Entscheidung ersetzt es nur, wer es hochgeladen hat (der Server prüft das)
  const locked = !!held && held.created_by !== me;

  const choose = async () => {
    setProblem(null);
    uploads.clear();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return setProblem(msg('attachments.err.offline'));
    try {
      const [file] = await pickFiles({ accept: ACCEPT_IMAGES, multiple: false, limit: 1 });
      if (!file) return;
      if (!looksLikeImage(file.name, file.type)) return setProblem(msg('rudel.image.onlyImage'));
      const tooBig = file.size ? checkUploadSize(file.name, file.size, file.type, IMAGE_SOURCE_BYTES) : null;
      if (tooBig) setProblem(tooBig);
      else setPicked(file);
    } catch (e) {
      setProblem(e instanceof MsgError ? e.msg : msg('attachments.err.pickFailed'));
    }
  };
  const cropped = async (file: PickedFile) => {
    setPicked(null);
    const [result] = await uploads.add([file], { slots: 1, purpose: 'avatar' });
    uploads.dropDone();
    if (result) edit.use(result, file);
  };

  return (
    <View testID="rudel-image" style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '500', color: t.muted }}>
        {tr('rudel.image.title')}
      </Text>
      <Text testID="rudel-image-state" style={{ fontSize: FS.sm, color: t.muted }}>
        {locked ? tr('rudel.image.held') : edit.change?.kind === 'new' ? tr('rudel.image.new', { the: g.the.nom }) : edit.has ? tr('rudel.image.with', { the: g.the.nom }) : tr('rudel.image.without', { the: g.the.nom })}
      </Text>
      {locked ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button testID="rudel-image-choose" kind="secondary" label={edit.has ? tr('rudel.image.change') : tr('rudel.image.choose')} disabled={busy} onPress={() => void choose()} />
          {edit.has ? <Button testID="rudel-image-remove" kind="ghost" label={tr('rudel.image.remove')} disabled={busy} onPress={edit.remove} /> : null}
        </View>
      )}
      <StagedList uploads={uploads} testID="rudel-image-staged" />
      {problem ? (
        <Text testID="rudel-image-error" accessibilityRole="alert" style={{ color: t.danger, fontSize: FS.sm }}>
          {tr(problem.key, problem.vars)}
        </Text>
      ) : null}
      {picked ? <ImageCrop file={picked} title={tr('rudel.image.crop')} onDone={(f) => void cropped(f)} onClose={() => setPicked(null)} /> : null}
    </View>
  );
}

/** „Bild melden“ für alle, die das Bild sehen und es nicht selbst hochgeladen haben (F-CHAT-08). */
export function ReportGroupImage({ rudelId, name }: { rudelId: string; name: string }) {
  const { t: tr } = useI18n();
  const me = useMe();
  const image = useOwnerAttachments('rudel', rudelId).data.find((a) => !isHeld(a));
  // Der Dialog zeigt noch sein Ergebnis, wenn das Bild durch die Meldung schon verschwunden ist
  const [target, setTarget] = useState<{ id: string; authorId: string } | null>(null);
  return (
    <>
      {image && image.created_by !== me ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="rudel-image-report" kind="ghost" label={tr('rudel.image.report')} onPress={() => setTarget({ id: image.id, authorId: image.created_by })} />
        </View>
      ) : null}
      {target ? <ReportDialog target={{ type: 'attachment', ...target, label: tr('rudel.image.reportLabel', { name }) }} onClose={() => setTarget(null)} /> : null}
    </>
  );
}
