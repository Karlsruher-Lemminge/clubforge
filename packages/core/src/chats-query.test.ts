import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { canArchiveChat, CHATS_ARCHIVE, showsArchive } from './chat-list';
import { Q_CHATS, Q_CHATS_ARCHIVED, Q_CHATS_ARCHIVED_COUNT, Q_CONVERSATION, Q_POLLS, Q_RUDEL_LAST, Q_UNREAD_TOTAL, Q_UNSENT } from './queries';
import { AppSchema } from './schema';

const ME = 'ich';
const NOW = '2026-12-25T12:00:00.000Z';

function setup() {
  const db = new DatabaseSync(':memory:');
  for (const t of AppSchema.tables) db.exec(`CREATE TABLE ${t.name} (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
  const add = (table: string, row: Record<string, string | number | null>) =>
    db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  add('member', { id: ME, display_name: 'Ich' });
  add('member', { id: 'tom', display_name: 'Tom' });
  add('member', { id: 'ada', display_name: 'Ada' });
  add('conversation', { id: 'c', kind: 'channel', created_at: '2026-12-01T00:00:00.000Z', last_message_at: '2026-12-25T10:03:00.000Z' });
  add('conversation_participant', { id: 'p', conversation_id: 'c', member_id: ME, last_read_at: '2026-12-25T10:00:00.000Z' });
  const say = (id: string, author: string, minute: number, body: string, mentions: string[] = [], more = {}) =>
    add('message', { id, conversation_id: 'c', author_id: author, body, created_at: `2026-12-25T10:0${minute}:00.000Z`, mention_ids: JSON.stringify(mentions), ...more });
  const row = () => db.prepare(Q_CHATS).all(...([ME, '2026-12-18T00:00:00.000Z', NOW] as never[]))[0] as Record<string, unknown>;
  return { add, say, row, db };
}

describe('Q_CHATS: wer mich erwähnt', () => {
  it('nennt die jüngste ungelesene Erwähnung, auch wenn danach andere schreiben', () => {
    const { say, row } = setup();
    say('m0', 'ada', 0, 'schon gelesen', [ME]);
    say('m1', 'tom', 1, 'Denkst du an die Meldung?', [ME]);
    say('m2', 'ada', 2, 'Ich bringe Kuchen');
    expect(row()).toMatchObject({ unread: 2, mentioned: 1, last_body: 'Ich bringe Kuchen', mention_author: 'Tom', mention_body: 'Denkst du an die Meldung?', mention_blocked: 0 });
  });

  it('„@alle“ zählt, eigene, gelöschte und gelesene Nachrichten nicht', () => {
    const a = setup();
    a.say('m1', 'tom', 1, 'an alle', ['*']);
    expect(a.row().mention_author).toBe('Tom');
    const b = setup();
    b.say('m0', 'ada', 0, 'gelesen', [ME]);
    b.say('m1', 'tom', 1, 'gelöscht', [ME], { deleted_at: NOW });
    b.say('m2', ME, 2, 'von mir', [ME]);
    expect(b.row()).toMatchObject({ mentioned: 0, mention_author: null, mention_body: null });
  });

  it('meldet, wenn die Person blockiert ist', () => {
    const { add, say, row } = setup();
    add('member_block', { id: 'b', member_id: ME, blocked_member_id: 'tom' });
    say('m1', 'tom', 1, 'hallo', [ME]);
    expect(row().mention_blocked).toBe(1);
  });
});

describe('Q_RUDEL_LAST', () => {
  it('jüngste Nachricht im Kanal eigener Gruppen, abgelaufene übergangen, gelöschte und blockierte gemeldet', () => {
    const { add, say, db } = setup();
    db.exec("UPDATE conversation SET rudel_id = 'r' WHERE id = 'c'");
    const rows = () => db.prepare(Q_RUDEL_LAST).all(ME, NOW) as Record<string, unknown>[];
    say('m1', 'tom', 1, 'Bis morgen');
    expect(rows()).toEqual([]); // nicht dabei
    add('rudel_membership', { id: 'rm', rudel_id: 'r', member_id: ME });
    add('conversation', { id: 'thema', kind: 'topic', rudel_id: 'r', created_at: NOW });
    add('message', { id: 't', conversation_id: 'thema', author_id: 'ada', body: 'im Thema', created_at: '2026-12-25T11:00:00.000Z' });
    say('m2', 'ada', 2, 'schon weg', [], { expires_at: '2026-12-25T11:00:00.000Z' });
    expect(rows()).toMatchObject([{ rudel_id: 'r', last_body: 'Bis morgen', last_author: 'Tom', last_blocked: 0, last_deleted_at: null }]);
    add('member_block', { id: 'b', member_id: ME, blocked_member_id: 'ada' });
    say('m3', 'ada', 3, '', [], { deleted_at: NOW });
    expect(rows()).toMatchObject([{ last_deleted_at: NOW, last_blocked: 1 }]);
  });
});

describe('Q_POLLS', () => {
  it('offene nach Frist, dann beendete; ohne gelöschte und abgelaufene, mit eigener Stimme', () => {
    const { add, say, db } = setup();
    const poll = (id: string, more: Record<string, string | number | null> = {}, message = {}) => {
      say(id, 'tom', 1, id, [], message);
      add('poll', { id, conversation_id: 'c', question: id, kind: 'choice', created_by: 'tom', created_at: '2026-12-20T10:00:00.000Z', ...more });
    };
    poll('ohne-frist');
    poll('spaet', { deadline: '2026-12-30T10:00:00.000Z' });
    poll('bald', { deadline: '2026-12-26T10:00:00.000Z' });
    poll('frist-vorbei', { deadline: '2026-12-24T10:00:00.000Z' });
    poll('geheim-beendet', { closed_at: '2026-12-25T10:00:00.000Z', secret: 1 });
    poll('geloescht', {}, { deleted_at: NOW });
    poll('abgelaufen', {}, { expires_at: '2026-12-25T11:00:00.000Z' });
    add('poll_vote', { id: 'v', poll_id: 'bald', member_id: ME });
    add('poll_vote', { id: 'w', poll_id: 'spaet', member_id: 'tom' });
    add('poll_ballot', { id: 'b', poll_id: 'geheim-beendet', member_id: ME });
    const rows = db.prepare(Q_POLLS).all(ME, NOW) as { id: string; open: number; voted: number }[];
    expect(rows.map((r) => [r.id, r.open, r.voted])).toEqual([
      ['bald', 1, 1],
      ['spaet', 1, 0],
      ['ohne-frist', 1, 0],
      ['geheim-beendet', 0, 1],
      ['frist-vorbei', 0, 0],
    ]);
  });
});

describe('Q_CHATS: Farbe der Direktnachricht', () => {
  const chat = (people: string[]) => {
    const { add, row } = setup();
    add('member', { id: 'ole', display_name: 'Ole', avatar_color: '#123456' });
    add('conversation', { id: 'd', kind: 'dm', participant_ids: JSON.stringify(people), created_at: '2026-12-01T00:00:00.000Z', last_message_at: '2026-12-25T11:00:00.000Z' });
    add('conversation_participant', { id: 'pd', conversation_id: 'd', member_id: ME });
    return row();
  };

  it('ist die gewählte der anderen Person, bei mehreren keine', () => {
    expect(chat([ME, 'ole'])).toMatchObject({ dm_names: 'Ole', dm_color: '#123456' });
    expect(chat([ME, 'ole', 'tom']).dm_color).toBeNull();
  });
});

describe('Archivierte Unterhaltungen', () => {
  const CUTOFF = '2026-12-18T00:00:00.000Z';
  const world = () => {
    const { add, say, db } = setup();
    const chat = (id: string, kind: string, archived: number, more = {}) => {
      add('conversation', { id, kind, created_at: '2026-12-01T00:00:00.000Z', ...more });
      add('conversation_participant', { id: `p-${id}`, conversation_id: id, member_id: ME, archived });
    };
    const ids = (q: string) => (db.prepare(q).all(...([ME, CUTOFF, NOW] as never[])) as { id: string }[]).map((r) => r.id).sort();
    const count = () => (db.prepare(Q_CHATS_ARCHIVED_COUNT).get(...([ME, CUTOFF] as never[])) as { n: number }).n;
    return { add, say, db, chat, ids, count };
  };

  it('stehen nur in ihrer Liste, und die Zahl darunter passt dazu', () => {
    const { add, chat, ids, count } = world();
    expect(count()).toBe(0);
    chat('dm', 'dm', 1);
    chat('news', 'news', 1); // steht bei der Neuigkeit
    add('occurrence', { id: 'o', start_at: '2026-12-01T10:00:00.000Z', end_at: '2026-12-01T12:00:00.000Z' });
    chat('alt', 'event', 1, { occurrence_id: 'o' }); // vergangener Termin ohne Aktivität
    add('conversation_participant', { id: 'fremd', conversation_id: 'c', member_id: 'tom', archived: 1 });
    expect(ids(Q_CHATS)).toEqual(['c']);
    expect(ids(Q_CHATS_ARCHIVED)).toEqual(['dm']);
    expect(count()).toBe(1);
  });

  it('kommen zurück, und solange zählt ihr Ungelesenes nicht am Reiter', () => {
    const { say, db, ids } = world();
    say('m1', 'tom', 1, 'neu');
    const total = () => (db.prepare(Q_UNREAD_TOTAL).get(...([ME, NOW] as never[])) as { n: number }).n;
    const flag = () => (db.prepare(Q_CONVERSATION).get(...(['c', ME] as never[])) as { archived: number }).archived;
    expect([total(), flag()]).toEqual([1, 0]);
    db.exec(`UPDATE conversation_participant SET archived = 1 WHERE id = 'p'`);
    expect([total(), flag()]).toEqual([0, 1]);
    db.exec(`UPDATE conversation_participant SET archived = 0 WHERE id = 'p'`);
    expect(ids(Q_CHATS)).toEqual(['c']);
    expect(ids(Q_CHATS_ARCHIVED)).toEqual([]);
  });

  it('bleiben links stehen, während rechts eine Unterhaltung offen ist', () => {
    expect(showsArchive(false, CHATS_ARCHIVE)).toBe(true);
    expect(showsArchive(true, '/chats/abc')).toBe(true);
    expect(showsArchive(false, '/chats/abc')).toBe(false);
    expect(showsArchive(true, '/chats')).toBe(false);
  });

  it('Kommentare zu Neuigkeiten lassen sich nicht archivieren, nur zurückholen', () => {
    expect(canArchiveChat({ kind: 'dm', archived: 0 })).toBe(true);
    expect(canArchiveChat({ kind: 'news', archived: 0 })).toBe(false);
    expect(canArchiveChat({ kind: 'news', archived: 1 })).toBe(true);
  });
});

it('Q_UNSENT zählt, was jemand eingegeben hat, nicht Gelesenes und schon Beantwortetes', () => {
  const { add, db } = setup();
  add('pending_command', { id: '1', name: 'message.send' });
  add('pending_command', { id: '2', name: 'conversation.mark_read' });
  add('pending_command', { id: '3', name: 'commitment.set', settled: 1 });
  expect(db.prepare(Q_UNSENT).get()).toMatchObject({ n: 1 });
});
