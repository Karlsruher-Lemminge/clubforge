/**
 * Aus anderen Apps geteilt (F-CHAT-12): was ankam, woran es scheitert und in welche Unterhaltungen die Person schreiben darf.
 * Der Inhalt bleibt auf dem Gerät, bis die Person im Chat auf Senden tippt. Reine Hilfen, die Ablage je Plattform liegt in
 * `apps/mobile/src/share-inbox.*`.
 */
import { ATTACH_LIMITS, checkUploadSize, checkUploadType, checkVideo, looksLikeVideo } from './attachments';
import { type Msg, msg } from './i18n';

export const SHARE_PATH = '/share';

/** Liegen gelassenes verschwindet nach dieser Zeit, auch wenn sich zwischendurch niemand anmeldet. */
export const SHARE_TTL_MS = 60 * 60_000;

/** So legen Service Worker (sw.js), ShareActivity.kt und ShareViewController.swift den Inhalt ab. */
export interface ShareMeta {
  id: string;
  /** Zeitpunkt in Millisekunden */
  at: number;
  title: string;
  text: string;
  url: string;
  files: ShareMetaFile[];
}

export interface ShareMetaFile {
  name: string;
  type: string;
  size: number;
  /** false: nicht übernommen (zu groß, zu viele oder nicht lesbar), nur der Name ist bekannt */
  stored: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Ablage lesen; null bei allem, was nicht passt oder abgelaufen ist. */
export function parseShareMeta(raw: unknown, now: number): ShareMeta | null {
  const m = raw as Partial<ShareMeta> | null;
  if (!m || typeof m !== 'object' || !/^[A-Za-z0-9-]{8,64}$/.test(str(m.id)) || typeof m.at !== 'number') return null;
  // Eine zurückgestellte Uhr ließe den Inhalt sonst ewig liegen
  if (Math.abs(now - m.at) > SHARE_TTL_MS) return null;
  const files = (Array.isArray(m.files) ? m.files : []).map((f) => ({
    name: str(f?.name),
    type: str(f?.type),
    size: typeof f?.size === 'number' && f.size > 0 ? f.size : 0,
    stored: f?.stored === true,
  }));
  return { id: str(m.id), at: m.at, title: str(m.title), text: str(m.text), url: str(m.url), files };
}

/**
 * Text für das Eingabefeld. Browser schicken Titel, Text und Adresse getrennt, Android die Adresse meist im Text; was schon
 * vorkommt, steht nicht doppelt da. Zu Dateien ist der Titel nur ihr Name oder „Bild teilen“ und fällt weg.
 */
export function sharedText({ title, text, url, files }: Pick<ShareMeta, 'title' | 'text' | 'url' | 'files'>): string {
  const [head, body, link] = [title.trim(), text.trim(), url.trim()];
  const parts = [body];
  if (head && !files.length && !body.includes(head) && head !== link) parts.unshift(head);
  if (link && !body.includes(link)) parts.push(link);
  return parts.filter(Boolean).join('\n');
}

/** An einen vorhandenen Entwurf anhängen, nie ersetzen. */
export function appendShared(draft: string, text: string): string {
  if (!text) return draft;
  return draft.trim() ? `${draft.trimEnd()}\n${text}` : text;
}

/** Warum sich eine geteilte Datei nicht anhängen lässt, dieselben Meldungen wie im Chat; null = geht. */
export function sharedFileProblem(f: ShareMetaFile, o: { attachments: boolean; videoSeconds: number | null; imageMax: number }): Msg | null {
  if (!o.attachments) return msg('attachments.err.off');
  const video = o.videoSeconds !== null && looksLikeVideo(f.name, f.type);
  const problem = video ? checkVideo(f.size, null, o.videoSeconds!) : (checkUploadType(f.name, f.type) ?? (f.size || f.stored ? checkUploadSize(f.name, f.size, f.type, o.imageMax) : null));
  return problem ?? (f.stored ? null : msg('share.unreadable'));
}

/** Mehr Dateien, als an eine Nachricht passen: Die ersten zählen, wie bei der Auswahl im Chat. */
export const sharedTooMany = (count: number): Msg | null => (count > ATTACH_LIMITS.message ? msg('share.tooMany', { count: ATTACH_LIMITS.message }) : null);

// ------------------------------------------------------------------------------------------------- Wohin

/** Spalten, an denen sich entscheidet, ob jemand in eine Unterhaltung schreiben darf (`Q_CONVERSATION`, `Q_CHAT_WRITE`). */
export interface ChatWrite {
  kind: string;
  rudel_archived_at: string | null;
  my_role: string | null;
  club_admin: number;
  channel_post: number;
  locked: number | null;
  admins_only_post: number | null;
  participant_ids: string | null;
  in_ride: number | null;
  news_comments?: number | null;
}

/** Warum hier nicht geschrieben werden darf (Schlüssel unter `chat.blocked`), nur als Hinweis: Verbindlich entscheidet der Server. */
export function chatWriteBlock(c: ChatWrite, me: string): string | null {
  const admin = c.my_role === 'admin' || (!!c.club_admin && c.my_role != null);
  if (c.rudel_archived_at) return 'chat.blocked.archived';
  if (c.kind === 'channel' && !(admin || c.channel_post > 0)) return 'chat.blocked.channel';
  if (c.kind === 'topic' && c.locked) return 'chat.blocked.topicLocked';
  if (c.kind === 'topic' && c.admins_only_post && !admin) return 'chat.blocked.topicAdmins';
  if (c.kind === 'dm' && !ids(c.participant_ids).includes(me)) return 'chat.blocked.left';
  if (c.kind === 'ride' && !c.in_ride) return 'chat.blocked.ride';
  if (c.kind === 'news' && c.news_comments === 0) return 'chat.blocked.news';
  return null;
}

function ids(raw: string | null): string[] {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

/** Jedes Wort der Suche muss vorkommen, gleich an welcher Stelle und ohne Rücksicht auf Akzente. */
export function matchesChat(search: string, ...texts: (string | null | undefined)[]): boolean {
  const hay = fold(texts.filter(Boolean).join(' '));
  return fold(search).split(/\s+/).every((w) => hay.includes(w));
}
