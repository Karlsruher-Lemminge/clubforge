/**
 * Desktop-App: Anmeldung wie in der Handy-App (auth.native.ts, SPEC-anmeldung § 4): Start im System-Browser über den
 * Server, Rückleitung über den Deep Link `org.clubforge.app:/oauth/<host>` mit Einmal-Code, den die App mit ihrem
 * PKCE-Prüfwert einlöst. Das Refresh-Token liegt im Schlüsselbund des Systems. Rotation strikt single-flight wie nativ
 * (Reuse-Detection beendet sonst die Sitzung).
 */
import { type AccessToken, base64Url, clubDbFilename, diag, nativeRedirectMatches, nativeRedirectUri, ownHeaders, refreshOnce } from '@clubforge/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';

import { pendingKey, refreshKey } from '../clubs/keys';
import { onDeepLink, secrets } from '../desktop/bridge';
import { broker, type NativeSession, post } from './broker';
import { clientInfo } from './client-info';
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
async function openAndWait(startUrl: string, redirectUri: string): Promise<string | null> {
  if (loginOpen) return null;
  loginOpen = true;
  const win = getCurrentWindow();
  return new Promise((resolve, reject) => {
    let settled = false;
    let leftApp = false;
    let grace: ReturnType<typeof setTimeout> | null = null;
    let stopFocus: (() => void) | null = null;
    let stopLink: (() => void) | null = null;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      if (grace) clearTimeout(grace);
      stopLink?.();
      stopFocus?.();
      loginOpen = false;
      resolve(result);
    };
    stopLink = onDeepLink((url) => {
      if (settled || !nativeRedirectMatches(url, redirectUri)) return;
      void win.setFocus().catch(() => undefined);
      finish(url);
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
        grace = setTimeout(() => finish(null), RETURN_GRACE_MS);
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

export function createAuth(target: AuthTarget, onSessionRevoked: () => void, shown: () => string | null = () => null): AuthClient {
  const API_URL = target.apiBase;
  const REFRESH_KEY = refreshKey(target.host);
  let current: AccessToken | null = null;
  let inflight: Promise<AccessToken | null> | null = null;

  const save = async (s: NativeSession) => {
    clubDbFilename({ host: target.host, legacy_db: false }, s.member_id); // unbrauchbare Kennung: gar nicht erst merken
    await secrets.set(REFRESH_KEY, s.refresh_token);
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
          read: () => secrets.get(REFRESH_KEY),
          send: (raw) => post<NativeSession>(API_URL, '/api/v1/auth/refresh', { refresh_token: raw, ...clientInfo(desktopPlatform()) }),
          save,
          drop: () => secrets.delete(REFRESH_KEY),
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

  const win = () => getCurrentWindow();
  const REDIRECT = nativeRedirectUri({ host: target.host, manifest: target.manifest });
  const PENDING_KEY = pendingKey(target.host);
  const flow = broker({
    apiUrl: API_URL,
    redirectUri: REDIRECT,
    platform: desktopPlatform(),
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    sha256: async (text) => base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))),
    getPending: () => secrets.get(PENDING_KEY),
    setPending: (v) => (v === null ? secrets.delete(PENDING_KEY) : secrets.set(PENDING_KEY, v)),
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
      return onDeepLink((url) => {
        if (!nativeRedirectMatches(url, REDIRECT)) return;
        void win().setFocus().catch(() => undefined);
        flow
          .complete(url)
          .then((t) => t && onToken(t))
          .catch((e: unknown) => onError(String((e as Error)?.message ?? e)));
      });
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
      await secrets.delete(REFRESH_KEY);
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
