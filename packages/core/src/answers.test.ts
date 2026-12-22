import { beforeEach, describe, expect, it } from 'vitest';

import { commitAnswers, holdAnswer, setCommitment, undoAnswer } from './commands';
import { testDb } from './test-db';

const ME = '0a000000-0000-4000-8000-000000000001';
const OCC = '0b000000-0000-4000-8000-000000000002';

describe('Antwort mit „Rückgängig“', () => {
  let t: ReturnType<typeof testDb>;
  const queue = () => t.all<{ name: string; payload: string }>('SELECT name, payload FROM command_queue');
  const held = () => t.all<{ id: string; status: string }>('SELECT id, status FROM pending_answer');
  beforeEach(() => {
    t = testDb();
  });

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
});
