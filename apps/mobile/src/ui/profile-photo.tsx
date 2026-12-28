/**
 * Eigenes Profilbild (F-MEM-04): wählen oder aufnehmen, zuschneiden, hochladen, entfernen. `useProfilePhoto` liefert die
 * Aktionen; `ProfilePhotoStatus` gehört einmal auf die Seite und zeigt das Zuschneiden, den Fortschritt und Fehler.
 * Ohne Bild zeigt `Avatar` die Initialen auf der Vereinsfarbe (AK2).
 */
import {
  ACCEPT_IMAGES,
  addAttachments,
  checkUploadSize,
  dismissHint,
  dropAttachmentLocal,
  type FaceRating,
  isWaiting,
  looksLikeImage,
  type Msg,
  msg,
  MsgError,
  photoHint,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled, useMemberPhoto } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { useClubs } from '../clubs/context';
import { canPickFiles, canTakePhoto, findFace, IMAGE_SOURCE_BYTES, type PickedFile, pickFiles } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { type CropSource, smallCopy } from '../image-prepare';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { StagedList } from './attachments';
import { FS } from './fonts';
import { ImageCrop } from './image-crop';
import { Avatar, Button, Text } from './kit';
import { FONT, useTheme } from './theme';

/** Findet der Vereinsserver Gesichter? Dann die Suche für `ImageCrop`, sonst `undefined`. */
export function useFindFace(): ((source: CropSource) => ReturnType<typeof findFace>) | undefined {
  const { auth } = useSession();
  const supported = useClubs().active?.manifest?.face_check === true;
  const find = useCallback((source: CropSource) => findFace(auth, () => smallCopy(source)), [auth]);
  return supported ? find : undefined;
}

export function useProfilePhoto() {
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const me = useMe();
  const db = usePowerSync();
  const { auth } = useSession();
  const enabled = useAttachmentsEnabled();
  const photo = useMemberPhoto(me);
  const waiting = useOwnerAttachments('member', me).data.some((a) => a.id === photo && isWaiting(a));
  const uploads = useUploads();
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [problem, setProblem] = useState<Msg | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [armed, setArmed] = useState(false);

  const start = () => {
    setProblem(null);
    setFailed(null);
    setArmed(false);
    uploads.clear();
  };
  const pick = async (source: 'camera' | 'library') => {
    start();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return setProblem(msg('attachments.err.offline'));
    try {
      const [file] = await pickFiles({ accept: ACCEPT_IMAGES, multiple: false, limit: 1, source });
      if (!file) return;
      if (!looksLikeImage(file.name, file.type)) return setProblem(msg('profile.photo.onlyImage'));
      const tooBig = file.size ? checkUploadSize(file.name, file.size, file.type, IMAGE_SOURCE_BYTES) : null;
      if (tooBig) setProblem(tooBig);
      else setPicked(file);
    } catch (e) {
      setProblem(e instanceof MsgError ? e.msg : msg('attachments.err.pickFailed'));
    }
  };
  /** Zugeschnittenes hochladen und anhängen. Wer ein Bild trotz Hinweis nimmt, bekommt ihn unter „Ich“ nicht noch einmal. */
  const use = async (file: PickedFile, rating: FaceRating | null) => {
    setPicked(null);
    const [image] = await uploads.add([file], { slots: 1, purpose: 'avatar' });
    uploads.dropDone();
    if (!image) return;
    const [id] = await addAttachments(db, me, 'member', me, [image]);
    if (id && (rating === 'small' || rating === 'none')) await dismissHint(db, me, photoHint(id));
  };
  const remove = () => {
    if (!photo) return;
    if (!armed) return setArmed(true);
    start();
    runOnline(auth, 'attachment.remove', { attachment_id: photo })
      .then(() => dropAttachmentLocal(db, photo))
      .catch(setFailed);
  };

  return {
    /** Der Server nimmt Bilder an und das Gerät kann welche wählen; sonst die Aktionen weglassen */
    available: enabled && canPickFiles,
    has: !!photo,
    /** wartet auf die Freigabe der Moderation */
    waiting,
    busy: uploads.busy,
    /** `null`, wo sich keine Kamera öffnen lässt (Rechner) */
    take: canTakePhoto() ? () => void pick('camera') : null,
    choose: () => void pick('library'),
    /** Erster Aufruf setzt `armed`, der zweite entfernt */
    remove,
    armed,
    keep: () => setArmed(false),
    /** Vorhandene Datei zuschneiden, z. B. das jetzige Bild */
    edit: (file: PickedFile) => {
      start();
      setPicked(file);
    },
    use,
    fail: setFailed,
    picked,
    close: () => setPicked(null),
    uploads,
    error: problem ? tr(problem.key, problem.vars) : failed ? showError(failed) : null,
  };
}

export type ProfilePhotoEdit = ReturnType<typeof useProfilePhoto>;

export function ProfilePhotoStatus({ photo, name }: { photo: ProfilePhotoEdit; name?: string | null }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const find = useFindFace();
  return (
    <>
      <StagedList uploads={photo.uploads} testID="profile-photo-staged" />
      {photo.error ? (
        <Text testID="profile-photo-error" accessibilityRole="alert" style={{ color: t.danger, fontSize: FS.sm }}>
          {photo.error}
        </Text>
      ) : null}
      {photo.picked ? (
        <ImageCrop
          file={photo.picked}
          title={tr('profile.photo.crop')}
          portrait={{ name, find, onOther: photo.choose }}
          onDone={(file, rating) => void photo.use(file, rating)}
          onClose={photo.close}
        />
      ) : null}
    </>
  );
}

/** Oben in „Mein Profil“: Bild und Name mittig; ohne Bilder am Server bleiben die Initialen. */
export function ProfilePhoto({ name, color }: { name?: string | null; color?: string | null }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const photo = useProfilePhoto();
  return (
    <View testID="profile-photo" style={{ alignItems: 'center', gap: 6 }}>
      <Avatar id={me} name={name} color={color} size={96} />
      <Text style={[FONT.title, { fontSize: FS.xxl, lineHeight: 32, color: t.text, textAlign: 'center' }]}>{name ?? ''}</Text>
      {photo.waiting ? <Text style={{ fontSize: FS.sm, color: t.muted, textAlign: 'center' }}>{tr('content.heldMine')}</Text> : null}
      {photo.available ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
          {photo.take ? <Button testID="profile-photo-take" kind="ghost" label={tr('profile.photo.take')} disabled={photo.busy} onPress={photo.take} /> : null}
          <Button testID="profile-photo-upload" kind="ghost" label={tr('profile.photo.choose')} disabled={photo.busy} onPress={photo.choose} />
          {photo.has ? <Button testID="profile-photo-remove" kind={photo.armed ? 'danger' : 'ghost'} color={photo.armed ? undefined : t.muted} label={photo.armed ? tr('profile.photo.confirm') : tr('profile.photo.remove')} onPress={photo.remove} /> : null}
          {photo.has && photo.armed ? <Button testID="profile-photo-keep" kind="ghost" label={tr('common.cancel')} onPress={photo.keep} /> : null}
        </View>
      ) : null}
      <ProfilePhotoStatus photo={photo} name={name} />
    </View>
  );
}
