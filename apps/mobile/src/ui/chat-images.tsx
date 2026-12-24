/**
 * Bilder einer Unterhaltung für die Großansicht: die auf dem Gerät (90 Tage), die der Chat schon nachgeladen hat, und am
 * ältesten Bild weitere vom Server. Hängt im Chat, solange die Großansicht offen ist, sonst kostete jede neue Nachricht
 * diese Abfrage mit.
 */
import { conversationImages, type ImageMessage, Q_IMAGE_MESSAGES } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { AttachmentRow } from '../attachments';
import { useReportedTargets } from '../data';
import { useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import type { ImageList } from './image-viewer';

type Loaded = ImageMessage & { attachments?: AttachmentRow[] };

const PAGE = 20;

export function ChatImages({
  list,
  conversationId,
  older,
  attachments,
  blocked,
  reported,
  revealed,
  goTo,
}: {
  list: ImageList;
  conversationId: string;
  /** Vom Chat nachgeladene Nachrichten; sie schließen lückenlos an die auf dem Gerät an */
  older: Loaded[];
  attachments: ReadonlyMap<string, AttachmentRow[]>;
  blocked: ReadonlySet<string>;
  reported: ReadonlySet<string>;
  revealed: Readonly<Record<string, boolean>>;
  goTo: (messageId: string) => void;
}) {
  const me = useMe();
  const { auth } = useSession();
  const { t: tr } = useI18n();
  const { data: local, isLoading } = useQuery<Loaded>(Q_IMAGE_MESSAGES, [conversationId]);
  const reportedImages = useReportedTargets('attachment');
  const [pages, setPages] = useState<Loaded[]>([]);
  const [state, setState] = useState<'none' | 'idle' | 'loading' | 'offline'>('idle');

  const known = useMemo(() => [...local, ...older, ...pages], [local, older, pages]);
  const loadOlder = useCallback(() => {
    const oldest = known.reduce<Loaded | null>((a, m) => (!a || m.created_at < a.created_at || (m.created_at === a.created_at && m.id < a.id) ? m : a), null);
    if (!oldest) return;
    setState('loading');
    const q = new URLSearchParams({ images: 'true', limit: String(PAGE), before: oldest.created_at, before_id: oldest.id });
    auth
      .apiGet<{ messages: Loaded[]; has_more: boolean }>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/messages?${q}`)
      .then((r) => {
        setPages((cur) => [...cur, ...r.messages]);
        setState(r.has_more ? 'idle' : 'none');
      })
      .catch(() => setState('offline'));
  }, [auth, conversationId, known]);

  useEffect(() => {
    if (isLoading) return;
    const images = conversationImages(known, (m) => attachments.get(m.id) ?? m.attachments, { me, now: new Date().toISOString(), blocked, reported, reportedImages, revealed }).map(({ message, image }) => ({
      att: image,
      from: { messageId: message.id, name: message.display_name ?? tr('chat.message.unknown'), at: message.created_at },
    }));
    list.set({ images, older: state, loadOlder, goTo });
  }, [list, isLoading, known, attachments, me, blocked, reported, reportedImages, revealed, state, loadOlder, goTo, tr]);
  useEffect(() => () => list.set(null), [list]);
  return null;
}
