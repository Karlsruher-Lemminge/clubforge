/**
 * Chat-Liste (Entwurf 0.8.3): Ungelesenes als eigener Abschnitt oben, und am Rechner die Unterhaltung, die sich beim Öffnen
 * der Chats von selbst zeigt.
 */

/** Reihenfolge der Chat-Liste, je Gerät gewählt; Ungelesenes steht immer in seinem Abschnitt oben. */
export const CHAT_SORTS = ['activity', 'name'] as const;
export type ChatSort = (typeof CHAT_SORTS)[number];

/** Nach letzter Nachricht (`rows` kommt so aus der Abfrage) oder nach Name; ohne Nachricht immer am Ende nach Name. */
export function sortChats<T extends { last_message_at: string | null }>(rows: readonly T[], sort: ChatSort, title: (row: T) => string, locale: string): T[] {
  const byName = (list: T[]) => list.map((r) => ({ r, n: title(r) })).sort((a, b) => a.n.localeCompare(b.n, locale, { sensitivity: 'base', numeric: true })).map((x) => x.r);
  if (sort === 'name') return byName([...rows]);
  return [...rows.filter((r) => r.last_message_at), ...byName(rows.filter((r) => !r.last_message_at))];
}

export interface ChatPlaces {
  unread: string[];
  read: string[];
}

interface ChatPlaceRow {
  id: string;
  unread: number;
}

/**
 * Welche Unterhaltung in welchem Abschnitt an welcher Stelle steht; `rows` in der Reihenfolge der Abfrage (neueste zuerst).
 *
 * Ohne `hold` zählt nur der aktuelle Stand. Mit `hold` (rechts steht eine Unterhaltung) bleibt alles an seinem Platz, auch
 * was inzwischen gelesen ist: Die Liste soll nicht unter dem Zeiger wegspringen. Nur was neu dazukommt oder neu ungelesen
 * ist, steht oben in seinem Abschnitt. `reading`, die gerade gelesene Unterhaltung, rückt auch mit neuen Nachrichten nicht.
 */
export function placeChats(prev: ChatPlaces | null, rows: readonly ChatPlaceRow[], hold: boolean, reading: string | null = null): ChatPlaces {
  const split = (list: readonly ChatPlaceRow[]): ChatPlaces => ({
    unread: list.filter((r) => r.unread > 0).map((r) => r.id),
    read: list.filter((r) => r.unread <= 0).map((r) => r.id),
  });
  if (!prev || !hold) return split(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const unread = prev.unread.filter((id) => byId.has(id));
  const read = prev.read.filter((id) => byId.has(id) && (id === reading || byId.get(id)!.unread <= 0));
  const placed = new Set([...unread, ...read]);
  const fresh = split(rows.filter((r) => !placed.has(r.id)));
  return { unread: [...fresh.unread, ...unread], read: [...fresh.read, ...read] };
}

/** Drei Monate, egal welche: So lange dauern auch die drei längsten am Stück. */
const QUIET_DAYS = 92;
/** Erst ab so vielen lohnt sich die Zeile, die sie zusammenklappt. */
const QUIET_MIN = 3;

interface QuietRow {
  id: string;
  kind: string;
  unread: number;
  last_message_at: string | null;
  created_at: string | null;
  last_read_at: string | null;
}

/**
 * Ruhige Gruppen, die am Ende der Chat-Liste in einer Zeile stehen: Kanäle ohne Ungelesenes, in denen seit drei Monaten
 * nichts war. Es zählt der späteste Zeitpunkt aus letzter Nachricht, Beitritt und Anlegen. Der Beitritt steht im Lesestand:
 * Der Server setzt ihn dabei auf „jetzt“, Lesen nur auf die Zeit der letzten Nachricht (`markRead`), Öffnen hält eine Gruppe
 * also nicht wach. Fehlen Nachricht und Lesestand, bleibt sie stehen.
 */
export function quietGroups(rows: readonly QuietRow[], now: Date): Set<string> {
  const limit = now.getTime() - QUIET_DAYS * 86_400_000;
  const old = (r: QuietRow) => !!(r.last_message_at || r.last_read_at) && [r.last_message_at, r.last_read_at, r.created_at].every((at) => !at || Date.parse(at) < limit);
  const quiet = rows.filter((r) => r.kind === 'channel' && r.unread <= 0 && old(r));
  return new Set(quiet.length >= QUIET_MIN ? quiet.map((r) => r.id) : []);
}

/** Adresse der archivierten Unterhaltungen. */
export const CHATS_ARCHIVE = '/chats/archiv';
/** Übersicht aller Umfragen (F-POLL-04) */
export const CHATS_POLLS = '/chats/umfragen';

/**
 * Zeigt die Liste neben der Unterhaltung die Archivierten? Eine offene Unterhaltung (`/chats/<id>`) sagt es nicht, dann bleibt
 * es, wie es war: Wer im Archiv eine öffnet, behält es links.
 */
export const showsArchive = (before: boolean, path: string): boolean => (path === CHATS_ARCHIVE ? true : path === '/chats' ? false : before);

/** Kommentare zu Neuigkeiten stehen in keiner der beiden Listen, Archivieren hätte dort kein Ziel. */
export const canArchiveChat = (c: { kind: string; archived: number }): boolean => c.kind !== 'news' || !!c.archived;

interface LastReadRow {
  id: string;
  last_read_at: string | null;
  last_message_at: string | null;
}

/**
 * Zuletzt gelesene Unterhaltung: die in dieser Sitzung zuletzt geöffnete, sonst die mit dem jüngsten Lesestand (Zeit der
 * letzten gelesenen Nachricht). `null`, wenn noch nichts gelesen ist.
 */
export function lastReadChat(rows: readonly LastReadRow[], opened: string | null = null): string | null {
  if (opened && rows.some((r) => r.id === opened)) return opened;
  let best: LastReadRow | null = null;
  // Ohne Nachrichten gibt es nichts zu lesen: der Lesestand einer neuen Gruppe ist nur der Zeitpunkt des Beitritts
  for (const r of rows) if (r.last_read_at && r.last_message_at && (!best || r.last_read_at > best.last_read_at!)) best = r;
  return best?.id ?? null;
}
