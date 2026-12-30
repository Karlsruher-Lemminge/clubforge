/**
 * Wächter für den Sync-Stream der Handy-App: Bricht das Netz still weg (WLAN ohne Internet, Funkloch), bleibt die
 * Verbindung aus Sicht des Systems offen. React Native und `expo/fetch` setzen keine Zeitgrenze, PowerSync kennt nur für
 * WebSocket eine; ohne Wächter wartet der Abgleich minutenlang, und die App zeigt kein „Offline“. Der Sync-Dienst schickt
 * auch ohne Neuigkeiten alle 20 s eine Zeile, längere Stille heißt also: Verbindung tot.
 */

/** Zwei ausgefallene Lebenszeichen und etwas Luft für langsame Netze. */
export const STREAM_SILENCE_MS = 45_000;

/** Kein `AbortError`: Den hielte PowerSync für ein gewolltes Trennen. */
export class StreamSilentError extends Error {
  constructor() {
    super('sync_silent');
    this.name = 'StreamSilentError';
  }
}

export type StreamFetch = (resource: Parameters<typeof fetch>[0], request?: RequestInit) => Promise<Response>;

/**
 * Wie `run`, aber Antwort und jedes Stück des Körpers müssen binnen `silenceMs` kommen, sonst endet die Anfrage mit
 * `StreamSilentError`. Die Frist läuft nur, solange jemand wartet: Lange Übertragungen und langes Verarbeiten zählen nicht.
 */
export function watchStream(run: StreamFetch, silenceMs = STREAM_SILENCE_MS): StreamFetch {
  return async (resource, request) => {
    const ctl = new AbortController();
    const outer = request?.signal;
    const abort = () => ctl.abort(outer?.reason);
    if (outer?.aborted) abort();
    else outer?.addEventListener('abort', abort);
    const release = () => outer?.removeEventListener('abort', abort);

    const within = <T>(step: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          const e = new StreamSilentError();
          reject(e); // vor dem Abbruch, sonst gewänne dessen `AbortError`
          release();
          ctl.abort(e);
        }, silenceMs);
        step.then(resolve, reject).finally(() => clearTimeout(timer));
      });

    let res: Response;
    try {
      res = await within(run(resource, { ...request, signal: ctl.signal }));
    } catch (e) {
      release();
      throw e;
    }

    let body: ReadableStream<Uint8Array> | null | undefined;
    const watchedBody = () => {
      if (body !== undefined) return body;
      const reader = res.body?.getReader();
      body = reader
        ? new ReadableStream<Uint8Array>(
            {
              async pull(c) {
                try {
                  const { done, value } = await within(reader.read());
                  if (!done) return c.enqueue(value);
                  release();
                  c.close();
                } catch (e) {
                  release();
                  c.error(e);
                }
              },
              cancel(reason) {
                release();
                return reader.cancel(reason);
              },
            },
            { highWaterMark: 0 }, // erst lesen, wenn jemand wartet
          )
        : null;
      return body;
    };
    // Kein `new Response(…)`: Das von React Native kennt keine Streams
    return new Proxy(res, {
      get(target, key) {
        if (key === 'body') return watchedBody();
        const v = Reflect.get(target, key, target) as unknown;
        if (typeof v !== 'function') return v;
        if (key === 'text' || key === 'json' || key === 'arrayBuffer') return () => within((v as () => Promise<unknown>).call(target)).finally(release);
        return v.bind(target) as unknown;
      },
    });
  };
}
