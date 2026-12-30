/**
 * Handler der Brücke über die Endpunkte der API (Schnittstellen § 4), ohne React: Die Web-App und die Seite
 * `/plugins/open` verwenden dieselben. Was die Oberfläche betrifft (Zustimmung, Hinweis, Link nach außen), kommt von außen.
 */
import { BridgeError, type ErrorCode } from '@clubforge/plugin-sdk';

import { CONSENT_TIMEOUT_MS, type Handlers } from './host.ts';

/** Zugang zur API; Fehler tragen `status` (0: keine Verbindung) und `code` aus der Problem-Antwort. */
export interface PluginApi {
  get(path: string): Promise<unknown>;
  send(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
  /** Rohe Bytes als Body; Antwort wie `send` */
  upload(path: string, data: ArrayBuffer): Promise<unknown>;
  download(path: string): Promise<{ data: ArrayBuffer; mime: string }>;
}

/** Zu- und Absagen für den Dienst: Die Person kann sie im selben Dialog freigeben, das Token hängt nicht daran */
export const SERVICE_ONLY = ['commitments:read', 'attendance:read'];

export interface ConsentAsk {
  /** Ohne diese Zustimmungen gibt es kein Token */
  required: string[];
  /** Darf die Person einzeln dazunehmen, vorbelegt mit Nein */
  optional: string[];
}

export interface HostUi {
  /** Angemeldete Person (Mitglieds-ID): Ihr Nein gilt nur für sie */
  person: string;
  /** Geöffnete Seite: Ein Token gibt es nur für eine, die die Person sehen darf */
  page?: string;
  /** Fragt die Person. Antwort: die gewählten freiwilligen Rechte, `null` bei Nein. `signal` bricht ab, dann muss der
   * Dialog verschwinden. */
  consent(ask: ConsentAsk, signal: AbortSignal): Promise<string[] | null>;
  toast(text: string, kind: 'info' | 'success' | 'error'): void;
  /** Gewünschte Höhe des Inhalts; eine Seite, die ihren Platz ausfüllt, übergeht sie */
  resize(height: number): void;
  navigate(path: string): void;
  /** Zeigt das vollständige Ziel und öffnet es erst nach Bestätigung */
  openExternal(url: string): Promise<boolean>;
  /** Fragt, in welchen Chat; `false`: abgebrochen. Fehlt, wo es keine Chats gibt */
  share?(text: string | undefined, target: string | undefined): Promise<boolean>;
  /** Hosts des Vereins: Ein Link dorthin trüge im Dialog die vertraute Adresse */
  ownHosts: readonly string[];
  /** Plugin oder Seite gibt es für die Person nicht mehr (abgeschaltet, entfernt, Freigabe weg): Seite schließen */
  gone(): void;
}

/**
 * Neinsagen gilt bis zum Neuladen der Seite, je Person, Plugin und Art der Frage. Am Modul statt in den Handlern: Die
 * entstehen mit jeder Seite neu, und dorthin wechselt ein Plugin selbst (`ui.navigate`). Sonst fragte es, bis jemand
 * nachgibt. Je Person, weil Abmelden die Seite nicht neu lädt.
 */
const refused = new Set<string>();
export type Question = 'consent' | 'link';
const refusal = (person: string, slug: string, q: Question) => `${q} ${slug} ${person}`;
/** Nur für Tests */
export const forgetRefusals = () => refused.clear();

const CODES: Record<string, ErrorCode> = {
  missing_scope: 'missing_scope',
  identity_none: 'identity_none',
  identity_required: 'unavailable',
  consent_required: 'consent_required',
  plugin_not_found: 'unavailable',
  page_not_found: 'unavailable',
  module_disabled: 'unavailable',
  quota_exceeded: 'quota_exceeded',
  attachments_off: 'unavailable',
  conflict: 'conflict',
};
/** Gründe, die das Plugin kennen soll, obwohl ihr Status sonst etwas Allgemeineres hieße (409, 403) */
const REJECTED = new Set(['decline_closed', 'document_too_large', 'too_many_documents', 'record_id_taken', 'record_key_used', 'limited_to_groups', 'limit_reached', 'muted', 'open_to_everyone', 'rules_not_accepted', 'upload_quota']);
const STATUS: Record<number, ErrorCode> = { 0: 'offline', 401: 'forbidden', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'rate_limited', 502: 'offline', 503: 'offline', 504: 'offline' };

/** Fehler der API → Fehler der Brücke. Vom Text der API sieht das Plugin nichts, nur bei `rejected` deren Code. */
export function toBridgeError(e: unknown): unknown {
  if (e instanceof BridgeError) return e;
  const { status, code, problem: body } = (e ?? {}) as { status?: unknown; code?: unknown; problem?: { limit?: unknown; days?: unknown } };
  if (typeof status !== 'number') return e;
  const problem = typeof code === 'string' ? code : undefined;
  // Name der Regel aus dem Manifest, damit die Seite „Schicht voll“ von „schon angemeldet“ unterscheiden kann
  const limit = body?.limit;
  if (problem === 'limit_reached' && typeof limit === 'string') return new BridgeError('rejected', undefined, { problem, limit });
  // Frist aus dem Manifest, damit die Seite „bis 14 Tage vorher“ sagen kann
  const days = body?.days;
  if (problem === 'decline_closed' && typeof days === 'number') return new BridgeError('rejected', undefined, { problem, days });
  if (problem !== undefined && REJECTED.has(problem)) return new BridgeError('rejected', undefined, { problem });
  const known = (problem !== undefined && Object.hasOwn(CODES, problem) ? CODES[problem] : undefined) ?? STATUS[status];
  if (known) return new BridgeError(known);
  return status >= 400 && status < 500 ? new BridgeError('rejected', undefined, problem ? { problem } : undefined) : e;
}

const needsConsent = (e: unknown) => (e as { code?: unknown } | null)?.code === 'consent_required';

function query(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Teile eines Pfades. Der Host prüft sie schon gegen das Protokoll; hier noch einmal, denn `encodeURIComponent` lässt `..`
 * stehen, und aus dem Pfad würde ein anderer Endpunkt. */
const COLLECTION = /^[a-z][a-z0-9_-]{0,39}$/;
const DOCUMENT_KEY = /^[A-Za-z0-9_-]{1,60}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function part(value: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new BridgeError('invalid_params');
  return value;
}

/** UUIDv7 wie auf dem Server; ohne Paket, damit die schlanke Seite klein bleibt */
function uuid7(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const t = Date.now();
  for (let i = 0; i < 6; i++) b[i] = Math.floor(t / 2 ** (8 * (5 - i))) % 256;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function pluginHandlers(slug: string, identity: 'required' | 'none', api: PluginApi, host: HostUi): Handlers {
  const base = `/api/v1/plugins/${encodeURIComponent(slug)}`;
  const seen = host.page === undefined ? undefined : { page: host.page };
  const wasRefused = (q: Question) => refused.has(refusal(host.person, slug, q));
  const refuse = (q: Question) => void refused.add(refusal(host.person, slug, q));
  const failed = (e: unknown) => {
    if (['plugin_not_found', 'page_not_found'].includes((e as { code?: string } | null)?.code ?? '')) host.gone();
    // Nach einem Nein fragt die App nicht wieder; die Seite soll es dann nicht versuchen
    if (needsConsent(e) && wasRefused('consent')) return new BridgeError('consent_denied');
    return toBridgeError(e);
  };
  const call = async <T>(p: Promise<unknown>): Promise<T> => {
    try {
      return (await p) as T;
    } catch (e) {
      throw failed(e);
    }
  };
  /** Je `key` die ID für dieses Öffnen der Seite und die Inhalte, die schon gespeichert sein können */
  const keys = new Map<string, { id: string; sent: Set<string> }>();
  const get = <T>(path: string) => call<T>(api.get(base + path));
  const records = (collection: string) => `/records/${part(collection, COLLECTION)}`;
  const record = (p: { collection: string; id: string }) => `${records(p.collection)}/${part(p.id, UUID)}`;

  const document = (p: { kind: string; key: string }) => `/documents/${part(p.kind, COLLECTION)}/${part(p.key, DOCUMENT_KEY)}`;

  const common: Handlers = {
    'ui.toast': async (p) => {
      host.toast(p.text, p.kind ?? 'info');
      return {};
    },
    'ui.resize': async (p) => {
      host.resize(p.height);
      return {};
    },
    'ui.navigate': async (p) => {
      host.navigate(p.path);
      return {};
    },
    // Ein Abbruch gilt nur für dieses Mal: Den Dialog öffnet meist ein Knopf auf der Seite
    'ui.share': async (p) => {
      if (!host.share) throw new BridgeError('unavailable');
      if (!(await host.share(p.text, p.target))) throw new BridgeError('cancelled');
      return {};
    },
    'ui.openExternal': async (p) => {
      if (!URL.canParse(p.url) || host.ownHosts.includes(new URL(p.url).hostname.replace(/\.$/, ''))) throw new BridgeError('invalid_params');
      if (wasRefused('link')) throw new BridgeError('cancelled');
      if (!(await host.openExternal(p.url))) {
        refuse('link');
        throw new BridgeError('cancelled');
      }
      return {};
    },
  };
  // Ohne Identität gibt es die übrigen Methoden nicht; der Host lehnt sie ab, bevor ein Handler gefragt wird
  if (identity === 'none') return { ...common, 'access.token': () => get('/access') };

  return {
    ...common,
    'identity.token': async (_, ui) => {
      try {
        return (await api.send('POST', `${base}/token`, seen)) as { token: string; expires_at: string };
      } catch (e) {
        if (!needsConsent(e)) throw failed(e);
        if (wasRefused('consent')) throw new BridgeError('consent_denied');
      }
      const { missing, possible, grants } = await get<{ missing: string[]; possible: string[]; grants: { scope: string }[] }>('/consent');
      if (missing.length) {
        // Erst jetzt: Ein Abruf ohne Rückfrage soll neben einem anderen Dialog möglich bleiben
        ui.dialog();
        const optional = possible.filter((x) => SERVICE_ONLY.includes(x) && !grants.some((g) => g.scope === x));
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), CONSENT_TIMEOUT_MS);
        let extra: string[] | null;
        try {
          extra = await host.consent({ required: missing, optional }, ctl.signal);
        } finally {
          clearTimeout(timer);
        }
        if (ctl.signal.aborted) throw new BridgeError('timeout');
        if (extra === null) {
          refuse('consent');
          throw new BridgeError('consent_denied');
        }
        const agreed = [...missing, ...optional.filter((x) => extra.includes(x))];
        await call(api.send('PUT', `${base}/consent`, { grants: agreed.map((scope) => ({ scope })) }));
      }
      return call(api.send('POST', `${base}/token`, seen));
    },
    'events.list': (p) => get(`/events${query(p)}`),
    'members.search': (p) => get(`/members${query(p)}`),
    'members.check': ({ people, year }) => call(api.send('POST', `${base}/members/check`, { people, year })),
    'groups.list': () => get('/groups'),
    'stats.series': (p) => get(`/stats/series${query(p)}`),
    'stats.commitments': (p) => get(`/stats/commitments${query(p)}`),
    'notify.send': async ({ notice, target }) => {
      await call(api.send('POST', `${base}/notify`, { notice, target }));
      return {};
    },
    'documents.put': async ({ kind, key, title, content, year, final }) => call(api.send('PUT', base + document({ kind, key }), { title, content, year, final })),
    'documents.status': async (p) => get(document(p)),
    'documents.read': async (p) => call(api.download(`${base}${document(p)}/pdf`)),
    // Jede Angabe einzeln, nie `...p`: `ids=member` gäbe dem Plugin Mitglieds-IDs statt Kennungen (nur für die App)
    'records.list': async (p) =>
      get(records(p.collection) + query({ owner_type: p.owner?.type, owner_id: p.owner?.id, mine: p.mine, cursor: p.cursor, limit: p.limit })),
    'records.get': async (p) => get(record(p)),
    'records.put': async ({ collection, id, key, owner, data, version }) => {
      if (id && key !== undefined) throw new BridgeError('invalid_params');
      // `null` steht für eine Person, die das Plugin nicht kennt. Für den Server hieße ein Besitzer ohne ID „ich selbst“:
      // beim Ändern deshalb weglassen (er bleibt, wie er ist), beim Anlegen ablehnen
      const unnamed = owner.id === null;
      if (id) return call(api.send('PUT', base + record({ collection, id }), { owner: unnamed ? undefined : owner, data, version }));
      if (unnamed) throw new BridgeError('invalid_params');
      // Eigene ID: Ging nur die Antwort verloren, findet die Wiederholung den Datensatz, statt einen zweiten anzulegen.
      // Ohne Zustimmung darf der Server ihn der Seite nicht zeigen und meldet `record_id_taken`: angelegt ist er dann
      const path = base + records(collection);
      const create = (body: unknown) => {
        const send = () => api.send('POST', path, body);
        return send().catch((e: unknown) => {
          if ((e as { status?: unknown } | null)?.status === 0) return send();
          throw e;
        });
      };
      if (key === undefined) return call(create({ id: uuid7(), owner, data }));
      // Mit Zustimmung findet der Server den Datensatz über `key`. Ohne sie übergeht er ihn, sonst wäre er eine Markierung
      // der Person; dann hilft die gemerkte ID
      const known = keys.get(`${collection} ${key}`) ?? { id: uuid7(), sent: new Set<string>() };
      keys.set(`${collection} ${key}`, known);
      const content = JSON.stringify([owner, data]);
      const before = known.sent.has(content);
      known.sent.add(content);
      return call(
        create({ id: known.id, key, owner, data }).then((r) => {
          known.sent = new Set([content]);
          return r;
        }, (e: unknown) => {
          const { status, code } = (e ?? {}) as { status?: unknown; code?: unknown };
          const others = known.sent.size > 1;
          if (typeof status === 'number' && status >= 400 && status < 500 && !before) known.sent.delete(content);
          if (code === 'record_id_taken' && others) throw Object.assign(new Error(), { status: 409, code: 'record_key_used' });
          // Der Server lehnt nur ein Feld ab, das er noch nicht kennt: alles andere hat der Host schon geprüft
          throw code === 'invalid_input' ? new BridgeError('invalid_params') : e;
        }),
      );
    },
    'files.upload': async ({ collection, name, data }) => call(api.upload(`${base}/files/${part(collection, COLLECTION)}${query({ name })}`, data)),
    'files.read': async ({ collection, record: id, id: file, variant }) => call(api.download(`${base}${record({ collection, id })}/files/${part(file, UUID)}${query({ variant })}`)),
    'records.delete': async (p) => {
      await call(api.send('DELETE', `${base}${record(p)}${query({ version: p.version })}`));
      return {};
    },
  };
}
