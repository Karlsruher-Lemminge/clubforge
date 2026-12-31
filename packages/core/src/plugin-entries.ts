/**
 * Einträge und feste Karten eines Plugins in der App (Entwurf Plugin-System § 4.2): aus `slots`, `pages` und `blocks` der
 * Antwort von `GET /plugins`. Der Server lässt schon weg, was die Person nicht nutzen darf und was der Admin ausblendet.
 *
 * Gemerkt wird ein Auszug auf dem Gerät, damit das Menü offline steht. Er ist nur Anzeige: Beim Öffnen entscheidet der
 * Server neu. Stellen und Arten, die diese Fassung nicht zeigt, fallen weg statt ins Leere zu führen.
 */
import type { AbstractPowerSyncDatabase } from '@powersync/common';

import { extHttpsUrl, PLUGINS_OFF, storeAnswer } from './extensions';
import { translate } from './i18n';
import { parsePluginBlock, type PluginBlock, type PluginCollection, type PluginOwner } from './plugin-blocks';
import type { ManifestText, PluginManifest } from './plugins-admin';

/** Schlüssel der gemerkten Antwort in `server_answer` */
export const PLUGINS_ANSWER = '/api/v1/plugins';

/** Namen für `icon` einer Stelle; jeder andere zeigt das allgemeine Symbol */
export const PLUGIN_ICONS = ['calendar', 'chart', 'clipboard', 'clock', 'file', 'flag', 'image', 'info', 'key', 'list', 'mail', 'map', 'message', 'receipt', 'settings', 'shield', 'users', 'wrench'] as const;
export type PluginIcon = (typeof PLUGIN_ICONS)[number];

export interface PluginEntry {
  slug: string;
  name: ManifestText;
  page: string;
  title: ManifestText;
  icon: PluginIcon | null;
  /** Bei einer Seite `kind: link`: öffnet außerhalb der App */
  url: string | null;
  /** Untertitel aus dem Manifest und die Rollen, für die der Eintrag da ist; fehlt in Auszügen von vor 0.9.3 */
  hint?: ManifestText | null;
  forRoles?: ManifestText[];
  /** Führt zu den Einsendungen aus öffentlichen Formularen, `page` ist dann leer */
  submissions?: true;
}
/** Stellen für Blöcke; `event.aside` und `event.form` zeigt die App wie `event.section` */
export const BLOCK_SLOTS = ['home.card', 'event.section', 'event.aside', 'event.form', 'group.section', 'profile.section'] as const;
export type BlockSlot = (typeof BLOCK_SLOTS)[number];
export interface PluginCard {
  slug: string;
  name: ManifestText;
  /** `page`: auf einer Seite aus Blöcken */
  slot: BlockSlot | 'page';
  block: string;
  title: ManifestText;
  text: ManifestText | null;
  link: { label: ManifestText; page: string | null; url: string | null } | null;
  /** Freigegebene Gruppen; `null` = alle */
  groupIds: string[] | null;
  /** Ohne Identität geht kein Termin mit: Schon seine ID grenzte ein, wer da schreibt */
  anonymous: boolean;
}
/** Formulare, Tabellen und Seiten aus Blöcken eines Plugins, mit den Sammlungen, die die Person lesen oder schreiben darf */
export interface PluginBlocks {
  slug: string;
  name: ManifestText;
  groupIds: string[] | null;
  collections: Record<string, PluginCollection>;
  blocks: PluginBlock[];
  slots: { slot: BlockSlot; block: string }[];
  pages: { id: string; title: ManifestText; blocks: string[]; cards: PluginCard[] }[];
}
/** Seite, auf die ein Link im Chat zeigen kann, auch ohne Eintrag im Menü */
export interface PluginApp {
  slug: string;
  name: ManifestText;
  page: string;
  icon: PluginIcon | null;
  /** Gruppe, der das Plugin gehört (`private_group`) */
  group: string | null;
}
export interface PluginEntries {
  /** `null`: Auszug fehlt oder ist älter als dieses Feld */
  apps: PluginApp[] | null;
  entries: PluginEntry[];
  cards: PluginCard[];
  plugins: PluginBlocks[];
}

const SUBMISSIONS: ManifestText = { de: translate('de', 'plugins.submissions.title'), en: translate('en', 'plugins.submissions.title') };
const MENU = ['nav.sidebar', 'nav.more', 'admin.page'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const id = (v: unknown): string | null => (typeof v === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(v) ? v : null);
function text(v: unknown): ManifestText | null {
  if (!isObj(v) || typeof v.de !== 'string' || !v.de) return null;
  return typeof v.en === 'string' && v.en ? { de: v.de, en: v.en } : { de: v.de };
}
const icon = (v: unknown): PluginIcon | null => PLUGIN_ICONS.find((x) => x === v) ?? null;

/** Antwort von `GET /plugins` → was App und Menü zeigen. Jede Seite steht einmal im Menü, auch wenn mehrere Stellen sie nennen. */
export function pluginEntries(answer: unknown): PluginEntries {
  const out = { apps: [] as PluginApp[], entries: [], cards: [], plugins: [] } satisfies PluginEntries as PluginEntries & { apps: PluginApp[] };
  for (const p of list(answer)) {
    const slug = id(p.slug);
    const name = text(p.name);
    if (!slug || !name) continue;
    const pages = new Map<string, { title: ManifestText; url: string | null }>();
    for (const x of list(p.pages)) {
      const [page, title, url] = [id(x.id), text(x.title), extHttpsUrl(x.url)];
      if (page && title && (x.kind === 'app' || x.kind === 'blocks' || (x.kind === 'link' && url))) pages.set(page, { title, url: x.kind === 'link' ? url : null });
    }
    const group = isObj(p.group) && typeof p.group.name === 'string' ? p.group.name : null;
    for (const page of pages.keys()) out.apps.push({ slug, name, page, icon: icon(list(p.slots).find((s) => s.page === page && s.icon)?.icon), group });
    if (typeof p.submissions === 'number' && p.submissions > 0) out.entries.push({ slug, name, page: '', title: SUBMISSIONS, icon: 'mail', url: null, submissions: true });
    const groupIds = Array.isArray(p.group_ids) ? p.group_ids.filter((g) => typeof g === 'string') : null;
    const card = (block: unknown, slot: PluginCard['slot']): PluginCard | null => {
      const b = list(p.blocks).find((x) => x.id === block && (x.type === 'ui.card' || x.type === 'ui.section'));
      const title = text(b?.title);
      if (!b || !title) return null;
      const l = isObj(b.link) ? b.link : null;
      const label = text(l?.label);
      const to = id(l?.page);
      const at = to ? pages.get(to) : undefined;
      const url = at?.url ?? extHttpsUrl(l?.url);
      return {
        slug, name, slot, block: String(b.id), title, text: text(b.text),
        link: label && (at || url) ? { label, page: url ? null : to, url } : null,
        groupIds, anonymous: p.identity === 'none',
      };
    };
    const own = pluginBlocks(p, slug, name, groupIds, (b) => card(b, 'page'));
    if (own) out.plugins.push(own);
    const placed = new Set<string>();
    for (const s of list(p.slots)) {
      const page = id(s.page);
      const known = page && pages.get(page);
      if (page && known && MENU.includes(s.slot as string) && !placed.has(page)) {
        placed.add(page);
        out.entries.push({ slug, name, page, ...known, icon: icon(s.icon), hint: text(s.hint), forRoles: list(s.for_roles).flatMap((r) => text(r) ?? []) });
      }
      const slot = BLOCK_SLOTS.find((x) => x === s.slot);
      const fixed = slot && card(s.block, slot);
      if (fixed) out.cards.push(fixed);
    }
  }
  return out;
}

function pluginBlocks(p: Record<string, unknown>, slug: string, name: ManifestText, groupIds: string[] | null, card: (block: string) => PluginCard | null): PluginBlocks | null {
  // Ohne Identität erfährt das Plugin nie, wer es benutzt; ein Formular der App nennt die Person
  if (p.identity === 'none') return null;
  const collections = (isObj(p.collections) ? p.collections : {}) as Record<string, PluginCollection>;
  const blocks = list(p.blocks).flatMap((b) => parsePluginBlock(b, collections) ?? []);
  const slots = list(p.slots).flatMap((s) => {
    const slot = BLOCK_SLOTS.find((x) => x === s.slot);
    return slot && blocks.some((b) => b.id === s.block) ? [{ slot, block: String(s.block) }] : [];
  });
  const pages = list(p.pages).flatMap((x) => {
    const [page, title] = [id(x.id), text(x.title)];
    if (x.kind !== 'blocks' || !page || !title || !Array.isArray(x.blocks)) return [];
    const ids = x.blocks.filter((b): b is string => typeof b === 'string');
    return [{ id: page, title, blocks: ids, cards: ids.flatMap((b) => card(b) ?? []) }];
  });
  if (!slots.length && !pages.length) return null;
  const used = Object.fromEntries(Object.entries(collections).filter(([c]) => blocks.some((b) => b.collection === c)));
  return { slug, name, groupIds, collections: used, blocks, slots, pages };
}

/**
 * Woran die Datensätze eines Blocks an dieser Stelle hängen; `null`: passt nicht zusammen. Auf einer Seite (`{}`) gibt es
 * Verein und mich selbst immer, Gruppe und Termin nur mit `target`.
 */
export function blockOwner(c: PluginCollection, at: { me: string; rudel?: string; event?: string; occurrence?: string; target?: string }): PluginOwner | null {
  if (c.owner === 'club') return { type: 'club', id: null };
  const id = c.owner === 'member' ? at.me : (at[c.owner] ?? at.target);
  return id ? { type: c.owner, id } : null;
}

/** Setzt das Manifest etwas an Stellen, die die App zeigt? Nur dann gibt es in der Verwaltung etwas auszublenden. */
export function hasPluginEntries(m: PluginManifest): boolean {
  const { entries, cards, plugins } = pluginEntries([{ slug: m.id, name: m.name, identity: m.identity, collections: m.collections, pages: m.pages, blocks: m.blocks, slots: m.slots }]);
  return entries.length + cards.length + plugins.flatMap((p) => p.slots).length > 0;
}

/** Auszug merken; eine unverständliche Antwort lässt den letzten Stand stehen. */
export async function storePluginEntries(db: AbstractPowerSyncDatabase, answer: unknown): Promise<void> {
  if (Array.isArray(answer)) await storeAnswer(db, PLUGINS_ANSWER, JSON.stringify(pluginEntries(answer)));
}

/** Der gemerkte Auszug und, für den Fall, dass nur eine der beiden Antworten ankam, die abgeschalteten Plugins */
export const Q_PLUGIN_ENTRIES = `SELECT id, body FROM server_answer WHERE id IN ('${PLUGINS_ANSWER}', '${PLUGINS_OFF}')`;

function parse(body: string | null | undefined): unknown {
  try {
    return JSON.parse(body ?? 'null');
  } catch {
    return null;
  }
}

export function readPluginEntries(rows: readonly { id: string; body: string | null }[]): PluginEntries {
  const kept = parse(rows.find((r) => r.id === PLUGINS_ANSWER)?.body);
  const off = parse(rows.find((r) => r.id === PLUGINS_OFF)?.body);
  const on = (x: { slug: string }) => !Array.isArray(off) || !off.includes(x.slug);
  if (!isObj(kept)) return { apps: null, entries: [], cards: [], plugins: [] };
  return {
    apps: Array.isArray(kept.apps) ? (list(kept.apps) as unknown as PluginApp[]).filter(on) : null,
    entries: (list(kept.entries) as unknown as PluginEntry[]).filter(on),
    cards: (list(kept.cards) as unknown as PluginCard[]).filter(on),
    // fehlt in Auszügen von vor 0.8.7
    plugins: (list(kept.plugins) as unknown as PluginBlocks[]).filter(on),
  };
}
