/**
 * Links auf den eigenen Verein: Sie öffnen in der App statt im Browser, und ein Link auf eine Vereins-App erscheint im Chat
 * als Karte. Geprüft wird nur die Adresse; wer die Seite sehen darf, entscheidet dort der Server.
 */
import { splitLinks } from './markdown';
import { parsePluginPagePath } from './plugin-handoff';

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const PAGE = new RegExp(`^/(?:(?:events|news|groups|chats|members)/${UUID}|info/[A-Za-z0-9_-]{1,64}|calendar|chats|club|groups|members|news)$`);

/** Pfad in der App oder null: fremde Adresse oder eine Seite, die nicht zum Verlinken gedacht ist. `origin` ohne `/` am Ende. */
export function ownPath(url: string, origin: string | null): string | null {
  if (!origin || url.slice(0, origin.length).toLowerCase() !== origin.toLowerCase()) return null;
  const path = url.slice(origin.length);
  return PAGE.test(path) || parsePluginPagePath(path) ? path : null;
}

export interface AppLink {
  /** Genau wie in der Nachricht */
  url: string;
  path: string;
  slug: string;
  page: string;
}

/** Erster Link auf eine Vereins-App im Text */
export function appLink(body: string, origin: string | null): AppLink | null {
  if (!origin || !body.includes('/plugin/')) return null;
  for (const { href } of splitLinks(body)) {
    const path = href && ownPath(href, origin);
    const to = path && parsePluginPagePath(path);
    if (href && path && to) return { url: href, path, slug: to.slug, page: to.page };
  }
  return null;
}

/** Text neben der Karte: Eine Adresse am Ende sagt nichts mehr. Mitten im Satz bleibt sie stehen, sonst fehlte dort ein Wort. */
export function withoutLink(body: string, url: string): string {
  const text = body.trimEnd();
  if (!text.endsWith(url)) return body;
  const rest = text.slice(0, -url.length);
  // Klebt sie an etwas (Klammer, Formatierung) oder ist sie der Inhalt eines Listenpunkts oder Zitats, bleibt der Text ganz
  return /(^|\s)$/.test(rest) && !/(^|\n)\s*(>|[-*•]|\d+[.)])\s*$/.test(rest) ? rest.trimEnd() : body;
}
