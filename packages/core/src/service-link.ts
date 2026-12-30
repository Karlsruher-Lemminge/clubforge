/**
 * Links zu Google Drive und Google Meet erkennen, allein an der Adresse: ohne Abruf, ohne Konto und auch bei Dateien, die
 * nicht öffentlich sind. Daraus macht die App eine Karte mit der Dateiart. Nur https und genau die Hosts von Google,
 * sonst täuschte ein fremder Link eine Datei des Vereins vor.
 */
import { type Block, type Inline, splitLinks } from './markdown';

export const SERVICE_LINK_KINDS = ['document', 'spreadsheet', 'presentation', 'form', 'folder', 'file', 'meet'] as const;
export type ServiceLinkKind = (typeof SERVICE_LINK_KINDS)[number];

export interface ServiceLink {
  url: string;
  kind: ServiceLinkKind;
  /** Kennung bei Google Drive; bei Formularen und Treffen keine */
  fileId?: string;
}

const DOCS: Record<string, ServiceLinkKind> = { document: 'document', spreadsheets: 'spreadsheet', presentation: 'presentation', forms: 'form' };
/** Konto und Domain im Pfad (`/a/verein.example/`, `/u/0/`) ändern nichts am Ziel */
const PREFIX = '(?:/a/[^/]+)?(?:/u/\\d+)?';
const ID = '([\\w-]{10,200})';
const DOC_PATH = new RegExp(`^${PREFIX}/(document|spreadsheets|presentation|forms)(?:/u/\\d+)?/d/(e/)?${ID}(?:/|$)`);
const FOLDER_PATH = new RegExp(`^${PREFIX}/drive(?:/u/\\d+)?/(?:mobile/)?folders/${ID}/?$`);
const FILE_PATH = new RegExp(`^${PREFIX}/file(?:/u/\\d+)?/d/${ID}(?:/|$)`);
const MEET_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i;

export function serviceLink(url: string): ServiceLink | null {
  const m = /^https:\/\/([a-z0-9.-]+)(\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#\S*)?$/i.exec(url);
  if (!m) return null;
  const [host, path, query] = [m[1].toLowerCase(), m[2] ?? '/', m[3] ?? ''];
  if (host === 'meet.google.com') return MEET_PATH.test(path) ? { url, kind: 'meet' } : null;
  if (host === 'forms.gle') return /^\/\w+$/.test(path) ? { url, kind: 'form' } : null;
  if (host === 'docs.google.com') {
    const d = DOC_PATH.exec(path);
    if (!d) return null;
    const kind = DOCS[d[1]];
    // `/d/e/…` ist eine veröffentlichte Fassung mit eigener Kennung
    return d[2] || kind === 'form' ? { url, kind } : { url, kind, fileId: d[3] };
  }
  if (host !== 'drive.google.com') return null;
  const folder = FOLDER_PATH.exec(path);
  if (folder) return { url, kind: 'folder', fileId: folder[1] };
  const id = FILE_PATH.exec(path)?.[1] ?? (/^\/(open|uc)$/.test(path) ? new RegExp(`(?:^|&)id=${ID}(?:&|$)`).exec(query)?.[1] : undefined);
  return id ? { url, kind: 'file', fileId: id } : null;
}

/** Der erste solche Link eines Textes, für die Karte unter einer Nachricht */
export function firstServiceLink(text: string): ServiceLink | null {
  for (const part of splitLinks(text)) {
    const link = part.href ? serviceLink(part.href) : null;
    if (link) return link;
  }
  return null;
}

const wordsOf = (items: Inline[]): string => items.map((x) => (x.type === 'text' || x.type === 'code' ? x.text : wordsOf(x.children))).join('');

/** Absatz, der nur aus einem solchen Link besteht: Er wird zur Karte. `title` nur, wenn der Link eine eigene Beschriftung hat. */
export function serviceLinkBlock(b: Block): (ServiceLink & { title?: string }) | null {
  if (b.type !== 'paragraph') return null;
  const items = b.children.filter((x) => x.type !== 'text' || x.text.trim());
  const only = items.length === 1 ? items[0] : null;
  if (only?.type !== 'link') return null;
  const link = serviceLink(only.href);
  const title = wordsOf(only.children).trim();
  return link && { ...link, ...(title && title !== only.href && !/^https?:\/\//i.test(title) ? { title } : {}) };
}

/** Titel einer öffentlichen Datei aus der Linkvorschau, ohne den angehängten Namen des Dienstes; `null`, wenn sonst nichts bleibt */
export function serviceTitle(title: string | null | undefined): string | null {
  const v = (title ?? '').replace(/\s+[-–|]\s+Google\s+[\p{L} ]+$/u, '').trim();
  return v && !/^(Google\s+[\p{L} ]+|Meet)$/u.test(v) ? v : null;
}
