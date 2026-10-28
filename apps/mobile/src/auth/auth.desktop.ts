/**
 * Desktop-App: Anmeldung wie in der Handy-App (auth.native.ts, SPEC-v2 § 3.5): PKCE im System-Browser direkt gegen
 * den OIDC-Dienst des Vereins, Rückleitung über den Deep Link `org.clubforge.app:/oauth/<host>`, danach tauscht die API
 * das ID-Token gegen eine eigene Sitzung mit rotierendem Refresh-Token. Das Token liegt im Schlüsselbund des Systems.
 * Rotation strikt single-flight wie nativ (Reuse-Detection beendet sonst die Sitzung).
 */
import { type AccessToken, type ClubManifest, nativeRedirectMatches, nativeRedirectUri } from '@clubforge/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import * as AuthSession from 'expo-auth-session';

import { refreshKey } from '../clubs/keys';
import { APP_VERSION } from '../config';
import { onDeepLink, secrets } from '../desktop/bridge';
import { loginErrorText } from './messages';
import { type AuthClient, type AuthTarget, fetchJson } from './types';

/** Wie Android (auth.native.ts): Die Rückleitung kann knapp nach dem Fokus ankommen; sofort abbrechen würde sie verlieren. */
const RETURN_GRACE_MS = 1500;
let loginOpen = false;

export const desktopPlatform = (): string => (/Windows/.test(navigator.userAgent) ? 'windows' : /Mac/.test(navigator.userAgent) ? 'macos' : 'linux');

/**
 * Öffnet den Login im System-Browser und wartet auf die Rückleitung. Kommt die Person ohne Rückleitung zur App zurück
 * (Browser geschlossen, abgebrochen), gilt das nach kurzer Frist als Abbruch.
 */
async function prompt(request: AuthSession.AuthRequest, discovery: AuthSession.DiscoveryDocument): Promise<AuthSession.AuthSessionResult> {
  if (loginOpen) return { type: 'locked' };
  loginOpen = true;
  const startUrl = await request.makeAuthUrlAsync(discovery).catch((e: unknown) => {
    loginOpen = false;
    throw e;
  });
  const win = getCurrentWindow();
  return new Promise((resolve, reject) => {
    let settled = false;
    let leftApp = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let stopFocus: (() => void) | null = null;
    let stopLink: (() => void) | null = null;
    const finish = (result: AuthSession.AuthSessionResult) => {
      if (settled) return;
      settled = true;
      if (grace) clearTimeout(grace);
      stopLink?.();
      stopFocus?.();
      loginOpen = false;
      resolve(result);
    };
    stopLink = onDeepLink((url) => {
      if (settled || !nativeRedirectMatches(url, request.redirectUri)) return;
      const parsed = request.parseReturnUrl(url);
      // Eine alte Rückleitung (anderer state) ist nicht diese Anmeldung
      if (parsed.type === 'error' && parsed.error?.code === 'state_mismatch') return;
      void win.setFocus().catch(() => undefined);
      finish(parsed);
    });
    if (settled) stopLink(); // schon beim Anmelden zugestellt (wartender Link)
    void win
      .onFocusChanged(({ payload: focused }) => {
        if (!focused) {
          leftApp = true;
          if (grace) clearTimeout(grace);
          grace = null;
          return;
        }
        if (!leftApp || settled || grace) return;
        grace = setTimeout(() => finish({ type: 'cancel' }), RETURN_GRACE_MS);
      })
      .then((un) => {
        if (settled) un();
        else stopFocus = un;
      });
    openUrl(startUrl).catch((err: unknown) => {
      if (settled) return;
      settled = true;
      stopLink?.();
      stopFocus?.();
      loginOpen = false;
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

export function createAuth(target: AuthTarget, onSessionRevoked: () => void): AuthClient {
  const API_URL = target.apiBase;
  const REFRESH_KEY = refreshKey(target.host);
  let current: AccessToken | null = null;
  let inflight: Promise<AccessToken | null> | null = null;

  const store = async (s: NativeSession) => {
    await secrets.set(REFRESH_KEY, s.refresh_token);
    current = { token: s.token, expires_at: s.expires_at, member_id: s.member_id, endpoint: s.endpoint };
    return current;
  };

  const refresh = (): Promise<AccessToken | null> => {
    inflight ??= (async () => {
      try {
        const raw = await secrets.get(REFRESH_KEY);
        if (!raw) return null;
        const res = await post<NativeSession>(API_URL, '/api/v1/auth/refresh', { refresh_token: raw });
        if (res.status === 401) {
          await secrets.delete(REFRESH_KEY);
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
      const nonce = crypto.randomUUID();
      const request = new AuthSession.AuthRequest({
        clientId: cfg.native_client_id,
        redirectUri: cfg.native_redirect_uri,
        scopes: ['openid', 'email', 'profile'],
        usePKCE: true,
        extraParams: { nonce, prompt: 'login' },
      });
      const result = await prompt(request, discovery);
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
        platform: desktopPlatform(),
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
      await secrets.delete(REFRESH_KEY);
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
