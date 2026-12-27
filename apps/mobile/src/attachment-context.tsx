/**
 * Gemeinsamer Zustand für Anhänge: ob der Server sie annimmt, Profil-, Gruppen- und Neuigkeiten-Vorschaubilder als Karten
 * (eine Abfrage für alle Avatare in Listen) und die Abruf-URLs. Ohne Provider (z. B. vor der Anmeldung) gibt es keine
 * Bilder; `Avatar` fällt dann auf die Initialen zurück (F-MEM-04 AK2).
 */
import type { FileVariant } from '@clubforge/core';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';

export interface AttachmentsCtx {
  /** Manifest `attachments`: false = Knöpfe ausblenden, vorhandene Anhänge bleiben sichtbar */
  enabled: boolean;
  /** Mitglied → Anhang-ID des Profilbilds */
  avatars: ReadonlyMap<string, string>;
  /** Gruppe → Anhang-ID ihres eigenen Bildes */
  groupImages: ReadonlyMap<string, string>;
  /** Neuigkeit → Anhang-ID des ersten Bildes */
  thumbs: ReadonlyMap<string, string>;
  getUrl(attachmentId: string, variant: FileVariant, download?: boolean): Promise<string>;
  /** Bild einer Linkvorschau */
  getLinkImage(messageId: string, image: string): Promise<string>;
}

export const AttachmentsContext = createContext<AttachmentsCtx | null>(null);

/** Dürfen Dateien angehängt werden (Server nimmt sie an)? */
export const useAttachmentsEnabled = (): boolean => useContext(AttachmentsContext)?.enabled ?? false;

export const useMemberPhoto = (memberId?: string | null): string | null => {
  const ctx = useContext(AttachmentsContext);
  return (memberId && ctx?.avatars.get(memberId)) || null;
};

export const useGroupImage = (rudelId?: string | null): string | null => {
  const ctx = useContext(AttachmentsContext);
  return (rudelId && ctx?.groupImages.get(rudelId)) || null;
};

export const useNewsThumb = (postId: string): string | null => useContext(AttachmentsContext)?.thumbs.get(postId) ?? null;

export const useGetFileUrl = () => useContext(AttachmentsContext)?.getUrl ?? null;

/**
 * Abruf-URL eines Anhangs. Ein frisch angehängter Anhang ist beim Server oft erst nach dem Command bekannt: wenige
 * Wiederholungen, bevor `failed` meldet.
 */
export function useFileUrl(attachmentId: string | null | undefined, variant: FileVariant): { url: string | null; failed: boolean } {
  const getUrl = useGetFileUrl();
  const load = useMemo(() => (attachmentId && getUrl ? () => getUrl(attachmentId, variant) : null), [attachmentId, variant, getUrl]);
  return useSignedUrl(attachmentId ? `${attachmentId}/${variant}` : null, load);
}

/** Bild einer Linkvorschau; ohne Bild oder ohne Verbindung `url: null`. */
export function useLinkImage(messageId: string, image: string | undefined): string | null {
  const get = useContext(AttachmentsContext)?.getLinkImage;
  const load = useMemo(() => (image && get ? () => get(messageId, image) : null), [messageId, image, get]);
  return useSignedUrl(image ? `${messageId}/${image}` : null, load).url;
}

function useSignedUrl(key: string | null, load: (() => Promise<string>) | null): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ key: string; url: string | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!load || !key) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const run = () =>
      load()
        .then((url) => live && setState({ key, url, failed: false }))
        .catch(() => {
          if (!live) return;
          if (++attempt <= 4) timer = setTimeout(run, 1500 * attempt);
          else setState({ key, url: null, failed: true });
        });
    run();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [load, key]);
  return state && state.key === key ? { url: state.url, failed: state.failed } : { url: null, failed: false };
}
