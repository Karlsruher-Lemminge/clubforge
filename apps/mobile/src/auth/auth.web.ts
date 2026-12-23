/**
 * Web: Backend-for-Frontend. Die Sitzung liegt in einem HttpOnly-Cookie der API; JavaScript sieht nur
 * kurzlebige Access-Tokens für PowerSync. Schreibende Aufrufe tragen X-CF-CSRF (SPEC-v2 § 3.5).
 */
import { type AccessToken, diag, oidcStartUrl } from '@clubforge/core';

import { APP_VERSION } from '../config';
import { loginErrorText } from './messages';
import { ApiError, type AuthClient, type AuthTarget, fetchJson } from './types';

/** Antworten, nach denen die Sitzung des Cookies nicht mehr gilt (gesperrt, abgelaufen, widerrufen). */
const ENDED = new Set(['session_revoked', 'session_expired', 'invalid_session']);

/** Nach einem Fehler steht die Fehlerseite in der Adresse: dorthin soll der Login nicht zurückführen. */
function nextPath(): string {
  const here = window.location.pathname + window.location.search;
  return window.location.pathname.startsWith('/anmelden') ? '/' : here;
}

async function send(path: string, body: unknown): Promise<void> {
  try {
    await fetchJson(path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    const code = e instanceof ApiError ? (e.status === 0 || e.status >= 500 ? 'server_unavailable' : e.code) : undefined;
    diag.log('auth.login_failed', { status: e instanceof ApiError ? e.status : null, code });
    throw new Error(loginErrorText(code));
  }
}

export function createAuth(_target: AuthTarget, onSessionRevoked: () => void): AuthClient {
  const getToken = async (): Promise<AccessToken | null> => {
    const res = await fetch('/api/v1/auth/token', { credentials: 'include', headers: { 'X-CF-App-Version': APP_VERSION } });
    if (res.status === 401) {
      // Wie nativ: Eine beendete Sitzung löscht die lokalen Daten (SPEC-v2 § 3.5); ohne Cookie nur abmelden
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      if (body?.code && ENDED.has(body.code)) onSessionRevoked();
      return null;
    }
    if (!res.ok) {
      diag.log('auth.refresh_failed', { status: res.status });
      throw new Error(`Token: ${res.status}`);
    }
    diag.log('auth.refreshed');
    return res.json();
  };

  return {
    apiBase: '',
    getToken,
    restore: getToken,
    headers: async () => ({ 'X-CF-CSRF': '1' }),
    onSessionRevoked,
    async login(method) {
      window.location.assign(oidcStartUrl('', method.id, { client: 'web', next: nextPath() }));
      return null; // die Seite wird verlassen
    },
    async startEmail(email) {
      await send('/api/v1/auth/email/start', { email, client: 'web', next: nextPath() });
    },
    async verifyEmail(email, code) {
      await send('/api/v1/auth/email/verify', { email, code });
      return getToken();
    },
    listenReturn(onToken) {
      // Link aus der Mail in einem anderen Tab bestätigt: Das Cookie gilt dann auch hier
      const check = () => {
        if (document.visibilityState !== 'visible') return;
        void getToken().then((t) => t && onToken(t), () => undefined);
      };
      document.addEventListener('visibilitychange', check);
      return () => document.removeEventListener('visibilitychange', check);
    },
    async linkIdentity(provider) {
      const { url } = await fetchJson<{ url: string }>('/api/v1/me/identities/link', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1' },
        body: JSON.stringify({ provider, client: 'web', next: '/profil/anmeldewege' }),
      });
      window.location.assign(url);
      return false; // die Seite wird verlassen
    },
    async logout() {
      const res = await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include', headers: { 'X-CF-CSRF': '1' } });
      // Auch die Sitzung beim Anbieter beenden (falls er das anbietet); danach landet der Browser wieder auf der Startseite
      const body = res.status === 200 ? ((await res.json().catch(() => null)) as { end_session_url?: string } | null) : null;
      if (body?.end_session_url) window.location.assign(body.end_session_url);
    },
    async apiGet<T>(path: string) {
      return fetchJson<T>(path, { credentials: 'include' });
    },
    async apiSend<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      return fetchJson<T>(path, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}
