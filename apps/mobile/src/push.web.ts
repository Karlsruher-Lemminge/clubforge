/**
 * Web Push im Browser (F-NOT-01): Service Worker anmelden, Erlaubnis einholen, dieses Gerät beim Server eintragen.
 * Der Service Worker (public/sw.js) zeigt die Benachrichtigung und öffnet beim Tippen die Ziel-Seite.
 */
import { msg, MsgError } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import type { PushDevice, PushSupport } from './push-types';

export type { PushDevice, PushSupport };

const SW_URL = '/sw.js';

export function pushSupport(): PushSupport {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || typeof Notification === 'undefined') {
    // iPhone/iPad: Web Push gibt es nur, wenn die Seite zum Home-Bildschirm hinzugefügt wurde
    return /iPhone|iPad/.test(navigator.userAgent ?? '') ? 'needs-install' : 'unsupported';
  }
  return 'PushManager' in window ? 'ok' : 'unsupported';
}

export function notificationPermission(): NotificationPermission {
  return typeof Notification === 'undefined' ? 'denied' : Notification.permission;
}

async function registration(create: boolean): Promise<ServiceWorkerRegistration | null> {
  if (pushSupport() !== 'ok') return null;
  const reg = (await navigator.serviceWorker.getRegistration(SW_URL)) ?? (create ? await navigator.serviceWorker.register(SW_URL) : null);
  if (reg && create) await navigator.serviceWorker.ready;
  return reg;
}

/** Endpunkt dieses Browsers, falls er für Push angemeldet ist (ohne etwas anzulegen). */
export async function thisBrowserEndpoint(): Promise<string | null> {
  try {
    const sub = await (await registration(false))?.pushManager.getSubscription();
    return sub?.endpoint ?? null;
  } catch {
    return null;
  }
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Push in diesem Browser einschalten. Muss aus einem Tippen heraus aufgerufen werden (Erlaubnis-Abfrage). */
export async function enablePush(auth: AuthClient): Promise<void> {
  if (pushSupport() !== 'ok') throw new MsgError(msg('profile.devices.unsupported'));
  // Zuerst fragen: Safari verlangt, dass die Abfrage direkt auf das Tippen folgt
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new MsgError(msg('profile.devices.notAllowed'));
  const reg = await registration(true);
  if (!reg) throw new MsgError(msg('profile.devices.worker'));
  const { public_key } = await auth.apiGet<{ public_key: string }>('/api/v1/push/vapid-key');
  const applicationServerKey = keyBytes(public_key);
  let sub = await reg.pushManager.getSubscription();
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  } catch (e) {
    // Abo mit anderem Server-Schlüssel (z. B. nach Neuinstallation): altes verwerfen und neu anlegen
    if (!(e instanceof DOMException) || e.name !== 'InvalidStateError') throw e;
    await (await reg.pushManager.getSubscription())?.unsubscribe();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  }
  await auth.apiSend('POST', '/api/v1/me/push-subscriptions', sub.toJSON());
}

/** Push in diesem Browser ausschalten: beim Server austragen und das Abo im Browser beenden. */
export async function disablePush(auth: AuthClient, devices: PushDevice[]): Promise<void> {
  const sub = await (await registration(false))?.pushManager.getSubscription();
  if (!sub) return;
  const mine = devices.find((d) => d.endpoint === sub.endpoint);
  if (mine) await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${mine.id}`);
  await sub.unsubscribe();
}

/**
 * Beim Abmelden und wenn die Sitzung schon beendet ist: Dieser Browser bekommt danach keine Push mehr für das Konto
 * (gemeinsam genutzte Geräte). Das Abo im Browser endet auch, wenn der Server nicht mehr antwortet; er löscht seine
 * Zeile dann beim nächsten Versand (410).
 */
export async function leavePush(auth: AuthClient, _host: string): Promise<void> {
  const sub = await (await registration(false))?.pushManager.getSubscription();
  if (!sub) return;
  const mine = (await listDevices(auth).catch(() => [] as PushDevice[])).find((d) => d.endpoint === sub.endpoint);
  if (mine) await removeDevice(auth, mine.id).catch(() => undefined);
  await sub.unsubscribe();
}

/** Vereine, die man einmal öffnen muss, damit wieder Mitteilungen kommen; im Browser gibt es nur einen Verein. */
export const stalePush = async (_hosts: readonly string[]): Promise<string[]> => [];

export const listDevices = (auth: AuthClient): Promise<PushDevice[]> => auth.apiGet<PushDevice[]>('/api/v1/me/push-subscriptions');

export async function removeDevice(auth: AuthClient, id: string): Promise<void> {
  await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${id}`);
}

/** Tippen auf eine Benachrichtigung bei geöffneter App: der Service Worker meldet die Ziel-Seite, die App wechselt dorthin. */
export function listenForOpen(onUrl: (url: string) => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const handler = (e: MessageEvent) => {
    const url: unknown = e.data?.url;
    // Nur Pfade dieser App; `//host` und `/\host` wären protokollrelative fremde Adressen
    if (e.data?.type === 'cf-open' && typeof url === 'string' && /^\/(?![/\\])/.test(url)) onUrl(url);
  };
  navigator.serviceWorker.addEventListener('message', handler);
  return () => navigator.serviceWorker.removeEventListener('message', handler);
}
