/** Zahl am App-Symbol: dieselben Fälle wie auf dem Server (server/tests/test_badge.py), hier gegen SQLite. */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { Q_APP_BADGE } from './queries';

interface Case {
  name: string;
  conversations: {
    kind?: string;
    muted?: boolean;
    archived?: boolean;
    read?: number;
    messages: { at: number; mine?: boolean; plugin?: boolean; deleted?: boolean; expires?: number }[];
  }[];
  bell: { at: number; type: string; conversation?: number; url?: string; read?: boolean }[];
  expect: number;
}

const FILE = fileURLToPath(new URL('../../../server/tests/badge_cases.json', import.meta.url));
const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };
const NOW = Date.parse('2026-03-01T12:00:00.000Z');
const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();

function badge(c: Case): number {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE conversation (id TEXT, kind TEXT);
    CREATE TABLE conversation_participant (conversation_id TEXT, member_id TEXT, last_read_at TEXT, notify_level TEXT, archived INTEGER);
    CREATE TABLE message (conversation_id TEXT, author_id TEXT, created_at TEXT, deleted_at TEXT, expires_at TEXT);
    CREATE TABLE notification (type TEXT, target_url TEXT, read_at TEXT, created_at TEXT)`);
  c.conversations.forEach((v, i) => {
    db.prepare('INSERT INTO conversation VALUES (?, ?)').run(`c${i}`, v.kind ?? 'dm');
    if (v.read !== undefined || v.muted || v.archived)
      db.prepare('INSERT INTO conversation_participant VALUES (?, ?, ?, ?, ?)').run(
        `c${i}`, 'me', v.read === undefined ? null : iso(v.read), v.muted ? 'muted' : null, v.archived ? 1 : 0);
    for (const m of v.messages)
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(
        `c${i}`, m.mine ? 'me' : m.plugin ? null : 'other', iso(m.at), m.deleted ? iso(0) : null, m.expires === undefined ? null : iso(m.expires));
  });
  for (const n of c.bell)
    db.prepare('INSERT INTO notification VALUES (?, ?, ?, ?)').run(
      n.type, n.url ?? (n.conversation === undefined ? '/termine' : `/chats/c${n.conversation}`), n.read ? iso(0) : null, iso(n.at));
  return (db.prepare(Q_APP_BADGE).get('me', iso(0)) as { n: number }).n;
}

describe('Q_APP_BADGE', () => {
  it.each(cases)('$name', (c) => expect(badge(c)).toBe(c.expect));
});
