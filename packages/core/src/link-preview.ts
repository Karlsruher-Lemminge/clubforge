/** Linkvorschau einer Nachricht (`message.link_preview`, geholt vom Server: server/clubforge/link_preview.py). */
import { splitLinks } from './markdown';

export interface LinkPreview {
  /** Link genau wie in der Nachricht */
  url: string;
  title: string;
  /** Domain des Links, nicht die nach Weiterleitungen */
  domain: string;
  description?: string;
  site?: string;
  /** Datei-ID des Bildes; die Abruf-URL gibt es über die Nachricht */
  image?: string;
  w?: number;
  h?: number;
  /** Nachricht gemeldet (Migration 0061): nur die Autor:in sieht die Karte weiter, ohne Hinweis */
  held?: true;
}

/** Führt der Link zu einem Video? Dann trägt das Vorschaubild ein ▶. PeerTube läuft auf vielen Domains, dort zählt der Pfad. */
export function isVideoLink(url: string): boolean {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(url);
  if (!m) return false;
  const host = m[1].toLowerCase().replace(/^(www|m)\./, '');
  const path = m[2] ?? '/';
  if (host === 'youtu.be') return path.length > 1;
  if (host === 'youtube.com') return /^\/(watch|shorts\/|live\/)/.test(path);
  if (host === 'vimeo.com') return /^\/\d+/.test(path);
  return /^\/(w|videos\/watch)\/[\w-]{10,}$/.test(path);
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const size = (v: unknown) => (typeof v === 'number' && v > 0 ? v : undefined);

/**
 * Karte zu einer Nachricht oder null. Steht der Link nicht (mehr) im Text, gibt es keine: Beim Bearbeiten ohne Verbindung
 * liegt die alte Karte noch auf dem Gerät. `off` heißt: von der Autor:in entfernt.
 */
export function parseLinkPreview(json: string | null | undefined, body: string): LinkPreview | null {
  if (!json) return null;
  let v: Record<string, unknown> | null;
  try {
    v = JSON.parse(json) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  const url = text(v?.url);
  const title = text(v?.title);
  const domain = text(v?.domain);
  if (!v || v.off || !url || !title || !domain || !/^https?:\/\//i.test(url)) return null;
  if (!splitLinks(body).some((x) => x.href === url)) return null;
  return { url, title, domain, description: text(v.description), site: text(v.site), image: text(v.image), w: size(v.w), h: size(v.h), ...(v.held === true ? { held: true as const } : {}) };
}
