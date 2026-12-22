import { afterEach, describe, expect, it, vi } from 'vitest';

import { BridgeError, METHODS, schemaProblem, type Result } from '@clubforge/plugin-sdk';

import fixtures from '../../plugin-sdk/fixtures/bridge.v1.json';
import { packageUrl, pageContext, type PageContext } from './context.ts';
import { pluginHandlers, toBridgeError, type HostUi, type PluginApi } from './handlers.ts';
import { CONSENT_TIMEOUT_MS, visibleContext, type HandlerUi } from './host.ts';

const problem = (status: number, code?: string) => Object.assign(new Error('geheimer Text'), { status, code });
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof BridgeError ? e.code : 'roh'));
const TOKEN = { token: 'a.b.c', expires_at: '2026-12-22T10:00:00Z' };

/** API mit Zustimmung wie auf dem Server: kein Token, solange etwas fehlt */
function setup(answer: string[] | null | HostUi['consent'] = [], identity: 'required' | 'none' = 'required') {
  const missing = new Set(['identity', 'identity:name']);
  const calls: string[] = [];
  const api: PluginApi = {
    get: async (path) => {
      calls.push(`GET ${path}`);
      return path.endsWith('/consent') ? { missing: [...missing], possible: ['identity', 'identity:name', 'commitments:read', 'act:news.create'], grants: [] } : path.endsWith('/access') ? TOKEN : {};
    },
    send: async (method, path, body) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      if (path.endsWith('/token') && missing.size) throw problem(403, 'consent_required');
      if (path.endsWith('/consent')) for (const g of (body as { grants: { scope: string }[] }).grants) missing.delete(g.scope);
      return path.endsWith('/token') ? TOKEN : {};
    },
  };
  const host = {
    consent: vi.fn<HostUi['consent']>(typeof answer === 'function' ? answer : async () => answer),
    toast: vi.fn<HostUi['toast']>(),
    resize: vi.fn<HostUi['resize']>(),
    navigate: vi.fn<HostUi['navigate']>(),
    openExternal: vi.fn<HostUi['openExternal']>(async () => true),
  };
  const ui: HandlerUi = { dialog: vi.fn() };
  return { api, calls, host, ui, missing, h: pluginHandlers('auslagen', identity, api, host) };
}
afterEach(() => vi.useRealTimers());

describe('Token', () => {
  it('fragt vor der ersten Weitergabe, danach nicht mehr', async () => {
    const { h, ui, host, calls } = setup();
    expect(await h['identity.token']!({}, ui)).toEqual(TOKEN);
    expect(host.consent.mock.calls[0][0]).toEqual({ required: ['identity', 'identity:name'], optional: ['commitments:read'] });
    expect(calls).toContain('PUT /api/v1/plugins/auslagen/consent {"grants":[{"scope":"identity"},{"scope":"identity:name"}]}');
    expect(ui.dialog).toHaveBeenCalledTimes(1);
    await h['identity.token']!({}, ui);
    expect(ui.dialog).toHaveBeenCalledTimes(1);
    expect(host.consent).toHaveBeenCalledTimes(1);
  });

  it('nimmt Freiwilliges nur dazu, wenn es angeboten war', async () => {
    const { h, ui, calls } = setup(['commitments:read', 'act:news.create']);
    await h['identity.token']!({}, ui);
    expect(calls.find((c) => c.startsWith('PUT'))).toMatch(/"commitments:read"\}\]\}$/);
    expect(calls.join()).not.toContain('act:');
  });

  it('ohne Ja wird nichts gespeichert', async () => {
    const { h, ui, calls } = setup(null);
    expect(await code(h['identity.token']!({}, ui))).toBe('consent_denied');
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });

  it('ist schon ein Dialog offen, wird nicht gefragt', async () => {
    const { h, host } = setup();
    const ui = { dialog: () => { throw new BridgeError('busy'); } };
    expect(await code(h['identity.token']!({}, ui))).toBe('busy');
    expect(host.consent).not.toHaveBeenCalled();
  });

  it('nach der Frist verschwindet der Dialog, und ein spätes Ja zählt nicht', async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    const { h, ui, calls } = setup((_, s) => {
      signal = s;
      return new Promise((r) => s.addEventListener('abort', () => r([])));
    });
    const p = code(h['identity.token']!({}, ui));
    await vi.advanceTimersByTimeAsync(CONSENT_TIMEOUT_MS - 1);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect(await p).toBe('timeout');
    expect(calls.filter((c) => c.startsWith('PUT'))).toEqual([]);
  });
});

describe('Ohne Identität', () => {
  it('gibt es nur den Zugang und die Oberfläche', async () => {
    const { h, ui } = setup([], 'none');
    expect(Object.keys(h).sort()).toEqual(['access.token', 'ui.navigate', 'ui.openExternal', 'ui.resize', 'ui.toast']);
    expect(await h['access.token']!({}, ui)).toEqual(TOKEN);
    expect(setup().h['access.token']).toBeUndefined();
  });

  it('bekommt weder Ziel noch Seite, wohl aber die freigegebenen Einstellungen', () => {
    const seen = visibleContext({ id: 'a', version: '1.0.0', identity: 'none', scopes: [] }, pageContext(page({ target: 'beleg-7' })));
    expect(Object.keys(seen).sort()).toEqual(['locale', 'plugin', 'settings', 'theme']);
  });
});

describe('Lesewege und Datensätze', () => {
  it('ruft die Endpunkte mit den Angaben des Plugins', async () => {
    const { h, ui, calls } = setup();
    const id = '0190f8a0-0000-7000-8000-000000000001';
    await h['events.list']!({ from: '2026-12-22T00:00:00+01:00', to: '2027-01-01T00:00:00Z' }, ui);
    await h['members.search']!({ query: 'a&limit=50#', limit: 3 }, ui);
    await h['records.list']!({ collection: 'belege', owner: { type: 'event', id }, mine: true }, ui);
    await h['records.put']!({ collection: 'belege', owner: { type: 'club' }, data: { a: 1 } }, ui);
    await h['records.put']!({ collection: 'belege', owner: { type: 'club' }, data: { a: 1 }, id, version: 2 }, ui);
    expect(await h['records.delete']!({ collection: 'belege', id, version: 2 }, ui)).toEqual({});
    const base = '/api/v1/plugins/auslagen';
    expect(calls).toEqual([
      `GET ${base}/events?from=2026-12-22T00%3A00%3A00%2B01%3A00&to=2027-01-01T00%3A00%3A00Z`,
      `GET ${base}/members?query=a%26limit%3D50%23&limit=3`,
      `GET ${base}/records/belege?owner_type=event&owner_id=${id}&mine=true`,
      `POST ${base}/records/belege {"owner":{"type":"club"},"data":{"a":1}}`,
      `PUT ${base}/records/belege/${id} {"owner":{"type":"club"},"data":{"a":1},"version":2}`,
      `DELETE ${base}/records/belege/${id}?version=2`,
    ]);
  });
});

describe('Oberfläche', () => {
  it('ein abgelehnter Link nach außen ist ein Abbruch', async () => {
    const { h, ui, host } = setup();
    expect(await code(h['ui.openExternal']!({ url: 'https://example.org/' }, ui))).toBe('ok');
    host.openExternal.mockResolvedValueOnce(false);
    expect(await code(h['ui.openExternal']!({ url: 'https://example.org/' }, ui))).toBe('cancelled');
    await h['ui.toast']!({ text: 'Hallo' }, ui);
    expect(host.toast).toHaveBeenCalledWith('Hallo', 'info');
  });
});

describe('Fehler der API', () => {
  it.each([
    [0, undefined, 'offline'],
    [401, 'session_revoked', 'forbidden'],
    [403, 'missing_scope', 'missing_scope'],
    [403, 'irgendwas', 'forbidden'],
    [404, 'plugin_not_found', 'unavailable'],
    [404, 'not_found', 'not_found'],
    [409, 'identity_none', 'identity_none'],
    [409, 'version_conflict', 'conflict'],
    [429, undefined, 'rate_limited'],
    [503, 'maintenance', 'offline'],
    [422, 'constructor', 'rejected'],
  ])('%i %s → %s', (status, name, want) => {
    const e = toBridgeError(problem(status, name)) as BridgeError;
    expect(e.code).toBe(want);
    expect(e.message).not.toContain('geheim');
  });

  it('nennt bei rejected den Code und lässt Unerwartetes roh, damit das Plugin nur `internal` sieht', () => {
    expect((toBridgeError(problem(422, 'invalid_record')) as BridgeError).details).toEqual({ problem: 'invalid_record' });
    expect(toBridgeError(problem(500))).not.toBeInstanceOf(BridgeError);
    expect(toBridgeError(new TypeError('x'))).toBeInstanceOf(TypeError);
  });
});

const page = (over: Partial<PageContext> = {}): PageContext => ({
  plugin: { slug: 'auslagen', version: '1.0.0' },
  page: 'start',
  locale: 'de',
  dark: false,
  colors: { bg: '#fff', surface: '#ffffff', text: '#111111', muted: '#555555', border: '#dddddd', primary: '#d9540c', onPrimary: '#ffffff', danger: 'rgba(1,2,3,0.5)' },
  settings: { hinweis: 'Hallo' },
  ...over,
});

describe('Kontext der Seite', () => {
  it('passt zum Protokoll', () => {
    const c = pageContext(page({ target: 'beleg_7-x' }));
    expect(schemaProblem(METHODS['context.get'].result.json, c, false)).toBeNull();
    expect(c.target).toBe('beleg_7-x');
    expect((fixtures.calls[0].result as Result<'context.get'>).plugin).toBeDefined();
  });

  it.each([undefined, '', 'a b', '../x', 'a.b', '<b>', ['a', 'b'], 'x'.repeat(101)])('übergeht ein unbrauchbares Ziel: %j', (target) => {
    expect(pageContext(page({ target }))).not.toHaveProperty('target');
  });

  it('baut nur Adressen im Paket', () => {
    expect(packageUrl('auslagen', '1.0.0', 'pruefen/index.html')).toBe('/plugins/auslagen/1.0.0/pruefen/index.html');
    for (const [s, v, p] of [['a/../b', '1.0.0', 'x.html'], ['a', '1.0.0/..', 'x.html'], ['a', '1.0.0', '../x.html'], ['a', '1.0.0', 'x//y.html'], ['a', '1.0.0', '/x.html'], ['a', '1.0.0', 'x.html?a'], ['a', '1.0.0', '.x/y.html'], ['a', '1.0.0', 'x/']])
      expect(() => packageUrl(s, v, p), `${s} ${v} ${p}`).toThrow();
  });
});
