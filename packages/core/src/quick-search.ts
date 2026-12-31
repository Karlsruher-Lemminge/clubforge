/**
 * Schnellsuche am Rechner (Startseiten-Entwurf § 6): Tastenkürzel, feste Einträge (Seiten, Apps, Verwaltung), Reihenfolge der
 * Abschnitte und Bewegen der Auswahl. Termine, Personen, Nachrichten und Neuigkeiten kommen aus der vorhandenen Suche.
 */
import type { ModuleKey, TermKey } from './club-config';

export interface QuickKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export const isApple = (platform: string): boolean => /mac|iphone|ipad/i.test(platform);

/**
 * ⌘K am Mac, sonst Strg+K. Am Mac zählt Strg+K nicht: Es löscht dort in Textfeldern den Rest der Zeile. AltGr meldet
 * Windows als Strg+Alt, deshalb nie mit Alt.
 */
export const isQuickKey = (e: QuickKeyEvent, apple: boolean): boolean =>
  e.key.toLowerCase() === 'k' && !e.altKey && !e.shiftKey && (apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

export interface QuickPage {
  id: string;
  href: string;
  /** Schlüssel im Katalog oder ein Begriff des Vereins (Mehrzahl) */
  label?: string;
  term?: TermKey;
  /** Schlüssel eines Satzes, dessen Wörter auch gefunden werden */
  hint?: string;
  module?: ModuleKey;
}

/** Seiten am Rechner; „Verein“ fehlt, weil die Seitenleiste dort Gruppen und Mitglieder selbst nennt. */
export const QUICK_PAGES: QuickPage[] = [
  { id: 'today', href: '/', label: 'quick.page.today' },
  { id: 'calendar', href: '/calendar', label: 'nav.calendar' },
  { id: 'chats', href: '/chats', label: 'nav.chats' },
  { id: 'groups', href: '/groups', term: 'group' },
  { id: 'members', href: '/members', term: 'member', module: 'directory' },
  { id: 'contacts', href: '/contacts', label: 'directory.contacts.title', hint: 'directory.contacts.words' },
  { id: 'activity', href: '/activity', label: 'home.feed.title' },
  { id: 'news', href: '/news', label: 'news.title', module: 'news' },
  { id: 'bell', href: '/notifications', label: 'nav.notifications' },
  { id: 'profile', href: '/profile', label: 'nav.profile' },
  { id: 'profile-edit', href: '/profile/edit', label: 'profile.editOpen', hint: 'profile.editOpenHint' },
  { id: 'notify', href: '/profile/notifications', label: 'profile.notifications', hint: 'profile.notificationsHint' },
  { id: 'devices', href: '/profile/devices', label: 'profile.devicesOpen', hint: 'profile.devicesOpenHint' },
  { id: 'identities', href: '/profile/sign-in', label: 'profile.identities.title', hint: 'profile.identities.hint' },
  { id: 'plugins', href: '/profile/plugins', label: 'plugins.title', hint: 'plugins.hint', module: 'integrations' },
  { id: 'ical', href: '/profile/calendar', label: 'profile.ical.title', module: 'ical' },
  { id: 'display', href: '/profile/appearance', label: 'profile.displayOpen', hint: 'quick.page.displayWords' },
  { id: 'rules', href: '/profile/rules', label: 'profile.help', hint: 'profile.helpHint' },
  { id: 'reports', href: '/profile/reports', label: 'profile.reportsOpen', hint: 'profile.reportsOpenHint' },
  { id: 'export', href: '/profile/data', label: 'profile.exportOpen', hint: 'profile.exportOpenHint' },
  { id: 'about', href: '/profile/about', label: 'profile.aboutOpen', hint: 'profile.aboutOpenHint' },
];

/** Ohne Groß- und Kleinschreibung und ohne Akzente: „uber“ findet „Über die App“. */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const wordsOf = (s: string) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? [];
/** Mitten im Wort erst ab so vielen Buchstaben („anfrage“ in „Löschanfragen“), sonst passt fast alles. */
const INSIDE_MIN = 3;

/** Einträge, in denen alle Wörter vorkommen: Titel vor Hinweis, Titelanfang vor Wortanfang vor mitten im Wort. */
export function matchEntries<T extends { title: string; words?: string }>(q: string, entries: T[], limit: number): T[] {
  const terms = wordsOf(q);
  if (!terms.length) return [];
  const rank = (e: T): number => {
    const title = wordsOf(e.title);
    const hint = wordsOf(e.words ?? '');
    let worst = 0;
    terms.forEach((term, i) => {
      const r =
        i === 0 && title[0]?.startsWith(term)
          ? 0
          : title.some((w) => w.startsWith(term))
            ? 1
            : term.length >= INSIDE_MIN && title.some((w) => w.includes(term))
              ? 2
              : hint.some((w) => w.startsWith(term))
                ? 3
                : Infinity;
      // Folgewörter am Wortanfang verschlechtern einen Titelanfang nicht
      worst = Math.max(worst, i > 0 && r === 1 ? 0 : r);
    });
    return worst;
  };
  return entries
    .map((e, i) => ({ e, i, r: rank(e) }))
    .filter((x) => x.r < Infinity)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.e);
}

export const QUICK_KINDS = ['page', 'person', 'event', 'group', 'app', 'club', 'admin', 'message', 'news', 'ride', 'file'] as const;
export type QuickKind = (typeof QUICK_KINDS)[number];

/** Zeilen je Art, damit die Liste ohne langes Scrollen zu überblicken ist; alles zeigt die Seite „Suche“. */
export const QUICK_LIMIT: Record<QuickKind | 'server', number> = {
  page: 4,
  person: 5,
  group: 4,
  event: 5,
  app: 4,
  club: 4,
  admin: 5,
  message: 3,
  news: 3,
  ride: 3,
  file: 3,
  server: 6,
};

export interface QuickRow {
  /** wie auf der Seite „Suche“ (`event-<id>`), damit Gerät und Server denselben Treffer nicht doppelt zeigen */
  key: string;
  kind: QuickKind;
  title: string;
  sub?: string;
  /** Person oder Gruppe: Bild statt Symbol */
  face?: { id: string; name: string; color: string | null };
  /** Adresse in der App … */
  href?: string;
  /** … oder ein Link nach außen */
  url?: string;
}

/**
 * Suchtreffer, dessen Text zugeklappt bleibt wie im Chat (F-CHAT-06 AK3, F-CHAT-08 AK2): von einer blockierten Person oder
 * selbst gemeldet. Liefert den Katalogschlüssel der Zeile, die stattdessen dasteht; `file` ist der Anhang eines Dateitreffers.
 */
export function foldedHit(
  h: { type: string; id: string; author_id?: string | null },
  file: { owner_type: string; owner_id: string; created_by: string | null } | undefined,
  hidden: { blocked: ReadonlySet<string>; reported: ReadonlySet<string> },
): string | null {
  const own = h.type === 'file' && (file?.owner_type === 'message' || file?.owner_type === 'news_post') ? file : undefined;
  const author = h.type === 'message' || h.type === 'news' ? h.author_id : own?.created_by;
  if (author && hidden.blocked.has(author)) return h.type === 'news' ? 'content.news.blocked' : h.type === 'file' ? 'content.blockedFile' : 'content.blockedMessage';
  if (h.type === 'message' && hidden.reported.has(h.id)) return 'content.reportedMessage';
  if (own?.owner_type === 'message' && hidden.reported.has(own.owner_id)) return 'content.reportedFile';
  return null;
}

export interface QuickSection {
  kind: QuickKind | 'server';
  rows: QuickRow[];
}

/** Abschnitte in fester Reihenfolge; der Server antwortet später und hängt deshalb nur hinten an. */
export function quickSections(rows: QuickRow[], server: QuickRow[]): QuickSection[] {
  const known = new Set(rows.map((r) => r.key));
  const out: QuickSection[] = QUICK_KINDS.map((kind) => ({ kind, rows: rows.filter((r) => r.kind === kind).slice(0, QUICK_LIMIT[kind]) }));
  out.push({ kind: 'server', rows: server.filter((r) => !known.has(r.key)).slice(0, QUICK_LIMIT.server) });
  return out.filter((s) => s.rows.length);
}

/** Ausgewählte Zeile: die von Hand gewählte, solange es sie gibt, sonst die erste. */
export const currentKey = (keys: string[], picked: string | null): string | null => (picked && keys.includes(picked) ? picked : (keys[0] ?? null));

export function moveKey(keys: string[], current: string | null, dir: 1 | -1): string | null {
  if (!keys.length) return null;
  const i = current === null ? -1 : keys.indexOf(current);
  if (i < 0) return dir === 1 ? keys[0] : keys[keys.length - 1];
  return keys[(i + dir + keys.length) % keys.length];
}
