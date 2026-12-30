/**
 * Anzeige-Bausteine aus Integrationen (SPEC-plattform § 4.4): Dienstkonten schreiben `extension_record`-Zeilen, die App
 * zeigt die Typen `ui.card` (Startseite), `ui.section` (Termin) und `ui.menu` (Menü). Das Schema ist fest und versioniert
 * wie auf dem Server (`clubforge/integrations.py`); es gibt keine Ausdrücke oder Skripte. Unbekannte Typen oder
 * Versionen blendet die App aus, ungültige Teile lässt sie weg.
 */
import type { AbstractPowerSyncDatabase } from '@powersync/common';

import { stableId } from './ids';

export const EXT_UI_TYPES = ['ui.card', 'ui.section', 'ui.menu'] as const;
export type ExtUiType = (typeof EXT_UI_TYPES)[number];

export interface ExtMetric {
  label: string;
  value: string;
}
export interface ExtItem {
  label: string;
  value?: string;
}
export interface ExtLink {
  label: string;
  url: string;
}
export interface ExtButton {
  label: string;
  action: string;
}
/** `ui.card` und `ui.section`: Titel, Markdown-light, Kennzahlen, Liste, Link, Knopf */
export interface ExtBlock {
  v: 1;
  title: string;
  text?: string;
  metrics: ExtMetric[];
  items: ExtItem[];
  link?: ExtLink;
  button?: ExtButton;
  order: number;
}
/** `ui.menu`: Eintrag, der einen https-Link öffnet */
export interface ExtMenu {
  v: 1;
  title: string;
  url: string;
  order: number;
}

/** Kurznamen abgeschalteter Plugins; zugleich Schlüssel der gemerkten Antwort in `server_answer`. */
export const PLUGINS_OFF = '/api/v1/plugins/off';
/** Aus derselben Antwort: ob die Person Plugins betreut. Nur für den Eintrag im Menü, geprüft wird auf dem Server. */
const PLUGINS_MANAGED = `${PLUGINS_OFF}#manages`;
export const Q_MANAGES_PLUGINS = `SELECT 1 AS yes FROM server_answer WHERE id = '${PLUGINS_MANAGED}' AND body = 'true'`;

/** Antwort von `GET /plugins/off` merken, auch für offline; Unverständliches lässt den letzten Stand stehen. */
export async function storePluginsOff(db: AbstractPowerSyncDatabase, answer: unknown): Promise<void> {
  const slugs = isObj(answer) ? answer.slugs : null;
  if (!Array.isArray(slugs) || !slugs.every((s) => typeof s === 'string')) return;
  await storeAnswer(db, PLUGINS_OFF, JSON.stringify([...slugs].sort()));
  // Betreut Plugins (Migration 0118); ältere Server nennen es nicht
  await storeAnswer(db, PLUGINS_MANAGED, JSON.stringify((answer as { manages?: unknown }).manages === true));
}

/** Eine Antwort des Servers auf dem Gerät merken; Gleiches schreibt nichts, sonst liefen alle Abfragen darauf neu. */
export async function storeAnswer(db: AbstractPowerSyncDatabase, id: string, body: string): Promise<void> {
  await db.writeTransaction(async (tx) => {
    const old = await tx.getOptional<{ body: string }>('SELECT body FROM server_answer WHERE id = ?', [id]);
    if (old?.body === body) return;
    const at = new Date().toISOString();
    if (old) await tx.execute('UPDATE server_answer SET body = ?, updated_at = ? WHERE id = ?', [body, at, id]);
    else await tx.execute('INSERT INTO server_answer (id, body, updated_at) VALUES (?, ?, ?)', [id, body, at]);
  });
}

/** Zeile wie aus der lokalen Datenbank (`data` als JSON-Text) */
export interface ExtRecordRow {
  id: string;
  namespace: string;
  type: string;
  key: string;
  owner_type: string;
  owner_id: string | null;
  data: string | null;
  /** Name des Dienstkontos (Migration 0033); fehlt bei Zeilen von älteren Servern */
  source_name?: string | null;
  /** 1: Ein Knopf nennt dem Plugin meine Kennung; NULL oder fehlend (ältere Server, Dienste ohne Plugin): nichts dazu sagen */
  names_sender?: number | null;
}

/** ID einer Zeile wie `integrations.record_id`: Namespace, Typ und Schlüssel bestimmen sie. */
export const extRecordId = (namespace: string, type: string, key: string): string => stableId('extension_record', namespace, type, key);

const ACTION = /^[a-z0-9_-]{1,40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(v: unknown, max: number, min = 1): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length >= min && t.length <= max ? t : null;
}

/** Nur https mit Host und ohne Zugangsdaten, höchstens 500 Zeichen (wie `https_url` auf dem Server). */
export function extHttpsUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  const m = /^https:\/\/([^/?#]+)/i.exec(v);
  if (!m || m[1].includes('@') || !/^[a-z0-9.-]+(:\d+)?$/i.test(m[1]) || m[1].startsWith('.')) return null;
  return v;
}

function order(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1000 ? v : 100;
}

function parseJson(data: string | Record<string, unknown> | null): Record<string, unknown> | null {
  if (data === null) return null;
  if (typeof data !== 'string') return isObj(data) ? data : null;
  try {
    const v: unknown = JSON.parse(data);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** Karte oder Abschnitt; null bei fremder Version oder fehlendem Titel. */
export function parseExtBlock(data: string | Record<string, unknown> | null): ExtBlock | null {
  const d = parseJson(data);
  if (!d || d.v !== 1) return null;
  const title = str(d.title, 80);
  if (!title) return null;
  const text = str(d.text, 2000);
  const metrics = (Array.isArray(d.metrics) ? d.metrics : [])
    .slice(0, 4)
    .map((m) => (isObj(m) ? { label: str(m.label, 40), value: str(m.value, 20) } : null))
    .filter((m): m is ExtMetric => !!m && !!m.label && !!m.value);
  const items = (Array.isArray(d.items) ? d.items : [])
    .slice(0, 10)
    .map((i) => {
      if (!isObj(i)) return null;
      const label = str(i.label, 80);
      const value = str(i.value, 40);
      return label ? (value ? { label, value } : { label }) : null;
    })
    .filter((i): i is ExtItem => !!i);
  const block: ExtBlock = { v: 1, title, metrics, items, order: order(d.order) };
  if (text) block.text = text;
  if (isObj(d.link)) {
    const label = str(d.link.label, 40);
    const url = extHttpsUrl(d.link.url);
    if (label && url) block.link = { label, url };
  }
  if (isObj(d.button)) {
    const label = str(d.button.label, 40);
    const action = typeof d.button.action === 'string' && ACTION.test(d.button.action) ? d.button.action : null;
    if (label && action) block.button = { label, action };
  }
  return block;
}

/** Menüeintrag; null ohne gültigen Titel oder https-Link. */
export function parseExtMenu(data: string | Record<string, unknown> | null): ExtMenu | null {
  const d = parseJson(data);
  if (!d || d.v !== 1) return null;
  const title = str(d.title, 40);
  const url = extHttpsUrl(d.url);
  return title && url ? { v: 1, title, url, order: order(d.order) } : null;
}

/** Herkunft für die Anzeige: Name des Dienstkontos, sonst der Namespace */
const sourceOf = (r: ExtRecordRow): string => r.source_name || r.namespace;

/** Zeilen eines Typs auslesen und sortieren (Reihenfolge, dann Titel); Ungültiges fällt weg. */
export function extBlocks(rows: ExtRecordRow[], type: 'ui.card' | 'ui.section'): (ExtBlock & { id: string; namespace: string; source: string; namesSender: boolean })[] {
  return rows
    .filter((r) => r.type === type)
    .map((r) => {
      const b = parseExtBlock(r.data);
      return b ? { ...b, id: r.id, namespace: r.namespace, source: sourceOf(r), namesSender: r.names_sender === 1 } : null;
    })
    .filter((b): b is ExtBlock & { id: string; namespace: string; source: string; namesSender: boolean } => !!b)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'de'));
}

/**
 * Karten für „Heute“: nur was gerade gebraucht wird, also etwas zu tun hat (Knopf) oder an die Person selbst gerichtet
 * ist. Alle Karten stehen unter „Verein“ › Apps.
 */
export function extCardsNow(rows: ExtRecordRow[]): ReturnType<typeof extBlocks> {
  const personal = new Set(rows.filter((r) => r.owner_type === 'member').map((r) => r.id));
  return extBlocks(rows, 'ui.card').filter((b) => !!b.button || personal.has(b.id));
}

export function extMenus(rows: ExtRecordRow[]): (ExtMenu & { id: string; namespace: string; source: string })[] {
  return rows
    .filter((r) => r.type === 'ui.menu')
    .map((r) => {
      const m = parseExtMenu(r.data);
      return m ? { ...m, id: r.id, namespace: r.namespace, source: sourceOf(r) } : null;
    })
    .filter((m): m is ExtMenu & { id: string; namespace: string; source: string } => !!m)
    .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title, 'de'));
}
