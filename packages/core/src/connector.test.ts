import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClubforgeConnector, MAX_SERVER_ERRORS, rejectedDraft, shouldRetry } from './connector';
import { diag } from './diag-log';

describe('Connector', () => {
  it('rettet den Text einer vom Wortfilter abgelehnten Nachricht, sonst nichts', () => {
    const payload = JSON.stringify({ id: 'm', conversation_id: 'c', body: 'Text' });
    expect(rejectedDraft('message.send', 'blocked_word', payload)).toEqual({ conversation_id: 'c', body: 'Text' });
    expect(rejectedDraft('message.send', 'forbidden', payload)).toBeNull();
    expect(rejectedDraft('message.edit', 'blocked_word', payload)).toBeNull();
    expect(rejectedDraft('message.send', 'blocked_word', JSON.stringify({ conversation_id: 'c', body: '' }))).toBeNull();
  });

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

describe('Protokoll des Connectors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    diag.reset();
  });

  const run = async (status: number, body: unknown) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
    let left = 1;
    const db = {
      getNextCrudTransaction: async () =>
        left-- > 0
          ? { crud: [{ id: 'k-1', table: 'command_queue', opData: { name: 'message.send', payload: '{"body":"Treffen bei Mia, mia@example.org"}' } }], complete: async () => undefined }
          : null,
      writeTransaction: async () => undefined,
    };
    const auth = { apiBase: 'https://verein.example.org', headers: async () => ({ Authorization: 'Bearer geheim' }), getToken: async () => null, onSessionRevoked: () => undefined };
    await new ClubforgeConnector(auth).uploadData(db as never).catch(() => undefined);
    return diag.lines().map((l) => l.slice(25));
  };

  it('nennt bei einer Ablehnung Command, Status und Code, nie Inhalt, Meldung oder Adresse', async () => {
    expect(await run(409, { code: 'capacity_full', detail: 'Kein Platz mehr für Mia' })).toEqual(['command.rejected command=message.send status=409 code=capacity_full']);
  });

  it('hält einen Aufschub fest', async () => {
    expect(await run(429, { code: 'rate_limited' })).toEqual(['command.retry command=message.send status=429']);
  });
});
