/**
 * App: Anmeldung über den Server (SPEC-anmeldung, auth/broker.ts) im System-Browser bzw. per Link und Code aus der
 * Mail; die API gibt eine eigene Sitzung mit rotierendem Refresh-Token (SPEC-v2 § 3.5). Das Refresh-Token liegt im
 * Schlüsselbund (expo-secure-store). Rotation ist strikt single-flight: Eine doppelt benutzte Rotation gilt als
 * Diebstahl und beendet die Sitzung (Reuse-Detection).
 */
import { type AccessToken, clubDbFilename, diag, nativeRedirectMatches, nativeRedirectUri, ownHeaders, refreshOnce } from '@clubforge/core';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { AppState, Linking, Platform } from 'react-native';

import { pendingKey, refreshKey } from '../clubs/keys';
import { broker, type NativeSession, post } from './broker';
import { clientInfo } from './client-info';
import { loginErrorText } from './messages';
import { type AuthClient, type AuthTarget, fetchJson } from './types';

WebBrowser.maybeCompleteAuthSession();

/**
 * Android hat keine `ASWebAuthenticationSession`. Die Polyfill von expo-web-browser verlangt, dass die
 * gelieferte Adresse mit der angeforderten beginnt. Android macht aus `org.clubforge.app:/oauth/…` aber
 * `org.clubforge.app://oauth/…`, der Vergleich scheitert, die Anmeldung gilt als Abbruch. Deshalb warten
 * wir hier selbst und behandeln die Schrägstriche gleich (SPEC-plattform § 5.2). iOS bleibt bei
 * `openAuthSessionAsync`.
 */
const ANDROID_RETURN_GRACE_MS = 1500;
let androidAuthOpen = false;

async function openOnAndroid(startUrl: string, redirectUri: string): Promise<string | null> {
  if (androidAuthOpen) return null;
  androidAuthOpen = true;
  return new Promise((resolve, reject) => {
    let settled = false;
    let leftApp = false;
    let leftAt = 0;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let urlSub: { remove(): void } | null = null;
    let appSub: { remove(): void } | null = null;

    const stop = () => {
      if (grace) clearTimeout(grace);
      grace = null;
      urlSub?.remove();
      appSub?.remove();
      urlSub = null;
      appSub = null;
      androidAuthOpen = false;
    };
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      stop();
      resolve(result);
    };
    const accept = (url: string): boolean => {
      if (settled || !nativeRedirectMatches(url, redirectUri)) return false;
      finish(url);
      return true;
    };

    urlSub = Linking.addEventListener('url', ({ url }) => {
      accept(url);
    });
    appSub = AppState.addEventListener('change', (next) => {
      if (next === 'background' || next === 'inactive') {
        if (!leftApp) leftAt = Date.now();
        leftApp = true;
        if (grace) clearTimeout(grace);
        grace = null;
        return;
      }
      // Kurzes inactive/active beim Öffnen des Tabs ist noch nicht die Rückkehr.
      if (next !== 'active' || !leftApp || settled || grace || Date.now() - leftAt < 400) return;
      // Die Adresse kann knapp nach dem Vordergrund ankommen; sofort abbrechen würde sie verlieren.
      grace = setTimeout(() => {
        void (async () => {
          let initial: string | null = null;
          try {
            initial = await Linking.getInitialURL();
          } catch {
            initial = null;
          }
          if (settled) return;
          if (initial && accept(initial)) return;
          finish(null);
        })();
      }, ANDROID_RETURN_GRACE_MS);
    });

    WebBrowser.openBrowserAsync(startUrl).catch((err: unknown) => {
      if (settled) return;
      settled = true;
      stop();
      reject(err instanceof Error ? err : new Error(loginErrorText('server_unavailable')));
    });
  });
}

async function openAndWait(url: string, redirectUri: string): Promise<string | null> {
  if (Platform.OS === 'android') return openOnAndroid(url, redirectUri);
  // Ephemere Sitzung: der Dialog teilt auf iOS keine Cookies mit Safari, keine Anbieter-Sitzung bleibt zurück
  const r = await WebBrowser.openAuthSessionAsync(url, redirectUri, { preferEphemeralSession: true });
  return r.type === 'success' ? r.url : null;
}

const base64ToUrl = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Anmeldung bei genau einem Verein: eigener Schlüsselbund-Eintrag und eigene API-Adresse (`target`). */
export function createAuth(target: AuthTarget, onSessionRevoked: () => void, shown: () => string | null = () => null): AuthClient {
  const API_URL = target.apiBase;
  const REFRESH_KEY = refreshKey(target.host);
  let current: AccessToken | null = null;
  let inflight: Promise<AccessToken | null> | null = null;

  const save = async (s: NativeSession) => {
    clubDbFilename({ host: target.host, legacy_db: false }, s.member_id); // unbrauchbare Kennung: gar nicht erst merken
    await SecureStore.setItemAsync(REFRESH_KEY, s.refresh_token, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  };

  const remember = (s: NativeSession): AccessToken => {
    current = { token: s.token, expires_at: s.expires_at, member_id: s.member_id, endpoint: s.endpoint, account_delete_at: s.account_delete_at, account_blocked: s.account_blocked, second_factor: s.second_factor, second_factor_due: s.second_factor_due };
    return current;
  };

  const store = async (s: NativeSession) => {
    await save(s);
    return remember(s);
  };

  const refresh = (): Promise<AccessToken | null> => {
    inflight ??= (async () => {
      try {
        const res = await refreshOnce<NativeSession>(REFRESH_KEY, {
          read: () => SecureStore.getItemAsync(REFRESH_KEY),
          send: (raw) => post<NativeSession>(API_URL, '/api/v1/auth/refresh', { refresh_token: raw, ...clientInfo(Platform.OS) }),
          save,
          drop: () => SecureStore.deleteItemAsync(REFRESH_KEY),
        });
        if (!res) return null;
        if (res.status === 401) {
          current = null;
          onSessionRevoked();
          return null;
        }
        if (res.status !== 200) {
          diag.log('auth.refresh_failed', { status: res.status });
          throw new Error(`Refresh: ${res.status}`); // Netz/Server: später erneut
        }
        diag.log('auth.refreshed');
        return remember(res.body);
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  };

  const getToken = async () => {
    if (current && current.expires_at - Date.now() / 1000 > 60) return current;
    return refresh();
  };

  const REDIRECT = nativeRedirectUri({ host: target.host, manifest: target.manifest });
  const PENDING_KEY = pendingKey(target.host);
  const flow = broker({
    apiUrl: API_URL,
    redirectUri: REDIRECT,
    platform: Platform.OS,
    randomBytes: (n) => Crypto.getRandomBytes(n),
    sha256: async (text) =>
      base64ToUrl(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, { encoding: Crypto.CryptoEncoding.BASE64 })),
    getPending: () => SecureStore.getItemAsync(PENDING_KEY),
    setPending: (v) =>
      v === null
        ? SecureStore.deleteItemAsync(PENDING_KEY)
        : SecureStore.setItemAsync(PENDING_KEY, v, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }),
    openAndWait: (url) => openAndWait(url, REDIRECT),
    store,
  });

  return {
    apiBase: API_URL,
    getToken,
    // Nicht das gemerkte Token: Es weiß nichts von einem inzwischen gelöschten oder wiederhergestellten App-Konto
    restore: refresh,
    onSessionRevoked,
    headers: async (member) => ownHeaders(await getToken(), member ?? shown() ?? undefined),
    login: (method, fresh) => flow.login(method, fresh),
    startEmail: (email) => flow.startEmail(email),
    verifyEmail: (email, code) => flow.verifyEmail(email, code),
    listenReturn(onToken, onError) {
      const handle = (url: string | null) => {
        if (!url || !nativeRedirectMatches(url, REDIRECT)) return;
        flow
          .complete(url)
          .then((t) => t && onToken(t))
          .catch((e: unknown) => onError(String((e as Error)?.message ?? e)));
      };
      const sub = Linking.addEventListener('url', ({ url }) => handle(url));
      void Linking.getInitialURL().then(handle, () => undefined); // Kaltstart über den Link aus der Mail
      return () => sub.remove();
    },
    async linkIdentity(provider) {
      const t = await getToken();
      if (!t) return false;
      return flow.linkIdentity(provider, t.token);
    },
    async passkey(purpose) {
      const t = await getToken();
      return t ? flow.passkey(purpose, t.token) : null;
    },
    lastMember: () => null,
    async logout() {
      const t = current;
      await SecureStore.deleteItemAsync(REFRESH_KEY);
      current = null;
      if (t) await post(API_URL, '/api/v1/auth/logout', {}, t.token).catch(() => undefined);
    },
    async apiGet<T>(path: string) {
      return fetchJson<T>(`${API_URL}${path}`, { headers: ownHeaders(await getToken(), shown() ?? undefined) });
    },
    async apiSend<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      const own = ownHeaders(await getToken(), shown() ?? undefined);
      return fetchJson<T>(`${API_URL}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...own, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}
