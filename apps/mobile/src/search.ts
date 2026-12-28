/**
 * Suche, die die Seite „Suche“ und die Schnellsuche teilen (SPEC-v2 § 6): Treffer vom Server und vom Gerät in einem Format und
 * ihr Sprungziel.
 */
import { addDays, filterParams, markdownToPlain, type ModuleKey, mondayOf, Q_BROWSE_FILES, Q_BROWSE_MENTIONS, Q_BROWSE_WEEK, rangeIso, type SearchFilters, snippetOf, startsWords, todayValue } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useMemo, useState } from 'react';

import { useModules } from './club-config';
import { type useLocalSearch, useNowIso } from './data';
import { useMe, useSession } from './session';

export interface Hit {
  type: 'event' | 'message' | 'news' | 'ride' | 'file';
  id: string;
  title: string;
  snippet: string;
  // Sprungziele (F-SRCH-01 AK5)
  occurrence_id?: string | null;
  conversation_id?: string | null;
  news_id?: string | null;
  kind?: string | null;
  at?: string | null;
  author_id?: string | null;
  /** Nachricht eines Plugins: sein Name */
  source_name?: string | null;
  match?: 'word' | 'meaning' | 'both';
  /** vom Gerät, nicht vom Server */
  local?: boolean;
  /** Suchwort nur mitten in einem Wort gefunden („to“ in „Protokoll“): steht hinter den Wortanfängen */
  inside?: boolean;
}

/** Treffer je Art vom Server und Schritt für „Weitere laden“; mehr als `SERVER_MAX` gibt der Server nicht her. */
export const SERVER_PAGE = 20;
export const SERVER_MAX = 100;

/** Wohin ein Treffer führt: Nachricht in ihrer Unterhaltung, sonst Termin vor Unterhaltung vor Neuigkeit; ohne Ziel
 * (z. B. Termin ohne sichtbaren Einzeltermin) keins. */
export function hitTarget(h: Hit): string | null {
  if (h.type === 'news') return `/news/${h.id}`;
  if (h.type === 'message' && h.conversation_id) return `/chats/${h.conversation_id}?m=${h.id}`;
  if (h.occurrence_id) return `/events/${h.occurrence_id}`;
  if (h.conversation_id) return `/chats/${h.conversation_id}`;
  if (h.news_id) return `/news/${h.news_id}`;
  return null;
}

/** Treffer vom Gerät im Format des Servers, damit dieselben Zeilen sie zeigen; je Event der erste Einzeltermin. */
export function deviceHits(local: ReturnType<typeof useLocalSearch>, words: string[]): Hit[] {
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const o of local.occurrences) {
    if (seen.has(o.event_id)) continue;
    seen.add(o.event_id);
    out.push({ type: 'event', id: o.event_id, title: o.title, snippet: o.description ? snippetOf(markdownToPlain(o.description), words) : '', occurrence_id: o.occurrence_id, at: o.start_at, local: true, inside: !startsWords(`${o.title} ${o.description ?? ''}`, words) });
  }
  for (const m of local.messages)
    out.push({ type: 'message', id: m.id, title: '', snippet: snippetOf(markdownToPlain(m.body, { chat: true }), words), conversation_id: m.conversation_id, author_id: m.author_id, source_name: m.source_name, at: m.created_at, local: true, inside: !startsWords(m.body, words) });
  for (const n of local.news)
    out.push({ type: 'news', id: n.id, title: n.title, snippet: snippetOf(markdownToPlain(n.body), words), news_id: n.id, author_id: n.author_id, at: n.published_at, local: true, inside: !startsWords(`${n.title} ${n.body}`, words) });
  return out;
}

/** Was der Schnellzugriff der leeren Suche zeigt, alles vom Gerät. */
export type Browse = 'week' | 'mentions' | 'files';
export function useBrowse(what: Browse): Hit[] {
  const me = useMe();
  const now = useNowIso(60_000);
  const news = useModules().news;
  const monday = mondayOf(todayValue());
  const { since, until } = rangeIso({ from: monday, to: addDays(monday, 6) });
  const q = { week: [Q_BROWSE_WEEK, [since, until]], mentions: [Q_BROWSE_MENTIONS, [me, now]], files: [Q_BROWSE_FILES, [now]] }[what] as [string, unknown[]];
  const { data } = useQuery<Record<string, string | null>>(q[0], q[1]);
  return useMemo(
    () =>
      data.filter((r) => news || !r.news_id).map((r): Hit => {
        if (what === 'week') return { type: 'event', id: r.event_id!, title: r.title ?? '', snippet: '', occurrence_id: r.occurrence_id, at: r.start_at, local: true };
        if (what === 'mentions')
          return { type: 'message', id: r.id!, title: '', snippet: snippetOf(markdownToPlain(r.body ?? '', { chat: true }), []), conversation_id: r.conversation_id, author_id: r.author_id, source_name: r.source_name, at: r.created_at, local: true };
        return { type: 'file', id: r.id!, title: r.name ?? '', snippet: '', kind: r.kind, occurrence_id: r.occurrence_id, conversation_id: r.conversation_id, news_id: r.news_id, author_id: r.created_by, at: r.created_at, local: true };
      }),
    [data, what, news],
  );
}

/** Arten, die mit ihrem Modul verschwinden: Der Server lässt sie weg, eine Antwort von vorher kann sie noch enthalten. */
const MODULE_OF: Partial<Record<Hit['type'], ModuleKey>> = { news: 'news', ride: 'rides', file: 'attachments' };

/** Treffer vom Server zum getippten Begriff; `answered` nennt den Begriff, zu dem `hits` gehören (beim Tippen der vorige). */
export function useServerSearch(q: string, filters: SearchFilters, limit = SERVER_PAGE) {
  const { auth } = useSession();
  const modules = useModules();
  const [found, setHits] = useState<Hit[]>([]);
  const [answered, setAnswered] = useState('');
  const [serverWords, setServerWords] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const term = q.trim();
  const serverKey = JSON.stringify(filterParams(filters));

  useEffect(() => {
    if (term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    // Bis die Antwort da ist „sucht …“, nicht schon „Nichts gefunden“; veraltete Antworten verwerfen
    let live = true;
    setSearching(true);
    const qs = Object.entries({ q, ...filterParams(filters), ...(limit > SERVER_PAGE ? { limit: String(limit) } : {}) })
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');
    const id = setTimeout(() => {
      auth
        .apiGet<{ hits: Hit[]; terms?: string[] }>(`/api/v1/search?${qs}`)
        .then((r) => {
          if (!live) return;
          setHits(r.hits);
          setAnswered(term);
          setServerWords(r.terms ?? []);
          setFailed(false);
        })
        .catch(() => live && setFailed(true))
        .finally(() => live && setSearching(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, term, auth, serverKey, limit]); // eslint-disable-line react-hooks/exhaustive-deps
  const hits = useMemo(() => found.filter((h) => !MODULE_OF[h.type] || modules[MODULE_OF[h.type]!]), [found, modules]);
  return { hits, answered, words: serverWords, failed, searching };
}
