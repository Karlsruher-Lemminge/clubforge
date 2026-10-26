/**
 * Web: Backend-for-Frontend. Die Sitzung liegt in einem HttpOnly-Cookie der API; JavaScript sieht nur
 * kurzlebige Access-Tokens für PowerSync. Schreibende Aufrufe tragen X-CF-CSRF (SPEC-v2 § 3.5).
 */
import type { AccessToken } from '@clubforge/core';

import { type AuthClient, type AuthTarget, fetchJson } from './types';

/** Antworten, nach denen die Sitzung des Cookies nicht mehr gilt (gesperrt, abgelaufen, widerrufen). */
const ENDED = new Set(['session_revoked', 'session_expired', 'invalid_session']);

export function createAuth(_target: AuthTarget, onSessionRevoked: () => void): AuthClient {
  const getToken = async (): Promise<AccessToken | null> => {
    const res = await fetch('/api/v1/auth/token', { credentials: 'include' });
    if (res.status === 401) {
      // Wie nativ: Eine beendete Sitzung löscht die lokalen Daten (SPEC-v2 § 3.5); ohne Cookie nur abmelden
      const body = (await res.json().catch(() => null)) as { code?: string } | null;
      if (body?.code && ENDED.has(body.code)) onSessionRevoked();
      return null;
    }
    if (!res.ok) throw new Error(`Token: ${res.status}`);
    return res.json();
  };

  return {
    apiBase: '',
    getToken,
    restore: getToken,
    headers: async () => ({ 'X-CF-CSRF': '1' }),
    onSessionRevoked,
    async login() {
      // Nach einem Fehler steht die Fehlerseite in der Adresse: dorthin soll der Login nicht zurückführen
      const here = window.location.pathname + window.location.search;
      const next = window.location.pathname.startsWith('/anmelden') ? '/' : here;
      window.location.assign(`/api/v1/auth/login?next=${encodeURIComponent(next)}`);
      return null; // die Seite wird verlassen
    },
    async logout() {
      const res = await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include', headers: { 'X-CF-CSRF': '1' } });
      // Auch die SSO-Sitzung bei Zitadel beenden; danach landet der Browser wieder auf der Startseite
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
