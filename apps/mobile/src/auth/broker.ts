/**
 * Anmeldung von App und Desktop über den Server (SPEC-anmeldung § 4): Die App spricht nie selbst mit einem Anbieter.
 * Sie öffnet den Start des Wegs im System-Browser (bzw. fordert einen Link per Mail an) und bekommt an ihre
 * Rückleitung einen Einmal-Code, den sie mit ihrem PKCE-Prüfwert einlöst (`/auth/native/redeem`). Die Plattform
 * liefert Zufall, SHA-256, den sicheren Speicher und das Warten auf die Rückleitung.
 */
import { type AccessToken, type AuthMethod, base64Url, diag, nativeRedirectMatches, oidcStartUrl, parseAuthReturn } from '@clubforge/core';

import { clientInfo } from './client-info';
import { loginErrorText } from './messages';
import { fetchJson } from './types';

export interface NativeSession extends AccessToken {
  refresh_token: string;
}

interface Pending {
  state: string;
  verifier: string;
  at: number;
}

export interface BrokerPlatform {
  apiUrl: string;
  redirectUri: string;
  platform: string;
  randomBytes(n: number): Uint8Array;
  /** SHA-256 als base64url */
  sha256(text: string): Promise<string>;
  getPending(): Promise<string | null>;
  setPending(value: string | null): Promise<void>;
  /** System-Browser öffnen und auf die Rückleitung warten; `null` = abgebrochen. */
  openAndWait(url: string): Promise<string | null>;
  store(s: NativeSession): Promise<AccessToken>;
}

const PENDING_MAX_MS = 20 * 60 * 1000; // länger als Link und Code (15 min)

/** POST mit JSON; Status und Körper, ohne bei Fehlerstatus zu werfen. */
export async function post<T>(apiUrl: string, path: string, body: unknown, bearer?: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${apiUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

function failure(status: number, body: unknown): Error {
  const code = (body as { code?: string } | null)?.code;
  diag.log('auth.login_failed', { status, code });
  return new Error(loginErrorText(status >= 500 || status === 0 ? 'server_unavailable' : code));
}

export function broker(p: BrokerPlatform) {
  const used = new Set<string>(); // ein Code wird nur einmal eingelöst, auch wenn er zweimal ankommt

  const begin = async (): Promise<{ state: string; challenge: string }> => {
    const verifier = base64Url(p.randomBytes(48));
    const state = base64Url(p.randomBytes(16));
    await p.setPending(JSON.stringify({ state, verifier, at: Date.now() } satisfies Pending));
    return { state, challenge: await p.sha256(verifier) };
  };

  const pending = async (): Promise<Pending | null> => {
    try {
      const v = JSON.parse((await p.getPending()) ?? 'null') as Pending | null;
      return v && Date.now() - v.at < PENDING_MAX_MS ? v : null;
    } catch {
      return null;
    }
  };

  const device = () => clientInfo(p.platform);

  /** iOS liefert dem Anmeldefenster jede Rückleitung mit dem Schema der App: Die eines anderen Servers bricht ab, mit Meldung. */
  const refuseForeign = async (url: string): Promise<void> => {
    if (nativeRedirectMatches(url, p.redirectUri)) return;
    await p.setPending(null);
    diag.log('auth.login_failed', { code: 'foreign_return' });
    throw new Error(loginErrorText('foreign_return'));
  };

  /** Rückleitung auswerten; `null`, wenn sie nicht zu einer laufenden Anmeldung gehört. */
  const complete = async (url: string): Promise<AccessToken | null> => {
    // iOS vergleicht nur das Schema: Ein Server darf nicht den Code eines anderen Vereins bekommen
    if (!nativeRedirectMatches(url, p.redirectUri)) return null;
    const r = parseAuthReturn(url);
    const mine = await pending();
    if (!mine || !r.state || r.state !== mine.state) return null; // fremde oder alte Rückleitung
    if (r.error) {
      await p.setPending(null);
      diag.log('auth.login_failed', { code: r.error });
      throw new Error(loginErrorText(r.error));
    }
    if (!r.code || used.has(r.code)) return null;
    used.add(r.code);
    await p.setPending(null);
    const res = await post<NativeSession>(p.apiUrl, '/api/v1/auth/native/redeem', {
      code: r.code,
      code_verifier: mine.verifier,
      ...device(),
    }).catch(() => Promise.reject(new Error(loginErrorText('server_unavailable'))));
    if (res.status !== 200) throw failure(res.status, res.body);
    diag.log('auth.login');
    return p.store(res.body);
  };

  return {
    complete,
    async login(method: AuthMethod, fresh?: boolean): Promise<AccessToken | null> {
      const { state, challenge } = await begin();
      const url = oidcStartUrl(p.apiUrl, method.id, { client: 'native', challenge, state, redirect_uri: p.redirectUri, fresh: fresh ? '1' : undefined });
      const back = await p.openAndWait(url);
      if (!back) return null; // abgebrochen: keine Meldung
      await refuseForeign(back);
      return complete(back);
    },
    async startEmail(email: string): Promise<void> {
      const { state, challenge } = await begin();
      const res = await post(p.apiUrl, '/api/v1/auth/email/start', {
        email,
        client: 'native',
        challenge,
        state,
        redirect_uri: p.redirectUri,
      }).catch(() => Promise.reject(new Error(loginErrorText('server_unavailable'))));
      if (res.status !== 202) throw failure(res.status, res.body);
    },
    async verifyEmail(email: string, code: string): Promise<AccessToken | null> {
      const res = await post<NativeSession>(p.apiUrl, '/api/v1/auth/native/email', { email, code, ...device() }).catch(() =>
        Promise.reject(new Error(loginErrorText('server_unavailable'))),
      );
      if (res.status !== 200) throw failure(res.status, res.body);
      await p.setPending(null);
      diag.log('auth.login');
      return p.store(res.body);
    },
    /** Passkeys gelten für die Adresse der Instanz: Seite im System-Browser, eingelöst nur von dieser Sitzung mit ihrem Prüfwert. */
    async passkey(purpose: 'verify' | 'register', bearer: string): Promise<{ codes: string[] | null } | null> {
      const { state, challenge } = await begin();
      const send = <T>(path: string, body: unknown) =>
        fetchJson<T>(`${p.apiUrl}/api/v1/auth/second-factor/${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
          body: JSON.stringify(body),
        });
      const { url } = await send<{ url: string }>('browser', { purpose, challenge, state, redirect_uri: p.redirectUri });
      const back = await p.openAndWait(url);
      const mine = await pending();
      await p.setPending(null);
      if (!back) return null;
      await refuseForeign(back);
      const r = parseAuthReturn(back);
      if (!mine || r.state !== state || mine.state !== state || !r.secondCode) return null; // auch „Zurück zur App“
      return send('browser/complete', { code: r.secondCode, code_verifier: mine.verifier });
    },
    async linkIdentity(provider: string, bearer: string): Promise<boolean> {
      const { state, challenge } = await begin();
      // ApiError mit dem Satz des Servers: Bei `login_required` sagt er, was zu tun ist
      const { url } = await fetchJson<{ url: string }>(`${p.apiUrl}/api/v1/me/identities/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ provider, client: 'native', challenge, state, redirect_uri: p.redirectUri, redeem: true }),
      });
      const back = await p.openAndWait(url);
      const mine = await pending();
      await p.setPending(null);
      if (!back) return false;
      await refuseForeign(back);
      const r = parseAuthReturn(back);
      if (!mine || r.state !== state || mine.state !== state) return false;
      if (r.error) throw new Error(loginErrorText(r.error));
      if (!r.linkCode) return false;
      // Verknüpft wird erst hier, mit der eigenen Sitzung: Die Adresse oben könnte auch jemand anderes geöffnet haben
      const res = await post<{ linked?: string }>(p.apiUrl, '/api/v1/me/identities/link/redeem', { code: r.linkCode, code_verifier: mine.verifier }, bearer);
      if (res.status !== 200) throw failure(res.status, res.body);
      return !!res.body.linked;
    },
  };
}
