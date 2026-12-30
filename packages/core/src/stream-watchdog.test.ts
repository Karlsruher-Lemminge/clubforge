import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STREAM_SILENCE_MS, StreamSilentError, watchStream } from './stream-watchdog';

const URL = 'https://sync.example.org/sync/stream';
const bytes = (s: string) => new TextEncoder().encode(s);

/** Server, dessen Antwort und Stücke der Test von Hand schickt; `signal` ist das, was die Anfrage bekam. */
function server() {
  const s = { signal: undefined as AbortSignal | undefined, cancelled: undefined as unknown, answer: () => {}, push: (_: string) => {}, end: () => {}, fail: (_: Error) => {} };
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      s.push = (x) => c.enqueue(bytes(x));
      s.end = () => c.close();
      s.fail = (e) => c.error(e);
    },
    cancel(reason) {
      s.cancelled = reason;
    },
  });
  const run = (_: unknown, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      s.signal = init?.signal ?? undefined;
      s.signal?.addEventListener('abort', () => reject(new DOMException('abgebrochen', 'AbortError')));
      s.answer = () => resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }));
    });
  return { s, fetch: watchStream(run) };
}

/** Ergebnis festhalten, damit eine Ablehnung unter der falschen Uhr nicht unbehandelt bleibt */
const settle = <T>(p: Promise<T>) => {
  const out: { value?: T; error?: unknown } = {};
  void p.then((v) => (out.value = v), (e: unknown) => (out.error = e));
  return out;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0); // nie bleibt eine Uhr stehen
  vi.useRealTimers();
});

async function open(signal?: AbortSignal) {
  const { s, fetch } = server();
  const pending = fetch(URL, { signal });
  s.answer();
  const res = await pending;
  return { s, res, reader: res.body!.getReader() };
}

describe('Wächter für den Sync-Stream', () => {
  it('gibt auf, wenn keine Antwort kommt, und bricht die Anfrage ab', async () => {
    const { s, fetch } = server();
    const got = settle(fetch(URL));
    await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS - 1);
    expect(got.error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(got.error).toBeInstanceOf(StreamSilentError);
    expect(s.signal?.aborted).toBe(true);
  });

  it('beendet den Stream nach der Stille mit einem Fehler, der kein Abbruch ist', async () => {
    const { s, reader } = await open();
    s.push('a');
    expect((await reader.read()).value).toEqual(bytes('a'));
    const next = settle(reader.read());
    await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS);
    expect((next.error as Error).name).toBe('StreamSilentError');
    expect(s.signal?.aborted).toBe(true);
  });

  it('lässt eine lange Übertragung laufen, solange Daten kommen', async () => {
    const { s, reader } = await open();
    for (let i = 0; i < 20; i++) {
      const next = reader.read();
      await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS - 1000);
      s.push(String(i));
      expect((await next).value).toEqual(bytes(String(i)));
    }
    s.end();
    expect((await reader.read()).done).toBe(true);
    expect(s.signal?.aborted).toBe(false);
  });

  it('zählt nicht, solange die App selbst mit den Daten beschäftigt ist', async () => {
    const { s, reader } = await open();
    s.push('a');
    await reader.read();
    await vi.advanceTimersByTimeAsync(10 * STREAM_SILENCE_MS);
    s.push('b');
    expect((await reader.read()).value).toEqual(bytes('b'));
  });

  it('reicht Abbruch vor der Antwort, Beenden des Lesens und Fehler durch', async () => {
    const { s, fetch } = server();
    const ctl = new AbortController();
    const got = settle(fetch(URL, { signal: ctl.signal }));
    ctl.abort('getrennt');
    await vi.advanceTimersByTimeAsync(0);
    expect((got.error as Error).name).toBe('AbortError');
    expect(s.signal?.reason).toBe('getrennt');

    const a = await open();
    const waiting = a.reader.read();
    await a.reader.cancel('genug');
    expect(a.s.cancelled).toBe('genug');
    expect((await waiting).done).toBe(true);
    await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS); // die Frist des wartenden Lesens ist mit dem Ende weg
    expect(a.s.signal?.aborted).toBe(false);

    const b = await open();
    const next = settle(b.reader.read());
    b.s.fail(new Error('Verbindung weg'));
    await vi.advanceTimersByTimeAsync(0);
    expect((next.error as Error).message).toBe('Verbindung weg');
  });

  it('lässt Status und Kopfzeilen durch und begrenzt auch Antworten am Stück', async () => {
    const { s, fetch } = server();
    const pending = fetch(URL);
    s.answer();
    const res = await pending;
    expect([res.ok, res.status, res.headers.get('content-type')]).toEqual([true, 200, 'application/x-ndjson']);
    const text = settle(res.text());
    await vi.advanceTimersByTimeAsync(STREAM_SILENCE_MS);
    expect(text.error).toBeInstanceOf(StreamSilentError);
  });
});
