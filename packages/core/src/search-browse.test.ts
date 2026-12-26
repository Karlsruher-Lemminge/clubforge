import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { Q_BROWSE_FILES, Q_BROWSE_MENTIONS, Q_BROWSE_WEEK } from './queries';
import { AppSchema } from './schema';

const sql = new DatabaseSync(':memory:');
for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
const add = (table: string, row: Record<string, string | number | null>) =>
  sql.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
const NOW = '2026-10-21T10:00:00.000Z';
const at = (d: string) => `2026-10-${d}T18:00:00.000Z`;
const ids = (q: string, ...p: string[]) => sql.prepare(q).all(...p).map((r) => r.id ?? r.occurrence_id);

add('event', { id: 'e', title: 'Lauftreff' });
for (const d of ['14', '20', '22', '29']) add('occurrence', { id: `o${d}`, event_id: 'e', start_at: at(d), end_at: at(d) });
const msg = (id: string, more: Record<string, string | null>) => add('message', { id, conversation_id: 'c', body: id, author_id: 'tom', created_at: at('20'), ...more });
msg('mich', { mention_ids: '["mia"]', created_at: at('19') });
msg('alle', { mention_ids: '["*"]' });
msg('andere', { mention_ids: '["ole"]' });
msg('ohne', { mention_ids: null });
msg('eigene', { mention_ids: '["*"]', author_id: 'mia' });
msg('geloescht', { mention_ids: '["mia"]', deleted_at: NOW });
msg('abgelaufen', { mention_ids: '["mia"]', expires_at: at('20') });
msg('verborgen', { mention_ids: '["mia"]', moderation_state: 'hidden' });
const file = (id: string, owner_type: string, owner_id: string, d: string) => add('attachment', { id, owner_type, owner_id, name: id, kind: 'file', created_at: at(d) });
file('termin', 'occurrence', 'o22', '10');
file('serie', 'event', 'e', '11');
file('chat', 'message', 'ohne', '12');
file('news', 'news_post', 'n', '13');
file('profil', 'member', 'tom', '14');
file('weg', 'message', 'geloescht', '15');

describe('Schnellzugriff der Suche', () => {
  it('Termine der Woche in ihrer Reihenfolge', () => {
    expect(ids(Q_BROWSE_WEEK, at('19'), at('26'))).toEqual(['o20', 'o22']);
  });
  it('Erwähnungen von mir und allen, ohne eigene, gelöschte, abgelaufene und verborgene', () => {
    expect(ids(Q_BROWSE_MENTIONS, 'mia', NOW)).toEqual(['alle', 'mich']);
  });
  it('Dateien mit Sprungziel, ohne Profilbilder und Gelöschtes; die Serie führt zum nächsten Termin', () => {
    const rows = sql.prepare(Q_BROWSE_FILES).all(NOW);
    expect(rows.map((r) => r.id)).toEqual(['news', 'chat', 'serie', 'termin']);
    expect(rows.map((r) => r.news_id ?? r.conversation_id ?? r.occurrence_id)).toEqual(['n', 'c', 'o22', 'o22']);
  });
});
