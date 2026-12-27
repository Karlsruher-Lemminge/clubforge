/**
 * Ablage für Geteiltes auf dem Handy: ein Ordner je Vorgang mit `meta.json` und den Dateien. Android schreibt sie in den
 * Cache-Ordner der App (plugins/share/ShareActivity.kt), iOS in den der App-Gruppe (plugins/share/ShareViewController.swift).
 * Danach holen beide nur die App nach vorn; ob etwas da ist, sagt allein die Ablage. So geht auch nichts verloren, wenn erst
 * noch jemand sich anmelden muss.
 */
import { isShareSignal, parseShareMeta, SHARE_TTL_MS, type ShareMeta, sharedText } from '@clubforge/core';
import { Directory, File, Paths } from 'expo-file-system';
import { AppState, Linking } from 'react-native';

import type { SharedContent } from './share';
import { isShareInUse } from './share';

/** Was hier gebraucht wird; `tsc` löst die Web-Fassung des Pakets auf, der diese Methoden fehlen. */
interface Entry {
  readonly uri: string;
  readonly name: string;
  readonly exists: boolean;
  delete(): void;
  list(): Entry[];
  textSync(): string;
  create(): void;
  write(text: string): void;
}

const folder = (...parts: unknown[]) => new Directory(...(parts as [string])) as unknown as Entry;
const inside = (dir: Entry, name: string) => new File(dir.uri, name) as unknown as Entry;

function inboxes(): Entry[] {
  const groups = Object.values((Paths as unknown as { appleSharedContainers: Record<string, unknown> }).appleSharedContainers ?? {});
  return [folder(Paths.cache, 'share-inbox'), ...groups.map((g) => folder(g, 'Library', 'Caches', 'share-inbox'))].filter((d) => d.exists);
}

const drop = (e: Entry) => {
  try {
    if (e.exists) e.delete();
  } catch {
    // beim nächsten Mal
  }
};

type Found = { dir: Entry; meta: ShareMeta; names: (string | null)[] };

function read(dir: Entry): Found | null {
  try {
    const raw = JSON.parse(inside(dir, 'meta.json').textSync()) as { files?: { file?: unknown }[] };
    const meta = parseShareMeta(raw, Date.now());
    if (!meta || meta.id !== dir.name) return null;
    return { dir, meta, names: meta.files.map((_, i) => /^\d{1,2}(\.[a-z0-9]{1,8})?$/.exec(String(raw.files?.[i]?.file ?? ''))?.[0] ?? null) };
  } catch {
    return null;
  }
}

/** Neuester Vorgang. Ältere und kaputte gehen weg; was noch geschrieben wird (`.tmp`), erst nach Ablauf der Frist. */
function newest(): Found | null {
  let best: Found | null = null;
  for (const box of inboxes()) {
    for (const dir of box.list()) {
      const tmp = dir.name.endsWith('.tmp');
      if (tmp && Math.abs(Date.now() - Number.parseInt(dir.name, 10)) < SHARE_TTL_MS) continue;
      const found = tmp ? null : read(dir);
      if (!found) {
        if (!isShareInUse(dir.name)) drop(dir);
      }
      else if (!best || found.meta.at > best.meta.at) {
        if (best && !isShareInUse(best.meta.id)) drop(best.dir);
        best = found;
      } else if (!isShareInUse(found.meta.id)) drop(dir);
    }
  }
  return best;
}

function safely<T>(run: () => T, otherwise: T): T {
  try {
    return run();
  } catch {
    return otherwise;
  }
}

export function loadShare(id: string): Promise<SharedContent | null> {
  const found = safely(newest, null);
  if (found?.meta.id !== id) return Promise.resolve(null);
  const { dir, meta, names } = found!;
  const files = meta.files.map((f, i) => {
    const file = f.stored && names[i] ? inside(dir, names[i]) : null;
    const there = !!file?.exists;
    return { ...f, stored: there, picked: there ? { name: f.name, size: f.size, type: f.type || 'application/octet-stream', uri: file!.uri } : null };
  });
  return Promise.resolve({ id: meta.id, text: sharedText(meta), files });
}

export const discardShare = (id: string): void => safely(() => inboxes().forEach((box) => drop(folder(box.uri, id))), undefined);

/** Im Chat angekommen: Ohne `meta.json` bietet ein Neustart es nicht noch einmal an, die Dateien bleiben bis zum Senden. */
export const settleShare = (id: string): void => safely(() => inboxes().forEach((box) => drop(inside(folder(box.uri, id), 'meta.json'))), undefined);

const ownerFile = () => inside(folder(Paths.cache), 'share-owner');
/** Wie im Web: Endet die Sitzung von allein, bleibt Geteiltes nur für diese Person liegen, auch über einen Neustart. */
export const keepSharesFor = (member: string): void => {
  try {
    const f = ownerFile();
    if (!f.exists) f.create();
    f.write(member);
  } catch {
    void clearShares();
  }
};

export async function claimShares(member: string, before: string | null): Promise<void> {
  const owner = safely(() => {
    const f = ownerFile();
    if (!f.exists) return null;
    const who = f.textSync();
    f.delete();
    return who;
  }, null) || before;
  if (owner && owner !== member) await clearShares();
}

export const clearShares = async (): Promise<void> => safely(() => inboxes().forEach(drop), undefined);

/** Meldet Neues beim Start, bei der Rückkehr in die App und auf das Zeichen der Teilen-Erweiterung, jeden Vorgang einmal. */
export function listenForShare(onShare: (id: string) => void): () => void {
  let last: string | null = null;
  const check = () => {
    const id = safely(newest, null)?.meta.id;
    if (!id || id === last || isShareInUse(id)) return;
    last = id;
    onShare(id);
  };
  check();
  const subs = [AppState.addEventListener('change', (s) => s === 'active' && check()), Linking.addEventListener('url', (e) => isShareSignal(e.url) && check())];
  return () => subs.forEach((s) => s.remove());
}
