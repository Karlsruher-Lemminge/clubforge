/**
 * Hinweis unter „Ich“, wenn man auf dem eigenen Profilbild kaum zu erkennen ist (F-MEM-04 AK4), möglichst mit besserem
 * Ausschnitt. Die App prüft jedes Bild höchstens einmal; das Ergebnis bleibt auf dem Gerät (`server_answer`, weg beim
 * Abmelden). Der Server merkt sich nur, dass der Hinweis zu diesem Bild erledigt ist.
 */
import { betterCrop, type CropRect, cropRect, dismissHint, FACE_CHECK_SIDE, photoHint, rateFace, ZOOM_NONE } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { useEffect, useState } from 'react';
import { Image, View } from 'react-native';

import { useFileUrl, useMemberPhoto } from '../attachment-context';
import { useOwnerAttachments } from '../attachments';
import { useDismissedHints } from '../data';
import { useI18n } from '../i18n';
import { cropSquare, openForCrop, ownAvatar } from '../image-prepare';
import { useMe, useSession } from '../session';
import { FS } from './fonts';
import { ArrowRight } from './icons';
import { Button, Text } from './kit';
import { ProfilePhotoStatus, useFindFace, useProfilePhoto } from './profile-photo';
import { Panel } from './profile-kit';
import { useTheme } from './theme';

interface Checked {
  good: boolean;
  /** besserer Ausschnitt und Kante des geprüften Bildes */
  better: CropRect | null;
  side: number;
}

const KEY = 'face:';

function useChecked(id: string | null): Checked | null {
  const db = usePowerSync();
  const { auth } = useSession();
  const find = useFindFace();
  const q = useQuery<{ body: string }>('SELECT body FROM server_answer WHERE id = ?', [`${KEY}${id ?? ''}`]);
  const known = q.data[0]?.body;
  const open = !!id && !!find && !q.isLoading && !known;
  useEffect(() => {
    if (!open || !id || !find) return;
    let live = true;
    const run = async () => {
      const source = await openForCrop(await ownAvatar(auth, id));
      try {
        const face = await find(source);
        if (face === undefined || !live) return; // unbekannt: beim nächsten Öffnen der Seite noch einmal
        const checked: Checked = { good: rateFace(face, cropRect(ZOOM_NONE, FACE_CHECK_SIDE, source), source) === 'good', better: betterCrop(face, source), side: source.width };
        await db.writeTransaction(async (tx) => {
          await tx.execute(`DELETE FROM server_answer WHERE id LIKE '${KEY}%'`);
          await tx.execute('INSERT INTO server_answer (id, body, updated_at) VALUES (?, ?, ?)', [`${KEY}${id}`, JSON.stringify(checked), new Date().toISOString()]);
        });
      } finally {
        source.close();
      }
    };
    run().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, id, find, auth, db]);
  try {
    return known ? (JSON.parse(known) as Checked) : null;
  } catch {
    return null;
  }
}

/** Rundes Bild, auf Wunsch nur der Ausschnitt */
function Round({ uri, label, rect, side }: { uri: string; label: string; rect?: CropRect; side: number }) {
  const t = useTheme();
  const px = 88;
  const k = px / (rect?.size ?? side);
  return (
    <View style={{ alignItems: 'center', gap: 4 }}>
      <View style={{ width: px, height: px, borderRadius: px / 2, overflow: 'hidden', backgroundColor: t.surface2 }}>
        <Image source={{ uri }} alt="" resizeMode="stretch" style={{ position: 'absolute', width: side * k, height: side * k, left: -(rect?.x ?? 0) * k, top: -(rect?.y ?? 0) * k }} />
      </View>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{label}</Text>
    </View>
  );
}

export function PhotoHint({ name }: { name?: string | null }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { auth } = useSession();
  const photo = useProfilePhoto();
  const current = useMemberPhoto(me);
  // Noch nicht beim Server oder in Prüfung: abwarten
  const settled = useOwnerAttachments('member', me).data.some((a) => a.id === current && !a.pending && a.review_state === 'ok');
  const dismissed = useDismissedHints();
  const id = photo.available && current && settled && !dismissed.has(photoHint(current)) ? current : null;
  const checked = useChecked(id);
  const { url } = useFileUrl(id && checked && !checked.good ? id : null, '512');
  const [busy, setBusy] = useState(false);
  const show = !!id && !!checked && !checked.good && !!url;
  // Das Zuschneide-Blatt bleibt stehen, auch wenn der Hinweis inzwischen erledigt ist
  const status = <ProfilePhotoStatus photo={photo} name={name} />;
  if (!show) return photo.picked || photo.error || photo.busy ? status : null;

  const withFile = async (run: (file: Awaited<ReturnType<typeof ownAvatar>>) => Promise<void> | void) => {
    setBusy(true);
    try {
      await run(await ownAvatar(auth, id));
    } catch (e) {
      photo.fail(e);
    } finally {
      setBusy(false);
    }
  };
  const accept = (rect: CropRect) =>
    withFile(async (file) => {
      const source = await openForCrop(file);
      try {
        await photo.use(await cropSquare(source, rect), 'good');
      } finally {
        source.close();
      }
    });
  const { better, side } = checked;
  const waiting = busy || photo.busy;
  return (
    <Panel testID="photo-hint" style={{ gap: 12 }}>
      {better ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 }}>
          <Round uri={url} side={side} label={tr('profile.photo.hint.now')} />
          <ArrowRight size={20} color={t.muted} />
          <Round uri={url} side={side} rect={better} label={tr('profile.photo.hint.better')} />
        </View>
      ) : null}
      <View style={{ gap: 2 }}>
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
          {tr('profile.photo.hint.title')}
        </Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(better ? 'profile.photo.hint.body' : 'profile.photo.hint.bodyOther')}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.photo.hint.private')}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {better ? (
          <>
            <Button testID="photo-hint-use" kind="secondary" label={tr('profile.photo.hint.use')} disabled={waiting} onPress={() => void accept(better)} />
            <Button testID="photo-hint-adjust" kind="secondary" label={tr('profile.photo.hint.adjust')} disabled={waiting} onPress={() => void withFile(photo.edit)} />
          </>
        ) : (
          <Button testID="photo-hint-other" kind="secondary" label={tr('attachments.crop.other')} disabled={waiting} onPress={photo.choose} />
        )}
        <Button testID="photo-hint-dismiss" kind="ghost" label={tr('profile.photo.hint.keep')} onPress={() => void dismissHint(db, me, photoHint(id))} />
      </View>
      {status}
    </Panel>
  );
}
