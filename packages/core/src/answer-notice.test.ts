import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { answerNotice, type AnswerResultRow, answerSummary, failedAnswers } from './answer-notice';
import { setCommitment } from './commands';
import { ClubforgeConnector } from './connector';
import { testDb } from './test-db';

// Datumsformen hängen vom Abstand zu heute ab
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-24T10:00:00.000Z') }));
afterAll(() => void vi.useRealTimers());

const about = JSON.stringify({ id: 'o', title: 'Lauftreff', start_at: '2027-01-08T17:00:00.000Z' });
const row = (r: Partial<AnswerResultRow>): AnswerResultRow => ({ ok: 0, code: null, result: null, about, ...r });
const CODES = ['capacity_full', 'rsvp_closed', 'occurrence_cancelled', 'not_found', 'guests_full', 'guests_not_allowed', 'maybe_not_allowed'];

describe('Hinweis zu einer Zusage', () => {
  it('nennt Termin, Grund und Folge', () => {
    expect(answerNotice(row({ code: 'capacity_full' }), 'de', 'Der Termin', 'x')).toEqual({
      text: 'Lauftreff, Fr., 8. Januar, 18:00: Der Termin ist inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.',
      error: true,
    });
    expect(answerNotice(row({ ok: 1, result: '{"status":"waitlist","waitlist_pos":2}' }), 'de', 'Der Termin', '')).toEqual({
      text: 'Lauftreff, Fr., 8. Januar, 18:00: Der Termin ist voll – du stehst auf der Warteliste (Platz 2).',
      error: false,
    });
    expect(answerNotice(row({ ok: 1, result: '{"status":"going"}' }), 'de', 'Der Termin', '')).toBeNull();
  });

  it('spricht bei Zusagen für andere niemanden als „du“ an', () => {
    expect(answerNotice(row({ ok: 1, result: '{"status":"waitlist","waitlist_pos":2}', about: null }), 'de', 'Der Termin', '')?.text).toBe(
      'Der Termin ist voll, die Zusage steht auf der Warteliste (Platz 2).',
    );
  });

  it('kennt jeden Grund in beiden Sprachen', () => {
    for (const locale of ['de', 'en'] as const) {
      const texts = CODES.map((code) => answerNotice(row({ code }), locale, 'E', 'Ersatz')!.text);
      expect(new Set(texts).size).toBe(CODES.length);
      for (const t of texts) expect(t).not.toMatch(/Ersatz|errors\.|\{/);
    }
  });

  it('behält bei Zusagen für andere und unbekannten Gründen den allgemeinen Text', () => {
    expect(answerNotice(row({ code: 'capacity_full', about: null }), 'de', 'Der Termin', 'Der Termin ist leider voll.')?.text).toBe('Der Termin ist leider voll.');
    expect(answerNotice(row({ code: 'server_error' }), 'de', 'Der Termin', 'Nochmal.')?.text).toMatch(/^Lauftreff, .*: Nochmal\.$/);
  });
});

describe('Mehrere Zusagen, die nicht ankamen', () => {
  const at = (id: string, occ: string, r: Partial<AnswerResultRow>) => ({ id, ...row({ about: JSON.stringify({ id: occ, title: 'T', start_at: null }), ...r }) });
  const wait = { ok: 1, result: '{"status":"waitlist","waitlist_pos":1}' };

  it('zählt je Termin einmal und lässt übrig, was nicht in der Glocke steht', () => {
    const { answers, rest } = failedAnswers([
      at('1', 'a', { code: 'capacity_full' }),
      at('2', 'a', { code: 'capacity_full' }), // Gast zur selben Antwort
      at('3', 'b', { code: 'not_found' }),
      at('4', 'c', { code: 'server_error' }),
      at('5', 'd', { ok: 1, result: '{"status":"going"}' }),
      { ...at('6', 'e', { code: 'capacity_full' }), about: null }, // für andere
    ]);
    expect(answers.map((a) => [a.last.id, a.ids])).toEqual([['2', ['1', '2']], ['3', ['3']]]);
    expect(rest.map((r) => r.id)).toEqual(['4', '5', '6']);
  });

  it('fasst Ablehnungen und Warteliste zusammen', () => {
    const no = at('1', 'a', { code: 'capacity_full' });
    const w = at('2', 'b', wait);
    expect(answerSummary([no, no, no], 'de')).toEqual({ text: '3 Antworten haben nicht geklappt.', error: true });
    expect(answerSummary([no, no], 'en').text).toBe('2 responses did not go through.');
    expect(answerSummary([w, w], 'de')).toEqual({ text: 'Bei 2 Antworten stehst du auf der Warteliste.', error: false });
    expect(answerSummary([no, w], 'de')).toEqual({ text: '2 Antworten haben nicht geklappt oder stehen auf der Warteliste.', error: true });
  });
});

describe('Ergebnis einer offline gegebenen Zusage', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Offline zusagen, dann mit einem neuen Connector (App neu gestartet) übertragen; der Server lehnt ab. */
  async function late(forMember?: string, gone = false) {
    const { db, all, insert } = testDb();
    insert('event', { id: 'e', title: 'Serie' });
    insert('occurrence', { id: 'o', event_id: 'e', title_override: 'Lauftreff', start_at: '2027-01-08T17:00:00.000Z' });
    await setCommitment(db, 'me', 'o', 'going', forMember);
    if (gone) await db.execute('DELETE FROM occurrence');
    const [q] = all<{ id: string; name: string; payload: string }>('SELECT * FROM command_queue');
    vi.stubGlobal('fetch', async () => new Response('{"code":"capacity_full","detail":"Der Termin ist voll"}', { status: 409 }));
    const queue = [{ crud: [{ id: q.id, table: 'command_queue', opData: q }], complete: async () => undefined }];
    const auth = { apiBase: '', getToken: async () => null, headers: async () => ({}), onSessionRevoked: () => undefined };
    await new ClubforgeConnector(auth, 'me').uploadData(Object.assign(db, { getNextCrudTransaction: async () => queue.shift() ?? null }) as never);
    expect(all('SELECT settled FROM pending_command'), 'bis zum Serverstand unfertig').toEqual([{ settled: 1 }]);
    return all<AnswerResultRow & { seen: number }>('SELECT ok, code, result, about, seen FROM command_result')[0];
  }

  it('merkt sich den Termin und bleibt ungesehen, bis die Person den Hinweis schließt', async () => {
    const r = await late();
    expect(r).toMatchObject({ ok: 0, code: 'capacity_full', about, seen: 0 });
  });

  it('bleibt neutral, wenn der Termin beim Übertragen schon vom Gerät verschwunden ist', async () => {
    const r = await late(undefined, true);
    expect(JSON.parse(r.about!)).toEqual({ id: 'o', title: null, start_at: null });
    expect(answerNotice(r, 'de', 'Der Termin', 'x')?.text).toBe('Der Termin ist inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.');
  });

  it('spricht bei einer Zusage für andere nicht von „deiner Zusage“', async () => {
    expect((await late('andere')).about).toBeNull();
  });
});
