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

export interface PluginInfo {
  id: string;
  version: string;
  identity: 'required' | 'none';
  /** Erteilte Rechte, nicht die verlangten */
  scopes: readonly string[];
}

export type Handlers = { [M in Exclude<MethodName, 'context.get'>]?: (params: Params<M>) => Promise<Result<M>> };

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
}

export interface PluginHost {
  readonly frame: HTMLIFrameElement;
  setContext(context: Context): void;
  close(): void;
}

/** Ohne Identität bleiben nur Sprache und Farben (§ 6.4): Schon die ID eines Termins grenzt ein, wer da schreibt. */
export function visibleContext(plugin: PluginInfo, c: Context): Context {
  return plugin.identity === 'none' ? { plugin: c.plugin, locale: c.locale, theme: c.theme } : c;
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
    target.postMessage({ clubforge: 'host', type: 'welcome', version }, '*', [channel.port2]);
    o.onConnect?.();
  };

  const reply = (r: Response) => {
    if (!closed) port?.postMessage(r);
  };

  const onRequest = async (raw: unknown) => {
    if (closed) return;
    // Ohne brauchbare ID lässt sich nicht antworten
    if (!isPlainObject(raw) || raw.v !== 1 || typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id)) return;
    const id = raw.id;
    let interactive = false;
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
      const handler = o.handlers[name] as ((p: unknown) => Promise<unknown>) | undefined;
      if (!handler) throw new BridgeError('unavailable');
      if (m.interactive) {
        if (dialog) throw new BridgeError('busy');
        dialog = interactive = true;
      }
      const result = await handler(raw.params);
      const drift = schemaProblem(m.result.json, result, false);
      if (drift) throw new Error(`Antwort passt nicht zum Protokoll: ${drift}`);
      reply({ v: 1, id, ok: true, result });
    } catch (e) {
      if (!(e instanceof BridgeError)) o.onError?.(String(raw.method).slice(0, 60), e);
      const known = e instanceof BridgeError ? e : new BridgeError('internal');
      const error: { code: ErrorCode; message: string; details?: Record<string, unknown> } = { code: known.code, message: known.message };
      if (known.details) error.details = known.details;
      reply({ v: 1, id, ok: false, error });
    } finally {
      if (counted) inFlight--;
      if (interactive) dialog = false;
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
