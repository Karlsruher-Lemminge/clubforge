/** Host und Client sprechen über echte MessageChannels; Fenster und Rahmen sind nachgebaut. Das Verhalten echter
 * Browser prüft e2e/plugin-sandbox. */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACT_COMMANDS, BridgeError, HIDDEN, METHODS, connect, type Bridge, type Context, type MethodName, type Params, type Response, type Result } from '@clubforge/plugin-sdk';
import examples from '../../plugin-sdk/fixtures/bridge.v1.json';
import { pluginHandlers } from './handlers.ts';
import { FRAME_ATTRIBUTES, MAX_CALLS, MAX_IN_FLIGHT, openPlugin, type Handlers, type HostOptions } from './host.ts';

/** `{"$bytes": "Text"}` steht in den Beispielen für einen ArrayBuffer, den JSON nicht kennt */
const bytes = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v?.$bytes === 'string' ? new TextEncoder().encode(v.$bytes).buffer : v]));
const fixtures = { ...examples, calls: examples.calls.map((c) => ({ method: c.method, params: bytes(c.params), result: bytes(c.result) })) };

type Listener = (e: unknown) => void;
class FakeWindow {
  parent: FakeWindow = this;
  private listeners = new Set<Listener>();
  addEventListener = (_: string, l: Listener) => void this.listeners.add(l);
  removeEventListener = (_: string, l: Listener) => void this.listeners.delete(l);
  /** `from` ist das Fenster, das sendet */
  receive(data: unknown, from: FakeWindow | null, ports: MessagePort[] = []) {
    const copy: unknown = structuredClone(data);
    queueMicrotask(() => [...this.listeners].forEach((l) => l({ data: copy, source: from, origin: 'null', ports })));
  }
}

function setup(over: Partial<Omit<HostOptions, 'plugin'>> & { plugin?: Partial<HostOptions['plugin']> } = {}) {
  const app = new FakeWindow();
  const inner = new FakeWindow();
  inner.parent = app;
  const attributes: Record<string, string> = {};
  let load: Listener = () => {};
  const frame = {
    contentWindow: { postMessage: (d: unknown, _t: string, ports?: MessagePort[]) => inner.receive(d, app, ports) },
    setAttribute: (k: string, v: string) => void (attributes[k] = v),
    addEventListener: (_: string, l: Listener) => void (load = l),
    removeEventListener: () => void (load = () => {}),
    remove: vi.fn(),
  };
  // Quelle ist das Fenster des Rahmens, so wie der Browser es meldet
  const post = (d: unknown, source: unknown = frame.contentWindow) => app.receive(d, source as FakeWindow);
  const self = Object.assign(inner, { parent: Object.assign(Object.create(app) as object, { postMessage: (d: unknown) => post(d) }) });
  const source = self.parent;
  inner.receive = (d, _from, ports = []) => FakeWindow.prototype.receive.call(inner, d, source as unknown as FakeWindow, ports);
  const onClose = vi.fn();
  const onError = vi.fn();
  const container = { ownerDocument: { defaultView: app, createElement: () => frame }, append: vi.fn() };
  const { plugin, ...rest } = over;
  const host = openPlugin({
    container: container as unknown as HTMLElement,
    src: '/plugins/beispiel/1.0.0/index.html',
    title: 'Beispiel',
    plugin: { id: 'beispiel', version: '1.0.0', identity: 'required', scopes: ALL_SCOPES, ...plugin },
    context: fixtures.calls[0].result as unknown as Context,
    handlers: {},
    onClose,
    onError,
    ...rest,
  });
  opened.push(host);
  return { app, frame, attributes, host, onClose, onError, post, load: () => load({}), connect: (pathname?: string) => connect({ self: Object.assign(self, pathname ? { location: { pathname } } : {}) as unknown as Window, timeoutMs: 1000 }) };
}
const ALL_SCOPES = ['documents:write', 'events:read', 'members:read', 'members:checks', 'groups:read', 'stats:read', 'stats:pseudonymous', ...ACT_COMMANDS.map((c) => `act:${c}`)];
const opened: { close(): void }[] = [];
afterEach(() => opened.splice(0).forEach((h) => h.close()));

const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: BridgeError) => e.code);
const call = (b: Bridge, method: unknown, params: unknown) => b.call(method as MethodName, params as Params<MethodName>);
const answers = Object.fromEntries(fixtures.calls.map((c) => [c.method, async () => c.result])) as unknown as Handlers;

it('verbietet dieselben unsichtbaren Zeichen wie das Manifest', () => {
  const python = readFileSync(new URL('../../../server/clubforge/plugins/manifest.py', import.meta.url), 'utf8');
  const parts = /_HIDDEN = \(r"([^"]+)"\s+r"([^"]+)"\)/.exec(python)!;
  expect(HIDDEN).toBe(`${parts[1]}${parts[2]}\\uDB40-\\uDB43`);
});

describe('Falsches Dokument', () => {
  const at = (pathname: string) => {
    const x = setup({ handlers: answers });
    return x.connect(pathname);
  };
  it('die Seite eines anderen Plugins nimmt die Brücke nicht an', async () => {
    expect(await code(at('/plugins/zweites/1.0.0/index.html'))).toBe('closed');
    expect(await code(at('/plugins/beispiel/2.0.0/index.html'))).toBe('closed');
  });
  it('die eigene schon, auch unter einer Adresse außerhalb von clubforge', async () => {
    expect(await code(at('/plugins/beispiel/1.0.0/index.html'))).toBe('ok');
    expect(await code(at('/probe/index.html'))).toBe('ok');
  });
});

describe('Verbindung', () => {
  it('legt den Rahmen abgeschottet an, gleich den Vorgaben des Servers', () => {
    const { attributes } = setup();
    const server = JSON.parse(readFileSync(new URL('../../../server/clubforge/plugins/headers.v1.json', import.meta.url), 'utf8')) as { iframe: object };
    expect(attributes).toEqual(server.iframe);
    expect(FRAME_ATTRIBUTES.sandbox).not.toContain('allow-same-origin');
  });
  it('spielt die eingefrorenen Aufrufe ab', async () => {
    const b = await setup({ handlers: answers }).connect();
    expect(b.version).toBe(1);
    // `records.get` steht zweimal da (mit und ohne Zustimmung), daher je Beispiel eine eigene Antwort
    for (const c of fixtures.calls) {
      const one = await setup({ handlers: { ...answers, [c.method]: async () => c.result } }).connect();
      expect(await call(one, c.method, c.params), c.method).toEqual(c.result);
    }
  });
  it('nennt eine gefundene Person ohne Zustimmung nur mit Namen', async () => {
    const found = { members: [{ person: null, display_name: 'Ole Beispiel' }] };
    const b = await setup({ handlers: { 'members.search': async () => found } }).connect();
    expect(await b.call('members.search', { query: 'ole' })).toEqual(found);
  });
  it.each(fixtures.rejected)('lehnt mit $code ab: $method $params', async ({ method, params, code: want }) => {
    const b = await setup({ handlers: answers }).connect();
    expect(await code(call(b, method, params))).toBe(want);
  });
  it('gibt fremden Fenstern keinen Port', async () => {
    const onConnect = vi.fn();
    const { post, app } = setup({ onConnect });
    post(fixtures.hello, app);
    post(fixtures.hello, null);
    post(fixtures.hello, new FakeWindow());
    await new Promise((r) => setTimeout(r, 10));
    expect(onConnect).not.toHaveBeenCalled();
    post(fixtures.hello);
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
  });
  it('übergeht eine Wiederholung und schließt bei einem zweiten Dokument', async () => {
    const onConnect = vi.fn();
    const { post, onClose, frame } = setup({ onConnect });
    post(fixtures.hello);
    post(fixtures.hello);
    await new Promise((r) => setTimeout(r, 10));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    post({ ...fixtures.hello, nonce: 'anders' });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith('second_document'));
    await vi.waitFor(() => expect(frame.remove).toHaveBeenCalled());
  });
  it('schließt beim zweiten Laden, auch wenn sich die neue Seite nicht meldet', async () => {
    const { connect: open, load, onClose } = setup();
    load();
    const b = await open();
    expect(onClose).not.toHaveBeenCalled();
    load();
    expect(onClose).toHaveBeenCalledWith('second_document');
    await vi.waitFor(async () => expect(await code(b.call('context.get', {}))).toBe('closed'));
  });
  it('weist eine unbekannte Version ab', async () => {
    const { post, onClose } = setup();
    post({ ...fixtures.hello, versions: [2, '1'] });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith('version_unsupported'));
  });
  it('ohne Host endet der Client mit timeout', async () => {
    const lonely = new FakeWindow();
    Object.assign(lonely, { parent: { postMessage: () => {} } });
    expect(await code(connect({ self: lonely as unknown as Window, timeoutMs: 20 }))).toBe('timeout');
  });
});

describe('Prüfung', () => {
  it('ohne Identität gibt es weder Kennung noch Daten noch Kontext zum Objekt', async () => {
    const { connect: open } = setup({ plugin: { identity: 'none' }, handlers: answers });
    const b = await open();
    expect(Object.keys(await b.call('context.get', {})).sort()).toEqual(['locale', 'plugin', 'settings', 'theme']);
    const free = ['access.token', 'context.get', 'ui.navigate', 'ui.openExternal', 'ui.resize', 'ui.share', 'ui.toast'];
    for (const c of fixtures.calls) expect(await code(call(b, c.method, c.params)), c.method).toBe(free.includes(c.method) ? 'ok' : 'identity_none');
  });
  it('ohne Identität gibt es einen Zugang ohne Person, und nur dessen zwei Felder', async () => {
    const pass = { token: 'a.b.c', expires_at: '2026-12-22T19:00:00.000Z' };
    const b = await setup({ plugin: { identity: 'none', scopes: [] }, handlers: { 'access.token': async () => ({ ...pass, member_id: 'm' }) } }).connect();
    expect(await b.call('access.token', {})).toEqual(pass);
    expect(await code(b.call('identity.token', {}))).toBe('identity_none');
    // Plugins mit Identität: Der Host reicht dafür keinen Handler
    expect(await code((await setup().connect()).call('access.token', {}))).toBe('unavailable');
  });
  it('auch ein Kontextwechsel verrät ohne Identität nichts', async () => {
    const { connect: open, host } = setup({ plugin: { identity: 'none' } });
    const b = await open();
    const seen = new Promise<Context>((r) => b.on('context.changed', r));
    host.setContext(fixtures.calls[0].result as unknown as Context);
    expect(Object.keys(await seen).sort()).toEqual(['locale', 'plugin', 'settings', 'theme']);
  });
  it('verlangt das Recht der Methode, bei act je Command', async () => {
    const b = await setup({ plugin: { scopes: ['act:commitment.set'] }, handlers: answers }).connect();
    for (const c of fixtures.calls) {
      const scoped = METHODS[c.method as MethodName].scope !== null && c.method !== 'act.run';
      expect(await code(call(b, c.method, c.params)), c.method).toBe(scoped ? 'missing_scope' : 'ok');
    }
    expect(await code(b.call('act.run', { command: 'event.create', payload: {} }))).toBe('missing_scope');
  });
  it('gibt fachliche Fehler weiter und verschweigt unerwartete', async () => {
    const { connect: open, onError } = setup({
      handlers: {
        'groups.list': () => Promise.reject(new Error('SELECT geheim FROM intern')),
        'records.get': () => Promise.reject(new BridgeError('conflict', undefined, { version: 3 })),
        'ui.toast': () => Promise.resolve({ zu: 'viel' } as Result<'ui.toast'>),
        'records.delete': () => Promise.resolve(null as unknown as Result<'records.delete'>),
      },
    });
    const b = await open();
    const e = await b.call('groups.list', {}).catch((x: BridgeError) => x);
    expect(e).toMatchObject({ code: 'internal' });
    expect((e as BridgeError).message).not.toContain('geheim');
    const id = fixtures.calls.find((c) => c.method === 'records.get')!.params.id as string;
    expect(await b.call('records.get', { collection: 'a', id }).catch((x: BridgeError) => x)).toMatchObject({ code: 'conflict', details: { version: 3 } });
    expect(await code(b.call('ui.toast', { text: 'x' }))).toBe('ok');
    expect(await code(b.call('records.delete', { collection: 'a', id }))).toBe('internal');
    expect(await code(b.call('events.list', fixtures.calls.find((c) => c.method === 'events.list')!.params as Params<'events.list'>))).toBe('unavailable');
    expect(onError).toHaveBeenCalledTimes(2);
  });
  it('gleichzeitige Tokenabrufe teilen sich einen', async () => {
    // so langsam wie ein Abruf vom Server; sonst ist der erste fertig, bevor der zweite ankommt
    const token = vi.fn<NonNullable<Handlers['identity.token']>>(async (p, ui) => {
      await new Promise((r) => setTimeout(r, 20));
      return answers['identity.token']!(p, ui);
    });
    const b = await setup({ handlers: { ...answers, 'identity.token': token } }).connect();
    const results = await Promise.all([1, 2, 3].map(() => b.call('identity.token', {})));
    expect(new Set(results.map((r) => r.token)).size).toBe(1);
    expect(token).toHaveBeenCalledTimes(1);
    // danach wieder frisch, auch nach einem Fehler
    token.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new BridgeError('rejected');
    });
    expect(await Promise.all([1, 2].map(() => code(b.call('identity.token', {}))))).toEqual(['rejected', 'rejected']);
    expect(await code(b.call('identity.token', {}))).toBe('ok');
    expect(token).toHaveBeenCalledTimes(3);
  });
  it('ein hängender Tokenabruf endet und sperrt nichts', async () => {
    let late: (() => void) | undefined;
    let hang = true;
    const b = await setup({
      tokenTimeoutMs: 20,
      handlers: {
        ...answers,
        'identity.token': (p, ui) => {
          if (!hang) return answers['identity.token']!(p, ui);
          late = () => ui.dialog();
          return new Promise(() => {});
        },
      },
    }).connect();
    expect(await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, () => code(b.call('identity.token', {}))))).toEqual(new Array(MAX_IN_FLIGHT).fill('timeout'));
    // Wacht er später auf, bekommt er keinen Dialog mehr
    expect(late).toThrow();
    hang = false;
    expect(await code(b.call('identity.token', {}))).toBe('ok');
    expect(await code(b.call('ui.openExternal', { url: 'https://example.org/' }))).toBe('ok');
  });
  it('solange die Person im Dialog überlegt, läuft die kurze Frist nicht', async () => {
    const b = await setup({
      tokenTimeoutMs: 20,
      handlers: {
        ...answers,
        'identity.token': async (p, ui) => {
          ui.dialog();
          await new Promise((r) => setTimeout(r, 80));
          return answers['identity.token']!(p, ui);
        },
      },
    }).connect();
    expect(await code(b.call('identity.token', {}))).toBe('ok');
  });
  it('ein Token ohne Rückfrage geht neben einem Dialog, mit Rückfrage nicht', async () => {
    let finish = () => {};
    let ask = false;
    const b = await setup({
      handlers: {
        ...answers,
        'ui.openExternal': () => new Promise((r) => (finish = () => r({}))),
        'identity.token': (p, ui) => {
          if (ask) ui.dialog();
          return answers['identity.token']!(p, ui);
        },
      },
    }).connect();
    const url = 'https://example.org/';
    const first = b.call('ui.openExternal', { url });
    expect(await code(b.call('identity.token', {}))).toBe('ok');
    ask = true;
    expect(await code(b.call('identity.token', {}))).toBe('busy');
    finish();
    await first;
    expect(await code(b.call('identity.token', {}))).toBe('ok');
  });
  it('die Zustimmung sperrt andere Dialoge', async () => {
    let finish = () => {};
    const b = await setup({
      handlers: {
        ...answers,
        'identity.token': async (p, ui) => {
          ui.dialog();
          await new Promise<void>((r) => (finish = r));
          return answers['identity.token']!(p, ui);
        },
      },
    }).connect();
    const url = 'https://example.org/';
    const token = b.call('identity.token', {});
    expect(await code(b.call('ui.openExternal', { url }))).toBe('busy');
    finish();
    await token;
    expect(await code(b.call('ui.openExternal', { url }))).toBe('ok');
  });
  it('nur ein Dialog zugleich, danach wieder frei', async () => {
    const open: (() => void)[] = [];
    const b = await setup({ handlers: { ...answers, 'ui.openExternal': () => new Promise((r) => open.push(() => r({}))) } }).connect();
    const url = 'https://example.org/';
    const first = b.call('ui.openExternal', { url });
    expect(await code(b.call('ui.openExternal', { url }))).toBe('busy');
    open[0]();
    await first;
    const again = b.call('ui.openExternal', { url });
    await vi.waitFor(() => expect(open).toHaveLength(2)); // erst dann ist der zweite Dialog offen
    open[1]();
    expect(await code(again)).toBe('ok');
  });
  it('begrenzt gleichzeitige Aufrufe und Aufrufe je Zeit', async () => {
    let t = 0;
    const release: (() => void)[] = [];
    const b = await setup({ now: () => t, handlers: { 'groups.list': () => new Promise((r) => release.push(() => r({ groups: [] }))) } }).connect();
    const calls = Array.from({ length: MAX_IN_FLIGHT + 1 }, () => code(b.call('groups.list', {})));
    expect(await calls[MAX_IN_FLIGHT]).toBe('rate_limited');
    release.forEach((r) => r());
    expect(await Promise.all(calls.slice(0, MAX_IN_FLIGHT))).toEqual(Array(MAX_IN_FLIGHT).fill('ok'));
    for (let i = MAX_IN_FLIGHT; i < MAX_CALLS; i++) expect(await code(b.call('context.get', {}))).toBe('ok');
    expect(await code(b.call('context.get', {}))).toBe('rate_limited');
    t = 20_000;
    expect(await code(b.call('context.get', {}))).toBe('ok');
  });
  it('übersteht kaputte, zyklische und riesige Nachrichten', async () => {
    const { frame, post } = setup();
    const answersSeen: Response[] = [];
    let raw: MessagePort | undefined;
    // eigener Client, der sich nicht an das SDK hält
    frame.contentWindow.postMessage = (_d, _t, ports) => {
      raw = ports?.[0];
      raw!.onmessage = (e: MessageEvent) => answersSeen.push(e.data as Response);
    };
    post(fixtures.hello);
    await vi.waitFor(() => expect(raw).toBeDefined());
    const cycle: Record<string, unknown> = {};
    cycle.x = cycle;
    for (const bad of [null, 'x', 7, [], {}, { v: 2, id: 1 }, { v: 1, id: 'x', method: 'context.get', params: {} }, { v: 1, id: NaN }]) raw!.postMessage(bad);
    raw!.postMessage({ v: 1, id: 1, method: 'context.get', params: cycle });
    raw!.postMessage({ v: 1, id: 2, method: 'context.get', params: { x: 'y'.repeat(400_000) } });
    raw!.postMessage({ v: 1, id: 3, method: 'context.get', params: {} });
    await vi.waitFor(() => expect(answersSeen).toHaveLength(3));
    expect(answersSeen.map((r) => (r.ok ? 'ok' : r.error.code))).toEqual(['invalid_message', 'invalid_message', 'ok']);
    raw!.close();
  });
});

const noFiles = { upload: async () => ({}), download: async () => ({ data: new ArrayBuffer(1), mime: 'image/webp' }) };

describe('Token mit den Handlern der App', () => {
  it('drei Aufrufe zugleich: ein Dialog, drei gleiche Tokens; solange er offen ist, kein zweiter', async () => {
    let agreed = false;
    let answer!: (extra: string[] | null) => void;
    let issued = 0;
    const consent = vi.fn(() => new Promise<string[] | null>((r) => (answer = r)));
    const openExternal = vi.fn(async () => true);
    const api = {
      get: async () => ({ missing: ['identity'], possible: ['identity'], grants: [] }),
      send: async (method: string, path: string) => {
        if (method === 'PUT') agreed = true;
        else if (path.endsWith('/token')) {
          if (!agreed) throw Object.assign(new Error(), { status: 403, code: 'consent_required' });
          return { token: `a.b.${++issued}`, expires_at: '2026-12-22T10:00:00Z' };
        }
        return {};
      },
      ...noFiles,
    };
    const handlers = pluginHandlers('beispiel', 'required', api, { person: 'person-a', consent, openExternal, ownHosts: [], gone: () => {}, toast: vi.fn(), resize: vi.fn(), navigate: vi.fn() });
    const b = await setup({ handlers }).connect();
    const three = Promise.all([1, 2, 3].map(() => b.call('identity.token', {})));
    await vi.waitFor(() => expect(consent).toHaveBeenCalled());
    expect(await code(b.call('ui.openExternal', { url: 'https://example.org/' }))).toBe('busy');
    expect(openExternal).not.toHaveBeenCalled();
    answer([]);
    const tokens = await three;
    expect(new Set(tokens.map((t) => t.token))).toEqual(new Set(['a.b.1']));
    expect(consent).toHaveBeenCalledTimes(1);
    expect(await code(b.call('ui.openExternal', { url: 'https://example.org/' }))).toBe('ok');
  });
});

describe('Datensätze von Personen ohne Zustimmung', () => {
  it('kommen mit null durch die Brücke und lassen sich so zurückschreiben', async () => {
    const id = '0190f8a0-0000-7000-8000-000000000001';
    const at = '2026-12-22T10:00:00.000Z';
    const row = { id, collection: 'belege', owner: { type: 'member', id: null }, author: null, mine: null, data: { person: null }, version: 1, created_at: at, updated_at: at };
    const send = vi.fn(async () => ({ ...row, version: 2 }));
    const api = { get: async (path: string) => (path.includes(id) ? row : { records: [row], next_cursor: null }), send, ...noFiles };
    const ui = { person: 'person-a', consent: async () => null, openExternal: async () => false, ownHosts: [], gone: () => {}, toast: vi.fn(), resize: vi.fn(), navigate: vi.fn() };
    const b = await setup({ handlers: pluginHandlers('beispiel', 'required', api, ui) }).connect();
    expect((await b.call('records.list', { collection: 'belege' })).records).toEqual([row]);
    const r = await b.call('records.get', { collection: 'belege', id });
    expect((await b.call('records.put', { collection: r.collection, id: r.id, owner: r.owner, data: r.data, version: r.version })).version).toBe(2);
    expect(send).toHaveBeenCalledWith('PUT', `/api/v1/plugins/beispiel/records/belege/${id}`, { owner: undefined, data: { person: null }, version: 1 });
    // Filtern nach einer nicht genannten Person geht nicht
    expect(await code(call(b, 'records.list', { collection: 'belege', owner: r.owner }))).toBe('invalid_params');
  });
});
