import { describe, expect, it } from 'vitest';

import { setCommitment } from './commands';
import { Q_ANSWER_FOR, Q_PARTICIPANTS } from './queries';
import { testDb } from './test-db';

function setup(visibility: 'club' | 'rudel') {
  const x = testDb();
  for (const [id, name, status] of [['tom', 'Tom', 'active'], ['mia', 'Mia', 'active'], ['ole', 'Ole', 'active'], ['eva', 'Eva', 'active'], ['alt', 'Alt', 'inactive']])
    x.insert('member', { id, display_name: name, status });
  x.insert('event', { id: 'e', title: 'Training', visibility, rudel_ids: visibility === 'rudel' ? '["g"]' : '[]' });
  x.insert('occurrence', { id: 'o', event_id: 'e', start_at: '2027-01-08T17:00:00.000Z' });
  for (const m of ['tom', 'mia', 'alt']) x.insert('rudel_membership', { id: `g-${m}`, rudel_id: 'g', member_id: m, role: 'member' });
  const names = (search: string, me = 'tom') => x.all<{ display_name: string }>(Q_ANSWER_FOR, ['o', search, me]).map((r) => r.display_name);
  return { ...x, names };
}

describe('Für andere antworten', () => {
  it('Gruppe: aktive Mitglieder ohne mich, dazu wer schon geantwortet hat', async () => {
    const { db, all, names } = setup('rudel');
    expect(names('')).toEqual(['Mia']);
    expect(names('ole')).toEqual([]); // nicht in der Gruppe
    await setCommitment(db, 'tom', 'o', 'declined', 'ole');
    expect(names('')).toEqual(['Mia', 'Ole']);
    // Bin ich selbst nicht in der Gruppe, kennt das Gerät ihre Mitglieder nicht: suchen geht, der Server prüft
    expect(names('ev', 'ole')).toEqual(['Eva']);
    await setCommitment(db, 'tom', 'o', 'going', 'mia');
    expect(all(Q_PARTICIPANTS, ['o'])).toMatchObject([{ member_id: 'mia', status: 'going', set_by_name: 'Tom' }]);
    await setCommitment(db, 'mia', 'o', 'going');
    expect(all(Q_PARTICIPANTS, ['o'])).toMatchObject([{ member_id: 'mia', set_by_name: null }]);
  });

  it('ganzer Verein: erst mit Suchtext', () => {
    const { names } = setup('club');
    expect(names('')).toEqual([]);
    expect(names('e')).toEqual(['Eva', 'Ole']);
  });
});
