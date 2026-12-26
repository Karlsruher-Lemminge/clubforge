import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { commitAnswers, type HeldAnswer, holdAnswer, queueSent, setCommitment, setGuests, settleAnswers, undoAnswer } from './commands';
import { sendHeld } from './connector';
import { Q_PENDING_ANSWERS } from './queries';
import { testDb } from './test-db';

const ME = '0a000000-0000-4000-8000-000000000001';
const OCC = '0b000000-0000-4000-8000-000000000002';

describe('Belegung zählt sofort mit', () => {
  let t: ReturnType<typeof testDb>;
  const stats = () => t.all('SELECT going, maybe, declined, waitlist, guests FROM occurrence_stats WHERE id = ?', [OCC])[0];
  const event = (capacity: number | null) => {
    t.db.execute('INSERT INTO event (id, title, capacity) VALUES (?, ?, ?)', ['0c000000-0000-4000-8000-000000000003', 'Training', capacity]);
    return t.db.execute('INSERT INTO occurrence (id, event_id) VALUES (?, ?)', [OCC, '0c000000-0000-4000-8000-000000000003']);
  };
  beforeEach(() => {
    t = testDb();
  });

  it('erste Antwort ohne Zähler, Umentscheiden und dieselbe Antwort noch einmal', async () => {
    await event(null);
    await setCommitment(t.db, ME, OCC, 'going');
    expect(stats()).toEqual({ going: 1, maybe: 0, declined: 0, waitlist: 0, guests: 0 });
    await setCommitment(t.db, ME, OCC, 'going');
    expect(stats()).toMatchObject({ going: 1 });
    await setCommitment(t.db, ME, OCC, 'declined');
    expect(stats()).toEqual({ going: 0, maybe: 0, declined: 1, waitlist: 0, guests: 0 });
  });

  it('voller Termin: die Zahl geht nicht über die Plätze', async () => {
    await event(3);
    await t.db.execute('INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist, guests) VALUES (?, 2, 0, 0, 0, 1)', [OCC]);
    await setCommitment(t.db, ME, OCC, 'going');
    expect(stats()).toMatchObject({ going: 2, guests: 1 });
  });

  it('Gäste zählen mit und gehen mit der Absage', async () => {
    await event(null);
    await setCommitment(t.db, ME, OCC, 'going');
    await setGuests(t.db, ME, OCC, [{ name: 'Gast Eins' }, { name: 'Gast Zwei' }]);
    expect(stats()).toMatchObject({ going: 1, guests: 2 });
    await setGuests(t.db, ME, OCC, [{ name: 'Gast Eins' }]);
    expect(stats()).toMatchObject({ going: 1, guests: 1 });
    await setCommitment(t.db, ME, OCC, 'declined');
    expect(stats()).toMatchObject({ going: 0, declined: 1, guests: 0 });
  });
});

describe('Antwort mit „Rückgängig“', () => {
  let t: ReturnType<typeof testDb>;
  const queue = () => t.all<{ name: string; payload: string }>('SELECT name, payload FROM command_queue');
  const held = () => t.all<{ id: string; status: string }>('SELECT id, status FROM pending_answer');
  beforeEach(() => {
    t = testDb();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('steht erst nur auf dem Gerät und wird dann genau ein Command, auch bei zwei offenen Tabs', async () => {
    await holdAnswer(t.db, OCC, 'going');
    expect(held()).toEqual([{ id: OCC, status: 'going' }]);
    expect(queue()).toEqual([]);
    await Promise.all([commitAnswers(t.db, ME), commitAnswers(t.db, ME)]);
    expect(queue().map((q) => [q.name, JSON.parse(q.payload)])).toEqual([['commitment.set', { occurrence_id: OCC, status: 'going' }]]);
    expect(t.all('SELECT status, member_id FROM commitment')).toEqual([{ status: 'going', member_id: ME }]);
    expect(held()).toEqual([]);
  });

  it('Rückgängig hinterlässt nichts', async () => {
    await holdAnswer(t.db, OCC, 'declined');
    await undoAnswer(t.db, OCC);
    await commitAnswers(t.db, ME);
    for (const table of ['pending_answer', 'commitment', 'command_queue', 'pending_command']) expect(t.all(`SELECT id FROM ${table}`)).toEqual([]);
  });

  it('übernimmt mit Grenze nur, was alt genug ist; umentschieden zählt neu', async () => {
    await holdAnswer(t.db, OCC, 'going');
    await commitAnswers(t.db, ME, '2000-01-01T00:00:00.000Z');
    expect(queue()).toEqual([]);
    await holdAnswer(t.db, OCC, 'declined');
    await commitAnswers(t.db, ME, '2999-01-01T00:00:00.000Z');
    expect(queue().map((q) => JSON.parse(q.payload).status)).toEqual(['declined']);
  });

  it('eine spätere eigene Antwort auf der Terminseite gewinnt', async () => {
    await holdAnswer(t.db, OCC, 'going');
    await new Promise((r) => setTimeout(r, 5));
    await setCommitment(t.db, ME, OCC, 'declined');
    await commitAnswers(t.db, ME);
    expect(queue().map((q) => JSON.parse(q.payload).status)).toEqual(['declined']);
    expect(held()).toEqual([]);
  });

  it('verborgen direkt nach dem Antippen: die Übernahme wartet auf die Zeile und nimmt sie mit', async () => {
    const hold = holdAnswer(t.db, OCC, 'going'); // noch nicht geschrieben, wenn die Seite verborgen wird
    const taken = commitAnswers(t.db, ME);
    await hold;
    expect(await taken).toBe(1);
    expect(queue()).toHaveLength(1);
    expect(held()).toEqual([]);
    await undoAnswer(t.db, OCC); // zu spät: der Command bleibt
    expect(queue()).toHaveLength(1);
    expect(await commitAnswers(t.db, ME)).toBe(0);
  });

  it('Seite geschlossen: direkt gesendet und später aus der Warteschlange mit demselben Schlüssel, also einmal ausgeführt', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => (calls.push([url, init]), new Response('{}', { status: 202 })));
    await holdAnswer(t.db, OCC, 'declined');
    const auth = { getToken: async () => null, headers: async (member?: string) => ({ 'X-CF-CSRF': '1', 'X-CF-Member': member ?? '' }), apiBase: '', onSessionRevoked: () => undefined };
    await sendHeld(auth, ME, t.all<HeldAnswer>(Q_PENDING_ANSWERS));
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(url).toBe('/api/v1/commands/commitment.set');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, headers: { 'X-CF-CSRF': '1', 'X-CF-Member': ME } });
    expect(held()).toHaveLength(1); // die Zeile bleibt, falls die Anfrage nicht ankam
    await commitAnswers(t.db, ME); // beim nächsten Start
    const [q] = t.all<{ id: string; payload: string }>('SELECT id, payload FROM command_queue');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(q.id);
    expect(init.body).toBe(q.payload);
  });

  it('Vereinswechsel: die offene Antwort geht vor dem Schließen raus, ohne Netz bleibt sie als Command liegen', async () => {
    const queued = () => queue().length;
    // Mit Netz: Der Connector leert die Warteschlange, erst danach darf die Datenbank zu
    const online = Object.assign(Object.create(t.db), {
      getUploadQueueStats: async () => {
        const count = queued();
        await t.db.execute('DELETE FROM command_queue');
        return { count };
      },
    });
    await holdAnswer(t.db, OCC, 'going');
    await settleAnswers(online, ME, 5000);
    expect([held(), queued()]).toEqual([[], 0]);

    const offline = Object.assign(Object.create(t.db), { getUploadQueueStats: async () => ({ count: queued() }) });
    await holdAnswer(t.db, OCC, 'declined');
    await settleAnswers(offline, ME, 100);
    expect(held()).toEqual([]);
    expect(queue().map((q) => JSON.parse(q.payload))).toEqual([{ occurrence_id: OCC, status: 'declined' }]);

    // Ohne offene Antwort wird nicht gewartet
    const began = Date.now();
    await settleAnswers(offline, ME, 5000);
    expect(Date.now() - began).toBeLessThan(1000);
  });

  it('wartet beim Abmelden, bis die Warteschlange leer ist, höchstens bis zur Frist', async () => {
    let left = 2;
    const sending = { getUploadQueueStats: async () => ({ count: left-- }) } as never;
    expect(await queueSent(sending, 5000)).toBe(true);
    const offline = { getUploadQueueStats: async () => ({ count: 1 }) } as never;
    expect(await queueSent(offline, 150)).toBe(false);
  });
});
