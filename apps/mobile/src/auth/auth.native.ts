/**
 * App: PKCE im System-Browser direkt gegen Zitadel, danach tauscht die API das ID-Token gegen eine eigene
 * Sitzung mit rotierendem Refresh-Token (SPEC-v2 § 3.5). Das Refresh-Token liegt im Schlüsselbund
 * (expo-secure-store). Rotation ist strikt single-flight: Eine doppelt benutzte Rotation gilt als Diebstahl
 * und beendet die Sitzung (Reuse-Detection).
 */
import { type AccessToken, type ClubManifest, nativeRedirectMatches, nativeRedirectUri } from '@clubforge/core';
import * as AuthSession from 'expo-auth-session';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { AppState, Linking, Platform } from 'react-native';

import { refreshKey } from '../clubs/keys';
import { APP_VERSION } from '../config';
import { loginErrorText } from './messages';
import { type AuthClient, type AuthTarget, fetchJson } from './types';

WebBrowser.maybeCompleteAuthSession();

/**
 * Android hat keine `ASWebAuthenticationSession`. Die Polyfill von expo-web-browser verlangt, dass die
 * gelieferte Adresse mit der angeforderten beginnt. Android macht aus `org.clubforge.app:/oauth/…` aber
 * `org.clubforge.app://oauth/…`, der Vergleich scheitert, die Anmeldung gilt als Abbruch. Deshalb warten
 * wir hier selbst und behandeln die Schrägstriche gleich. Die an Zitadel geschickte Rückleitung bleibt
 * die Form mit einem Schrägstrich (SPEC-plattform § 5.2). iOS bleibt bei `promptAsync`.
 */
const ANDROID_RETURN_GRACE_MS = 1500;
let androidAuthOpen = false;

async function promptOnAndroid(
  request: AuthSession.AuthRequest,
  discovery: AuthSession.DiscoveryDocument,
): Promise<AuthSession.AuthSessionResult> {
  if (androidAuthOpen) return { type: 'locked' };
  androidAuthOpen = true;
  let startUrl: string;
  try {
    startUrl = await request.makeAuthUrlAsync(discovery);
  } catch (err) {
    androidAuthOpen = false;
    throw err;
  }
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
    const finish = (result: AuthSession.AuthSessionResult) => {
      if (settled) return;
      settled = true;
      stop();
      resolve(result);
    };
    const accept = (url: string): boolean => {
      if (settled || !nativeRedirectMatches(url, request.redirectUri)) return false;
      const parsed = request.parseReturnUrl(url);
      // Eine alte Rückleitung (anderer state) ist nicht diese Anmeldung.
      if (parsed.type === 'error' && parsed.error?.code === 'state_mismatch') return false;
      finish(parsed);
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
          finish({ type: 'cancel' });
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

interface NativeSession extends AccessToken {
  refresh_token: string;
}

interface AuthConfig {
  issuer: string;
  native_client_id: string;
  native_redirect_uri: string;
}

async function post<T>(apiUrl: string, path: string, body: unknown, bearer?: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${apiUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

/** Login-Konfiguration: aus dem Manifest des Vereins, sonst vom Server (Vereine ohne geladenes Manifest). */
async function authConfig(apiUrl: string, manifest: ClubManifest | null, host: string): Promise<AuthConfig> {
  if (manifest) {
    return {
      issuer: manifest.auth.issuer,
      native_client_id: manifest.auth.client_id_native,
      native_redirect_uri: nativeRedirectUri({ host, manifest }),
    };
  }
  return (await (await fetch(`${apiUrl}/api/v1/auth/config`)).json()) as AuthConfig;
}

/** Anmeldung bei genau einem Verein: eigener Schlüsselbund-Eintrag und eigene API-Adresse (`target`). */
export function createAuth(target: AuthTarget, onSessionRevoked: () => void): AuthClient {
  const API_URL = target.apiBase;
  const REFRESH_KEY = refreshKey(target.host);
  let current: AccessToken | null = null;
  let inflight: Promise<AccessToken | null> | null = null;

  const store = async (s: NativeSession) => {
    await SecureStore.setItemAsync(REFRESH_KEY, s.refresh_token, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
    current = { token: s.token, expires_at: s.expires_at, member_id: s.member_id, endpoint: s.endpoint };
    return current;
  };

  const refresh = (): Promise<AccessToken | null> => {
    inflight ??= (async () => {
      try {
        const raw = await SecureStore.getItemAsync(REFRESH_KEY);
        if (!raw) return null;
        const res = await post<NativeSession>(API_URL, '/api/v1/auth/refresh', { refresh_token: raw });
        if (res.status === 401) {
          await SecureStore.deleteItemAsync(REFRESH_KEY);
          current = null;
          onSessionRevoked();
          return null;
        }
        if (res.status !== 200) throw new Error(`Refresh: ${res.status}`); // Netz/Server: später erneut
        return store(res.body);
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

  return {
    apiBase: API_URL,
    getToken,
    restore: getToken,
    onSessionRevoked,
    async headers(): Promise<Record<string, string>> {
      const t = await getToken();
      return t ? { Authorization: `Bearer ${t.token}` } : {};
    },
    async login() {
      const unreachable = () => new Error(loginErrorText('server_unavailable'));
      const cfg = await authConfig(API_URL, target.manifest, target.host).catch(() => Promise.reject(unreachable()));
      const discovery = await AuthSession.fetchDiscoveryAsync(cfg.issuer).catch(() => Promise.reject(unreachable()));
      const nonce = Crypto.randomUUID();
      const request = new AuthSession.AuthRequest({
        clientId: cfg.native_client_id,
        redirectUri: cfg.native_redirect_uri,
        scopes: ['openid', 'email', 'profile'],
        usePKCE: true,
        extraParams: { nonce, prompt: 'login' },
      });
      // Ephemere Sitzung: der Login-Dialog teilt auf iOS keine Cookies mit Safari, die SSO-Sitzung bleibt nicht zurück.
      // Android: eigene Warteschleife, siehe promptOnAndroid.
      const result =
        Platform.OS === 'android'
          ? await promptOnAndroid(request, discovery)
          : await request.promptAsync(discovery, { preferEphemeralSession: true });
      if (result.type === 'error') throw new Error(loginErrorText('oidc_error'));
      if (result.type !== 'success') return null; // abgebrochen: keine Meldung
      const tokens = await AuthSession.exchangeCodeAsync(
        {
          clientId: cfg.native_client_id,
          code: result.params.code,
          redirectUri: cfg.native_redirect_uri,
          extraParams: { code_verifier: request.codeVerifier ?? '' },
        },
        discovery,
      ).catch(() => Promise.reject(new Error(loginErrorText('token_exchange_failed'))));
      if (!tokens.idToken) throw new Error(loginErrorText('token_exchange_failed'));
      const res = await post<NativeSession>(API_URL, '/api/v1/auth/native/session', {
        id_token: tokens.idToken,
        nonce,
        platform: Platform.OS,
        app_version: APP_VERSION,
      }).catch(() => Promise.reject(unreachable()));
      if (res.status !== 200) {
        const code = (res.body as unknown as { code?: string }).code;
        throw new Error(loginErrorText(res.status >= 500 || res.status === 0 ? 'server_unavailable' : code));
      }
      return store(res.body);
    },
    async logout() {
      const t = current;
      await SecureStore.deleteItemAsync(REFRESH_KEY);
      current = null;
      if (t) await post(API_URL, '/api/v1/auth/logout', {}, t.token).catch(() => undefined);
    },
    async apiGet<T>(path: string) {
      const t = await getToken();
      return fetchJson<T>(`${API_URL}${path}`, { headers: t ? { Authorization: `Bearer ${t.token}` } : {} });
    },
    async apiSend<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      const t = await getToken();
      return fetchJson<T>(`${API_URL}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t.token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}
