import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClubforgeConnector, MAX_SERVER_ERRORS, ownHeaders, rejectedDraft, REQUEST_TIMEOUT_MS, shouldRetry, WrongMemberError, secondStepAsk, secondStepDaysLeft, secondStepPending } from './connector';
import { diag } from './diag-log';
import { testDb } from './test-db';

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
    await new ClubforgeConnector({ getToken: async () => null, headers: async () => ({}), apiBase: '', onSessionRevoked: () => undefined }, 'me').uploadData(db as never);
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

describe('Seite zwischen Ergebnis und Abhaken neu geladen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    diag.reset();
  });

  it('hakt den Command beim nächsten Versuch ab, statt an seinem Ergebnis zu scheitern', async () => {
    const { db, all, insert } = testDb();
    const payload = '{"id":"m","conversation_id":"c","body":"Text"}';
    insert('pending_command', { id: 'k', target_id: 'm' });
    vi.stubGlobal('fetch', async () => new Response('{"code":"blocked_word"}', { status: 422 }));
    const auth = { apiBase: '', getToken: async () => null, headers: async () => ({}), onSessionRevoked: () => undefined };
    let queued = true;
    let killed = true;
    const complete = async () => {
      if (killed) throw new Error('Seite weg');
      queued = false;
    };
    const next = async () => (queued ? { crud: [{ id: 'k', table: 'command_queue', opData: { name: 'message.send', payload } }], complete } : null);
    const upload = () => new ClubforgeConnector(auth, 'me').uploadData(Object.assign(db, { getNextCrudTransaction: next }) as never);
    await expect(upload()).rejects.toThrow('Seite weg');
    await db.writeTransaction((w) => w.execute('DELETE FROM draft')); // inzwischen ins Eingabefeld übernommen
    killed = false;
    await upload();
    expect(queued).toBe(false);
    expect(all('SELECT id, target_id, ok, code FROM command_result')).toEqual([{ id: 'k', target_id: 'm', ok: 0, code: 'blocked_word' }]);
    expect(all('SELECT id FROM draft')).toEqual([]);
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
    await new ClubforgeConnector(auth, 'me').uploadData(db as never).catch(() => undefined);
    return diag.lines().map((l) => l.slice(25));
  };

  it('nennt bei einer Ablehnung Command, Status und Code, nie Inhalt, Meldung oder Adresse', async () => {
    expect(await run(409, { code: 'capacity_full', detail: 'Kein Platz mehr für Mia' })).toEqual(['command.rejected command=message.send status=409 code=capacity_full']);
  });

  it('hält einen Aufschub fest', async () => {
    expect(await run(429, { code: 'rate_limited' })).toEqual(['command.retry command=message.send status=429']);
  });

  it('wartet bei 429 so lange, wie der Server sagt, und behält den Command', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', async () => new Response('{"code":"rate_limited"}', { status: 429, headers: { 'Retry-After': '20' } }));
      let done = 0;
      let failed = false;
      const db = { getNextCrudTransaction: async () => ({ crud: [{ id: 'k', table: 'command_queue', opData: { name: 'message.send', payload: '{}' } }], complete: async () => void done++ }) };
      const auth = { apiBase: '', headers: async () => ({}), getToken: async () => null, onSessionRevoked: () => undefined };
      const upload = new ClubforgeConnector(auth, 'me').uploadData(db as never).catch(() => void (failed = true));
      await vi.advanceTimersByTimeAsync(19_000);
      expect(failed).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await upload;
      expect({ failed, done }).toEqual({ failed: true, done: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Anfrage ohne Antwort', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('bricht nach der Frist ab und behält den Command, statt die Warteschlange festzuhalten', async () => {
    vi.useFakeTimers();
    // Wie der Browser: antwortet nie, bis das Signal abbricht
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => new Promise((_ok, fail) => init.signal!.addEventListener('abort', () => fail(new Error('abgebrochen')))));
    let done = 0;
    let failed = false;
    const db = { getNextCrudTransaction: async () => ({ crud: [{ id: 'k', table: 'command_queue', opData: { name: 'message.send', payload: '{}' } }], complete: async () => void done++ }) };
    const auth = { apiBase: '', headers: async () => ({}), getToken: async () => null, onSessionRevoked: () => undefined };
    const upload = new ClubforgeConnector(auth, 'me').uploadData(db as never).catch(() => void (failed = true));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1000);
    expect(failed).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    await upload;
    expect({ failed, done }).toEqual({ failed: true, done: 0 });
  });
});

describe('Daten einer anderen Person', () => {
  afterEach(() => vi.unstubAllGlobals());
  const token = (member_id: string) => ({ token: 't', expires_at: 0, member_id, endpoint: 'https://sync.example.org' });

  it('nennt dem Server, wem die Daten gehören; „wrong_member“ behält den Command und prüft die Sitzung neu', async () => {
    const seen: (string | undefined)[] = [];
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 'wrong_member' }), { status: 409 }));
    let done = 0;
    let written = 0;
    let checks = 0;
    const tx = { crud: [{ id: 'k', table: 'command_queue', opData: { name: 'commitment.set', payload: '{}' } }], complete: async () => void done++ };
    const db = { getNextCrudTransaction: async () => tx, writeTransaction: async () => void written++ };
    const auth = { apiBase: '', getToken: async () => null, headers: async (m?: string) => (seen.push(m), {}), onSessionRevoked: () => undefined };
    await expect(new ClubforgeConnector(auth, 'A', () => void checks++).uploadData(db as never)).rejects.toThrow();
    expect({ seen, done, written, checks }).toEqual({ seen: ['A'], done: 0, written: 0, checks: 1 });
    expect(shouldRetry(409, 'wrong_member', 1000)).toBe(true);
  });

  it('App und Desktop senden nicht mit dem Token einer anderen Person', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => (calls.push(url), new Response('{}', { status: 202 })));
    let checks = 0;
    const db = { getNextCrudTransaction: async () => ({ crud: [{ id: 'k', table: 'command_queue', opData: { name: 'commitment.set', payload: '{}' } }] }) };
    const auth = { apiBase: '', getToken: async () => token('B'), headers: async (m?: string) => ownHeaders(token('B'), m), onSessionRevoked: () => undefined };
    await expect(new ClubforgeConnector(auth, 'A', () => void checks++).uploadData(db as never)).rejects.toThrow(WrongMemberError);
    expect({ calls, checks }).toEqual({ calls: [], checks: 1 });
    expect(ownHeaders(token('A'), 'A')).toEqual({ Authorization: 'Bearer t' });
    expect(ownHeaders(token('B'))).toEqual({ Authorization: 'Bearer t' }); // Aufrufe ohne lokale Daten
  });

  it('verbindet die Datenbank nicht mit dem Sync einer anderen Person', async () => {
    let checks = 0;
    const auth = { apiBase: '', getToken: async () => token('B'), headers: async () => ({}), onSessionRevoked: () => undefined };
    await expect(new ClubforgeConnector(auth, 'A', () => void checks++).fetchCredentials()).rejects.toThrow(WrongMemberError);
    expect(checks).toBe(1);
    expect(await new ClubforgeConnector(auth, 'B').fetchCredentials()).toMatchObject({ token: 't' });
  });

  it('zweiter Schritt: gebeten wird erst in der letzten Woche, gezählt in ganzen Tagen', () => {
    const now = Date.parse('2027-01-01T12:00:00Z');
    const ask = (due: string) => secondStepAsk({ second_factor: 'ask', second_factor_due: due }, now);
    expect(ask('2027-01-08T12:00:00Z')).toBe('2027-01-08T12:00:00Z');
    expect(ask('2036-12-29T12:00:00Z')).toBeNull();
    expect(secondStepAsk({ second_factor: 'verify', second_factor_due: null }, now)).toBeNull();
    expect(secondStepPending({ second_factor: 'ask' })).toBeNull();
    expect(secondStepPending({ second_factor: 'setup' })).toBe('setup');
    expect(['2027-01-08T12:00:00Z', '2027-01-02T13:00:00Z', '2027-01-01T13:00:00Z'].map((d) => secondStepDaysLeft(d, now))).toEqual([7, 2, 1]);
  });

  it('gelöschtes, gesperrtes oder unbestätigtes Konto: kein Sync, der Command bleibt, die Sitzung wird neu geprüft', async () => {
    for (const [held, code] of [[{ account_delete_at: '2026-01-31T00:00:00Z' }, 'app_deletion_pending'], [{ account_blocked: true }, 'app_blocked'], [{ second_factor: 'verify' }, 'second_factor_required'], [{ second_factor: 'setup' }, 'second_factor_setup']] as const) {
      let checks = 0;
      let written = 0;
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code }), { status: 403 }));
      const db = {
        getNextCrudTransaction: async () => ({ crud: [{ id: 'k', table: 'command_queue', opData: { name: 'commitment.set', payload: '{}' } }], complete: async () => undefined }),
        writeTransaction: async () => void written++,
      };
      const auth = { apiBase: '', getToken: async () => ({ ...token('A'), ...held }), headers: async () => ({}), onSessionRevoked: () => undefined };
      const connector = new ClubforgeConnector(auth, 'A', () => void checks++);
      expect(await connector.fetchCredentials()).toBeNull();
      await expect(connector.uploadData(db as never)).rejects.toThrow();
      expect({ checks, written }).toEqual({ checks: 2, written: 0 });
    }
  });
});
