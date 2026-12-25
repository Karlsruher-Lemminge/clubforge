/** „Wichtig“ mit Ende: gewähltes Datum oder 14 Tage ab Veröffentlichung, gegen SQLite wie auf dem Gerät. */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { Q_NEWS_FEED, Q_NEWS_HOME } from './queries';

const NOW = '2026-03-20T12:00:00.000Z';
const TABLES: Record<string, string> = {
  news_post:
    'id, title, body, audience, rudel_ids, pinned_until, important, important_until, comments_enabled, publish_at, published, published_at, author_id, edited_at, moderated_at, created_at',
  news_post_rudel: 'id, news_post_id, rudel_id',
  news_reaction: 'id, news_post_id, member_id, emoji',
  member: 'id, display_name, avatar_color',
  member_block: 'member_id, blocked_member_id',
  rudel: 'id, name',
  conversation: 'id, kind, news_post_id',
  message: 'id, conversation_id, deleted_at, system_type',
};

interface Post { id: string; at: string; important?: number; until?: string | null }
function rows(sql: string, posts: Post[], ...extra: string[]) {
  const db = new DatabaseSync(':memory:');
  for (const [name, cols] of Object.entries(TABLES)) db.exec(`CREATE TABLE ${name} (${cols})`);
  for (const p of posts)
    db.prepare(`INSERT INTO news_post (id, title, rudel_ids, important, important_until, published, published_at, author_id) VALUES (?, ?, '[]', ?, ?, 1, ?, 'a')`).run(
      p.id, p.id, p.important ?? 1, p.until ?? null, p.at);
  return db.prepare(sql).all('ich', NOW, ...extra) as { id: string; important_now: number }[];
}
const now = (p: Omit<Post, 'id'>) => rows(Q_NEWS_FEED, [{ id: 'n', ...p }], '')[0].important_now;

describe('Wichtig mit Ende', () => {
  it('endet ohne Datum 14 Tage nach der Veröffentlichung', () => {
    expect(now({ at: '2026-03-06T12:00:00.001Z' })).toBe(1);
    expect(now({ at: '2026-03-06T12:00:00.000Z' })).toBe(0);
  });
  it('richtet sich sonst nach dem Datum, früher wie später', () => {
    expect(now({ at: '2026-03-19T08:00:00.000Z', until: '2026-03-20T11:59:59.999Z' })).toBe(0);
    expect(now({ at: '2026-01-02T08:00:00.000Z', until: '2026-03-20T22:59:00.000Z' })).toBe(1);
  });
  it('gilt nicht für andere Neuigkeiten', () => {
    expect(now({ at: '2026-03-19T08:00:00.000Z', important: 0 })).toBe(0);
  });
  it('bleibt auf „Heute“, auch wenn drei neuere dazukommen', () => {
    const newer = [17, 18, 19].map((d) => ({ id: `neu${d}`, at: `2026-03-${d}T08:00:00.000Z`, important: 0 }));
    const ids = (until: string) => rows(Q_NEWS_HOME, [{ id: 'wichtig', at: '2026-03-10T08:00:00.000Z', until }, ...newer]).map((r) => r.id);
    expect(ids('2026-03-25T22:59:00.000Z')).toContain('wichtig');
    expect(ids('2026-03-15T22:59:00.000Z')).not.toContain('wichtig');
  });
});
