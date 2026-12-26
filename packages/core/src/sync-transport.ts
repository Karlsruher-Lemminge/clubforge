/**
 * Verbindungsart des Sync im Browser und in der Desktop-App. Standard ist der HTTP-Stream; WebKit hält ihn zurück
 * (`isWebKit`) und nimmt deshalb WebSocket. Lässt ein Proxy vor dem Verein WebSocket nicht durch, geht es per HTTP
 * weiter: verspätet ist besser als gar nicht.
 */
import { isWebKit } from './webkit';

export type SyncTransport = 'http' | 'websocket';

/** So lange gilt „WebSocket geht hier nicht“; danach wird es wieder versucht. */
export const HTTP_FALLBACK_MS = 6 * 3_600_000;
const PROBE_MS = 10_000;
const PROBE_PAUSE_MS = 30_000;

export interface TransportProbe {
  /** Der Sync-Dienst antwortet per HTTP. */
  reachable(endpoint: string): Promise<boolean>;
  /** Eine WebSocket-Verbindung zum Sync-Dienst kommt zustande. */
  opens(endpoint: string): Promise<boolean>;
}

/** Merker, geteilt zwischen allen Tabs (localStorage). */
export interface TransportStore {
  read(): string | null;
  write(value: string): void;
}

export const browserProbe: TransportProbe = {
  async reachable(endpoint) {
    try {
      return (await fetch(`${endpoint}/probes/liveness`, { cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) })).ok;
    } catch {
      return false;
    }
  },
  opens: (endpoint) =>
    new Promise((resolve) => {
      let ws: WebSocket | null = null;
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
        ws?.close();
      };
      const timer = setTimeout(() => done(false), PROBE_MS);
      try {
        ws = new WebSocket(`${endpoint.replace(/^http/, 'ws')}/sync/stream`);
        ws.onopen = () => done(true);
        ws.onerror = ws.onclose = () => done(false);
      } catch {
        done(false);
      }
    }),
};

export function createTransport(userAgent: string, store: TransportStore, probe: TransportProbe = browserProbe, now: () => number = Date.now) {
  const wantsSocket = isWebKit(userAgent);
  let last = -Infinity;
  let running: Promise<boolean> | null = null;

  const blocked = () => {
    const until = Number(store.read());
    // Obergrenze: Eine verstellte Uhr soll den Rückfall nicht für immer festschreiben
    return until > now() && until <= now() + HTTP_FALLBACK_MS;
  };

  const check = async (find: () => Promise<string | undefined>): Promise<boolean> => {
    const endpoint = await find();
    if (!endpoint) return false;
    // Kein Netz oder Dienst aus (auch bei einem Neustart) sagt nichts über WebSocket: vorher und nachher erreichbar
    if (!(await probe.reachable(endpoint)) || (await probe.opens(endpoint)) || !(await probe.reachable(endpoint))) return false;
    store.write(String(now() + HTTP_FALLBACK_MS));
    return true;
  };

  return {
    current: (): SyncTransport => (wantsSocket && !blocked() ? 'websocket' : 'http'),
    /** Nach jedem Verbindungsende, auch ohne Fehler: `true`, wenn von nun an HTTP gilt und neu verbunden werden muss. `endpoint` fragt nur, wer prüft. */
    failed(endpoint: () => Promise<string | undefined>): Promise<boolean> {
      if (!wantsSocket || blocked()) return Promise.resolve(false);
      if (running) return running;
      if (now() - last < PROBE_PAUSE_MS) return Promise.resolve(false);
      last = now();
      running = check(endpoint).finally(() => {
        running = null;
      });
      return running;
    },
  };
}
