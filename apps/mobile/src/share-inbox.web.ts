/**
 * Ablage für Geteiltes (Web): Der Service Worker nimmt es an (public/sw.js, `share_target` im Web-Manifest) und legt es in
 * einen eigenen Cache. Die Adresse der Seite nennt die Kennung, sie übersteht auch die Anmeldung.
 */
import { parseShareMeta, sharedText } from '@clubforge/core';

import type { SharedContent } from './share';

const CACHE = 'cf-share';
const key = (id: string, part: string | number) => `/share/${id}/${part}`;

const open = async (): Promise<Cache | null> => (typeof caches === 'undefined' ? null : caches.open(CACHE).catch(() => null));

export async function loadShare(id: string): Promise<SharedContent | null> {
  const cache = await open();
  if (!cache) return null;
  const meta = parseShareMeta(await (await cache.match(key(id, 'meta'), { ignoreSearch: true }))?.json().catch(() => null), Date.now());
  if (!meta) {
    discardShare(id); // abgelaufen oder unlesbar
    return null;
  }
  const files = await Promise.all(
    meta.files.map(async (f, i) => {
      const blob = f.stored ? await (await cache.match(key(id, i)))?.blob().catch(() => undefined) : undefined;
      const file = blob && new File([blob], f.name, { type: f.type });
      return { ...f, stored: !!file, picked: file ? { name: f.name, size: file.size, type: f.type, file } : null };
    }),
  );
  return { id: meta.id, text: sharedText(meta), files };
}

async function remove(match: (path: string) => boolean): Promise<void> {
  const cache = await open();
  const keys = (await cache?.keys()) ?? [];
  await Promise.all(keys.filter((r) => match(new URL(r.url).pathname)).map((r) => cache!.delete(r)));
}

export const discardShare = (id: string): void => void remove((p) => p.startsWith(key(id, ''))).catch(() => undefined);

/** Im Web fragt nur die Adresse nach dem Inhalt, ein Neustart also nie. */
export const settleShare = (_id: string): void => undefined;

const OWNER = 'cf-share-owner';
/** Endet die Sitzung von allein, bleibt Geteiltes für diese Person liegen. `localStorage`, weil die Anmeldung die Seite verlässt. */
export const keepSharesFor = (member: string): void => {
  try {
    localStorage.setItem(OWNER, member);
  } catch {
    void clearShares(); // Speicher gesperrt: lieber weg als bei jemand anderem
  }
};

/** Nach der Anmeldung: Gehört das Geteilte jemand anderem, ist es weg, bevor die Seite es lesen kann. */
export async function claimShares(member: string, before: string | null): Promise<void> {
  let owner = before;
  try {
    owner = localStorage.getItem(OWNER) ?? before;
    localStorage.removeItem(OWNER);
  } catch {
    // Speicher gesperrt
  }
  if (owner && owner !== member) await clearShares();
}

/** Beim Abmelden: Die nächste Person soll nichts davon sehen. */
export const clearShares = async (): Promise<void> => {
  if (typeof caches !== 'undefined') await caches.delete(CACHE).catch(() => undefined);
};

/** Im Web öffnet der Browser die Seite selbst. */
export const listenForShare = (_onShare: (id: string) => void): (() => void) => () => undefined;
