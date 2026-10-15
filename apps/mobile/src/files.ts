/**
 * Dateien (F-CHAT-03 AK7, F-EVT-10, F-MEM-04): Hochladen und Abruf-URLs. Beides nur online, ohne Command-Queue; das
 * Anhängen an einen Besitzer ist dagegen ein Command (`addAttachments` in core).
 *
 * Abruf-URLs sind 5 Minuten gültig und brauchen keinen Header. Der Cache hält sie je Anhang und Variante bis kurz
 * vor Ablauf, gleichzeitige Anfragen teilen sich eine Antwort.
 */
import { ACCEPT_ALL, type FileVariant, type UploadResult, uploadErrorText } from '@clubforge/core';
import { Linking, Platform } from 'react-native';

import type { AuthClient } from './auth/types';
import { ApiError } from './auth/types';

const SAFETY_MS = 20_000;
const cache = new Map<string, { url: string; expiresAt: number }>();
const inflight = new Map<string, Promise<string>>();

/** Abruf-URL eines Anhangs; `download` liefert eine URL mit Dateiname zum Herunterladen (wird nicht zwischengespeichert). */
export function fileUrl(auth: AuthClient, attachmentId: string, variant: FileVariant, download = false): Promise<string> {
  const key = `${attachmentId}/${variant}/${download ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt - SAFETY_MS > Date.now()) return Promise.resolve(hit.url);
  const running = inflight.get(key);
  if (running) return running;
  const p = auth
    .apiGet<{ url: string; expires_at: string }>(`/api/v1/files/${attachmentId}/url?variant=${variant}&download=${download ? 1 : 0}`)
    .then((r) => {
      if (!download) cache.set(key, { url: r.url, expiresAt: Date.parse(r.expires_at) || Date.now() + 5 * 60_000 });
      return r.url;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Nur für Tests und Vereinswechsel */
export const clearFileUrlCache = () => cache.clear();

/** Lädt eine Datei hoch (roher Body, kein multipart). Wirft `ApiError` (Status 0 = keine Verbindung). */
export async function uploadFile(auth: AuthClient, file: File, purpose: 'attachment' | 'avatar'): Promise<UploadResult> {
  let res: Response;
  try {
    res = await fetch(`${auth.apiBase}/api/v1/files?name=${encodeURIComponent(file.name)}&purpose=${purpose}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type || 'application/octet-stream', ...(await auth.headers()) },
      body: file,
    });
  } catch {
    throw new ApiError(0);
  }
  if (!res.ok) {
    const p = (await res.json().catch(() => null)) as { code?: string; detail?: string } | null;
    throw new ApiError(res.status, p?.code, p?.detail || undefined);
  }
  return (await res.json()) as UploadResult;
}

/** Text für einen fehlgeschlagenen Upload. */
export function uploadFailure(e: unknown): string {
  return e instanceof ApiError ? uploadErrorText(e.code, e.status) : uploadErrorText(undefined, 0);
}

/** Dateiauswahl gibt es vorerst nur im Web; native Apps folgen (Dokument- und Bildauswahl brauchen neue Pakete). */
export const canPickFiles = Platform.OS === 'web' && typeof document !== 'undefined';

/**
 * Öffnet den Dateidialog des Browsers über ein dynamisch angelegtes `<input type="file">` (so lässt es sich in E2E-Tests
 * über das `filechooser`-Ereignis bedienen). Bei Abbruch kommt eine leere Liste.
 */
export function pickFiles(opts: { accept?: string; multiple?: boolean } = {}): Promise<File[]> {
  if (!canPickFiles) return Promise.resolve([]);
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = opts.accept ?? ACCEPT_ALL;
    input.multiple = opts.multiple ?? true;
    input.style.display = 'none';
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

/** Herunterladen: Web über einen Anker (die URL liefert `Content-Disposition: attachment`), nativ im System. */
export async function openUrl(url: string): Promise<void> {
  if (Platform.OS === 'web') {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  await Linking.openURL(url);
}
