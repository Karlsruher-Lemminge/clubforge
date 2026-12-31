/**
 * „Aus dem Verein“: was in den eigenen Gruppen und im Verein geschah, neueste zuerst, höchstens 30 Tage alt. Alles liegt
 * schon auf dem Gerät. Nie dabei: private Nachrichten, Gruppenchats, einzelne Zu- und Absagen, blockierte Personen, stumme
 * Gespräche. Vereins-Admins haben mehr auf dem Gerät als andere; auch sie sehen hier nur ihre eigenen Gruppen.
 */
import { eventTargets } from './queries';

export const FEED_DAYS = 30;
/** Ab so vielen neuen Terminen derselben Person, Gruppe und desselben Tages steht eine Karte für alle (Saisonplan, Übernahme). */
export const FEED_BUNDLE = 4;
/** Je Gerät gemerkt: Termine anderer Gruppen zeigen. Standard aus. */
export const FEED_OTHER_GROUPS = 'pref:club-feed-other-groups';

const DAY = 86_400_000;

/** Kleinste UUIDv7 zu einem Zeitpunkt. Termine tragen kein Anlagedatum aufs Gerät, ihre ID schon. */
export function uuid7From(ms: number): string {
  const hex = Math.max(0, Math.floor(ms)).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
}

/** Zeitpunkt einer UUIDv7 als ISO-Text; `null` bei jeder anderen ID (Testdaten, abgeleitete IDs). */
export function uuid7Iso(id: string): string | null {
  const m = /^([0-9a-f]{8})-([0-9a-f]{4})-7/i.exec(id);
  return m ? new Date(parseInt(m[1] + m[2], 16)).toISOString() : null;
}

export const feedSince = (nowIso: string) => new Date(Date.parse(nowIso) - FEED_DAYS * DAY).toISOString();

const MINE = (e: string) => `(${e}.visibility = 'club' OR (${e}.visibility = 'rudel' AND EXISTS (
    SELECT 1 FROM ${eventTargets(e)} j JOIN rudel_membership rm ON rm.rudel_id = j.value AND rm.member_id = ?1)))`;
const GROUPS = `(SELECT group_concat(name, ', ') FROM (SELECT r.name FROM ${eventTargets('e')} j JOIN rudel r ON r.id = j.value ORDER BY r.name))`;
const NOT_BLOCKED = (author: string) => `NOT EXISTS (SELECT 1 FROM member_block b WHERE b.member_id = ?1 AND b.blocked_member_id = ${author})`;

/** Neue Termine mit ihrem nächsten Einzeltermin, eine Serie zählt einmal. ?1 = ich, ?2 = `uuid7From` der Grenze, ?3 = jetzt. */
export const Q_FEED_EVENTS = `
  SELECT e.id, o.id AS occurrence_id, coalesce(o.title_override, e.title) AS title, e.all_day, o.start_at, e.rrule IS NOT NULL AS series,
         e.created_by, a.display_name AS author, ${GROUPS} AS groups
  FROM event e
  JOIN occurrence o ON o.id = (SELECT id FROM occurrence x WHERE x.event_id = e.id AND x.cancelled_at IS NULL AND x.end_at > ?3
                               ORDER BY x.start_at LIMIT 1)
  LEFT JOIN member a ON a.id = e.created_by
  WHERE e.id >= ?2 AND substr(e.id, 15, 1) = '7' AND e.created_by IS NOT ?1 AND ${MINE('e')} AND ${NOT_BLOCKED('e.created_by')}
  ORDER BY e.id DESC
  LIMIT 500`;

/** Gespräche an Terminen: je Termin die letzten zwei Nachrichten, neueste zuerst. ?1 = ich, ?2 = Grenze, ?3 = jetzt (ISO). */
export const Q_FEED_TALKS = `
  SELECT * FROM (
    SELECT m.id, c.id AS conversation_id, c.occurrence_id, coalesce(o.title_override, e.title) AS title, e.all_day, o.start_at, ${GROUPS} AS groups,
           m.author_id, coalesce(a.display_name, m.source_name) AS author, m.body, m.created_at AS at,
           row_number() OVER (PARTITION BY c.id ORDER BY m.created_at DESC, m.id DESC) AS nr
    FROM conversation c
    JOIN occurrence o ON o.id = c.occurrence_id
    JOIN event e ON e.id = o.event_id
    JOIN message m ON m.conversation_id = c.id
    LEFT JOIN member a ON a.id = m.author_id
    LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = ?1
    WHERE c.kind = 'event' AND m.created_at > ?2 AND m.deleted_at IS NULL AND m.system_type IS NULL AND coalesce(m.body, '') <> ''
      AND (m.expires_at IS NULL OR m.expires_at > ?3) AND coalesce(m.moderation_state, '') NOT IN ('removed', 'hidden', 'under_review')
      AND coalesce(p.notify_level, '') <> 'muted' AND coalesce(p.archived, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM poll q WHERE q.id = m.id) AND ${MINE('e')} AND ${NOT_BLOCKED('m.author_id')}
  ) WHERE nr <= 2
  ORDER BY at DESC
  LIMIT 100`;

/** Neue Umfragen in Kanälen, Themen und an Terminen. ?1 = ich, ?2 = Grenze, ?3 = jetzt (ISO). */
export const Q_FEED_POLLS = `
  SELECT p.id, p.conversation_id, p.question, a.display_name AS author, coalesce(r.name, o.title_override, e.title) AS place, p.created_at AS at
  FROM poll p
  JOIN message m ON m.id = p.id
  JOIN conversation c ON c.id = p.conversation_id
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN occurrence o ON o.id = c.occurrence_id
  LEFT JOIN event e ON e.id = o.event_id
  LEFT JOIN member a ON a.id = p.created_by
  LEFT JOIN conversation_participant cp ON cp.conversation_id = c.id AND cp.member_id = ?1
  WHERE p.created_at > ?2 AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?3)
    AND coalesce(m.moderation_state, '') NOT IN ('removed', 'hidden', 'under_review') AND p.created_by IS NOT ?1
    AND coalesce(cp.notify_level, '') <> 'muted' AND coalesce(cp.archived, 0) = 0 AND ${NOT_BLOCKED('p.created_by')}
    AND (EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = c.rudel_id AND rm.member_id = ?1)
      OR (c.kind = 'event' AND ${MINE('e')}))
  ORDER BY p.created_at DESC
  LIMIT 50`;

export interface FeedEventRow { id: string; occurrence_id: string; title: string; all_day: number; start_at: string; series: number; created_by: string | null; author: string | null; groups: string | null }
export interface FeedTalkRow { id: string; conversation_id: string; occurrence_id: string; title: string; all_day: number; start_at: string; groups: string | null; author_id: string | null; author: string | null; body: string; at: string }
export interface FeedPollRow { id: string; conversation_id: string; question: string; author: string | null; place: string | null; at: string }
export interface FeedNews { id: string; published_at: string | null }

export interface FeedComment { id: string; author: string | null; body: string }
export type FeedItem<N extends FeedNews = FeedNews> =
  | { kind: 'event'; id: string; at: string; event: FeedEventRow; comments: FeedComment[] }
  | { kind: 'talk'; id: string; at: string; talk: FeedTalkRow; comments: FeedComment[] }
  | { kind: 'events'; id: string; at: string; count: number; author: string | null; groups: string | null }
  | { kind: 'poll'; id: string; at: string; poll: FeedPollRow }
  | { kind: 'news'; id: string; at: string; news: N };

/**
 * Alles nach Zeit, neuestes oben. Zu einem Termin gibt es nur eine Karte: Wird an einem neuen Termin gesprochen, stehen
 * die Kommentare in seiner Karte, und sie rückt nach oben. Viele neue Termine auf einmal ergeben eine Karte mit Anzahl.
 */
export function clubFeed<N extends FeedNews>(src: { events: FeedEventRow[]; talks: FeedTalkRow[]; polls: FeedPollRow[]; news: N[] }): FeedItem<N>[] {
  const talks = new Map<string, FeedTalkRow[]>();
  for (const m of src.talks) talks.set(m.occurrence_id, [...(talks.get(m.occurrence_id) ?? []), m]);
  // Im Gespräch steht das Älteste oben, wie im Chat
  const comments = (rows: FeedTalkRow[]) => rows.map(({ id, author, body }) => ({ id, author, body })).reverse();
  const out: FeedItem<N>[] = [];

  const bundles = new Map<string, FeedEventRow[]>();
  for (const e of src.events) {
    const at = uuid7Iso(e.id);
    if (!at) continue;
    const talk = talks.get(e.occurrence_id);
    if (talk) {
      talks.delete(e.occurrence_id);
      out.push({ kind: 'event', id: `event-${e.id}`, at: talk[0].at > at ? talk[0].at : at, event: e, comments: comments(talk) });
      continue;
    }
    const key = `${at.slice(0, 10)}/${e.created_by ?? ''}/${e.groups ?? ''}`;
    bundles.set(key, [...(bundles.get(key) ?? []), e]);
  }
  for (const list of bundles.values()) {
    const [first] = list;
    const at = uuid7Iso(first.id)!;
    if (list.length >= FEED_BUNDLE) out.push({ kind: 'events', id: `events-${first.id}`, at, count: list.length, author: first.author, groups: first.groups });
    else for (const e of list) out.push({ kind: 'event', id: `event-${e.id}`, at: uuid7Iso(e.id)!, event: e, comments: [] });
  }
  for (const [occ, rows] of talks) out.push({ kind: 'talk', id: `talk-${occ}`, at: rows[0].at, talk: rows[0], comments: comments(rows) });
  for (const p of src.polls) out.push({ kind: 'poll', id: `poll-${p.id}`, at: p.at, poll: p });
  for (const n of src.news) if (n.published_at) out.push({ kind: 'news', id: `news-${n.id}`, at: n.published_at, news: n });
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1));
}
