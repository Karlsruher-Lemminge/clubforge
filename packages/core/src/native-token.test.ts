/**
 * Token von App und Desktop (echte `auth.native.ts` und `auth.desktop.ts`, System-Schnittstellen ersetzt). Steht hier,
 * weil apps/mobile keine eigenen Vitest-Läufe hat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const none = () => () => undefined;
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {}, Linking: {} }));
vi.mock('expo-crypto', () => ({}));
vi.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: () => undefined }));
vi.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, getItemAsync: async () => 'r', setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({}) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }));
vi.mock('../../../apps/mobile/src/desktop/bridge', () => ({ onDeepLink: none, secrets: { get: async () => 'r', set: async () => undefined, delete: async () => undefined } }));
vi.mock('../../../apps/mobile/src/config', () => ({ APP_VERSION: '0.0.0', SAME_ORIGIN: false, MULTI_CLUB: true }));

interface Auth {
  getToken(): Promise<{ account_delete_at?: string | null } | null>;
  restore(): Promise<{ account_delete_at?: string | null } | null>;
  apiGet(path: string): Promise<unknown>;
  headers(): Promise<Record<string, string>>;
}

const ME = '0192f0c1-0000-7000-8000-000000000001';

describe.each(['native', 'desktop'])('Token (%s)', (platform) => {
  let deleteAt: string | null;
  let shown: string | null;
  let auth: Auth;
  const calls: string[] = [];
  beforeEach(async () => {
    [deleteAt, shown] = [null, ME];
    calls.length = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url.replace(/^.*\/api\/v1/, ''));
      const body = url.endsWith('/auth/refresh')
        ? { token: 't', refresh_token: 'r', expires_at: Date.now() / 1000 + 300, member_id: ME, endpoint: 'x', account_delete_at: deleteAt }
        : {};
      return new Response(JSON.stringify(body), { status: 200 });
    });
    // Pfad als Wert: Der Typecheck von core soll die App nicht einlesen
    const path = new URL(`../../../apps/mobile/src/auth/auth.${platform}.ts`, import.meta.url).pathname;
    const { createAuth } = (await import(/* @vite-ignore */ path)) as { createAuth(t: object, revoked: () => void, shown: () => string | null): Auth };
    auth = createAuth({ host: 'verein.example.org', apiBase: 'https://verein.example.org', manifest: null }, () => undefined, () => shown);
  });

  it('erfährt Löschen und Wiederherstellen sofort, nicht erst mit dem Ablauf des Tokens', async () => {
    deleteAt = '2027-01-22';
    expect((await auth.getToken())?.account_delete_at).toBe('2027-01-22');
    deleteAt = null;
    expect((await auth.restore())?.account_delete_at).toBeNull();
    expect((await auth.getToken())?.account_delete_at).toBeNull(); // auch der Connector verbindet mit dem neuen
    deleteAt = '2027-01-23';
    expect((await auth.restore())?.account_delete_at).toBe('2027-01-23');
  });

  it('sendet nichts, wenn die App jemand anderen zeigt als das Token', async () => {
    await auth.apiGet('/api/v1/me');
    shown = 'B';
    await expect(auth.apiGet('/api/v1/me')).rejects.toThrow('wrong_member');
    await expect(auth.headers()).rejects.toThrow('wrong_member');
    expect(calls).toEqual(['/auth/refresh', '/me']);
  });
});
