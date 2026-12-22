import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClubforgeConnector, MAX_SERVER_ERRORS, shouldRetry } from './connector';

describe('Connector', () => {
  it('wiederholt vorübergehende Fehler', () => {
    for (const s of [401, 408, 425, 429, 500, 502, 503, 504]) expect(shouldRetry(s, null)).toBe(true);
    expect(shouldRetry(429, 'rate_limited')).toBe(true);
  });

  it('schließt fachliche Ablehnungen ab, auch das Tageslimit der Meldungen (429)', () => {
    for (const s of [400, 403, 404, 409, 422]) expect(shouldRetry(s, 'x')).toBe(false);
    // Sonst bliebe die Queue bis zu 24 Stunden hängen und alles Spätere mit ihr
    expect(shouldRetry(429, 'report_limit')).toBe(false);
  });

  it('gibt einen Command nach wiederholten Serverfehlern auf, wartet aber auf einen Server, der nicht da ist', () => {
    expect(shouldRetry(500, null, MAX_SERVER_ERRORS - 1)).toBe(true);
    expect(shouldRetry(500, null, MAX_SERVER_ERRORS)).toBe(false);
    expect(shouldRetry(501, null, MAX_SERVER_ERRORS)).toBe(false);
    for (const s of [502, 503, 504]) expect(shouldRetry(s, null, 100)).toBe(true);
  });
});

describe('Senden aus einer verborgenen Seite', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Ein Command in der Warteschlange; liefert die Optionen, mit denen er gesendet wird. */
  async function send(visibility: string | undefined, payload = '{}') {
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => (calls.push(init), new Response('{}', { status: 202 })));
    vi.stubGlobal('document', visibility && { visibilityState: visibility });
    const w = { getOptional: async () => null, execute: async () => undefined };
    const queue = [{ crud: [{ id: 'k', table: 'command_queue', opData: { name: 'commitment.set', payload } }], complete: async () => undefined }];
    const db = { getNextCrudTransaction: async () => queue.shift() ?? null, writeTransaction: async (fn: (t: typeof w) => unknown) => fn(w) };
    await new ClubforgeConnector({ getToken: async () => null, headers: async () => ({}), apiBase: '', onSessionRevoked: () => undefined }).uploadData(db as never);
    return calls[0].keepalive;
  }

  it('überlebt das Schließen der Seite; sichtbar, nativ und bei großen Inhalten wie bisher', async () => {
    expect(await send('hidden')).toBe(true);
    expect(await send('visible')).toBeFalsy();
    expect(await send(undefined)).toBeFalsy();
    // Der Browser lehnt keepalive über 64 KB ab
    expect(await send('hidden', JSON.stringify({ body: 'ä'.repeat(40_000) }))).toBeFalsy();
  });
});
