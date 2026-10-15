/** Profilbild hochladen und entfernen (F-MEM-04). Ohne Bild zeigt `Avatar` die Initialen auf der Vereinsfarbe (AK2). */
import { ACCEPT_IMAGES, addAttachments, dropAttachmentLocal } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled, useMemberPhoto } from '../attachment-context';
import { useUploads } from '../attachments';
import { canPickFiles } from '../files';
import { errorText, runOnline } from '../online';
import { useMe, useSession } from '../session';
import { StagedList } from './attachments';
import { FS } from './fonts';
import { Avatar, Button, Card, Text } from './kit';
import { useTheme } from './theme';

export function ProfilePhoto({ name, color }: { name?: string | null; color?: string | null }) {
  const t = useTheme();
  const me = useMe();
  const db = usePowerSync();
  const { auth } = useSession();
  const enabled = useAttachmentsEnabled();
  const photo = useMemberPhoto(me);
  const uploads = useUploads();
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  if (!enabled || !canPickFiles) return null;

  const change = async () => {
    setError(null);
    const results = await uploads.pick({ accept: ACCEPT_IMAGES, multiple: false, slots: 1, purpose: 'avatar' });
    uploads.dropDone();
    const image = results.find((r) => r.kind === 'image');
    if (results.length && !image) setError('Als Profilbild geht nur ein Bild (JPEG, PNG, WebP oder GIF).');
    if (image) await addAttachments(db, me, 'member', me, [image]);
  };
  const remove = () => {
    if (!photo) return;
    if (!armed) return setArmed(true);
    setArmed(false);
    runOnline(auth, 'attachment.remove', { attachment_id: photo })
      .then(() => dropAttachmentLocal(db, photo))
      .catch((e) => setError(errorText(e)));
  };

  return (
    <Card testID="profile-photo">
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        Profilbild
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar id={me} name={name} color={color} size={72} />
        <View style={{ flex: 1, gap: 8 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {photo ? 'Andere sehen dieses Bild bei deinem Namen.' : 'Ohne Bild sehen andere deine Initialen.'}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button testID="profile-photo-upload" kind="secondary" label={photo ? 'Bild ändern' : 'Bild hochladen'} disabled={uploads.busy} onPress={() => void change()} />
            {photo ? <Button testID="profile-photo-remove" kind={armed ? 'danger' : 'ghost'} label={armed ? 'Wirklich entfernen?' : 'Entfernen'} onPress={remove} /> : null}
          </View>
        </View>
      </View>
      <StagedList uploads={uploads} testID="profile-photo-staged" />
      {error ? (
        <Text testID="profile-photo-error" style={{ color: t.danger, fontSize: FS.sm }}>
          {error}
        </Text>
      ) : null}
    </Card>
  );
}
