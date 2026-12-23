/** Mitteilungen der App über das Push-Gateway: Ablauf gegen ein nachgebautes Gateway und nachgebaute Vereine. */
import { beforeEach, describe, expect, it } from 'vitest';

import { createNativePush, type NativePush, type NativePushDeps, openTarget, type PushClub, type PushInstance } from './native-push';

const GW = 'https://push.example.org';
const A: PushClub = { host: 'a.example.org', name: 'Verein A', gateway: GW, transports: ['apns', 'fcm'] };
const B: PushClub = { ...A, host: 'b.example.org', name: 'Verein B' };

class Gateway {
  n = 0;
  offline = false;
  failPut = 0;
  devices = new Map<string, { target: string; body: Record<string, unknown> }>();
  endpoints = new Map<string, { token: string; vapid: string }>();
  log: string[] = [];

  request: NativePushDeps['request'] = async (method, url, { token, body } = {}) => {
    const path = url.slice(GW.length);
    this.log.push(`${method} ${path}`);
    await Promise.resolve();
    if (this.offline) throw new Error('offline');
    if (method === 'POST' && path === '/v1/devices') {
      const t = `tok-${++this.n}`;
      this.devices.set(t, { target: String(body?.target), body: body ?? {} });
      return { status: 201, json: { device_id: `dev-${this.n}`, token: t } };
    }
    if (!token || !this.devices.has(token)) return { status: 401, json: { code: 'unauthorized' } };
    if (method === 'PUT') {
      if (this.failPut) return { status: this.failPut, json: null };
      this.devices.set(token, { target: String(body?.target), body: body ?? {} });
      return { status: 204, json: null };
    }
    if (method === 'POST' && path === '/v1/endpoints') {
      const id = `ep-${++this.n}`;
      this.endpoints.set(id, { token, vapid: String(body?.vapid_key) });
      return { status: 201, json: { endpoint_id: id, endpoint: `${GW}/v1/push/${id}` } };
    }
    if (method === 'DELETE' && path === '/v1/devices/me') {
      this.devices.delete(token);
      for (const [id, e] of this.endpoints) if (e.token === token) this.endpoints.delete(id);
      return { status: 204, json: null };
    }
    if (method === 'DELETE') {
      this.endpoints.delete(path.split('/').pop() ?? '');
      return { status: 204, json: null };
    }
    return { status: 404, json: null };
  };
}

class Instance implements PushInstance {
  vapid = 'vapid-1';
  offline = false;
  subs: { id: string; endpoint: string; keys: { p256dh: string; auth: string } }[] = [];
  async vapidKey() {
    if (this.offline) throw new Error('offline');
    return this.vapid;
  }
  async list() {
    if (this.offline) throw new Error('offline');
    return this.subs;
  }
  async subscribe(s: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    this.subs.push({ id: `sub-${this.subs.length + 1}`, ...s });
  }
  async unsubscribe(id: string) {
    if (this.offline) throw new Error('offline');
    this.subs = this.subs.filter((s) => s.id !== id);
  }
}

let gw: Gateway;
let a: Instance;
let b: Instance;
let kv: Map<string, string>;
let keys: Map<string, { host: string; club: string }>;
let target: string;
let push: NativePush;

const make = (extra: Partial<NativePushDeps> = {}) =>
  createNativePush({
    platform: 'ios',
    appId: 'org.example.app',
    available: () => true,
    environment: () => 'sandbox',
    token: async () => target,
    request: gw.request,
    store: { get: async (k) => kv.get(k) ?? null, set: async (k, v) => void kv.set(k, v), remove: async (k) => void kv.delete(k) },
    keys: {
      createKeys: async (id, host, club) => {
        for (const [k, v] of keys) if (v.host === host) keys.delete(k);
        keys.set(id, { host, club });
        return { p256dh: `p-${id}`, auth: `a-${id}` };
      },
      hasKeys: async (id) => keys.has(id),
      setClub: async (host, club) => {
        for (const v of keys.values()) if (v.host === host) v.club = club;
      },
      removeClub: async (host) => {
        for (const [k, v] of keys) if (v.host === host) keys.delete(k);
      },
    },
    ...extra,
  });

beforeEach(() => {
  gw = new Gateway();
  a = new Instance();
  b = new Instance();
  kv = new Map();
  keys = new Map();
  target = 'aa11';
  push = make();
});

describe('anmelden', () => {
  it('legt Gerät, Endpunkt, Schlüssel und Abo an', async () => {
    await push.ensure(A, a);
    expect([...gw.devices.values()][0].body).toEqual({
      platform: 'ios', transport: 'apns', target: 'aa11', target_kind: 'token', environment: 'sandbox', app_id: 'org.example.app',
    });
    expect(a.subs).toEqual([{ id: 'sub-1', endpoint: `${GW}/v1/push/ep-2`, keys: { p256dh: 'p-ep-2', auth: 'a-ep-2' } }]);
    expect(gw.endpoints.get('ep-2')?.vapid).toBe('vapid-1');
    expect(keys.get('ep-2')).toEqual({ host: A.host, club: 'Verein A' });
    expect(await push.endpoint(A.host)).toBe(`${GW}/v1/push/ep-2`);
  });

  it('meldet Android als FCM', async () => {
    push = make({ platform: 'android', environment: () => 'production' });
    await push.ensure(A, a);
    expect([...gw.devices.values()][0].body).toMatchObject({ platform: 'android', transport: 'fcm', environment: 'production' });
  });

  it('nutzt für den zweiten Verein dasselbe Gerät und ändert beim zweiten Lauf nichts', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    await push.ensure(A, a);
    expect(gw.devices.size).toBe(1);
    expect(gw.endpoints.size).toBe(2);
    expect([a.subs.length, b.subs.length]).toEqual([1, 1]);
  });

  it('legt bei gleichzeitigen Aufrufen nur ein Gerät an', async () => {
    await Promise.all([push.ensure(A, a), push.ensure(A, a), push.ensure(B, b)]);
    expect(gw.devices.size).toBe(1);
    expect(gw.endpoints.size).toBe(2);
    expect(a.subs).toHaveLength(1);
  });

  it('übernimmt einen neuen Vereinsnamen', async () => {
    await push.ensure(A, a);
    await push.ensure({ ...A, name: 'Neu' }, a);
    expect([...keys.values()]).toEqual([{ host: A.host, club: 'Neu' }]);
  });
});

describe('Lebenszeichen und Token-Wechsel', () => {
  it('meldet das Ziel nach einem Neustart der App genau einmal, auch bei mehreren Vereinen', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    push = make();
    gw.log = [];
    await push.ensure(A, a);
    await push.ensure(B, b);
    expect(gw.log).toEqual(['PUT /v1/devices/me/target']);
  });

  it('meldet ein gewechseltes Token', async () => {
    await push.ensure(A, a);
    target = 'bb22';
    await push.ensure(A, a);
    expect([...gw.devices.values()].map((d) => d.target)).toEqual(['bb22']);
    expect(gw.endpoints.size).toBe(1);
  });

  it('behält das Gerät, wenn das Gateway das Ziel gerade nicht annimmt', async () => {
    await push.ensure(A, a);
    push = make();
    gw.failPut = 429;
    await push.ensure(A, a);
    expect(gw.devices.size).toBe(1);
    expect(gw.endpoints.size).toBe(1);
  });
});

/** iOS meldet das Token nach jeder Abfrage erneut, auch unverändert. Die App hängt daran `ensure` wie `DesktopSession`. */
describe('Token-Meldungen des Systems', () => {
  let asked: number;
  let runs: Promise<void>[];
  const onToken = (t: string) => {
    if (asked < 20 && push.tokenChanged(t)) runs.push(push.ensure(A, a)); // 20: eine Schleife soll den Test nicht aufhängen
  };
  const settle = async () => {
    for (let i = 0; i < runs.length; i++) await runs[i];
  };

  beforeEach(() => {
    asked = 0;
    runs = [];
  });

  for (const order of ['vor', 'nach'] as const) {
    it(`löst sich nicht selbst aus, wenn die Meldung ${order} der Antwort kommt`, async () => {
      push = make({
        token: async () => {
          asked++;
          const t = target;
          if (order === 'vor') onToken(t);
          else setTimeout(() => onToken(t), 0);
          return t;
        },
      });
      runs.push(push.ensure(A, a));
      await settle();
      await new Promise((r) => setTimeout(r, 5));
      await settle();
      expect(asked).toBe(1);
      await push.leave(A, a);
      await new Promise((r) => setTimeout(r, 5));
      expect([gw.devices.size, gw.endpoints.size, a.subs.length, keys.size]).toEqual([0, 0, 0, 0]);
    });
  }

  it('fasst gleichzeitige Aufrufe zusammen', async () => {
    push = make({ token: async () => (asked++, target) });
    await Promise.all([push.ensure(A, a), push.ensure(A, a), push.ensure(A, a)]);
    expect(asked).toBe(1);
    await push.ensure(A, a);
    expect(asked).toBe(2);
  });

  it('meldet ein neues Token, das während der Anmeldung kommt', async () => {
    push = make({ token: async () => (asked++, target) });
    const first = push.ensure(A, a);
    await Promise.resolve();
    await Promise.resolve();
    target = 'bb22';
    onToken('bb22');
    await first;
    await settle();
    expect([...gw.devices.values()].map((d) => d.target)).toEqual(['bb22']);
  });

  it('schließt sich nach einem Abmelden keiner älteren Anmeldung an', async () => {
    const give: ((t: string) => void)[] = [];
    push = make({ token: () => new Promise((r) => give.push(r)) });
    const first = push.ensure(A, a);
    await new Promise((r) => setTimeout(r)); // wartet jetzt auf das Token
    await push.leave(A, a);
    const second = push.ensure(A, a);
    await new Promise((r) => setTimeout(r));
    for (const g of give) g('aa11');
    await Promise.all([first, second]);
    expect(a.subs).toHaveLength(1);
    expect(await push.endpoint(A.host)).toBe(a.subs[0].endpoint);
  });
});

describe('erneuern', () => {
  it('meldet neu an, wenn das Gateway das Gerät vergessen hat, auch den zweiten Verein', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    gw.devices.clear();
    gw.endpoints.clear();
    push = make();
    await push.ensure(A, a);
    await push.ensure(B, b);
    expect(gw.devices.size).toBe(1);
    expect(gw.endpoints.size).toBe(2);
    for (const [host, i] of [[A.host, a], [B.host, b]] as const) {
      const now = await push.endpoint(host);
      expect(gw.endpoints.has(String(now?.split('/').pop()))).toBe(true);
      expect(i.subs.some((s) => s.endpoint === now)).toBe(true);
    }
  });

  it('nennt die Vereine, deren Endpunkt mit dem vergessenen Gerät verschwand, bis sie geöffnet werden', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    const hosts = [A.host, B.host, 'c.example.org'];
    expect(await push.stale(hosts)).toEqual([]);
    gw.devices.clear();
    gw.endpoints.clear();
    push = make();
    await push.ensure(A, a);
    expect(await push.stale(hosts)).toEqual([B.host]);
    await push.ensure(B, b);
    expect(await push.stale(hosts)).toEqual([]);
  });

  it('trägt ein beim Verein gelöschtes Abo mit denselben Schlüsseln neu ein', async () => {
    await push.ensure(A, a);
    const before = a.subs[0];
    a.subs = [];
    await push.ensure(A, a);
    expect(a.subs).toEqual([before]);
  });

  it('nimmt einen neuen Endpunkt bei neuem VAPID-Schlüssel und bei fehlenden Schlüsseln auf dem Gerät', async () => {
    await push.ensure(A, a);
    a.vapid = 'vapid-2';
    await push.ensure(A, a);
    expect([...gw.endpoints.values()].map((e) => e.vapid)).toEqual(['vapid-2']);
    // der erneuerte Verein nutzt das Gerät weiter, auch wenn der andere geht
    await push.ensure(B, b);
    await push.leave(B, b);
    expect([gw.devices.size, gw.endpoints.size]).toEqual([1, 1]);
    keys.clear();
    await push.ensure(A, a);
    expect(gw.endpoints.size).toBe(1);
    expect(keys.has([...gw.endpoints.keys()][0])).toBe(true);
  });
});

describe('abschalten und abmelden', () => {
  it('bleibt nach dem Abschalten aus, bis die Person wieder einschaltet', async () => {
    await push.ensure(A, a);
    await push.disable(A, a);
    expect(a.subs).toEqual([]);
    expect(gw.devices.size).toBe(0);
    await push.ensure(A, a);
    expect(a.subs).toEqual([]);
    await push.enable(A, a);
    expect(a.subs).toHaveLength(1);
    push = make();
    await push.ensure(A, a);
    expect(a.subs).toHaveLength(1);
  });

  it('meldet einen Verein ab, ohne den anderen zu stören; mit dem letzten geht das Gerät', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    await push.leave(A, a);
    expect([a.subs.length, b.subs.length, gw.devices.size, gw.endpoints.size]).toEqual([0, 1, 1, 1]);
    expect(await push.endpoint(A.host)).toBeNull();
    await push.leave(B, b);
    expect([gw.devices.size, gw.endpoints.size, keys.size]).toEqual([0, 0, 0]);
  });

  it('merkt eine Abwahl beim Abmelden nicht: nach erneuter Anmeldung kommen Mitteilungen wieder', async () => {
    await push.ensure(A, a);
    await push.leave(A, a);
    await push.ensure(A, a);
    expect(a.subs).toHaveLength(1);
  });

  it('löscht offline die Schlüssel sofort und räumt das Gateway beim nächsten Mal auf', async () => {
    await push.ensure(A, a);
    await push.ensure(B, b);
    gw.offline = a.offline = true;
    await push.leave(A, a);
    expect([...keys.values()].map((k) => k.host)).toEqual([B.host]);
    expect(await push.endpoint(A.host)).toBeNull();
    expect(gw.endpoints.size).toBe(2);
    gw.offline = false;
    push = make();
    await push.ensure(B, b);
    expect(gw.endpoints.size).toBe(1);
  });

  it('räumt auch das Gerät nach, wenn der letzte Verein offline abgemeldet wurde', async () => {
    await push.ensure(A, a);
    gw.offline = a.offline = true;
    await push.leave(A, a);
    gw.offline = false;
    await make().ensure(B, b);
    expect(gw.devices.size).toBe(1);
    expect(gw.endpoints.size).toBe(1);
  });

  it('räumt beim Start auf, auch wenn sich niemand mehr anmeldet', async () => {
    await push.ensure(A, a);
    gw.offline = a.offline = true;
    await push.leave(A, a);
    push = make();
    await push.cleanup(); // noch offline: bleibt gemerkt
    expect(gw.devices.size).toBe(1);
    gw.offline = false;
    await make({ available: () => false, token: () => Promise.reject(new Error('keine Erlaubnis')) }).cleanup();
    expect([gw.devices.size, gw.endpoints.size]).toEqual([0, 0]);
    const calls = gw.log.length;
    await push.cleanup();
    expect(gw.log).toHaveLength(calls);
  });

  it('richtet nichts mehr ein, wenn während der Anmeldung abgemeldet wurde', async () => {
    let give: (t: string) => void = () => {};
    push = make({ token: () => new Promise((r) => (give = r)) });
    const running = push.ensure(A, a);
    await new Promise((r) => setTimeout(r));
    await push.leave(A, a);
    give('aa11');
    await running;
    expect([gw.devices.size, a.subs.length, keys.size]).toEqual([0, 0, 0]);
  });
});

describe('ohne passenden Weg', () => {
  it('blendet Mitteilungen aus und rührt nichts an', async () => {
    expect(push.support(A)).toBe('ok');
    expect(push.support({ ...A, transports: ['fcm'] })).toBe('hidden');
    expect(push.support({ ...A, gateway: null })).toBe('hidden');
    expect(make({ available: () => false }).support(A)).toBe('hidden');
    await push.ensure({ ...A, transports: [] }, a);
    expect(gw.log).toEqual([]);
  });

  it('lässt ein bestehendes Abo stehen, wenn das Gateway den Weg nur vorübergehend nicht meldet', async () => {
    await push.ensure(A, a);
    await push.ensure({ ...A, transports: [] }, a);
    expect(a.subs).toHaveLength(1);
  });

  it('meldet den Fehler, wenn das Gateway die App nicht kennt', async () => {
    push = make({ request: async () => ({ status: 422, json: { code: 'unknown_app' } }) });
    await expect(push.enable(A, a)).rejects.toThrow('unknown_app');
  });
});

describe('openTarget', () => {
  const hosts = [A.host, B.host];
  it('springt im aktiven Verein, wechselt sonst und ignoriert Fremdes', () => {
    expect(openTarget({ host: A.host, url: '/chats/1' }, hosts, A.host)).toEqual({ kind: 'here', url: '/chats/1' });
    expect(openTarget({ host: B.host, url: '/chats/1' }, hosts, A.host)).toEqual({ kind: 'switch', url: '/chats/1' });
    expect(openTarget({ host: 'weg.example.org', url: '/' }, hosts, A.host)).toBeNull();
    for (const url of ['//evil.example', '/\\evil', 'https://evil.example/x', '']) {
      expect(openTarget({ host: A.host, url }, hosts, A.host)).toBeNull();
    }
  });
});
