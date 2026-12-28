/**
 * Web: Backend-for-Frontend. Die Sitzung liegt in einem HttpOnly-Cookie der API; JavaScript sieht nur
 * kurzlebige Access-Tokens für PowerSync. Schreibende Aufrufe tragen X-CF-CSRF (SPEC-v2 § 3.5).
 */
import { type AccessToken, diag, oidcStartUrl, withTimeout } from '@clubforge/core';

import { APP_VERSION } from '../config';
import { loginErrorText } from './messages';
import { nextNeedsFresh, serverNext } from './server-next';
import { askPasskey } from './passkey';
import { ApiError, type AuthClient, type AuthTarget, fetchJson } from './types';

/** Antworten, nach denen die Sitzung des Cookies nicht mehr gilt (gesperrt, abgelaufen, widerrufen). */
const ENDED = new Set(['session_revoked', 'session_expired', 'invalid_session']);

/**
 * Abmelden ohne Netz: Das HttpOnly-Cookie kann nur der Server löschen. Bis er es getan hat, steht hier die Sitzung, die
 * enden soll; sie gilt in der App nicht mehr, und der nächste Start holt das Abmelden nach. Eine neue Anmeldung hat eine
 * andere Sitzung und bleibt davon unberührt.
 */
const LEAVING = 'cf-logout-pending';
/**
 * Zuletzt gesehene Sitzung, `<sid> <Mitglied>`: Wer die App schon ohne Netz öffnet und sich abmeldet, hat kein Token, das
 * sie nennt. Gilt für alle Tabs und verrät einem, der noch die Daten der vorigen Person zeigt, wem das Cookie gehört.
 */
const SESSION = 'cf-session';

const stored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // Speicher gesperrt
  }
};
const store = (key: string, value: string | null) => {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Speicher gesperrt: dann gilt das Abmelden nur, bis die Seite neu lädt
  }
};

/** Kennung der Sitzung (`sid`) aus dem Access-Token. */
function sessionOf(t: AccessToken): string | null {
  try {
    const part = t.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return (JSON.parse(atob(part)) as { sid?: string }).sid ?? null;
  } catch {
    return null;
  }
}

const lastSession = () => {
  const [sid, member] = (stored(SESSION) ?? '').split(' ');
  return { sid: sid || null, member: member || null };
};

/** Beendet die Sitzung des Cookies (mit `member` nur dessen); wirft, wenn der Server nicht erreichbar ist. */
async function endSession(member?: string): Promise<void> {
  const res = await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include', headers: { 'X-CF-CSRF': '1', ...(member ? { 'X-CF-Member': member } : {}) } });
  if (res.status >= 500) throw new Error(`Logout: ${res.status}`);
  // Auch bei 409: Das Cookie der Sitzung, die enden sollte, ist durch ein neues ersetzt, nachzuholen gibt es nichts
  store(LEAVING, null);
  // Auch die Sitzung beim Anbieter beenden (falls er das anbietet); danach landet der Browser wieder auf der Startseite
  const body = res.status === 200 ? ((await res.json().catch(() => null)) as { end_session_url?: string } | null) : null;
  if (body?.end_session_url) window.location.assign(body.end_session_url);
}

/** Nach einem Fehler steht die Fehlerseite in der Adresse: dorthin soll der Login nicht zurückführen. */
function nextPath(): string {
  const query = new URLSearchParams(window.location.search);
  query.delete('error'); // die Meldung gilt dem Versuch davor
  const here = window.location.pathname + (query.size ? `?${query}` : '');
  return window.location.pathname.startsWith('/login') ? (serverNext() ?? '/') : here;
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

/** `shown`: Person, deren Daten die App gerade zeigt; für sie gilt jeder angemeldete Aufruf. */
export function createAuth(_target: AuthTarget, onSessionRevoked: () => void, shown: () => string | null = () => null): AuthClient {
  // Das Cookie gilt für alle Tabs: Jeder Aufruf nennt die Person, die dieser Tab zeigt, sonst träfe er jemand anderen
  const own = (member = shown()): Record<string, string> => (member ? { 'X-CF-Member': member } : {});
  const getToken = async (): Promise<AccessToken | null> => {
    const res = await withTimeout((signal) => fetch('/api/v1/auth/token', { credentials: 'include', headers: { 'X-CF-App-Version': APP_VERSION }, signal }));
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
    const t = (await res.json()) as AccessToken;
    const sid = sessionOf(t);
    if (sid && stored(LEAVING) === sid) return null;
    store(LEAVING, null);
    store(SESSION, sid && `${sid} ${t.member_id}`);
    return t;
  };

  return {
    apiBase: '',
    getToken,
    async restore() {
      const t = await getToken();
      // Nur beim Start nachholen: Das Ende beim Anbieter verlässt die Seite, mitten in einer Anmeldung störte das
      if (!t && stored(LEAVING)) await endSession().catch(() => undefined);
      return t;
    },
    headers: async (member) => ({ 'X-CF-CSRF': '1', ...own(member) }),
    onSessionRevoked,
    async login(method, fresh) {
      // Zustimmen und manche App verlangen eine frische Anmeldung: gleich so, statt zweimal hintereinander
      window.location.assign(oidcStartUrl('', method.id, { client: 'web', next: nextPath(), fresh: fresh || nextNeedsFresh() ? '1' : undefined }));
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
        headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1', ...own() },
        body: JSON.stringify({ provider, client: 'web', next: '/profile/sign-in' }),
      });
      window.location.assign(url);
      return false; // die Seite wird verlassen
    },
    passkey: (purpose) =>
      askPasskey(purpose, (path, body) =>
        fetchJson(`/api/v1/auth/second-factor/passkey/${path}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1', ...own() },
          body: JSON.stringify(body),
        }),
      ),
    lastMember: () => lastSession().member,
    async logout(member) {
      const last = lastSession();
      store(LEAVING, !member || !last.member || last.member === member ? last.sid : null);
      await endSession(member);
    },
    async apiGet<T>(path: string) {
      return fetchJson<T>(path, { credentials: 'include', headers: own() });
    },
    async apiSend<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      return fetchJson<T>(path, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1', ...own(), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  };
}
