import { afterEach, describe, expect, it, vi } from 'vitest';

import { BridgeError, METHODS, schemaProblem, type Result } from '@clubforge/plugin-sdk';

import fixtures from '../../plugin-sdk/fixtures/bridge.v1.json';
import { packageUrl, pageContext, type PageContext } from './context.ts';
import { forgetRefusals, pluginHandlers, toBridgeError, type HostUi, type PluginApi } from './handlers.ts';
import { CONSENT_TIMEOUT_MS, visibleContext, type HandlerUi } from './host.ts';

const problem = (status: number, code?: string) => Object.assign(new Error('geheimer Text'), { status, code });
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof BridgeError ? e.code : 'roh'));
const TOKEN = { token: 'a.b.c', expires_at: '2026-12-22T10:00:00Z' };

/** API mit Zustimmung wie auf dem Server: kein Token, solange etwas fehlt */
function setup(answer: string[] | null | HostUi['consent'] = [], identity: 'required' | 'none' = 'required', person = 'person-a') {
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
    upload: async (path, data) => (calls.push(`UPLOAD ${path} ${data.byteLength}`), {}),
    download: async (path) => (calls.push(`DOWNLOAD ${path}`), { data: new ArrayBuffer(3), mime: 'image/webp' }),
  };
  const host = {
    person,
    consent: vi.fn<HostUi['consent']>(typeof answer === 'function' ? answer : async () => answer),
    toast: vi.fn<HostUi['toast']>(),
    resize: vi.fn<HostUi['resize']>(),
    navigate: vi.fn<HostUi['navigate']>(),
    openExternal: vi.fn<HostUi['openExternal']>(async () => true),
    share: vi.fn<NonNullable<HostUi['share']>>(async () => true),
    ownHosts: ['verein.example.org'],
    gone: vi.fn<HostUi['gone']>(),
  };
  const ui: HandlerUi = { dialog: vi.fn() };
  return { api, calls, host, ui, missing, h: pluginHandlers('auslagen', identity, api, host) };
}
afterEach(() => {
  vi.useRealTimers();
  forgetRefusals(); // wie ein Neuladen der Seite
});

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

  it('nennt die geöffnete Seite; ohne Freigabe oder Seite ist Schluss', async () => {
    const { h, ui, calls, api, host, missing } = setup();
    missing.clear();
    await h['identity.token']!({}, ui);
    await pluginHandlers('auslagen', 'required', api, { ...host, page: 'start' })['identity.token']!({}, ui);
    expect(calls).toEqual(['POST /api/v1/plugins/auslagen/token', 'POST /api/v1/plugins/auslagen/token {"page":"start"}']);
    for (const gone of ['plugin_not_found', 'page_not_found']) {
      host.gone.mockClear();
      api.send = async () => { throw problem(404, gone); };
      expect(await code(h['identity.token']!({}, ui))).toBe('unavailable');
      expect(host.gone).toHaveBeenCalledTimes(1);
    }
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
    expect(Object.keys(h).sort()).toEqual(['access.token', 'ui.navigate', 'ui.openExternal', 'ui.resize', 'ui.share', 'ui.toast']);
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
    await h['events.list']!({ from: '2026-12-22T00:00:00Z', to: '2027-01-01T00:00:00Z', responsibles: true, club: true }, ui);
    expect(await h['notify.send']!({ notice: 'eingereicht', target: 'b-17' }, ui)).toEqual({});
    await h['members.search']!({ query: 'a&limit=50#', limit: 3 }, ui);
    await h['records.list']!({ collection: 'belege', owner: { type: 'event', id }, mine: true }, ui);
    await h['records.put']!({ collection: 'belege', owner: { type: 'club' }, data: { a: 1 } }, ui);
    await h['records.put']!({ collection: 'belege', owner: { type: 'club' }, data: { a: 1 }, id, version: 2 }, ui);
    expect(await h['records.delete']!({ collection: 'belege', id, version: 2 }, ui)).toEqual({});
    const base = '/api/v1/plugins/auslagen';
    expect(calls).toEqual([
      `GET ${base}/events?from=2026-12-22T00%3A00%3A00%2B01%3A00&to=2027-01-01T00%3A00%3A00Z`,
      `GET ${base}/events?from=2026-12-22T00%3A00%3A00Z&to=2027-01-01T00%3A00%3A00Z&responsibles=true&club=true`,
      `POST ${base}/notify {"notice":"eingereicht","target":"b-17"}`,
      `GET ${base}/members?query=a%26limit%3D50%23&limit=3`,
      `GET ${base}/records/belege?owner_type=event&owner_id=${id}&mine=true`,
      expect.stringMatching(new RegExp(`^POST ${base}/records/belege {"id":"[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}","owner":{"type":"club"},"data":{"a":1}}$`)),
      `PUT ${base}/records/belege/${id} {"owner":{"type":"club"},"data":{"a":1},"version":2}`,
      `DELETE ${base}/records/belege/${id}?version=2`,
    ]);
  });
});

describe('Anlegen bei schlechter Verbindung', () => {
  const put = async (...answers: (() => unknown)[]) => {
    const { api, host, ui } = setup();
    const ids: string[] = [];
    api.send = async (_m, _p, body) => {
      ids.push((body as { id: string }).id);
      return answers[ids.length - 1]();
    };
    const got = await pluginHandlers('auslagen', 'required', api, host)['records.put']!({ collection: 'belege', owner: { type: 'club' }, data: {} }, ui).catch((e: unknown) => e);
    return { ids, got };
  };
  const fail = (status: number, name?: string) => () => {
    throw problem(status, name);
  };

  it('wiederholt nach einem Netzfehler einmal, mit derselben ID, und gibt den Datensatz zurück', async () => {
    const { ids, got } = await put(fail(0), () => ({ id: 'x' }));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
    expect(got).toEqual({ id: 'x' });
  });
  it('höchstens einmal, und nicht nach einer Antwort des Servers', async () => {
    const twice = await put(fail(0), fail(0), () => ({}));
    expect(twice.ids).toHaveLength(2);
    expect((twice.got as BridgeError).code).toBe('offline');
    for (const status of [422, 503]) expect((await put(fail(status))).ids).toHaveLength(1);
  });
  it('jeder Datensatz bekommt eine eigene ID', async () => {
    expect((await put(() => ({}))).ids[0]).not.toBe((await put(() => ({}))).ids[0]);
  });
});

describe('Anlegen mit key', () => {
  const fail = (status: number, name?: string) => () => {
    throw problem(status, name);
  };
  const page = (...answers: (() => unknown)[]) => {
    const { api, host, ui } = setup();
    const sent: { id: string; key?: string }[] = [];
    api.send = async (_m, _p, body) => {
      sent.push(body as { id: string });
      return answers[sent.length - 1]();
    };
    const h = pluginHandlers('auslagen', 'required', api, host);
    const put = (data: Record<string, string> = {}, more: object = { key: 'k' }) =>
      h['records.put']!({ collection: 'belege', owner: { type: 'club' }, data, ...more } as never, ui).then(
        () => 'ok',
        (e: BridgeError) => String(e.details?.problem ?? e.code),
      );
    return { put, sent };
  };
  const ok = () => ({});

  it('wiederholt mit derselben ID und nennt dem Server den Schlüssel', async () => {
    const { put, sent } = page(fail(503), ok, ok, ok);
    expect([await put(), await put(), await put({}, { key: 'anderer' }), await put({}, {})]).toEqual(['offline', 'ok', 'ok', 'ok']);
    expect(sent.map((b) => b.key)).toEqual(['k', 'k', 'anderer', undefined]);
    expect(sent[1].id).toBe(sent[0].id);
    expect(new Set(sent.map((b) => b.id)).size).toBe(3);
  });
  it('eine neu geöffnete Seite fängt mit einer neuen ID an', async () => {
    const [a, b] = [page(ok), page(ok)];
    await Promise.all([a.put(), b.put()]);
    expect(a.sent[0].id).not.toBe(b.sent[0].id);
  });
  it('ohne Zustimmung: angelegt mit diesem Inhalt oder vielleicht mit einem anderen', async () => {
    const taken = fail(409, 'record_id_taken');
    const same = page(fail(503), taken);
    expect([await same.put({ a: '1' }), await same.put({ a: '1' })]).toEqual(['offline', 'record_id_taken']);
    const other = page(fail(503), taken);
    expect([await other.put({ a: '1' }), await other.put({ a: '2' })]).toEqual(['offline', 'record_key_used']);
    // zurück zum ersten Inhalt: der ist angelegt, der zweite war es nie
    const back = page(fail(503), taken, taken);
    expect([await back.put({ a: '1' }), await back.put({ a: '2' }), await back.put({ a: '1' })]).toEqual(['offline', 'record_key_used', 'record_id_taken']);
    // was der Server abgelehnt hat, ist sicher nicht gespeichert
    const fixed = page(fail(422, 'invalid_record'), fail(503), taken);
    expect([await fixed.put({ a: '1' }), await fixed.put({ a: '2' }), await fixed.put({ a: '2' })]).toEqual(['invalid_record', 'offline', 'record_id_taken']);
  });
  it('nach einem Erfolg zählt nur noch dessen Inhalt', async () => {
    // mit Zustimmung angelegt, dann widerrufen: Der Server legt unter der gemerkten ID einen zweiten an
    const { put } = page(ok, ok, fail(409, 'record_id_taken'));
    expect([await put({ a: '1' }), await put({ a: '2' }), await put({ a: '2' })]).toEqual(['ok', 'ok', 'record_id_taken']);
  });
  it('nur beim Anlegen; ein älterer Server kennt ihn nicht', async () => {
    const { put, sent } = page(fail(422, 'invalid_input'));
    expect(await put({}, { key: 'k', id: '0190f8a0-0000-7000-8000-000000000001' })).toBe('invalid_params');
    expect(sent).toEqual([]);
    expect(await put()).toBe('invalid_params');
  });
});

describe('Personen ohne Zustimmung stehen als null da', () => {
  const id = '0190f8a0-0000-7000-8000-000000000001';
  const owner = { type: 'member' as const, id: null };

  it('beim Ändern bleibt der Besitzer, wie er ist, und null in data geht mit', async () => {
    const { h, ui, calls } = setup();
    await h['records.put']!({ collection: 'belege', id, owner, data: { person: null }, version: 2 }, ui);
    expect(calls).toEqual([`PUT /api/v1/plugins/auslagen/records/belege/${id} {"data":{"person":null},"version":2}`]);
  });
  it('beim Anlegen wird daraus nicht „ich selbst“', async () => {
    const { h, ui, calls } = setup();
    expect(await code(h['records.put']!({ collection: 'belege', owner, data: {} }, ui))).toBe('invalid_params');
    expect(calls).toEqual([]);
    await h['records.put']!({ collection: 'belege', owner: { type: 'member' }, data: {} }, ui);
    expect(calls[0]).toContain('"owner":{"type":"member"}');
  });
});

describe('Ein Plugin kann an den Adressen der Datensätze nichts ändern', () => {
  const id = '0190f8a0-0000-7000-8000-000000000001';
  const evil = ['?ids=member', 'belege?ids=member', 'a&ids=member', 'a%3fids=member', 'a/b', '..', '../members', 'a#b', 'A', ''];

  it.each(evil)('Sammlung oder ID %j: keine Anfrage', async (bad) => {
    const { h, ui, calls } = setup();
    for (const p of [
      () => h['records.list']!({ collection: bad }, ui),
      () => h['records.get']!({ collection: bad, id }, ui),
      () => h['records.get']!({ collection: 'belege', id: bad }, ui),
      () => h['records.put']!({ collection: bad, owner: { type: 'club' }, data: {} }, ui),
      () => h['records.delete']!({ collection: 'belege', id: bad }, ui),
    ])
      expect(await code(p())).toBe('invalid_params');
    if (bad) expect(await code(h['records.put']!({ collection: 'belege', id: bad, owner: { type: 'club' }, data: {} }, ui))).toBe('invalid_params');
    expect(calls).toEqual([]);
  });

  it.each(evil.filter(Boolean))('Cursor und Besitzer %j bleiben ein Wert', async (bad) => {
    const { h, ui, calls } = setup();
    const extra = { collection: 'belege', cursor: bad, owner: { type: 'event', id: bad }, ids: 'member' };
    await h['records.list']!(extra as never, ui);
    const url = new URL(calls[0].slice(4), 'https://example.org');
    expect(url.pathname).toBe('/api/v1/plugins/auslagen/records/belege');
    expect([...url.searchParams.keys()].sort()).toEqual(['cursor', 'owner_id', 'owner_type']);
    expect(url.searchParams.get('cursor')).toBe(bad);
  });

  it('Dokumente: Art und Schlüssel bleiben Teile des Pfads', async () => {
    const { h, ui, calls } = setup();
    await h['documents.read']!({ kind: 'plan', key: 'plan-2027' }, ui);
    expect(calls).toEqual(['DOWNLOAD /api/v1/plugins/auslagen/documents/plan/plan-2027/pdf']);
    calls.length = 0;
    for (const bad of ['../x', 'a/b', '', 'a?b']) {
      expect(await code(h['documents.read']!({ kind: 'plan', key: bad }, ui))).toBe('invalid_params');
      expect(await code(h['documents.put']!({ kind: 'plan', key: bad, title: 'x', content: {} }, ui))).toBe('invalid_params');
    }
    expect(calls).toEqual([]);
  });

  it('Dateien: Name bleibt ein Wert, nur gültige Kennungen gehen hinaus', async () => {
    const { h, ui, calls } = setup();
    await h['files.upload']!({ collection: 'belege', name: 'a&name=b/../c.pdf', data: new ArrayBuffer(4) }, ui);
    expect((await h['files.read']!({ collection: 'belege', record: id, id, variant: 'preview' }, ui)).data.byteLength).toBe(3);
    const base = '/api/v1/plugins/auslagen';
    expect(calls).toEqual([`UPLOAD ${base}/files/belege?name=a%26name%3Db%2F..%2Fc.pdf 4`, `DOWNLOAD ${base}/records/belege/${id}/files/${id}?variant=preview`]);
    calls.length = 0;
    for (const bad of ['../x', 'a/b', '']) {
      expect(await code(h['files.upload']!({ collection: bad, name: 'a', data: new ArrayBuffer(1) }, ui))).toBe('invalid_params');
      expect(await code(h['files.read']!({ collection: 'belege', record: bad, id }, ui))).toBe('invalid_params');
      expect(await code(h['files.read']!({ collection: 'belege', record: id, id: bad }, ui))).toBe('invalid_params');
    }
    expect(calls).toEqual([]);
  });

  it('zusätzliche Felder kommen auch beim Schreiben nicht durch', async () => {
    const { h, ui, calls } = setup();
    await h['records.put']!({ collection: 'belege', id, owner: { type: 'club' }, data: {}, ids: 'member' } as never, ui);
    await h['records.delete']!({ collection: 'belege', id, version: '1&ids=member' } as never, ui);
    expect(calls[0]).not.toContain('ids');
    expect([...new URL(calls[1].slice(7), 'https://example.org').searchParams.keys()]).toEqual(['version']);
  });
});

describe('Statistik', () => {
  it('reicht Zeitraum, Gruppe und Fortsetzung weiter', async () => {
    const { h, ui, calls } = setup();
    const rudel_id = '0192f0c1-0000-7000-8000-000000000005';
    await code(h['stats.series']!({ period: 'quarter', from: '2026-Q1', to: '2026-Q2', rudel_id }, ui));
    await code(h['stats.commitments']!({ from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z', cursor: 'abc' }, ui));
    const [a, b] = calls.slice(-2).map((c) => new URL(c.split(' ')[1]!, 'https://example.org'));
    expect(a!.pathname).toMatch(/\/stats\/series$/);
    expect(Object.fromEntries(a!.searchParams)).toEqual({ period: 'quarter', from: '2026-Q1', to: '2026-Q2', rudel_id });
    expect(b!.pathname).toMatch(/\/stats\/commitments$/);
    expect(b!.searchParams.get('cursor')).toBe('abc');
  });
});

describe('Oberfläche', () => {
  it('Teilen: Abbrechen gilt nur für dieses Mal, ohne Chats gibt es das nicht', async () => {
    const { h, ui, host } = setup();
    host.share.mockResolvedValueOnce(false);
    expect(await code(h['ui.share']!({ text: 'Bitte melden', target: 'meldung' }, ui))).toBe('cancelled');
    expect(await code(h['ui.share']!({}, ui))).toBe('ok');
    expect(host.share.mock.calls).toEqual([['Bitte melden', 'meldung'], [undefined, undefined]]);
    const browser = pluginHandlers('auslagen', 'required', setup().api, { ...host, share: undefined });
    expect(await code(browser['ui.share']!({}, ui))).toBe('unavailable');
  });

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
    [403, 'stats_forbidden', 'forbidden'],
    [422, 'period_open', 'rejected'],
    [403, 'consent_required', 'consent_required'],
    [404, 'plugin_not_found', 'unavailable'],
    [404, 'not_found', 'not_found'],
    [409, 'identity_none', 'identity_none'],
    [409, 'version_conflict', 'conflict'],
    [429, undefined, 'rate_limited'],
    [503, 'maintenance', 'offline'],
    [422, 'constructor', 'rejected'],
    [422, 'quota_exceeded', 'quota_exceeded'],
    [429, 'upload_quota', 'rejected'],
    [503, 'attachments_off', 'unavailable'],
    [415, 'unsupported_type', 'rejected'],
    [413, 'too_large', 'rejected'],
    [404, 'collection_not_found', 'not_found'],
    [409, 'record_id_taken', 'rejected'],
    [409, 'record_key_used', 'rejected'],
    [403, 'limited_to_groups', 'rejected'],
    [403, 'open_to_everyone', 'rejected'],
    [409, 'limit_reached', 'rejected'],
    [409, 'decline_closed', 'rejected'],
    [422, 'invalid_period', 'rejected'],
    [422, 'blocked_word', 'rejected'],
    [403, 'muted', 'rejected'],
    [403, 'rules_not_accepted', 'rejected'],
  ])('%i %s → %s', (status, name, want) => {
    const e = toBridgeError(problem(status, name)) as BridgeError;
    expect(e.code).toBe(want);
    expect(e.message).not.toContain('geheim');
  });

  it('nennt bei rejected den Code und lässt Unerwartetes roh, damit das Plugin nur `internal` sieht', () => {
    expect((toBridgeError(problem(422, 'invalid_record')) as BridgeError).details).toEqual({ problem: 'invalid_record' });
    expect((toBridgeError({ ...problem(409, 'limit_reached'), problem: { limit: 'schicht-voll', detail: 'geheim' } }) as BridgeError).details).toEqual({ problem: 'limit_reached', limit: 'schicht-voll' });
    expect((toBridgeError({ ...problem(409, 'decline_closed'), problem: { days: 14, detail: 'geheim' } }) as BridgeError).details).toEqual({ problem: 'decline_closed', days: 14 });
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

describe('Ein Nein gilt bis zum Neuladen', () => {
  it('danach fragt die App nicht mehr, auch nicht für eine andere Seite desselben Plugins', async () => {
    const first = setup(null);
    expect(await code(first.h['identity.token']!({}, first.ui))).toBe('consent_denied');
    const next = setup([]); // neue Seite, neue Handler
    expect(await code(next.h['identity.token']!({}, next.ui))).toBe('consent_denied');
    expect(next.host.consent).not.toHaveBeenCalled();
    expect(next.ui.dialog).not.toHaveBeenCalled();
    // Gegenprobe: ein anderes Plugin und ein Neuladen fragen
    await pluginHandlers('anderes', 'required', next.api, next.host)['identity.token']!({}, next.ui);
    expect(next.host.consent).toHaveBeenCalledTimes(1);
    next.missing.add('identity');
    forgetRefusals();
    expect(await code(next.h['identity.token']!({}, next.ui))).toBe('ok');
  });

  it('nur für die Person, die Nein gesagt hat: Abmelden lädt die Seite nicht neu', async () => {
    const link = (s: ReturnType<typeof setup>) => code(s.h['ui.openExternal']!({ url: 'https://example.org/' }, s.ui));
    const a = setup(null);
    a.host.openExternal.mockResolvedValue(false);
    expect(await code(a.h['identity.token']!({}, a.ui))).toBe('consent_denied');
    expect(await link(a)).toBe('cancelled');
    const b = setup([], 'required', 'person-b');
    expect(await code(b.h['identity.token']!({}, b.ui))).toBe('ok');
    expect(b.host.consent).toHaveBeenCalledTimes(1);
    expect(await link(b)).toBe('ok');
    // Zurück bei A gilt das Nein weiter
    const again = setup([]);
    expect(await code(again.h['identity.token']!({}, again.ui))).toBe('consent_denied');
    expect(await link(again)).toBe('cancelled');
    expect(again.host.consent).not.toHaveBeenCalled();
    expect(again.host.openExternal).not.toHaveBeenCalled();
  });

  it('fehlt die Zustimmung woanders, weiß die Seite, ob Fragen noch lohnt', async () => {
    const { h, ui, api, host } = setup(null);
    vi.spyOn(api, 'get').mockImplementation(async (path) => {
      if (path.endsWith('/consent')) return { missing: ['identity'], possible: ['identity'], grants: [] };
      throw problem(403, 'consent_required');
    });
    const list = () => code(h['records.list']!({ collection: 'belege', mine: true }, ui));
    expect(await list()).toBe('consent_required');
    vi.spyOn(api, 'send').mockRejectedValue(problem(403, 'consent_required'));
    const create = () => code(h['records.put']!({ collection: 'belege', owner: { type: 'member' }, data: {} }, ui));
    expect(await create()).toBe('consent_required');
    expect(api.send).toHaveBeenCalledTimes(1); // keine Wiederholung
    expect(host.consent).not.toHaveBeenCalled(); // fragen soll die Seite, wenn es passt
    expect(await code(h['identity.token']!({}, ui))).toBe('consent_denied');
    expect(await list()).toBe('consent_denied');
    expect(await create()).toBe('consent_denied');
  });

  it('wer woanders zugestimmt hat, bekommt trotzdem ein Token', async () => {
    const { h, ui, missing } = setup(null);
    expect(await code(h['identity.token']!({}, ui))).toBe('consent_denied');
    missing.clear();
    expect(await h['identity.token']!({}, ui)).toEqual(TOKEN);
  });

  it('eine verstrichene Frist ist kein Nein', async () => {
    vi.useFakeTimers();
    const { h, ui, host } = setup((_, s) => new Promise((r) => s.addEventListener('abort', () => r(null))));
    const late = code(h['identity.token']!({}, ui));
    await vi.advanceTimersByTimeAsync(CONSENT_TIMEOUT_MS);
    expect(await late).toBe('timeout');
    host.consent.mockResolvedValueOnce([]);
    expect(await code(h['identity.token']!({}, ui))).toBe('ok');
  });

  it('auch für Links nach außen', async () => {
    const { h, ui, host, api } = setup();
    const open = (x = h) => code(x['ui.openExternal']!({ url: 'https://example.org/a' }, ui));
    expect(await open()).toBe('ok');
    host.openExternal.mockResolvedValueOnce(false);
    expect(await open()).toBe('cancelled');
    expect(await open(pluginHandlers('auslagen', 'required', api, host))).toBe('cancelled');
    expect(host.openExternal).toHaveBeenCalledTimes(2);
    expect(await code(h['identity.token']!({}, ui))).toBe('ok'); // die Zustimmung ist davon unberührt
  });
});

describe('Links auf die eigene Adresse', () => {
  it.each(['https://verein.example.org/profile', 'https://VEREIN.example.org/x', 'https://verein.example.org./x', 'https://verein.example.org:8443/x', 'https://verein.example.org', 'https://[kaputt/x'])('%s: abgelehnt ohne Dialog', async (url) => {
    const { h, ui, host } = setup();
    expect(await code(h['ui.openExternal']!({ url }, ui))).toBe('invalid_params');
    expect(host.openExternal).not.toHaveBeenCalled();
  });
  it('fremde gehen, auch mit der eigenen im Pfad', async () => {
    const { h, ui } = setup();
    expect(await code(h['ui.openExternal']!({ url: 'https://example.org/club.example.org' }, ui))).toBe('ok');
  });
});

describe('Abgeschaltetes Plugin', () => {
  it('schließt die Seite beim ersten Aufruf, der es merkt', async () => {
    const { h, api, host, ui } = setup();
    api.send = api.get = async () => {
      throw problem(404, 'plugin_not_found');
    };
    expect(await code(h['groups.list']!({}, ui))).toBe('unavailable');
    expect(host.gone).toHaveBeenCalledTimes(1);
    expect(await code(h['identity.token']!({}, ui))).toBe('unavailable');
    expect(host.gone).toHaveBeenCalledTimes(2);
    api.get = async () => {
      throw problem(404, 'not_found');
    };
    await code(h['groups.list']!({}, ui));
    expect(host.gone).toHaveBeenCalledTimes(2);
  });
});
