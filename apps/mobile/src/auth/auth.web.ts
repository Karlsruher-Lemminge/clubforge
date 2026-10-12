/**
 * Web: Backend-for-Frontend. Die Sitzung liegt in einem HttpOnly-Cookie der API; JavaScript sieht nur
 * kurzlebige Access-Tokens für PowerSync. Schreibende Aufrufe tragen X-CF-CSRF (SPEC-v2 § 3.5).
 */
import type { AccessToken } from '@clubforge/core';

import type { AuthClient } from './types';

export function createAuth(onSessionRevoked: () => void): AuthClient {
  const getToken = async (): Promise<AccessToken | null> => {
    const res = await fetch('/api/v1/auth/token', { credentials: 'include' });
    if (res.status === 401) return null;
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
      const next = window.location.pathname + window.location.search;
      window.location.assign(`/api/v1/auth/login?next=${encodeURIComponent(next)}`);
      return null; // die Seite wird verlassen
    },
    async logout() {
      await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include', headers: { 'X-CF-CSRF': '1' } });
    },
    async apiGet<T>(path: string) {
      const res = await fetch(path, { credentials: 'include' });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return (await res.json()) as T;
    },
    async apiSend<T>(method: string, path: string, body?: unknown) {
      const res = await fetch(path, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return (await res.json()) as T;
    },
  };
}
