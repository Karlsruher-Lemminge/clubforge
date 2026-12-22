import { describe, expect, it } from 'vitest';

import { MAX_SERVER_ERRORS, rejectedDraft, shouldRetry } from './connector';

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
