/**
 * Host-Seite der Plugin-Brücke (Entwurf Plugin-System § 7, ADR 0004). Ohne React, damit die Web-App und die schlanke Seite
 * `/plugins/open` denselben Code verwenden.
 *
 * Der Host legt den Rahmen selbst an: Die `sandbox` steht damit an genau einer Stelle, und er sieht jedes Laden. Das
 * Paket ist fremder Code, jede Nachricht wird deshalb geprüft: Quelle, Form, Größe, Methode, Identität, Recht,
 * Parameter. Rechte prüft der Server erneut; hier geht es nur um frühe, verständliche Fehler. Die Handler holen Daten
 * über Plugin-Endpunkte der API, nie aus der lokalen Datenbank.
 */
import {
  BRIDGE_VERSIONS,
  BridgeError,
  METHODS,
  isMethod,
  isPlainObject,
  plainProblem,
  schemaProblem,
  type Context,
  type ErrorCode,
  type Method,
  type MethodName,
  type Params,
  type Response,
  type Result,
} from '@clubforge/plugin-sdk';

/** Gleich `iframe` in server/clubforge/plugins/headers.v1.json (Test); nie `allow-same-origin` */
export const FRAME_ATTRIBUTES = {
  sandbox: 'allow-scripts allow-forms allow-downloads',
  referrerpolicy: 'no-referrer',
  allow: '',
} as const;

export const MAX_IN_FLIGHT = 16;
export const MAX_CALLS = 100;
export const CALL_WINDOW_MS = 10_000;

/** Frist für `identity.token`: Den Abruf teilen sich alle Aufrufe, ein hängender legte sonst die ganze Brücke lahm */
export const TOKEN_TIMEOUT_MS = 15_000;
/** Dieselbe Frist, sobald die Zustimmung offen ist: Die Person darf lesen */
export const CONSENT_TIMEOUT_MS = 600_000;

export interface PluginInfo {
  id: string;
  version: string;
  identity: 'required' | 'none';
  /** Erteilte Rechte, nicht die verlangten */
  scopes: readonly string[];
}

export interface HandlerUi {
  /** Vor jedem Dialog aufrufen, den die Methode nur manchmal öffnet (Zustimmung bei `identity.token`). Wirft `busy`,
   * wenn schon einer offen ist; frei wird die Sperre mit dem Ende des Handlers. Die übrigen Methoden mit Dialog sperrt
   * der Host selbst. */
  dialog(): void;
}

export type Handlers = { [M in Exclude<MethodName, 'context.get'>]?: (params: Params<M>, ui: HandlerUi) => Promise<Result<M>> };

export type CloseReason = 'closed' | 'second_document' | 'version_unsupported';

export interface HostOptions {
  container: HTMLElement;
  /** Adresse der Seite im Paket: `/plugins/<id>/<version>/<pfad>`, ohne Angaben aus der Adresse der App */
  src: string;
  title: string;
  plugin: PluginInfo;
  context: Context;
  handlers: Handlers;
  onConnect?: () => void;
  /** Brücke und Rahmen sind weg; bei `second_document` hat das Plugin die Seite verlassen */
  onClose?: (reason: CloseReason) => void;
  /** Unerwartete Fehler eines Handlers; das Plugin erfährt nur `internal` */
  onError?: (method: string, error: unknown) => void;
  now?: () => number;
  tokenTimeoutMs?: number;
}

export interface PluginHost {
  readonly frame: HTMLIFrameElement;
  setContext(context: Context): void;
  close(): void;
}

/** Ohne Identität bleibt nur, was für alle gleich ist (§ 6.4): Schon die ID eines Termins grenzt ein, wer da schreibt. */
export function visibleContext(plugin: PluginInfo, c: Context): Context {
  if (plugin.identity !== 'none') return c;
  const same = { plugin: c.plugin, locale: c.locale, theme: c.theme };
  return c.settings ? { ...same, settings: c.settings } : same;
}

export function openPlugin(o: HostOptions): PluginHost {
  const doc = o.container.ownerDocument;
  const win = doc.defaultView as Window;
  const now = o.now ?? Date.now;
  const frame = doc.createElement('iframe');
  let context = visibleContext(o.plugin, o.context);
  let nonce: string | null = null;
  let port: MessagePort | null = null;
  let loads = 0;
  let closed = false;
  let inFlight = 0;
  let dialog = false;
  /** Laufender Tokenabruf: Eine Seite, die mehrere Aufrufe an ihren Dienst startet, bekäme sonst `busy` */
  let token: Promise<unknown> | null = null;
  let recent: number[] = [];

  const close = (reason: CloseReason) => {
    if (closed) return;
    closed = true;
    win.removeEventListener('message', onMessage);
    frame.removeEventListener('load', onLoad);
    port?.postMessage({ v: 1, closed: true });
    port?.close();
    // Nicht sofort: WebKit bleibt hängen, wenn ein Rahmen während seines eigenen load-Ereignisses verschwindet
    setTimeout(() => frame.remove());
    o.onClose?.(reason);
  };

  const onLoad = () => {
    if (++loads > 1) close('second_document');
  };

  const onMessage = (e: MessageEvent) => {
    // Der Ursprung eines abgeschotteten Rahmens ist immer „null“ und beweist nichts; nur das Fenster zählt
    if (e.source === null || e.source !== frame.contentWindow) return;
    const d: unknown = e.data;
    if (!isPlainObject(d) || d.clubforge !== 'plugin' || d.type !== 'hello' || typeof d.nonce !== 'string' || !Array.isArray(d.versions)) return;
    if (nonce !== null) {
      if (d.nonce !== nonce) close('second_document');
      return;
    }
    const target = frame.contentWindow as Window;
    const versions = d.versions as unknown[];
    const version = [...BRIDGE_VERSIONS].reverse().find((v) => versions.includes(v));
    if (version === undefined) {
      target.postMessage({ clubforge: 'host', type: 'refused', code: 'version_unsupported', versions: [...BRIDGE_VERSIONS] }, '*');
      close('version_unsupported');
      return;
    }
    nonce = d.nonce;
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = (m: MessageEvent) => void onRequest(m.data);
    target.postMessage({ clubforge: 'host', type: 'welcome', version, plugin: { id: o.plugin.id, version: o.plugin.version } }, '*', [channel.port2]);
    o.onConnect?.();
  };

  const reply = (r: Response) => {
    if (!closed) port?.postMessage(r);
  };

  const run = async (name: MethodName, m: Method<unknown, unknown>, params: unknown): Promise<unknown> => {
    const handler = o.handlers[name as keyof Handlers] as ((p: unknown, ui: HandlerUi) => Promise<unknown>) | undefined;
    if (!handler) throw new BridgeError('unavailable');
    let mine = false;
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expire = () => {};
    const limit = (ms: number) => {
      if (name !== 'identity.token') return;
      clearTimeout(timer);
      timer = setTimeout(() => expire(), ms);
    };
    const ui: HandlerUi = {
      dialog: () => {
        if (over) throw new BridgeError('timeout');
        if (mine) return;
        if (dialog) throw new BridgeError('busy');
        dialog = mine = true;
        limit(CONSENT_TIMEOUT_MS);
      },
    };
    try {
      if (m.interactive && name !== 'identity.token') ui.dialog();
      const expired = new Promise<never>((_, reject) => (expire = () => reject(new BridgeError('timeout'))));
      limit(o.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS);
      const result = await Promise.race([handler(params, ui), expired]);
      const drift = schemaProblem(m.result.json, result, false);
      if (drift) throw new Error(`Antwort passt nicht zum Protokoll: ${drift}`);
      return result;
    } finally {
      over = true;
      clearTimeout(timer);
      if (mine) dialog = false;
    }
  };

  const onRequest = async (raw: unknown) => {
    if (closed) return;
    // Ohne brauchbare ID lässt sich nicht antworten
    if (!isPlainObject(raw) || raw.v !== 1 || typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id)) return;
    const id = raw.id;
    let counted = false;
    try {
      const t = now();
      recent = recent.filter((x) => x > t - CALL_WINDOW_MS);
      if (recent.length >= MAX_CALLS || inFlight >= MAX_IN_FLIGHT) throw new BridgeError('rate_limited');
      recent.push(t);
      inFlight++;
      counted = true;
      const problem = plainProblem(raw.params);
      if (problem) throw new BridgeError('invalid_message', problem);
      if (!isMethod(raw.method)) throw new BridgeError('unknown_method');
      const name: MethodName = raw.method;
      const m = METHODS[name] as unknown as Method<unknown, unknown>;
      if (o.plugin.identity === 'none' && !m.anonymous) throw new BridgeError('identity_none');
      const wrong = schemaProblem(m.params.json, raw.params, true);
      if (wrong) throw new BridgeError('invalid_params', wrong);
      const scope = typeof m.scope === 'function' ? m.scope(raw.params) : m.scope;
      if (scope !== null && !o.plugin.scopes.includes(scope)) throw new BridgeError('missing_scope', undefined, { scope });
      if (name === 'context.get') return reply({ v: 1, id, ok: true, result: context });
      if (name === 'identity.token') token ??= run(name, m, raw.params).finally(() => (token = null));
      const result = await (name === 'identity.token' ? token : run(name, m, raw.params));
      // Ohne Identität darf auch ein überzähliges Feld der API nicht durchrutschen
      const { token: pass, expires_at } = result as Result<'access.token'>;
      reply({ v: 1, id, ok: true, result: name === 'access.token' ? { token: pass, expires_at } : result });
    } catch (e) {
      if (!(e instanceof BridgeError)) o.onError?.(String(raw.method).slice(0, 60), e);
      const known = e instanceof BridgeError ? e : new BridgeError('internal');
      const error: { code: ErrorCode; message: string; details?: Record<string, unknown> } = { code: known.code, message: known.message };
      if (known.details) error.details = known.details;
      reply({ v: 1, id, ok: false, error });
    } finally {
      if (counted) inFlight--;
    }
  };

  // Alles vor dem Einhängen setzen: Danach gilt jedes weitere Laden als zweites Dokument
  for (const [k, v] of Object.entries(FRAME_ATTRIBUTES)) frame.setAttribute(k, v);
  frame.title = o.title;
  frame.src = o.src;
  frame.addEventListener('load', onLoad);
  win.addEventListener('message', onMessage);
  o.container.append(frame);

  return {
    frame,
    setContext: (c) => {
      context = visibleContext(o.plugin, c);
      if (!closed) port?.postMessage({ v: 1, event: 'context.changed', data: context });
    },
    close: () => close('closed'),
  };
}
