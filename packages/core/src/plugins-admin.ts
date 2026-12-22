/**
 * Verwaltung der Plugins: Antwort von `GET /api/v1/admin/plugins` (Server `clubforge/plugins/admin.py`) und die Sätze, mit
 * denen der Admin eine Fassung beurteilt. Hier statt in der App, damit Tests jede Stelle einer Ausweitung prüfen.
 */
import { type Locale, translate } from './i18n';

export interface ManifestText {
  de: string;
  en?: string;
}
export interface PluginSettingDef {
  key: string;
  type: 'text' | 'number' | 'boolean' | 'select' | 'secret';
  label: ManifestText;
  help?: ManifestText;
  required?: boolean;
  options?: { value: string; label: ManifestText }[];
  page?: boolean;
}
/** Wert dazu; von einem Geheimnis nur, ob es gesetzt ist */
export interface PluginSetting extends PluginSettingDef {
  set: boolean;
  value: string | number | boolean | null;
}
export interface PluginManifest {
  id: string;
  version: string;
  name: ManifestText;
  description: ManifestText;
  publisher: { name: string; url?: string };
  identity: 'required' | 'none';
  scopes: string[];
  optional_scopes: string[];
  settings: PluginSettingDef[];
  roles: { id: string; label: ManifestText }[];
  collections: Record<string, { owner: string; read: string[]; write: string[]; sync?: boolean }>;
  pages: { id: string; title: ManifestText; kind: 'app' | 'blocks' | 'external_app' | 'link'; url?: string }[];
  stats?: { visible_to: string[] };
  connect_hosts: string[];
  service?: { mode: 'external' | 'proxied'; url?: string; egress_hosts?: string[] };
  webhooks: string[];
}
export type PluginRoles = Record<string, { club_roles: string[]; member_ids: string[] }>;
export interface AdminPlugin {
  id: string;
  slug: string;
  name: ManifestText;
  status: 'enabled' | 'disabled';
  version: string | null;
  previous_version: string | null;
  manifest: PluginManifest | null;
  pending: { version: string; manifest: PluginManifest; widened: string[] } | null;
  scopes: string[];
  connect_hosts: string[];
  service_url: string | null;
  public: boolean;
  roles: PluginRoles;
  group_ids: string[];
  settings_missing: string[];
  token: { expires_at: string | null; last_used_at: string | null; expires_soon: boolean } | null;
  webhook: { url: string; failures: number; disabled_at: string | null } | null;
  deletions: { open: number; failed: number };
}
export interface PluginScopeInfo {
  scope: string;
  label: string;
  allows: string;
  warning: string | null;
  requires: string[];
  groups: boolean;
}
export interface PluginOverview {
  plugins: AdminPlugin[];
  removing: { id: string; name: string; since: string | null }[];
  scopes: PluginScopeInfo[];
  own_hosts: string[];
}

/** Was der Admin beim Freigeben oder später entscheidet */
export interface PluginChoice {
  scopes: string[];
  connect_hosts: string[];
  roles: PluginRoles;
  group_ids: string[];
  service_url: string;
}

export const PLUGIN_AUDIT_ACTIONS = [
  'upload', 'approve', 'activate', 'update', 'public', 'enable', 'disable', 'rollback', 'remove', 'removed', 'token', 'webhook_secret',
  'webhook_enable', 'settings',
] as const;

export const manifestText = (text: ManifestText | undefined, locale: Locale): string => (text ? ((locale === 'en' && text.en) || text.de) : '');

const host = (url: string | undefined): string => (url ?? '').replace(/^https?:\/\//, '').split('/')[0];

/** Ein Leserecht wie `author` oder `role:kasse` in Worten */
function who(ref: string, m: PluginManifest, locale: Locale): string {
  const role = ref.startsWith('role:') ? ref.slice(5) : null;
  if (role === null) return ['author', 'viewers', 'editors', 'plugin'].includes(ref) ? translate(locale, `admin.plugins.who.${ref}`) : roleName(ref, m, locale);
  return roleName(role, m, locale);
}

function roleName(role: string, m: PluginManifest, locale: Locale): string {
  if (role === 'club_admin') return translate(locale, 'admin.plugins.who.clubAdmin');
  return manifestText(m.roles.find((r) => r.id === role)?.label, locale) || role;
}

/** Eine Stelle aus `widened` (Server `plugins/changes.py`) als Satz; Unbekanntes bleibt sichtbar statt zu verschwinden. */
export function pluginWidened(code: string, m: PluginManifest, scopes: PluginScopeInfo[], locale: Locale): string {
  const [area, name = '', part, ...rest] = code.split('/');
  const ref = rest.join('/');
  const say = (key: string, vars?: Record<string, string>) => translate(locale, `admin.plugins.widened.${key}`, vars);
  switch (area) {
    case 'identity':
    case 'package':
    case 'service':
      return say(area);
    case 'scopes':
      return say('scope', { name: scopes.find((s) => s.scope === name)?.label ?? name });
    case 'webhooks':
      return say('webhook', { name });
    case 'egress_hosts':
      return say('egress', { name });
    case 'connect_hosts':
      return say('connect', { name });
    case 'pages':
      return say('page', { name: host(m.pages.find((p) => p.id === name)?.url) || name });
    case 'stats':
      return say('stats', { who: roleName(name, m, locale) });
    case 'settings':
      return say('setting', { name: manifestText(m.settings.find((s) => s.key === name)?.label, locale) || name });
    case 'collections':
      if (part === undefined) return say('collection', { name });
      if (part === 'owner' || part === 'sync') return say(part, { name });
      if (part === 'read' || part === 'write') return say(part, { name, who: who(ref, m, locale) });
  }
  return code;
}

/** Was ein Plugin außer seinen Rechten tut: Daten, Dienst, fremde Seiten, Ereignisse */
export function pluginFacts(m: PluginManifest, locale: Locale): string[] {
  const say = (key: string, vars?: Record<string, string>) => translate(locale, `admin.plugins.fact.${key}`, vars);
  const list = (refs: string[]) => refs.map((r) => who(r, m, locale)).join(', ');
  const out = [say(m.identity === 'none' ? 'anonymous' : 'identity')];
  if (m.pages.some((p) => p.kind === 'app')) out.push(say('package'));
  for (const p of m.pages) if (p.kind === 'external_app') out.push(say('embedded', { host: host(p.url) }));
  if (m.service) out.push(say(m.service.mode));
  if (m.service?.egress_hosts?.length) out.push(say('egress', { hosts: m.service.egress_hosts.join(', ') }));
  if (m.webhooks.length) out.push(say('webhooks', { events: m.webhooks.join(', ') }));
  for (const [name, c] of Object.entries(m.collections)) out.push(say('collection', { name, read: list(c.read), write: list(c.write) }));
  if (m.stats) out.push(say('stats', { who: list(m.stats.visible_to) }));
  return out;
}

/** Vorbelegung: Pflichtrechte an, freiwillige nur, wenn schon erteilt; alles andere wie bisher, soweit es noch passt. */
export function pluginChoice(p: AdminPlugin, m: PluginManifest): PluginChoice {
  const roles: PluginRoles = {};
  for (const r of m.roles) roles[r.id] = p.roles[r.id] ?? { club_roles: [], member_ids: [] };
  return {
    scopes: [...m.scopes, ...m.optional_scopes.filter((s) => p.scopes.includes(s))],
    connect_hosts: m.connect_hosts.filter((h) => p.connect_hosts.includes(h)),
    roles,
    group_ids: p.group_ids,
    service_url: m.service?.mode === 'external' ? (m.service.url ?? p.service_url ?? '') : '',
  };
}

/** Hängt ein gewähltes Recht an der Freigabe einzelner Gruppen? Dann heißt eine leere Auswahl „keine“. */
const byGroup = (c: PluginChoice, infos: PluginScopeInfo[]): boolean => infos.some((i) => i.groups && c.scopes.includes(i.scope));

export const PLUGIN_GROUP_HINTS = ['scopes', 'records', 'recordsAll', 'recordsNone', 'clubWarn', 'clubOff'] as const;
export type PluginGroupHint = (typeof PLUGIN_GROUP_HINTS)[number];

/**
 * Was die Auswahl der Gruppen bewirkt (Regel: `cf_plugin_groups` und `cf_plugin_may`), Schlüssel unter `admin.plugins.groupsHelp`.
 * Leer: Das Plugin hat nichts, das sich auf Gruppen beschränken lässt. `club` nennt die Sammlungen am ganzen Verein.
 */
export function pluginGroupHints(m: PluginManifest, c: PluginChoice, infos: PluginScopeInfo[]): { hints: PluginGroupHint[]; club: string[] } {
  const bound = byGroup(c, infos);
  const all = Object.entries(m.collections);
  const club = all.filter(([, x]) => x.owner === 'club').map(([name]) => name);
  const hints: PluginGroupHint[] = bound ? ['scopes'] : [];
  if (all.length > club.length) hints.push('records');
  if (all.length && !c.group_ids.length && !(bound && all.length === club.length)) hints.push(bound ? 'recordsNone' : 'recordsAll');
  if (club.length) hints.push(bound || c.group_ids.length ? 'clubOff' : 'clubWarn');
  return { hints, club };
}

/** Ein freiwilliges Recht umschalten; wer es braucht, geht mit aus, und was es selbst braucht, geht mit an. */
export function toggleScope(chosen: string[], scope: string, m: PluginManifest, infos: PluginScopeInfo[]): string[] {
  const needs = (s: string) => infos.find((i) => i.scope === s)?.requires ?? [];
  if (m.scopes.includes(scope)) return chosen;
  const next = new Set(chosen);
  const walk = (s: string, on: boolean) => {
    if (on === next.has(s)) return;
    if (on) {
      next.add(s);
      needs(s).forEach((n) => walk(n, true));
    } else {
      next.delete(s);
      [...next].filter((o) => needs(o).includes(s)).forEach((o) => walk(o, false));
    }
  };
  walk(scope, !next.has(scope));
  return [...m.scopes, ...m.optional_scopes].filter((s) => next.has(s));
}

/**
 * Eingabe einer Einstellung für die API: `undefined` heißt unverändert, `null` löschen. Ein leeres Geheimnis bleibt
 * unverändert, weil das Feld den gespeicherten Wert nie zeigt.
 */
export function pluginSettingInput(s: PluginSetting, raw: string | boolean | undefined): string | number | boolean | null | undefined {
  if (raw === undefined || typeof raw === 'boolean') return raw === s.value ? undefined : raw;
  const text = raw.trim();
  if (s.type === 'secret') return text ? raw : undefined;
  if (!text) return s.set ? null : undefined;
  if (s.type !== 'number') return raw === s.value ? undefined : raw;
  const n = Number(text.replace(',', '.'));
  if (!Number.isFinite(n)) return raw; // der Server nennt den Fehler
  return n === s.value ? undefined : n;
}
