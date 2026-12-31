/** „Aus dem Verein“ gegen SQLite wie auf dem Gerät: was hineinkommt, was nie, und wie es zusammengefasst wird. */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { clubFeed, type FeedEventRow, feedSince, type FeedTalkRow, Q_FEED_EVENTS, Q_FEED_POLLS, Q_FEED_TALKS, uuid7From, uuid7Iso } from './club-feed';

const NOW = '2026-06-20T12:00:00.000Z';
const SINCE = feedSince(NOW);
const id = (iso: string, n = 0) => uuid7From(Date.parse(iso)).slice(0, -4) + String(n).padStart(4, '0');
const NEW = '2026-06-18T10:00:00.000Z';

function db() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE event (id, title, all_day, rrule, visibility, rudel_ids, created_by);
    CREATE TABLE event_rudel (event_id, rudel_id);
    CREATE TABLE occurrence (id, event_id, title_override, start_at, end_at, cancelled_at);
    CREATE TABLE rudel (id, name);
    CREATE TABLE rudel_membership (rudel_id, member_id);
    CREATE TABLE member (id, display_name);
    CREATE TABLE member_block (member_id, blocked_member_id);
    CREATE TABLE conversation (id, kind, rudel_id, occurrence_id);
    CREATE TABLE conversation_participant (conversation_id, member_id, notify_level, archived);
    CREATE TABLE message (id, conversation_id, author_id, source_name, body, created_at, deleted_at, system_type, expires_at, moderation_state);
    CREATE TABLE poll (id, conversation_id, question, created_by, created_at);
    INSERT INTO rudel VALUES ('lauf', 'Laufen'), ('rad', 'Rad');
    INSERT INTO rudel_membership VALUES ('lauf', 'ich'), ('rad', 'tom');
    INSERT INTO member VALUES ('ich', 'Ich'), ('tom', 'Tom'), ('eva', 'Eva');
    INSERT INTO member_block VALUES ('ich', 'eva');`);
  const event = (e: { id: string; vis?: string; groups?: string[]; by?: string; at?: string; cancelled?: string }) => {
    d.prepare('INSERT INTO event VALUES (?, ?, 0, NULL, ?, ?, ?)').run(e.id, `T ${e.id}`, e.vis ?? 'rudel', JSON.stringify(e.groups ?? ['lauf']), e.by ?? 'tom');
    const at = e.at ?? '2026-06-25T17:00:00.000Z';
    d.prepare('INSERT INTO occurrence VALUES (?, ?, NULL, ?, ?, ?)').run(`o-${e.id}`, e.id, at, at, e.cancelled ?? null);
    d.prepare("INSERT INTO conversation VALUES (?, 'event', NULL, ?)").run(`c-${e.id}`, `o-${e.id}`);
  };
  const say = (conv: string, mid: string, at: string, more: Partial<Record<'by' | 'deleted' | 'system' | 'expires' | 'state', string>> = {}) =>
    d.prepare('INSERT INTO message VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)').run(mid, conv, more.by ?? 'tom', `Text ${mid}`, at, more.deleted ?? null, more.system ?? null, more.expires ?? null, more.state ?? null);
  return {
    d, event, say,
    events: () => d.prepare(Q_FEED_EVENTS).all('ich', uuid7From(Date.parse(SINCE)), NOW) as unknown as FeedEventRow[],
    talks: () => d.prepare(Q_FEED_TALKS).all('ich', SINCE, NOW) as unknown as FeedTalkRow[],
    polls: () => (d.prepare(Q_FEED_POLLS).all('ich', SINCE, NOW) as { id: string }[]).map((p) => p.id),
  };
}

describe('UUIDv7', () => {
  it('trägt den Zeitpunkt, andere IDs nicht', () => {
    expect(uuid7Iso(uuid7From(Date.parse(NEW)))).toBe(NEW);
    expect(uuid7Iso('0b6c1f7e-3f0a-5d6e-9c1b-2f4a6c8e0d12')).toBeNull();
  });
});

describe('Neue Termine', () => {
  it('nur aus eigenen Gruppen und dem ganzen Verein, auch wenn mehr auf dem Gerät liegt', () => {
    const t = db();
    t.event({ id: id(NEW, 1) });
    t.event({ id: id(NEW, 2), vis: 'club', groups: [] });
    t.event({ id: id(NEW, 3), groups: ['rad'] });
    t.event({ id: id(NEW, 4), vis: 'private', groups: [] });
    expect(t.events().map((e) => e.id)).toEqual([id(NEW, 2), id(NEW, 1)]);
    expect(t.events()[1].groups).toBe('Laufen');
  });
  it('ohne eigene, alte, vergangene, abgesagte und solche blockierter Personen', () => {
    const t = db();
    t.event({ id: id(NEW, 1), by: 'ich' });
    t.event({ id: id('2026-05-01T10:00:00.000Z', 2) });
    t.event({ id: id(NEW, 3), at: '2026-06-19T10:00:00.000Z' });
    t.event({ id: id(NEW, 4), cancelled: NOW });
    t.event({ id: id(NEW, 5), by: 'eva' });
    expect(t.events()).toEqual([]);
  });
});

describe('Gespräche und Umfragen', () => {
  it('je Termin die letzten zwei sichtbaren Nachrichten', () => {
    const t = db();
    const e = id('2026-01-10T10:00:00.000Z');
    t.event({ id: e });
    t.say(`c-${e}`, 'a', '2026-06-10T10:00:00.000Z');
    t.say(`c-${e}`, 'b', '2026-06-11T10:00:00.000Z');
    t.say(`c-${e}`, 'c', '2026-06-12T10:00:00.000Z');
    t.say(`c-${e}`, 'blockiert', '2026-06-13T10:00:00.000Z', { by: 'eva' });
    t.say(`c-${e}`, 'gelöscht', '2026-06-14T10:00:00.000Z', { deleted: NOW });
    t.say(`c-${e}`, 'system', '2026-06-14T10:00:00.000Z', { system: 'ttl_changed' });
    t.say(`c-${e}`, 'abgelaufen', '2026-06-14T10:00:00.000Z', { expires: NEW });
    t.say(`c-${e}`, 'geprüft', '2026-06-14T10:00:00.000Z', { state: 'under_review' });
    expect(t.talks().map((m) => m.id)).toEqual(['c', 'b']);
  });
  it('nie aus fremden Gruppen, stummen Gesprächen, Gruppenchats und Direktnachrichten', () => {
    const t = db();
    const [other, muted] = [id(NEW, 1), id(NEW, 2)];
    t.event({ id: other, groups: ['rad'] });
    t.event({ id: muted });
    t.d.prepare("INSERT INTO conversation_participant VALUES (?, 'ich', 'muted', 0)").run(`c-${muted}`);
    t.d.exec("INSERT INTO conversation VALUES ('kanal', 'channel', 'lauf', NULL), ('dm', 'dm', NULL, NULL)");
    for (const c of [`c-${other}`, `c-${muted}`, 'kanal', 'dm']) t.say(c, `m-${c}`, NEW);
    expect(t.talks()).toEqual([]);
  });
  it('Umfragen aus eigenen Kanälen und Terminen, nicht aus Direktnachrichten oder fremden Gruppen', () => {
    const t = db();
    const e = id(NEW, 1);
    t.event({ id: e });
    t.d.exec("INSERT INTO conversation VALUES ('kanal', 'channel', 'lauf', NULL), ('fremd', 'channel', 'rad', NULL), ('dm', 'dm', NULL, NULL)");
    for (const c of ['kanal', 'fremd', 'dm', `c-${e}`]) {
      t.say(c, `p-${c}`, NEW);
      t.d.prepare("INSERT INTO poll VALUES (?, ?, 'Wann?', 'tom', ?)").run(`p-${c}`, c, NEW);
    }
    expect(t.polls().sort()).toEqual([`p-c-${e}`, 'p-kanal']);
    expect(t.talks()).toEqual([]);
  });
});

describe('clubFeed', () => {
  const ev = (iso: string, n: number): FeedEventRow => ({ id: id(iso, n), occurrence_id: `o${n}`, title: `T${n}`, all_day: 0, start_at: NOW, series: 0, created_by: 'tom', author: 'Tom', groups: 'Laufen' });
  const say = (mid: string, occ: string, at: string): FeedTalkRow => ({ id: mid, conversation_id: `c-${occ}`, occurrence_id: occ, title: occ, all_day: 0, start_at: NOW, groups: null, author_id: 'tom', author: 'Tom', body: mid, at });
  const src = { events: [], talks: [], polls: [], news: [] };

  it('zeigt je Termin eine Karte und rückt sie bei einem neuen Kommentar nach oben', () => {
    const out = clubFeed({ ...src, events: [ev('2026-06-10T10:00:00.000Z', 1)], talks: [say('b', 'o1', '2026-06-19T10:00:00.000Z'), say('a', 'o1', '2026-06-18T10:00:00.000Z')], news: [{ id: 'n', published_at: '2026-06-15T10:00:00.000Z' }] });
    expect(out.map((i) => i.kind)).toEqual(['event', 'news']);
    expect(out[0].kind === 'event' && out[0].comments.map((c) => c.id)).toEqual(['a', 'b']);
  });
  it('fasst viele neue Termine eines Tages zusammen', () => {
    const many = Array.from({ length: 40 }, (_, i) => ev(NEW, i + 1));
    expect(clubFeed({ ...src, events: many })).toMatchObject([{ kind: 'events', count: 40, groups: 'Laufen' }]);
    expect(clubFeed({ ...src, events: many.slice(0, 3) })).toHaveLength(3);
  });
});
