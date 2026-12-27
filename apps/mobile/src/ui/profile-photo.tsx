/** Profilbild hochladen und entfernen (F-MEM-04): in der Einführung als Zeile, in „Mein Profil“ mittig mit Namen (`centered`). Ohne Bild zeigt `Avatar` die Initialen auf der Vereinsfarbe (AK2). */
import { ACCEPT_IMAGES, addAttachments, dropAttachmentLocal, isWaiting } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled, useMemberPhoto } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { canPickFiles } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useMe, useSession } from '../session';
import { StagedList } from './attachments';
import { FS } from './fonts';
import { Avatar, Button, Text } from './kit';
import { FONT, useTheme } from './theme';

export function ProfilePhoto({ name, color, centered }: { name?: string | null; color?: string | null; centered?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const me = useMe();
  const db = usePowerSync();
  const { auth } = useSession();
  const enabled = useAttachmentsEnabled();
  const photo = useMemberPhoto(me);
  const waiting = useOwnerAttachments('member', me).data.some((a) => a.id === photo && isWaiting(a));
  const uploads = useUploads();
  const [error, setError] = useState<'onlyImage' | unknown>(null);
  const [armed, setArmed] = useState(false);
  const may = enabled && canPickFiles;
  if (!may && !centered) return null;

  const change = async () => {
    setError(null);
    const results = await uploads.pick({ accept: ACCEPT_IMAGES, multiple: false, slots: 1, purpose: 'avatar' });
    uploads.dropDone();
    const image = results.find((r) => r.kind === 'image');
    if (results.length && !image) setError('onlyImage');
    if (image) await addAttachments(db, me, 'member', me, [image]);
  };
  const remove = () => {
    if (!photo) return;
    if (!armed) return setArmed(true);
    setArmed(false);
    runOnline(auth, 'attachment.remove', { attachment_id: photo })
      .then(() => dropAttachmentLocal(db, photo))
      .catch((e) => setError(e));
  };
  const message = error === 'onlyImage' ? tr('profile.photo.onlyImage') : error ? showError(error) : null;

  const buttons = (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: centered ? 'center' : 'flex-start' }}>
      <Button testID="profile-photo-upload" kind={centered ? 'ghost' : 'secondary'} label={photo ? tr('profile.photo.change') : tr('profile.photo.upload')} disabled={uploads.busy} onPress={() => void change()} />
      {photo ? <Button testID="profile-photo-remove" kind={armed ? 'danger' : 'ghost'} color={centered && !armed ? t.muted : undefined} label={armed ? tr('profile.photo.confirm') : tr('profile.photo.remove')} onPress={remove} /> : null}
    </View>
  );
  if (centered)
    return (
      <View testID="profile-photo" style={{ alignItems: 'center', gap: 6 }}>
        <Avatar id={me} name={name} color={color} size={96} />
        <Text style={[FONT.title, { fontSize: FS.xxl, lineHeight: 32, color: t.text, textAlign: 'center' }]}>{name ?? ''}</Text>
        {waiting ? <Text style={{ fontSize: FS.sm, color: t.muted, textAlign: 'center' }}>{tr('content.heldMine')}</Text> : null}
        {may ? buttons : null}
        <StagedList uploads={uploads} testID="profile-photo-staged" />
        {message ? (
          <Text testID="profile-photo-error" style={{ color: t.danger, fontSize: FS.sm, textAlign: 'center' }}>
            {message}
          </Text>
        ) : null}
      </View>
    );

  return (
    <View testID="profile-photo" style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar id={me} name={name} color={color} size={72} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
            {tr('profile.photo.title')}
          </Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{waiting ? tr('content.heldMine') : photo ? tr('profile.photo.with') : tr('profile.photo.without')}</Text>
          {buttons}
        </View>
      </View>
      <StagedList uploads={uploads} testID="profile-photo-staged" />
      {message ? (
        <Text testID="profile-photo-error" style={{ color: t.danger, fontSize: FS.sm }}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}
