/**
 * Mitteilungen der App über das Push-Gateway (Push § 2.3), Vorbild ist der Rust-Teil der Desktop-App. Je Gateway gibt
 * es ein Gerät, je Verein einen Endpunkt mit eigenen Schlüsseln; beim Verein steht der Endpunkt wie ein Browser-Abo.
 * Die privaten Schlüssel liegen im nativen Modul (`modules/push-crypto`), hier nur, was man zum Erneuern braucht.
 */
export interface PushClub {
  host: string;
  name: string;
  gateway: string | null;
  transports: readonly string[];
}

export interface PushKeys {
  p256dh: string;
  auth: string;
}

/** Zugriff auf den Verein mit der Sitzung der Person (`/api/v1/push/vapid-key`, `/api/v1/me/push-subscriptions`). */
export interface PushInstance {
  vapidKey(): Promise<string>;
  list(): Promise<{ id: string; endpoint: string }[]>;
  subscribe(s: { endpoint: string; keys: PushKeys }): Promise<void>;
  unsubscribe(id: string): Promise<void>;
}

export interface NativePushDeps {
  platform: 'ios' | 'android';
  /** Bundle-ID bzw. Paketname; das Gateway nimmt nur bekannte an. */
  appId: string;
  /** Kann dieser Build Mitteilungen (Berechtigung bei Apple, Firebase-Datei)? */
  available(): boolean;
  environment(): 'production' | 'sandbox';
  /** Geräte-Token von Apple oder Google; muss von selbst aufgeben, wenn keine Antwort kommt. */
  token(): Promise<string>;
  /** Wirft nur ohne Verbindung; jede Antwort kommt mit Status zurück. */
  request(
    method: 'POST' | 'PUT' | 'DELETE',
    url: string,
    init?: { token?: string; body?: Record<string, unknown> },
  ): Promise<{ status: number; json: unknown }>;
  store: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void>; remove(key: string): Promise<void> };
  keys: {
    createKeys(endpointId: string, host: string, club: string): Promise<PushKeys>;
    hasKeys(endpointId: string): Promise<boolean>;
    setClub(host: string, club: string): Promise<void>;
    removeClub(host: string): Promise<void>;
  };
}

export interface NativePush {
  /** `hidden`: Dieser Build oder dieser Verein kann keine Mitteilungen; die App zeigt dann nichts davon. */
  support(club: PushClub): 'ok' | 'hidden';
  /** Nach der Anmeldung, bei jedem Start und bei neuem Token; ohne Wirkung, wenn die Person abgeschaltet hat. */
  ensure(club: PushClub, instance: PushInstance): Promise<void>;
  enable(club: PushClub, instance: PushInstance): Promise<void>;
  disable(club: PushClub, instance: PushInstance): Promise<void>;
  leave(club: Pick<PushClub, 'host'>, instance: PushInstance): Promise<void>;
  /** Beim Start der App, ohne Sitzung und ohne Erlaubnis: holt nach, was beim Abmelden offline liegen blieb. */
  cleanup(): Promise<void>;
  endpoint(host: string): Promise<string | null>;
  /** Vereine, von denen nichts mehr ankommt, bis die Person sie öffnet: Das Gateway hat ihr Gerät vergessen. */
  stale(hosts: readonly string[]): Promise<string[]>;
  /** Meldung des Systems über das Token. iOS schickt sie nach jeder Abfrage, auch unverändert: nur bei `true` neu anmelden. */
  tokenChanged(token: string): boolean;
}

interface Device {
  id: string;
  token: string;
  hosts: string[];
}

interface Endpoint {
  gateway: string;
  device: string;
  vapid: string;
  id: string;
  url: string;
  keys: PushKeys;
}

/** Noch beim Gateway zu löschen: Abmelden muss auch offline gehen. Ohne `endpoint` das ganze Gerät. */
interface Leftover {
  gateway: string;
  token: string;
  endpoint?: string;
}

const TRANSPORT = { ios: 'apns', android: 'fcm' } as const;
const slug = (s: string) => s.replace(/[^A-Za-z0-9.-]/g, '_');
const deviceKey = (gateway: string) => `cf.push.device.${slug(gateway)}`;
const clubKey = (host: string) => `cf.push.club.${slug(host)}`;
const offKey = (host: string) => `cf.push.off.${slug(host)}`;
const LEFTOVERS = 'cf.push.leftovers';

export class PushGatewayError extends Error {
  constructor(
    readonly status: number,
    code?: string,
  ) {
    super(code ?? `push_gateway_${status}`);
  }
}

export function createNativePush(deps: NativePushDeps): NativePush {
  const { store, keys } = deps;
  const transport = TRANSPORT[deps.platform];
  /** Ziele, die das Gateway seit dem Start der App schon kennt; einmal je Start genügt als Lebenszeichen. */
  const reported = new Map<string, string>();
  /** Zählt Abmeldungen: Eine Anmeldung, die noch auf das Token wartet, darf danach nichts mehr einrichten. */
  const left = new Map<string, number>();
  /** Laufende Anmeldung je Verein; weitere Aufrufe schließen sich ihr an. */
  const running = new Map<string, { turn: number; done: Promise<void> }>();
  /** Zuletzt gesehenes Token, aus einer Abfrage oder einer Meldung des Systems. */
  let seen: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  // Nacheinander, sonst legen zwei Vereine beim ersten Start zwei Geräte an
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  async function read<T>(key: string): Promise<T | null> {
    try {
      const raw = await store.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  const write = (key: string, value: unknown) => store.set(key, JSON.stringify(value));

  const support = (club: PushClub) => (deps.available() && club.gateway && club.transports.includes(transport) ? 'ok' : 'hidden');

  async function call(method: 'POST' | 'PUT' | 'DELETE', url: string, init: { token?: string; body?: Record<string, unknown> }) {
    const res = await deps.request(method, url, init);
    if (res.status >= 400) throw new PushGatewayError(res.status, (res.json as { code?: string } | null)?.code);
    return res.json;
  }

  const gone = (e: unknown) => e instanceof PushGatewayError && e.status === 401;

  const drop = (l: Leftover) =>
    call('DELETE', l.endpoint ? `${l.gateway}/v1/endpoints/${l.endpoint}` : `${l.gateway}/v1/devices/me`, { token: l.token });

  /** Löscht beim Gateway; ohne Verbindung merken und beim nächsten Start nachholen. */
  async function discard(items: Leftover[]): Promise<void> {
    const open: Leftover[] = [];
    for (const l of items) {
      try {
        await drop(l);
      } catch (e) {
        if (!(e instanceof PushGatewayError) || e.status === 429 || e.status >= 500) open.push(l);
      }
    }
    if (open.length) await write(LEFTOVERS, open);
    else await store.remove(LEFTOVERS);
  }

  async function sweep(): Promise<void> {
    const open = await read<Leftover[]>(LEFTOVERS);
    if (open?.length) await discard(open);
  }

  /** Gerät beim Gateway mit aktuellem Ziel; `401` heißt, das Gateway hat es samt Endpunkten vergessen. */
  async function device(gateway: string, target: string): Promise<Device> {
    const body = { transport, target, target_kind: 'token', environment: deps.environment(), app_id: deps.appId };
    const known = await read<Device>(deviceKey(gateway));
    if (known && reported.get(gateway) === target) return known;
    if (known) {
      try {
        await call('PUT', `${gateway}/v1/devices/me/target`, { token: known.token, body });
        reported.set(gateway, target);
        return known;
      } catch (e) {
        if (!(e instanceof PushGatewayError)) throw e;
        if (!gone(e)) return known; // gedrosselt oder gestört: Das Gerät gibt es noch, der nächste Start meldet das Ziel
      }
    }
    const made = (await call('POST', `${gateway}/v1/devices`, { body: { platform: deps.platform, ...body } })) as { device_id: string; token: string };
    const fresh: Device = { id: made.device_id, token: made.token, hosts: [] };
    await write(deviceKey(gateway), fresh);
    reported.set(gateway, target);
    return fresh;
  }

  async function endpointFor(club: PushClub, gateway: string, vapid: string, target: string): Promise<Endpoint> {
    const dev = await device(gateway, target);
    const old = await read<Endpoint>(clubKey(club.host));
    if (old && old.gateway === gateway && old.device === dev.id && old.vapid === vapid && (await keys.hasKeys(old.id))) {
      await keys.setClub(club.host, club.name);
      return old;
    }
    if (old) await release(club.host, old, dev.id);
    const made = (await call('POST', `${gateway}/v1/endpoints`, { token: dev.token, body: { vapid_key: vapid } })) as {
      endpoint_id: string;
      endpoint: string;
    };
    const fresh: Endpoint = {
      gateway, device: dev.id, vapid, id: made.endpoint_id, url: made.endpoint,
      keys: await keys.createKeys(made.endpoint_id, club.host, club.name),
    };
    await write(clubKey(club.host), fresh);
    // `release` kann die Liste eben geändert haben, deshalb der gespeicherte Stand
    const { hosts } = (await read<Device>(deviceKey(gateway))) ?? dev;
    await write(deviceKey(gateway), { ...dev, hosts: [...hosts.filter((h) => h !== club.host), club.host] });
    return fresh;
  }

  /** Endpunkt eines Vereins aufgeben; nutzt kein Verein das Gerät mehr, geht es mit (außer `keep` wird gerade gebraucht). */
  async function release(host: string, old: Endpoint, keep?: string): Promise<void> {
    await store.remove(clubKey(host));
    const items = (await read<Leftover[]>(LEFTOVERS)) ?? [];
    const dev = await read<Device>(deviceKey(old.gateway));
    if (dev && dev.id === old.device) {
      const hosts = dev.hosts.filter((h) => h !== host);
      if (hosts.length || dev.id === keep) {
        await write(deviceKey(old.gateway), { ...dev, hosts });
        items.push({ gateway: old.gateway, token: dev.token, endpoint: old.id });
      } else {
        await store.remove(deviceKey(old.gateway));
        reported.delete(old.gateway);
        items.push({ gateway: old.gateway, token: dev.token });
      }
    }
    // erst merken, dann löschen: Beendet das System die App mittendrin, holt der nächste Start es nach
    if (items.length) {
      await write(LEFTOVERS, items);
      await discard(items);
    }
  }

  async function askToken(): Promise<string> {
    return (seen = await deps.token());
  }

  /** Liefert das Token, mit dem angemeldet wurde. */
  async function register(club: PushClub, instance: PushInstance): Promise<string | null> {
    const { gateway } = club;
    if (!gateway) return null;
    const turn = left.get(club.host) ?? 0;
    // außerhalb der Reihe: Apple antwortet ohne Verbindung nicht, das Abmelden soll darauf nicht warten
    const [vapid, target] = await Promise.all([instance.vapidKey(), askToken()]);
    await serial(async () => {
      if ((left.get(club.host) ?? 0) !== turn) return;
      await sweep();
      let ep: Endpoint;
      try {
        ep = await endpointFor(club, gateway, vapid, target);
      } catch (e) {
        if (!gone(e)) throw e;
        await store.remove(deviceKey(gateway));
        reported.delete(gateway);
        ep = await endpointFor(club, gateway, vapid, target);
      }
      if ((await instance.list()).some((s) => s.endpoint === ep.url)) return;
      await instance.subscribe({ endpoint: ep.url, keys: ep.keys });
    });
    return target;
  }

  /** Höchstens eine Anmeldung je Verein zugleich, nach einem Abmelden eine neue. */
  function join(club: PushClub, instance: PushInstance): Promise<void> {
    const turn = left.get(club.host) ?? 0;
    const now = running.get(club.host);
    if (now?.turn === turn) return now.done;
    const done = (async () => {
      const used = await register(club, instance);
      // Kam unterwegs ein neues Token, genau einmal nachmelden
      if (used !== null && used !== seen && (left.get(club.host) ?? 0) === turn) await register(club, instance);
    })().finally(() => {
      if (running.get(club.host)?.done === done) running.delete(club.host);
    });
    running.set(club.host, { turn, done });
    return done;
  }

  async function leave(club: Pick<PushClub, 'host'>, instance: PushInstance): Promise<void> {
    left.set(club.host, (left.get(club.host) ?? 0) + 1);
    await serial(async () => {
      const old = await read<Endpoint>(clubKey(club.host));
      await keys.removeClub(club.host).catch(() => undefined); // zuerst und immer: Danach ist nichts mehr lesbar
      if (!old) return;
      await release(club.host, old);
      try {
        const mine = (await instance.list()).find((s) => s.endpoint === old.url);
        if (mine) await instance.unsubscribe(mine.id);
      } catch {
        /* offline: Der Verein löscht das Abo, sobald das Gateway den Endpunkt nicht mehr kennt */
      }
    });
  }

  return {
    support,
    async ensure(club, instance) {
      if (support(club) !== 'ok' || (await store.get(offKey(club.host)))) return;
      await join(club, instance);
    },
    async enable(club, instance) {
      await store.remove(offKey(club.host));
      await register(club, instance);
    },
    async disable(club, instance) {
      await store.set(offKey(club.host), '1');
      await leave(club, instance);
    },
    leave,
    cleanup: () => serial(sweep),
    async stale(hosts) {
      const dead: string[] = [];
      for (const host of hosts) {
        const ep = await read<Endpoint>(clubKey(host));
        if (ep && (await read<Device>(deviceKey(ep.gateway)))?.id !== ep.device) dead.push(host);
      }
      return dead;
    },
    tokenChanged(token) {
      if (token === seen) return false;
      seen = token;
      return true;
    },
    endpoint: async (host) => (await read<Endpoint>(clubKey(host)))?.url ?? null,
  };
}

/** Wohin das Antippen führt. Der Inhalt kommt vom Verein, deshalb nur Pfade der App und nur bekannte Vereine. */
export function openTarget(
  req: { host: string; url: string },
  hosts: readonly string[],
  active: string | null,
): { kind: 'here' | 'switch'; url: string } | null {
  if (!/^\/(?![/\\])/.test(req.url) || !hosts.includes(req.host)) return null;
  return { kind: req.host === active ? 'here' : 'switch', url: req.url };
}
