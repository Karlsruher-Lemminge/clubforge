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
  /** Führt zu den Einsendungen aus öffentlichen Formularen, `page` ist dann leer */
  submissions?: true;
}
export interface PluginCard {
  slug: string;
  name: ManifestText;
  slot: 'home.card' | 'event.section';
  block: string;
  title: ManifestText;
  text: ManifestText | null;
  link: { label: ManifestText; page: string | null; url: string | null } | null;
  /** Freigegebene Gruppen; `null` = alle */
  groupIds: string[] | null;
  /** Ohne Identität geht kein Termin mit: Schon seine ID grenzte ein, wer da schreibt */
  anonymous: boolean;
}
export interface PluginEntries {
  entries: PluginEntry[];
  cards: PluginCard[];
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
  const out: PluginEntries = { entries: [], cards: [] };
  for (const p of list(answer)) {
    const slug = id(p.slug);
    const name = text(p.name);
    if (!slug || !name) continue;
    const pages = new Map<string, { title: ManifestText; url: string | null }>();
    for (const x of list(p.pages)) {
      const [page, title, url] = [id(x.id), text(x.title), extHttpsUrl(x.url)];
      if (page && title && (x.kind === 'app' || (x.kind === 'link' && url))) pages.set(page, { title, url: x.kind === 'link' ? url : null });
    }
    if (typeof p.submissions === 'number' && p.submissions > 0) out.entries.push({ slug, name, page: '', title: SUBMISSIONS, icon: 'mail', url: null, submissions: true });
    const placed = new Set<string>();
    for (const s of list(p.slots)) {
      const page = id(s.page);
      const known = page && pages.get(page);
      if (page && known && MENU.includes(s.slot as string) && !placed.has(page)) {
        placed.add(page);
        out.entries.push({ slug, name, page, ...known, icon: icon(s.icon) });
      }
      if (s.slot !== 'home.card' && s.slot !== 'event.section') continue;
      const b = list(p.blocks).find((x) => x.id === s.block && (x.type === 'ui.card' || x.type === 'ui.section'));
      const title = text(b?.title);
      if (!b || !title) continue;
      const l = isObj(b.link) ? b.link : null;
      const label = text(l?.label);
      const to = id(l?.page);
      const at = to ? pages.get(to) : undefined;
      const url = at?.url ?? extHttpsUrl(l?.url);
      out.cards.push({
        slug, name, slot: s.slot, block: String(b.id), title, text: text(b.text),
        link: label && (at || url) ? { label, page: url ? null : to, url } : null,
        groupIds: Array.isArray(p.group_ids) ? p.group_ids.filter((g) => typeof g === 'string') : null,
        anonymous: p.identity === 'none',
      });
    }
  }
  return out;
}

/** Setzt das Manifest etwas an Stellen, die die App zeigt? Nur dann gibt es in der Verwaltung etwas auszublenden. */
export function hasPluginEntries(m: PluginManifest): boolean {
  const { entries, cards } = pluginEntries([{ slug: m.id, name: m.name, pages: m.pages, blocks: m.blocks, slots: m.slots }]);
  return entries.length + cards.length > 0;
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
  if (!isObj(kept)) return { entries: [], cards: [] };
  return {
    entries: (list(kept.entries) as unknown as PluginEntry[]).filter(on),
    cards: (list(kept.cards) as unknown as PluginCard[]).filter(on),
  };
}
