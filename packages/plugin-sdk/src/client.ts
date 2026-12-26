/** Plugin-Seite der Brücke: `connect()` im Rahmen aufrufen, danach `bridge.call('context.get', {})`. */
import {
  BRIDGE_VERSIONS,
  BridgeError,
  ERROR_CODES,
  METHODS,
  SLOW_MS,
  type ErrorCode,
  type EventName,
  type Hello,
  type MethodName,
  type Params,
  type Result,
  type Context,
} from './protocol.ts';
import { isPlainObject } from './schema.ts';

export interface Bridge {
  readonly version: number;
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>>;
  /** Abonnieren; der Rückgabewert meldet wieder ab */
  on(event: EventName, listener: (context: Context) => void): () => void;
  close(): void;
}

export interface ConnectOptions {
  /** Frist für die Verbindung, danach `timeout` */
  timeoutMs?: number;
  /** Frist je Aufruf; Methoden mit Dialog warten unbegrenzt */
  callTimeoutMs?: number;
  /** Nur für Tests */
  self?: Window;
}

/** Gehört die Brücke zu diesem Dokument? Liegt es nicht unter `/plugins/`, gibt es nichts zu vergleichen. */
function mine(self: Window, plugin: unknown): boolean {
  const own = /^\/plugins\/([^/]+)\/([^/]+)\//.exec(self.location?.pathname ?? '');
  return !own || !isPlainObject(plugin) || (plugin.id === own[1] && plugin.version === own[2]);
}

const HELLO_EVERY_MS = 250;
let shared: Promise<Bridge> | null = null;

const asCode = (v: unknown): ErrorCode => (typeof v === 'string' && Object.hasOwn(ERROR_CODES, v) ? (v as ErrorCode) : 'internal');

/** Verbindet einmal je Dokument; weitere Aufrufe bekommen dieselbe Brücke. */
export function connect(options: ConnectOptions = {}): Promise<Bridge> {
  if (options.self) return open(options.self, options);
  shared ??= open(window, options).catch((e: unknown) => {
    shared = null;
    throw e;
  });
  return shared;
}

function open(self: Window, { timeoutMs = 10_000, callTimeoutMs = 30_000 }: ConnectOptions): Promise<Bridge> {
  return new Promise((resolve, reject) => {
    const hello: Hello = { clubforge: 'plugin', type: 'hello', versions: [...BRIDGE_VERSIONS], nonce: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('') };
    // Der Host hört vielleicht noch nicht zu; Wiederholungen mit gleicher `nonce` übergeht er
    const send = () => self.parent.postMessage(hello, '*');
    const retry = setInterval(send, HELLO_EVERY_MS);
    const deadline = setTimeout(() => done(() => reject(new BridgeError('timeout'))), timeoutMs);
    const done = (then: () => void) => {
      clearInterval(retry);
      clearTimeout(deadline);
      self.removeEventListener('message', onMessage);
      then();
    };
    const onMessage = (e: MessageEvent) => {
      const d: unknown = e.data;
      if (e.source !== self.parent || !isPlainObject(d) || d.clubforge !== 'host') return;
      if (d.type === 'refused') done(() => reject(new BridgeError(asCode(d.code), undefined, { versions: d.versions })));
      else if (d.type === 'welcome' && e.ports[0] && !mine(self, d.plugin)) {
        e.ports[0].close();
        done(() => reject(new BridgeError('closed')));
      } else if (d.type === 'welcome' && e.ports[0]) done(() => resolve(bridge(e.ports[0], Number(d.version), callTimeoutMs)));
    };
    self.addEventListener('message', onMessage);
    send();
  });
}

function bridge(port: MessagePort, version: number, callTimeoutMs: number): Bridge {
  const waiting = new Map<number, { resolve: (v: never) => void; reject: (e: BridgeError) => void; timer?: ReturnType<typeof setTimeout> }>();
  const listeners = new Map<string, Set<(c: Context) => void>>();
  let next = 1;
  let closed = false;

  const shut = () => {
    if (closed) return;
    closed = true;
    port.close();
    for (const w of waiting.values()) {
      clearTimeout(w.timer);
      w.reject(new BridgeError('closed'));
    }
    waiting.clear();
  };

  port.onmessage = (e: MessageEvent) => {
    const m: unknown = e.data;
    if (!isPlainObject(m) || m.v !== 1) return;
    if (m.closed === true) return shut();
    if (typeof m.event === 'string') {
      for (const l of listeners.get(m.event) ?? []) l(m.data as Context);
      return;
    }
    const w = waiting.get(m.id as number);
    if (!w) return;
    waiting.delete(m.id as number);
    clearTimeout(w.timer);
    if (m.ok === true) return w.resolve(m.result as never);
    const error = isPlainObject(m.error) ? m.error : {};
    w.reject(new BridgeError(asCode(error.code), typeof error.message === 'string' ? error.message : undefined, isPlainObject(error.details) ? error.details : undefined));
  };

  return {
    version,
    call: (method, params) =>
      new Promise((resolve, reject) => {
        if (closed) return reject(new BridgeError('closed'));
        const id = next++;
        const timer = METHODS[method]?.interactive
          ? undefined
          : setTimeout(() => {
              waiting.delete(id);
              reject(new BridgeError('timeout'));
            }, METHODS[method]?.slow ? Math.max(callTimeoutMs, SLOW_MS) : callTimeoutMs);
        waiting.set(id, { resolve, reject, timer });
        try {
          port.postMessage({ v: 1, id, method, params });
        } catch {
          // Funktionen und DOM-Knoten lassen sich nicht übertragen
          clearTimeout(timer);
          waiting.delete(id);
          reject(new BridgeError('invalid_params'));
        }
      }),
    on: (event, listener) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(listener));
      return () => void set.delete(listener);
    },
    close: shut,
  };
}
