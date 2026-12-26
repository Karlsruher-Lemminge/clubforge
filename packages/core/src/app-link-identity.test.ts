/**
 * Anmeldeweg verknüpfen in App und Desktop (echtes `broker.ts`, Plattform ersetzt). Steht hier, weil apps/mobile keine
 * eigenen Vitest-Läufe hat.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('../../../apps/mobile/src/config', () => ({ APP_VERSION: '0.0.0', SAME_ORIGIN: false, MULTI_CLUB: true }));

interface Broker {
  login(method: { id: string }): Promise<unknown>;
  linkIdentity(provider: string, bearer: string): Promise<boolean>;
}

const SENTENCE = 'Melde dich dafür neu an. Klappt es danach nicht, melde dich mit dem Link per Mail an oder aktualisiere die App.';

async function setup(res: { status: number; body: unknown }, back = '', host = 'verein.example.org') {
  const sent: [string, unknown][] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push([new URL(url).pathname, JSON.parse(String(init.body))]);
    return new Response(JSON.stringify(url.endsWith('/redeem') ? { linked: 'google' } : res.body), { status: res.status });
  });
  let state = '';
  let pending: string | null = null;
  const opened: string[] = [];
  // Pfad als Wert: Der Typecheck von core soll die App nicht einlesen
  const path = new URL('../../../apps/mobile/src/auth/broker.ts', import.meta.url).pathname;
  const { broker } = (await import(/* @vite-ignore */ path)) as { broker(p: object): Broker };
  const b = broker({
    apiUrl: 'https://verein.example.org',
    redirectUri: 'org.clubforge.app:/oauth/verein.example.org',
    platform: 'ios',
    randomBytes: (n: number) => new Uint8Array(n),
    sha256: async () => 'x',
    getPending: async () => pending,
    setPending: async (v: string | null) => {
      pending = v;
      if (v) state = (JSON.parse(v) as { state: string }).state;
    },
    openAndWait: async (url: string) => {
      opened.push(url);
      return `org.clubforge.app:/oauth/${host}?${back}&state=${state}`;
    },
    store: async () => ({}),
  });
  return { b, opened, sent };
}

describe('Anmeldeweg verknüpfen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gibt bei zu alter Anmeldung den Satz des Servers weiter und öffnet keinen Browser', async () => {
    const { b, opened } = await setup({ status: 403, body: { code: 'login_required', detail: SENTENCE } });
    await expect(b.linkIdentity('google', 't')).rejects.toMatchObject({ status: 403, code: 'login_required', detail: SENTENCE });
    expect(opened).toEqual([]);
  });

  it('kennt login_required auch aus der Rückleitung', async () => {
    const { b } = await setup({ status: 200, body: { url: 'https://verein.example.org/start' } }, 'error=login_required');
    await expect(b.linkIdentity('google', 't')).rejects.toThrow('Deine Anmeldung ist dafür zu alt.');
  });

  it('verknüpft erst mit dem Code der Rückleitung, dem Prüfwert und der eigenen Sitzung', async () => {
    const { b, sent } = await setup({ status: 200, body: { url: 'https://verein.example.org/start' } }, 'link_code=abc');
    expect(await b.linkIdentity('google', 't')).toBe(true);
    expect(sent[1]).toEqual(['/api/v1/me/identities/link/redeem', { code: 'abc', code_verifier: expect.any(String) }]);
  });

  it('nimmt eine Rückleitung ohne Code nicht als verknüpft', async () => {
    const { b, sent } = await setup({ status: 200, body: { url: 'https://verein.example.org/start' } }, 'linked=google');
    expect(await b.linkIdentity('google', 't')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it('gibt den Code eines anderen Vereins nicht an diesen Server', async () => {
    const other = await setup({ status: 200, body: { url: 'https://verein.example.org/start' } }, 'code=abc&link_code=abc', 'andere.example.org');
    const message = 'Die Anmeldung kam von einem anderen Server zurück und wurde abgebrochen.';
    await expect(other.b.login({ id: 'google' })).rejects.toThrow(message);
    expect(other.sent).toEqual([]);
    await expect(other.b.linkIdentity('google', 't')).rejects.toThrow(message);
    expect(other.sent).toHaveLength(1); // nur der Start, kein Einlösen
    const own = await setup({ status: 200, body: {} }, 'code=def');
    await own.b.login({ id: 'google' });
    expect(own.sent.map(([path]) => path)).toEqual(['/api/v1/auth/native/redeem']);
  });
});
