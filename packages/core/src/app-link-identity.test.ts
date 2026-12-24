/**
 * Anmeldeweg verknüpfen in App und Desktop (echtes `broker.ts`, Plattform ersetzt). Steht hier, weil apps/mobile keine
 * eigenen Vitest-Läufe hat.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('../../../apps/mobile/src/config', () => ({ APP_VERSION: '0.0.0', SAME_ORIGIN: false, MULTI_CLUB: true }));

interface Broker {
  linkIdentity(provider: string, bearer: string): Promise<boolean>;
}

const SENTENCE = 'Melde dich dafür neu an. Klappt es danach nicht, melde dich mit dem Link per Mail an oder aktualisiere die App.';

async function setup(res: { status: number; body: unknown }, back = '') {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(res.body), { status: res.status }));
  let state = '';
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
    getPending: async () => null,
    setPending: async (v: string | null) => {
      if (v) state = (JSON.parse(v) as { state: string }).state;
    },
    openAndWait: async (url: string) => {
      opened.push(url);
      return `org.clubforge.app:/oauth/verein.example.org?${back}&state=${state}`;
    },
    store: async () => ({}),
  });
  return { b, opened };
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
});
