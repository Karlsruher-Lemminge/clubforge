import { Q_GROUP_IMAGES, Q_MEMBER_PHOTOS, Q_NEWS_THUMBS } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { type ReactNode, useCallback, useMemo } from 'react';

import { type AttachmentsCtx, AttachmentsContext } from './attachment-context';
import { useModule } from './club-config';
import { fileUrl, linkImageUrl } from './files';
import { useMe, useSession } from './session';

/** Innerhalb einer angemeldeten Sitzung (braucht die lokale Datenbank). */
export function AttachmentsProvider({ children }: { children: ReactNode }) {
  const { auth } = useSession();
  const photos = useQuery<{ member_id: string; id: string }>(Q_MEMBER_PHOTOS, [useMe()]);
  const groups = useQuery<{ rudel_id: string; id: string }>(Q_GROUP_IMAGES, [useMe()]);
  const thumbs = useQuery<{ news_post_id: string; id: string }>(Q_NEWS_THUMBS, [useMe()]);
  const getUrl = useCallback<AttachmentsCtx['getUrl']>((id, variant, download) => fileUrl(auth, id, variant, download), [auth]);
  const getLinkImage = useCallback<AttachmentsCtx['getLinkImage']>((id, image) => linkImageUrl(auth, id, image), [auth]);
  // Server kann Anhänge (S3) und das Modul ist im Verein eingeschaltet (Verwaltung › Module)
  const enabled = useModule('attachments');
  const avatars = useMemo(() => {
    // Mehrere Zeilen je Mitglied (Ersetzen noch nicht synchron): das neueste gewinnt, sortiert nach created_at
    const m = new Map<string, string>();
    for (const r of photos.data) m.set(r.member_id, r.id);
    return m;
  }, [photos.data]);
  const groupImages = useMemo(() => new Map(groups.data.map((r) => [r.rudel_id, r.id])), [groups.data]);
  const thumbMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of thumbs.data) if (!m.has(r.news_post_id)) m.set(r.news_post_id, r.id);
    return m;
  }, [thumbs.data]);
  const value = useMemo<AttachmentsCtx>(() => ({ enabled, avatars, groupImages, thumbs: thumbMap, getUrl, getLinkImage }), [enabled, avatars, groupImages, thumbMap, getUrl, getLinkImage]);
  return <AttachmentsContext.Provider value={value}>{children}</AttachmentsContext.Provider>;
}
