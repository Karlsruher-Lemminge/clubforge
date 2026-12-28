/**
 * Vereins-App teilen: in den Chat ihrer Gruppe, in einen anderen Chat oder als Link. Text und Link kommen als Entwurf in den
 * Chat, gesendet wird erst dort. Derselbe Dialog für den Knopf im Kopf und für `ui.share` eines Plugins.
 */
import { activeMute, chatWriteBlock, fmtTerms, pluginPagePath } from '@clubforge/core';
import { router } from 'expo-router';
import { useState } from 'react';
import { Platform, Share } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useChats, useChatWrite, useMySanctions } from '../data';
import { useI18n } from '../i18n';
import { useOwnOrigin } from '../own-origin';
import { useMe } from '../session';
import { handOver, offerText } from '../share';
import { FS } from '../ui/fonts';
import { ExternalLink, MessageCircle, Users } from '../ui/icons';
import { Group, ListRow, Muted, Text } from '../ui/kit';
import { Sheet } from '../ui/sheet';
import { useTheme } from '../ui/theme';

export interface AppToShare {
  slug: string;
  page: string;
  target?: string;
  /** Vorschlag des Plugins für die Nachricht */
  text?: string;
  /** Gruppe, der das Plugin gehört */
  group?: { id: string; name: string } | null;
}

export function ShareAppSheet({ app, onClose }: { app: AppToShare; onClose: (shared: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const origin = useOwnOrigin();
  const { data: chats } = useChats();
  const write = useChatWrite();
  const sanctions = useMySanctions();
  const [note, setNote] = useState<string | null>(null);
  const link = `${origin ?? ''}${pluginPagePath(app.slug, app.page, app.target)}`;
  const text = app.text ? `${app.text}\n${link}` : link;

  const channel = app.group && chats.find((c) => c.kind === 'channel' && c.rudel_id === app.group!.id);
  const may = channel && write.byId.get(channel.id);
  const own = channel && may && !chatWriteBlock(may, me) && !activeMute(sanctions, channel.rudel_id) ? channel : null;

  const into = (chat: string) => {
    handOver(chat, offerText(text), text, []);
    onClose(true);
    router.push(`/chats/${chat}` as never);
  };
  const elsewhere = () => {
    const id = offerText(text);
    onClose(true);
    router.push(`/share?id=${id}` as never);
  };
  const outside = async () => {
    if (Platform.OS !== 'web') return void (await Share.share(Platform.OS === 'ios' ? { url: link } : { message: link }).catch(() => undefined));
    const done = await navigator.clipboard?.writeText(link).then(() => true, () => false);
    setNote(tr(done ? 'plugins.share.copied' : 'plugins.share.copyFailed'));
  };
  return (
    <Sheet testID="plugin-share-sheet" onClose={() => onClose(false)} title={tr('plugins.share.open')} background={t.bg}>
      <Group>
        {own ? <ListRow testID="plugin-share-group" icon={Users} title={app.group!.name} subtitle={fmtTerms(tr('plugins.share.ofGroup'), g, terms)} onPress={() => into(own.id)} /> : null}
        <ListRow testID="plugin-share-other" icon={MessageCircle} title={tr(own ? 'plugins.share.other' : 'plugins.share.chat')} onPress={elsewhere} />
        <ListRow testID="plugin-share-link" icon={ExternalLink} title={tr(Platform.OS === 'web' ? 'plugins.share.copy' : 'plugins.share.send')} chevron={false} onPress={() => void outside()} />
      </Group>
      <Muted>{tr('plugins.share.hint')}</Muted>
      {note ? (
        <Text testID="plugin-share-note" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: t.text }}>
          {note}
        </Text>
      ) : null}
    </Sheet>
  );
}
