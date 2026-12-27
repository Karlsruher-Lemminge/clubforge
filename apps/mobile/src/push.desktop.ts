/**
 * Desktop-App: Mitteilungen über das Push-Gateway (SPEC-desktop § 2.2/3). Die Hülle legt je Verein einen Endpunkt beim
 * Gateway an, hält die Verbindung und zeigt die Mitteilung; hier wird der Endpunkt beim Verein eingetragen wie ein
 * Browser-Abo (`POST /api/v1/me/push-subscriptions`). Mitteilungen sind am Desktop Pflicht: Nach der Anmeldung schaltet
 * `ensurePush` sie ein, solange die Person sie für diesen Verein nicht selbst ausgeschaltet hat.
 */
import { type ClubManifest, msg, MsgError } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import { desktopPlatform } from './auth/auth.desktop';
import { onNotificationOpen, type OpenRequest, pushBridge } from './desktop/bridge';
import type { PushDevice, PushSupport } from './push-types';

export type { PushDevice, PushSupport };

/** Aktiver Verein; setzt `bindPushClub` (Sitzung). Die Funktionen unten haben wie im Web keinen Vereins-Parameter. */
let active: { host: string; manifest: ClubManifest | null } | null = null;
const offKey = (host: string) => `cf-desktop-push-off.${host}`;

export function bindPushClub(host: string, manifest: ClubManifest | null): void {
  active = { host, manifest };
}

const DEVICE_NAMES: Record<string, string> = { macos: 'clubforge Desktop (macOS)', windows: 'clubforge Desktop (Windows)' };

/** Ohne Gateway beim Verein gibt es am Desktop keine Mitteilungen: kein Schalter, der nichts kann. */
export function pushSupport(): PushSupport {
  return active?.manifest?.endpoints.push_gateway ? 'ok' : 'unsupported';
}

export function notificationPermission(): NotificationPermission {
  return 'granted'; // die Hülle zeigt Mitteilungen selbst; die Erlaubnis des Systems fragt sie beim ersten Mal ab
}

export async function thisBrowserEndpoint(): Promise<string | null> {
  return active ? pushBridge.endpoint(active.host).catch(() => null) : null;
}

function setOff(host: string, off: boolean) {
  try {
    if (off) window.localStorage.setItem(offKey(host), '1');
    else window.localStorage.removeItem(offKey(host));
  } catch {
    /* ohne Speicher gilt beim nächsten Start wieder „an“ */
  }
}

function isOff(host: string): boolean {
  try {
    return window.localStorage.getItem(offKey(host)) === '1';
  } catch {
    return false;
  }
}

/** Endpunkt beim Gateway (idempotent) und Abo beim Verein; fehlt das Abo beim Verein (dort gelöscht), neu eintragen. */
async function register(auth: AuthClient): Promise<void> {
  const gateway = active?.manifest?.endpoints.push_gateway;
  if (!active || !gateway) throw new MsgError(msg('profile.devices.unsupported'));
  const { public_key } = await auth.apiGet<{ public_key: string }>('/api/v1/push/vapid-key');
  const sub = await pushBridge.register(active.host, active.manifest?.club.name ?? active.host, gateway, public_key);
  const devices = await listDevices(auth);
  if (devices.some((d) => d.endpoint === sub.endpoint)) return;
  await auth.apiSend('POST', '/api/v1/me/push-subscriptions', {
    endpoint: sub.endpoint,
    keys: sub.keys,
    device_name: DEVICE_NAMES[desktopPlatform()] ?? 'clubforge Desktop',
  });
}

export async function enablePush(auth: AuthClient): Promise<void> {
  if (active) setOff(active.host, false);
  await register(auth);
}

export async function disablePush(auth: AuthClient, devices: PushDevice[]): Promise<void> {
  if (!active) return;
  setOff(active.host, true);
  const endpoint = await pushBridge.unregister(active.host).catch(() => null);
  const mine = endpoint ? devices.find((d) => d.endpoint === endpoint) : undefined;
  if (mine) await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${mine.id}`);
}

/** Beim Abmelden: Dieses Gerät bekommt danach keine Mitteilungen mehr für das Konto (Endpunkt beim Gateway weg). */
export async function leavePush(auth: AuthClient, host: string): Promise<void> {
  const endpoint = await pushBridge.unregister(host).catch(() => null);
  if (!endpoint) return;
  const mine = (await listDevices(auth).catch(() => [] as PushDevice[])).find((d) => d.endpoint === endpoint);
  if (mine) await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${mine.id}`).catch(() => undefined);
}

/** Nach der Anmeldung bzw. beim Start: Mitteilungen einschalten, falls nicht abgewählt und der Verein ein Gateway hat. */
export async function ensurePush(auth: AuthClient): Promise<void> {
  if (!active?.manifest?.endpoints.push_gateway || isOff(active.host)) return;
  await register(auth);
}

/** Vereine, die man einmal öffnen muss, damit wieder Mitteilungen kommen; die Desktop-App erkennt das noch nicht. */
export const stalePush = async (_hosts: readonly string[]): Promise<string[]> => [];

export const listDevices = (auth: AuthClient): Promise<PushDevice[]> => auth.apiGet<PushDevice[]>('/api/v1/me/push-subscriptions');

export async function removeDevice(auth: AuthClient, id: string): Promise<void> {
  await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${id}`);
}

// Klick auf eine Mitteilung eines anderen Vereins: erst wechseln (`onSwitch`), dann nach dem Aufbau der neuen Sitzung
// zum Ziel (das neue `listenForOpen` holt es ab)
let pendingOpen: OpenRequest | null = null;
let switchClub: ((host: string) => void) | null = null;

export function onClubSwitchRequest(fn: (host: string) => void): () => void {
  switchClub = fn;
  return () => {
    if (switchClub === fn) switchClub = null;
  };
}

const safePath = (url: string) => /^\/(?![/\\])/.test(url);

export function listenForOpen(onUrl: (url: string) => void): () => void {
  if (pendingOpen && active && pendingOpen.host === active.host) {
    const url = pendingOpen.url;
    pendingOpen = null;
    if (safePath(url)) onUrl(url);
  }
  return onNotificationOpen((req) => {
    if (!safePath(req.url)) return;
    if (active && req.host === active.host) onUrl(req.url);
    else if (switchClub) {
      pendingOpen = req;
      switchClub(req.host);
    }
  });
}
