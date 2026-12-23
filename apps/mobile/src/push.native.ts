/**
 * Mitteilungen in der App über das Push-Gateway (Push § 2.3). Den Ablauf hält core (`native-push.ts`), Schlüssel und
 * Anzeige das Modul `push-crypto`; hier Erlaubnis, Token und das Antippen. Ohne passenden Weg im Manifest des Vereins
 * meldet `pushSupport` `unsupported`, und die Oberfläche zeigt nichts davon.
 */
import { type ClubManifest, createNativePush, msg, MsgError, openTarget, type PushClub, type PushInstance } from '@clubforge/core';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import PushCrypto, { type OpenRequest } from '../modules/push-crypto';
import { ApiError, type AuthClient } from './auth/types';
import type { PushDevice, PushSupport } from './push-types';

export type { PushDevice, PushSupport };

const IOS = Platform.OS === 'ios';
const SECURE = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Ohne Verbindung meldet sich Apple gar nicht; dann beim nächsten Start erneut. */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const push = createNativePush({
  platform: IOS ? 'ios' : 'android',
  appId: (IOS ? Constants.expoConfig?.ios?.bundleIdentifier : Constants.expoConfig?.android?.package) ?? '',
  available: () => PushCrypto.isAvailable(),
  environment: () => PushCrypto.environment(),
  token: async () => String((await within(20_000, Notifications.getDevicePushTokenAsync())).data),
  async request(method, url, { token, body } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10_000);
    try {
      const res = await fetch(url, {
        method,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    } finally {
      clearTimeout(timer);
    }
  },
  store: {
    get: (k) => SecureStore.getItemAsync(k),
    set: (k, v) => SecureStore.setItemAsync(k, v, SECURE),
    remove: (k) => SecureStore.deleteItemAsync(k),
  },
  keys: PushCrypto,
});

/** Aktiver Verein; setzt `bindPushClub`. Die Funktionen unten haben wie im Web keinen Vereins-Parameter. */
let active: PushClub | null = null;

export function bindPushClub(host: string, manifest: ClubManifest | null): void {
  active = {
    host,
    name: manifest?.club.name ?? host,
    gateway: manifest?.endpoints.push_gateway ?? null,
    transports: manifest?.push_gateway_transports ?? [],
  };
}

function deviceName(): string {
  if (Platform.OS === 'ios') return Platform.isPad ? 'clubforge (iPad)' : 'clubforge (iPhone)';
  return 'clubforge (Android)';
}

const instance = (auth: AuthClient): PushInstance => ({
  vapidKey: async () => (await auth.apiGet<{ public_key: string }>('/api/v1/push/vapid-key')).public_key,
  list: () => listDevices(auth),
  subscribe: async (s) => {
    await auth.apiSend('POST', '/api/v1/me/push-subscriptions', { ...s, device_name: deviceName() });
  },
  unsubscribe: (id) => removeDevice(auth, id),
});

export const pushSupport = (): PushSupport => (active && push.support(active) === 'ok' ? 'ok' : 'unsupported');

// Die Erlaubnis gibt es nur asynchron, die Oberfläche fragt sie beim Zeichnen ab
let permission: 'default' | 'denied' | 'granted' = 'default';

async function refreshPermission(): Promise<typeof permission> {
  const p = await Notifications.getPermissionsAsync();
  permission = p.granted ? 'granted' : p.canAskAgain ? 'default' : 'denied';
  return permission;
}

export const notificationPermission = () => permission;

export async function thisBrowserEndpoint(): Promise<string | null> {
  await refreshPermission().catch(() => undefined);
  // Ohne Erlaubnis zeigt das System nichts an, auch wenn der Verein das Gerät noch kennt
  return active && permission === 'granted' ? push.endpoint(active.host) : null;
}

export async function enablePush(auth: AuthClient): Promise<void> {
  const club = active;
  if (!club || push.support(club) !== 'ok') throw new MsgError(msg('profile.devices.nativeUnavailable'));
  await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
  if ((await refreshPermission()) !== 'granted') throw new MsgError(msg('profile.devices.app.denied'));
  try {
    await push.enable(club, instance(auth));
  } catch (e) {
    // Meldungen von Apple, Google und dem Gateway sind englische Technik; Fehler des Vereins übersetzt die Oberfläche
    throw e instanceof ApiError ? e : new MsgError(msg('profile.devices.app.failed'));
  }
}

export async function disablePush(auth: AuthClient, _devices: PushDevice[]): Promise<void> {
  if (active) await push.disable(active, instance(auth));
}

/** Beim Abmelden, auch offline: Schlüssel, Zähler und angezeigte Mitteilungen des Vereins sind danach weg. */
export async function leavePush(auth: AuthClient, host: string): Promise<void> {
  await push.leave({ host }, instance(auth));
}

/** Holt beim Start nach, was beim Abmelden ohne Verbindung beim Gateway liegen blieb; braucht keine Sitzung. */
export const cleanupPush = (): Promise<void> => push.cleanup();

/** Nach der Anmeldung, bei jedem Start und bei neuem Token. Fragt nie nach der Erlaubnis, das tut nur `enablePush`. */
export async function ensurePush(auth: AuthClient): Promise<void> {
  const club = active;
  if (!club || push.support(club) !== 'ok' || (await refreshPermission()) !== 'granted') return;
  await push.ensure(club, instance(auth));
}

/** Vereine, die man einmal öffnen muss, damit wieder Mitteilungen kommen. */
export const stalePush = (hosts: readonly string[]): Promise<string[]> => push.stale(hosts);

export const listDevices = (auth: AuthClient): Promise<PushDevice[]> => auth.apiGet<PushDevice[]>('/api/v1/me/push-subscriptions');

export async function removeDevice(auth: AuthClient, id: string): Promise<void> {
  await auth.apiSend('DELETE', `/api/v1/me/push-subscriptions/${id}`);
}

/** Ungelesenes eines Vereins; am Symbol steht die Summe aller Vereine (iOS). */
export const setClubBadge = (host: string, count: number): Promise<void> => PushCrypto.setBadge(host, count);

/** Neues Token von Apple oder Google, während die App läuft. iOS meldet es nach jeder Abfrage, auch unverändert. */
export function onTokenChange(fn: () => void): () => void {
  const take = (token: string) => {
    if (push.tokenChanged(token)) fn();
  };
  const sub = IOS
    ? Notifications.addPushTokenListener(({ data }) => take(String(data)))
    : PushCrypto.addListener('onToken', ({ token }) => take(token));
  return () => sub.remove();
}

// Antippen: Das Ziel wartet, bis die Oberfläche des richtigen Vereins steht (Kaltstart, Vereinswechsel, Anmeldung)
let pending: OpenRequest | null = null;
let deliver: ((url: string) => void) | null = null;

export function handleOpen(req: OpenRequest, hosts: readonly string[], switchTo: (host: string) => void): void {
  const target = openTarget(req, hosts, active?.host ?? null);
  if (!target) return;
  pending = null; // das letzte Antippen gilt
  if (target.kind === 'here' && deliver) return deliver(target.url);
  pending = req;
  if (target.kind === 'switch') switchTo(req.host);
}

export function listenForOpen(onUrl: (url: string) => void): () => void {
  deliver = onUrl;
  if (pending && pending.host === active?.host) {
    const { url } = pending;
    pending = null;
    onUrl(url);
  }
  return () => {
    if (deliver === onUrl) deliver = null;
  };
}

/** Ziel einer Mitteilung auf iOS; die Extension legt es beim Entschlüsseln ab. Der Platzhalter hat keines. */
function openOf(r: Notifications.NotificationResponse | null): OpenRequest | null {
  const trigger = r?.notification.request.trigger;
  const payload = trigger && 'payload' in trigger ? (trigger.payload as Record<string, unknown> | undefined) : undefined;
  const open = payload?.cf_open as Partial<OpenRequest> | undefined;
  return typeof open?.host === 'string' && typeof open.url === 'string' ? { host: open.host, url: open.url } : null;
}

/** Angetippte Mitteilungen, auch die, über die die App gestartet wurde. */
export function onNotificationOpen(fn: (req: OpenRequest) => void): () => void {
  if (!IOS) {
    const sub = PushCrypto.addListener('onOpen', fn);
    const first = PushCrypto.takeOpen();
    if (first) fn(first);
    return () => sub.remove();
  }
  const take = (r: Notifications.NotificationResponse | null) => {
    Notifications.clearLastNotificationResponse(); // sonst springt ein Neuaufbau der Oberfläche noch einmal
    const req = openOf(r);
    if (req) fn(req);
  };
  const sub = Notifications.addNotificationResponseReceivedListener(take);
  take(Notifications.getLastNotificationResponse());
  return () => sub.remove();
}

// Auch bei offener App anzeigen, wie am Desktop. Android zeigt über den eigenen Dienst immer an
if (IOS) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
  });
}
