/** Bilder und Videos, die auf Freigabe warten (Vereinseinstellung `moderation.image_approval`). Braucht eine Verbindung; wer was entscheiden darf, prüft der Server. */
import type { VideoStatus } from '@clubforge/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Image, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAdminAction } from './admin';
import { FS } from './fonts';
import { Button, Card, Section, Text, TextField } from './kit';
import { useTheme } from './theme';
import { VideoPlayer } from './video';

interface PendingImage {
  id: string;
  kind: 'image' | 'video';
  /** Nur bei Videos; ansehen und freigeben lassen sie sich erst nach dem Umwandeln */
  status: VideoStatus | null;
  owner_type: 'message' | 'news_post' | 'event' | 'occurrence' | 'member' | 'rudel';
  name: string;
  author_name: string | null;
  rudel_name: string | null;
  created_at: string;
  url: string | null;
}

/** Ohne wartende Bilder unsichtbar: Die meisten Vereine schalten die Freigabe nie ein. */
export function ImageApprovals({ rudelId, onCount }: { rudelId?: string; /** Zahl der Wartenden, für den Reiter; muss stabil sein */ onCount?: (n: number) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const g = useTerms();
  const a = useAdminAction();
  const [images, setImages] = useState<PendingImage[]>([]);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const load = useCallback(
    () =>
      auth
        .apiGet<{ images: PendingImage[] }>(`/api/v1/image-approvals${rudelId ? `?rudel_id=${encodeURIComponent(rudelId)}` : ''}`)
        .then((r) => {
          setImages(r.images);
          onCount?.(r.images.length);
        })
        .catch(() => undefined),
    [auth, rudelId, onCount],
  );
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  const decide = async (id: string, approve: boolean) => {
    await a.run(approve ? 'image.approve' : 'image.reject', approve ? { attachment_id: id } : { attachment_id: id, reason: reason.trim() });
    setRejecting(null);
    setReason('');
    await load(); // auch nach einem Fehler: Jemand anderes kann schon entschieden haben
  };
  if (!images.length && !a.error) return null;
  return (
    <Section title={tr('content.approval.title')} testID="image-approvals">
      <View style={{ gap: 10, maxWidth: 760 }}>
        {images.map((i) => (
          <Card key={i.id} testID={`approval-${i.id}`} style={{ gap: 10 }}>
            {i.kind === 'video' ? (
              i.url ? (
                <View style={{ width: '100%', maxWidth: 480, aspectRatio: 16 / 9 }}>
                  <VideoPlayer url={i.url} name={tr('attachments.video.name')} testID="approval-video" />
                </View>
              ) : (
                <Text testID="approval-video-state" style={{ fontSize: FS.sm, color: t.muted }}>
                  🎬 {tr('attachments.video.converting')}
                </Text>
              )
            ) : i.url ? <Image source={{ uri: i.url }} style={{ width: '100%', maxWidth: 360, aspectRatio: 4 / 3, backgroundColor: t.surface2 }} resizeMode="contain" accessibilityLabel={i.name} /> : null}
            <View style={{ gap: 2 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{i.author_name ?? tr('moderation.unknown')}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{[tr(`content.approval.owner.${i.owner_type}`, { event: terms.event.one, compound: g.compound }), i.rudel_name].filter(Boolean).join(' · ')}</Text>
            </View>
            {rejecting === i.id ? <TextField testID="approval-reason" label={tr('moderation.reasonRequired')} value={reason} onChangeText={setReason} maxLength={300} /> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {rejecting === i.id ? (
                <>
                  <Button testID="approval-reject-confirm" kind="danger" label={tr('content.approval.rejectConfirm')} disabled={a.busy || !reason.trim()} onPress={() => void decide(i.id, false)} />
                  <Button kind="ghost" label={tr('common.cancel')} onPress={() => setRejecting(null)} />
                </>
              ) : (
                <>
                  <Button testID="approval-approve" kind={i.id === images[0]!.id ? 'primary' : 'secondary'} label={tr('content.approval.approve')} disabled={a.busy || (i.kind === 'video' && i.status === 'pending')} onPress={() => void decide(i.id, true)} />
                  <Button testID="approval-reject" kind="secondary" label={tr('content.approval.reject')} disabled={a.busy} onPress={() => (setReason(''), setRejecting(i.id))} />
                </>
              )}
            </View>
          </Card>
        ))}
        {a.error ? (
          <Text testID="approval-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {a.error}
          </Text>
        ) : null}
      </View>
    </Section>
  );
}
