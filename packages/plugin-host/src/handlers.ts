/**
 * Handler der Brücke über die Endpunkte der API (Schnittstellen § 4), ohne React: Die Web-App und die Seite
 * `/plugins/open` verwenden dieselben. Was die Oberfläche betrifft (Zustimmung, Hinweis, Link nach außen), kommt von außen.
 */
import { BridgeError, type ErrorCode, type Params } from '@clubforge/plugin-sdk';

import { CONSENT_TIMEOUT_MS, type Handlers } from './host.ts';

/** Zugang zur API; Fehler tragen `status` (0: keine Verbindung) und `code` aus der Problem-Antwort. */
export interface PluginApi {
  get(path: string): Promise<unknown>;
  send(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown>;
}

/** Zu- und Absagen für den Dienst: Die Person kann sie im selben Dialog freigeben, das Token hängt nicht daran */
export const COMMITMENTS = 'commitments:read';

export interface ConsentAsk {
  /** Ohne diese Zustimmungen gibt es kein Token */
  required: string[];
  /** Darf die Person einzeln dazunehmen, vorbelegt mit Nein */
  optional: string[];
}

export interface HostUi {
  /** Fragt die Person. Antwort: die gewählten freiwilligen Rechte, `null` bei Nein. `signal` bricht ab, dann muss der
   * Dialog verschwinden. */
  consent(ask: ConsentAsk, signal: AbortSignal): Promise<string[] | null>;
  toast(text: string, kind: 'info' | 'success' | 'error'): void;
  /** Gewünschte Höhe des Inhalts; eine Seite, die ihren Platz ausfüllt, übergeht sie */
  resize(height: number): void;
  navigate(path: string): void;
  /** Zeigt das vollständige Ziel und öffnet es erst nach Bestätigung */
  openExternal(url: string): Promise<boolean>;
}

const CODES: Record<string, ErrorCode> = {
  missing_scope: 'missing_scope',
  identity_none: 'identity_none',
  identity_required: 'unavailable',
  consent_required: 'consent_denied',
  plugin_not_found: 'unavailable',
  module_disabled: 'unavailable',
  quota_exceeded: 'quota_exceeded',
  conflict: 'conflict',
};
const STATUS: Record<number, ErrorCode> = { 0: 'offline', 401: 'forbidden', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'rate_limited', 502: 'offline', 503: 'offline', 504: 'offline' };

/** Fehler der API → Fehler der Brücke. Vom Text der API sieht das Plugin nichts, nur bei `rejected` deren Code. */
export function toBridgeError(e: unknown): unknown {
  if (e instanceof BridgeError) return e;
  const { status, code } = (e ?? {}) as { status?: unknown; code?: unknown };
  if (typeof status !== 'number') return e;
  const problem = typeof code === 'string' ? code : undefined;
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

export function pluginHandlers(slug: string, identity: 'required' | 'none', api: PluginApi, host: HostUi): Handlers {
  const base = `/api/v1/plugins/${encodeURIComponent(slug)}`;
  const call = async <T>(p: Promise<unknown>): Promise<T> => {
    try {
      return (await p) as T;
    } catch (e) {
      throw toBridgeError(e);
    }
  };
  const get = <T>(path: string) => call<T>(api.get(base + path));
  const record = (p: { collection: string; id: string }) => `/records/${encodeURIComponent(p.collection)}/${encodeURIComponent(p.id)}`;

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
    'ui.openExternal': async (p) => {
      if (!(await host.openExternal(p.url))) throw new BridgeError('cancelled');
      return {};
    },
  };
  // Ohne Identität gibt es die übrigen Methoden nicht; der Host lehnt sie ab, bevor ein Handler gefragt wird
  if (identity === 'none') return { ...common, 'access.token': () => get('/access') };

  return {
    ...common,
    'identity.token': async (_, ui) => {
      try {
        return (await api.send('POST', `${base}/token`)) as { token: string; expires_at: string };
      } catch (e) {
        if (!needsConsent(e)) throw toBridgeError(e);
      }
      const { missing, possible, grants } = await get<{ missing: string[]; possible: string[]; grants: { scope: string }[] }>('/consent');
      if (missing.length) {
        // Erst jetzt: Ein Abruf ohne Rückfrage soll neben einem anderen Dialog möglich bleiben
        ui.dialog();
        const optional = possible.filter((x) => x === COMMITMENTS && !grants.some((g) => g.scope === x));
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), CONSENT_TIMEOUT_MS);
        let extra: string[] | null;
        try {
          extra = await host.consent({ required: missing, optional }, ctl.signal);
        } finally {
          clearTimeout(timer);
        }
        if (ctl.signal.aborted) throw new BridgeError('timeout');
        if (extra === null) throw new BridgeError('consent_denied');
        const agreed = [...missing, ...optional.filter((x) => extra.includes(x))];
        await call(api.send('PUT', `${base}/consent`, { grants: agreed.map((scope) => ({ scope })) }));
      }
      return call(api.send('POST', `${base}/token`));
    },
    'events.list': (p) => get(`/events${query(p)}`),
    'members.search': (p) => get(`/members${query(p)}`),
    'groups.list': () => get('/groups'),
    'records.list': ({ collection, owner, ...p }: Params<'records.list'>) =>
      get(`/records/${encodeURIComponent(collection)}${query({ owner_type: owner?.type, owner_id: owner?.id, ...p })}`),
    'records.get': (p) => get(record(p)),
    'records.put': ({ collection, id, ...body }: Params<'records.put'>) =>
      call(id ? api.send('PUT', base + record({ collection, id }), body) : api.send('POST', `${base}/records/${encodeURIComponent(collection)}`, body)),
    'records.delete': async (p) => {
      await call(api.send('DELETE', `${base}${record(p)}${query({ version: p.version })}`));
      return {};
    },
  };
}
