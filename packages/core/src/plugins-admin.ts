/**
 * Verwaltung der Plugins: Antwort von `GET /api/v1/admin/plugins` (Server `clubforge/plugins/admin.py`) und die Sätze, mit
 * denen der Admin eine Fassung beurteilt. Hier statt in der App, damit Tests jede Stelle einer Ausweitung prüfen.
 */
import type { Access } from './access';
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
  /** Gehört zu genau einer Gruppe, auch einer privaten */
  private_group?: boolean;
  scopes: string[];
  optional_scopes: string[];
  settings: PluginSettingDef[];
  roles: { id: string; label: ManifestText }[];
  /** Sammlungen, die ein Assistent (MCP) lesen kann; ältere Server kennen das nicht */
  tools?: { id: string; description: ManifestText; collection: string }[];
  collections: Record<string, { owner: string; read: string[]; write: string[]; sync?: boolean; link?: { kind: 'event' | 'signup' } }>;
  pages: { id: string; title: ManifestText; kind: 'app' | 'blocks' | 'external_app' | 'link'; url?: string }[];
  slots?: { slot: string; page?: string; block?: string; icon?: string; visible_to?: string[] }[];
  blocks?: unknown[];
  stats?: { visible_to: string[] };
  /** Bedingungen zu Alter und Geschlecht, die das Plugin prüft; ältere Server kennen sie nicht */
  checks?: { id: string; label: ManifestText; gender?: 'm' | 'w' | null; min_age?: number | null; max_age?: number | null }[];
  /** Formulare für Leute ohne Konto */
  public_forms?: { id: string; title: ManifestText; review: string[]; keep_days: number }[];
  /** Feste Benachrichtigungen, die eine Seite auslösen darf; ältere Server kennen sie nicht */
  notices?: { id: string; to: string; title: ManifestText; body?: ManifestText }[];
  connect_hosts: string[];
  service?: { mode: 'external' | 'proxied'; url?: string; egress_hosts?: string[] };
  webhooks: string[];
}
export type PluginRoles = Record<string, { club_roles: string[]; member_ids: string[] }>;
export interface PluginUpdate {
  version: string;
  notes?: ManifestText;
  min_clubforge?: string;
  /** Läuft mit dieser clubforge-Version */
  usable: boolean;
}
export interface AdminPlugin {
  id: string;
  slug: string;
  name: ManifestText;
  status: 'enabled' | 'disabled';
  /** Ein Vereins-Admin hat abgeschaltet: Betreuer schalten es nicht wieder ein */
  disabled_by_admin?: boolean;
  version: string | null;
  previous_version: string | null;
  manifest: PluginManifest | null;
  pending: { version: string; manifest: PluginManifest; widened: string[] } | null;
  scopes: string[];
  /** erteilt und in der aktiven Fassung */
  effective_scopes?: string[];
  connect_hosts: string[];
  service_url: string | null;
  /** Dienst neben clubforge: `missing`, bis ihn der Betrieb mit deploy/plugin.sh eingerichtet hat; sonst `null` */
  container?: 'ready' | 'missing' | null;
  public: boolean;
  /** Menüeinträge und Karten aus `slots` zeigen; ältere Server kennen das nicht und zeigen keine */
  show_entries?: boolean;
  /** Assistenten (MCP) dürfen die Werkzeuge des Plugins benutzen */
  assistant?: boolean;
  /** Offene Formulare für Leute ohne Konto; ändert ein Update eines, ist es wieder zu */
  public_forms?: string[];
  roles: PluginRoles;
  group_ids: string[];
  /** Auf Gruppen beschränkt; ohne ausgewählte Gruppe heißt das nirgends. Endet nur, wenn ein Admin es aufhebt. */
  groups_bound: boolean;
  /** Nur mit `private_group` im Manifest */
  private_group?: string | null;
  /** Wer es nutzen darf */
  access: Access;
  /** Wer dieses Plugin betreut; nur für Vereins-Admins */
  managers?: PluginManagers;
  /** Stand der Angaben; geht beim Speichern mit zurück, damit niemand einen neueren überschreibt */
  updated_at: string | null;
  settings_missing: string[];
  /** Neue Fassungen beim Anbieter; `null`, wenn das Plugin keine Adresse dafür nennt oder der Server älter ist */
  updates?: { check: boolean; checked_at: string | null; error: string | null; found: PluginUpdate | null } | null;
  token: { expires_at: string | null; last_used_at: string | null; expires_soon: boolean } | null;
  webhook: { url: string; failures: number; disabled_at: string | null } | null;
  deletions: { open: number; failed: number };
  /** Eigene Termine; `earlier`: aus einer früheren Installation, `blocked_at`: Notbremse. Fehlt vor 0.8.4 */
  events?: { own: number; earlier: number; account_id: string; blocked_at: string | null };
}
export interface PluginScopeInfo {
  scope: string;
  label: string;
  allows: string;
  warning: string | null;
  requires: string[];
  groups: boolean;
}
/** Ereignis an den Dienst in Worten; `always` bekommt jeder Dienst */
export interface PluginEventInfo {
  type: string;
  label: string;
  always: boolean;
}
/** Wer Plugins betreut, ohne Vereins-Admin zu sein (Server: Migration 0118) */
export type PluginManagers = Pick<Access, 'club_roles' | 'member_ids'>;
export interface PluginOverview {
  /** Vereins-Admin; `false`: betreut nur. Ältere Server lassen nur Vereins-Admins hierher und nennen es nicht */
  admin?: boolean;
  /** Darf auch neue Plugins hochladen */
  all?: boolean;
  /** Wer alle betreut; nur für Vereins-Admins */
  managers?: PluginManagers;
  plugins: AdminPlugin[];
  removing: { id: string; name: string; since: string | null }[];
  scopes: PluginScopeInfo[];
  events: PluginEventInfo[];
  own_hosts: string[];
}

/** Was der Admin beim Freigeben oder später entscheidet */
export interface PluginChoice {
  scopes: string[];
  connect_hosts: string[];
  roles: PluginRoles;
  group_ids: string[];
  /** `null`: noch nicht gewählt (erste Freigabe) */
  groups_bound: boolean | null;
  /** Fehlt, wenn das Manifest keine verlangt; `null`: noch nicht gewählt */
  private_group?: string | null;
  service_url: string;
  access: Access;
}

export const PLUGIN_AUDIT_ACTIONS = [
  'upload', 'approve', 'reject', 'activate', 'update', 'public', 'enable', 'disable', 'rollback', 'remove', 'removed', 'token', 'webhook_secret',
  'webhook_enable', 'settings', 'managers',
] as const;

export const manifestText = (text: ManifestText | undefined, locale: Locale): string => (text ? ((locale === 'en' && text.en) || text.de) : '');

/** Seite, die ein Link ohne Anmeldung öffnet; ohne eine bewirkt „öffentlich“ in der App nichts */
export const publicPage = (m: PluginManifest): string | null => (m.identity === 'none' ? (m.pages.find((p) => p.kind === 'app')?.id ?? null) : null);

/** Adresse eines öffentlichen Formulars */
export const publicFormUrl = (origin: string, slug: string, form: string): string => `${origin.replace(/\/+$/, '')}/form/${slug}/${form}`;

/** Prüft jemand die Einsendungen? Vereins-Admins zählen nur, wenn das Formular sie nennt. */
export const formHasReviewer = (p: Pick<AdminPlugin, 'roles'>, review: string[]): boolean =>
  review.some((r) => r === 'club_admin' || !!(p.roles[r]?.club_roles.length || p.roles[r]?.member_ids.length));

/** Eingeschaltet, aber ohne eine Pflichteinstellung: läuft vermutlich nicht richtig */
/** Gefundene Fassung, solange sie weder läuft noch auf die Freigabe wartet */
export const pluginUpdate = (p: AdminPlugin): PluginUpdate | null => {
  const f = p.updates?.found;
  return f && f.version !== p.version && f.version !== p.pending?.version ? f : null;
};
export const needsSettings = (p: AdminPlugin): boolean => p.status === 'enabled' && !!p.version && p.settings_missing.length > 0;

/** Benachrichtigungen aus `notices` in Worten: an wen und mit welchem Text */
export function pluginNotices(m: PluginManifest, locale: Locale): { id: string; to: string; text: string }[] {
  return (m.notices ?? []).map((n) => {
    const role = n.to.startsWith('role:') ? n.to.slice(5) : null;
    const label = manifestText(m.roles.find((r) => r.id === role)?.label, locale) || role;
    const to = label ? translate(locale, 'admin.plugins.noticeRole', { role: label }) : translate(locale, 'admin.plugins.noticeSelf');
    return { id: n.id, to, text: [manifestText(n.title, locale), manifestText(n.body, locale)].filter(Boolean).join(': ') };
  });
}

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
export function pluginWidened(code: string, m: PluginManifest, { scopes, events }: Pick<PluginOverview, 'scopes' | 'events'>, locale: Locale): string {
  const [area, name = '', part, ...rest] = code.split('/');
  const ref = rest.join('/');
  const say = (key: string, vars?: Record<string, string>) => translate(locale, `admin.plugins.widened.${key}`, vars);
  switch (area) {
    case 'identity':
    case 'package':
      return say(area);
    case 'private_group':
      return say(m.private_group ? 'privateGroup' : 'privateGroupGone');
    case 'service':
      return say(name === 'removed' ? 'serviceRemoved' : 'service');
    case 'name':
      return say('name', { name: manifestText(m.name, locale) });
    case 'publisher':
      return say('publisher', { name: m.publisher.name });
    case 'scopes':
      return say('scope', { name: scopes.find((s) => s.scope === name)?.label ?? name });
    case 'webhooks':
      return say('webhook', { name: eventName(name, events) });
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
    case 'tools':
      return say('tool', { name, text: manifestText(m.tools?.find((x) => x.id === name)?.description, locale) });
    case 'checks':
      return say('check', { text: checkText(m.checks?.find((c) => c.id === name), locale) || name });
    case 'collections':
      if (part === undefined) return say('collection', { name });
      if (part === 'owner' || part === 'sync' || part === 'link') return say(part, { name });
      if (part === 'read' || part === 'write') return say(part, { name, who: who(ref, m, locale) });
  }
  return code;
}

/** „Frauenliga (nur Frauen, ab 40 Jahren)“ */
function checkText(c: NonNullable<PluginManifest['checks']>[number] | undefined, locale: Locale): string {
  if (!c) return '';
  const say = (key: string, vars?: Record<string, string>) => translate(locale, `admin.plugins.check.${key}`, vars);
  const rules = [c.gender ? say(c.gender) : '', c.min_age ? say('from', { n: String(c.min_age) }) : '', c.max_age ? say('to', { n: String(c.max_age) }) : ''];
  return `${manifestText(c.label, locale)} (${rules.filter(Boolean).join(', ')})`;
}

const eventName = (type: string, events: PluginEventInfo[]): string => events.find((e) => e.type === type)?.label ?? type;

/** Eigene Seite, die im Namen der Person liest: Rechte und Termine können sie verraten. Ohne Identität liest sie nichts */
export const pageRecognizes = (m: PluginManifest): boolean => m.identity !== 'none' && m.pages.some((p) => p.kind === 'app');

/** Rechte, mit denen ein Plugin Namen erfährt */
const NAMING = ['members:read', 'identity:name'];

/** Was ein Plugin außer seinen Rechten tut: Daten, Dienst, fremde Seiten, Ereignisse */
export function pluginFacts(m: PluginManifest, events: PluginEventInfo[], locale: Locale): string[] {
  const say = (key: string, vars?: Record<string, string>) => translate(locale, `admin.plugins.fact.${key}`, vars);
  const list = (refs: string[]) => refs.map((r) => who(r, m, locale)).join(', ');
  const out = [say(m.identity === 'none' ? 'anonymous' : [...m.scopes, ...m.optional_scopes].some((s) => NAMING.includes(s)) ? 'identityNamed' : 'identity')];
  if (m.pages.some((p) => p.kind === 'app')) out.push(say('package'));
  for (const p of m.pages) if (p.kind === 'external_app') out.push(say('embedded', { host: host(p.url) }));
  if (m.service) out.push(say(m.service.mode));
  if (m.service?.egress_hosts?.length) out.push(say('egress', { hosts: m.service.egress_hosts.join(', ') }));
  const always = events.filter((e) => e.always);
  const named = m.webhooks.filter((w) => !always.some((e) => e.type === w));
  if (named.length) out.push(say('webhooks', { events: named.map((w) => eventName(w, events)).join(', ') }));
  if (m.service && always.length) out.push(say('always', { events: always.map((e) => e.label).join(', ') }));
  for (const [name, c] of Object.entries(m.collections)) out.push(say('collection', { name, read: list(c.read), write: list(c.write) }));
  if (Object.values(m.collections).some((c) => c.link)) out.push(say('link'));
  for (const x of m.tools ?? []) out.push(say('tool', { name: x.id, text: manifestText(x.description, locale) }));
  if (m.checks?.length) out.push(say('checks', { list: m.checks.map((c) => checkText(c, locale)).join('; ') }));
  if (m.stats) out.push(say('stats', { who: list(m.stats.visible_to) }));
  return out;
}

/**
 * Nennt die Fassung eine andere Adresse für den Dienst als bisher und gilt schon eine, entscheidet der Admin (Server: `422
 * service_url_choice`). Sonst `null`: Dann bleibt die gespeicherte, auch wenn er sie selbst geändert hat.
 */
export function pluginServiceChoice(p: AdminPlugin, m: PluginManifest): { current: string; suggested: string } | null {
  const bare = (url: string | null | undefined) => (url ?? '').replace(/\/+$/, '');
  if (m.service?.mode !== 'external' || p.manifest?.service?.mode !== 'external') return null;
  const [current, suggested] = [bare(p.service_url), bare(m.service.url)];
  return current && suggested && suggested !== current && suggested !== bare(p.manifest.service.url) ? { current, suggested } : null;
}

/**
 * Zieht der Dienst mit dieser Wahl um? Der bisherige erfährt es nicht. Bei `host` ersetzt der Server Token und Geheimnis
 * selbst; bei `path` bleiben sie, denn meist ist es derselbe Betreiber. Beim Wechsel zu einem Container kennt nur der
 * Server die neue Adresse.
 */
export function pluginServiceMove(p: AdminPlugin, m: PluginManifest, url: string): 'host' | 'path' | null {
  const split = (u: string) => {
    const [, host, path] = /^https?:\/\/([^/:?#]+)(?::443(?=\/|$))?(.*)$/i.exec(u.trim()) ?? [];
    return host ? { host: host.toLowerCase(), path: (path ?? '').replace(/\/+$/, '') } : null;
  };
  const before = split(p.service_url ?? '');
  if (!before || !m.service) return null;
  if (m.service.mode !== 'external') return p.manifest?.service?.mode === 'external' ? 'host' : null;
  const next = split(url);
  if (!next) return null;
  return next.host !== before.host ? 'host' : next.path !== before.path ? 'path' : null;
}

/**
 * Vorbelegung: Pflichtrechte an, freiwillige nur, wenn schon erteilt; alles andere wie bisher, soweit es noch passt. Ob das
 * Plugin auf Gruppen beschränkt ist, wählt der Admin bei der ersten Freigabe selbst.
 */
export function pluginChoice(p: AdminPlugin, m: PluginManifest): PluginChoice {
  const roles: PluginRoles = {};
  for (const r of m.roles) roles[r.id] = p.roles[r.id] ?? { club_roles: [], member_ids: [] };
  return {
    scopes: [...m.scopes, ...m.optional_scopes.filter((s) => p.scopes.includes(s))],
    connect_hosts: m.connect_hosts.filter((h) => p.connect_hosts.includes(h)),
    roles,
    group_ids: p.group_ids,
    groups_bound: p.version ? p.groups_bound : null,
    ...(m.private_group ? { private_group: p.private_group ?? null } : {}),
    service_url: m.service?.mode !== 'external' || pluginServiceChoice(p, m) ? '' : ((p.manifest?.service?.mode === 'external' ? p.service_url : null) ?? m.service.url ?? ''),
    access: p.access,
  };
}

export const PLUGIN_ACCESS_HINTS = ['sync', 'few'] as const;
export type PluginAccessHint = (typeof PLUGIN_ACCESS_HINTS)[number];

/** Unter so vielen Personen ist auch ohne Identität leicht zu erraten, wer es war */
export const FEW_PEOPLE = 10;

/**
 * Was die Freigabe nicht leistet, Schlüssel unter `admin.plugins.accessHelp`. `sync`: Karten und Sammlungen mit `sync: true`
 * liegen auf jedem Gerät, das den Termin oder die Gruppe sieht; Karten darf jeder Dienst schreiben. `people` ist die Zahl der
 * Personen, `null` solange unbekannt.
 */
export function pluginAccessHints(m: PluginManifest, access: Access, people: number | null): PluginAccessHint[] {
  const shared = !!m.service || Object.values(m.collections).some((c) => c.sync);
  return [...(shared && !access.everyone ? (['sync'] as const) : []), ...(m.identity === 'none' && people !== null && people < FEW_PEOPLE ? (['few'] as const) : [])];
}

export const PLUGIN_GROUP_HINTS = ['choose', 'scopes', 'records', 'recordsAll', 'recordsNone', 'cards', 'cardsAll', 'clubWarn', 'clubOff', 'readAll'] as const;
export type PluginGroupHint = (typeof PLUGIN_GROUP_HINTS)[number];

/** Diese Rechte lesen im ganzen Verein, egal welche Gruppen ausgewählt sind. */
const CLUB_WIDE = ['events:read', 'events:read:club', 'members:read', 'news:read', 'news:read:text'];

/**
 * Was die Beschränkung auf Gruppen bewirkt (Regel: `cf_plugin_groups` und `cf_plugin_may`), Schlüssel unter
 * `admin.plugins.groupsHelp`. Leer: Das Plugin hat nichts, das sich auf Gruppen beschränken lässt. `club` nennt die Sammlungen
 * am ganzen Verein. `fixed`: Ein gewähltes Recht verlangt die Beschränkung, sie lässt sich nicht aufheben. `bound` ist
 * `null`, solange die Wahl fehlt (`open`, Server: `422 restriction_choice`). Gehört es zu einer Gruppe (`private_group`), fehlt
 * nur deren Auswahl.
 */
export function pluginGroupHints(m: PluginManifest, c: PluginChoice, infos: PluginScopeInfo[]): { hints: PluginGroupHint[]; club: string[]; fixed: boolean; bound: boolean | null; open: boolean } {
  if (m.private_group) return { hints: [], club: [], fixed: false, bound: null, open: !c.private_group };
  const fixed = infos.some((i) => i.groups && c.scopes.includes(i.scope));
  const bound = fixed || c.group_ids.length > 0 || c.groups_bound;
  const all = Object.entries(m.collections);
  const club = all.filter(([, x]) => x.owner === 'club').map(([name]) => name);
  const open = bound === null && (all.length > 0 || !!m.service);
  const hints: PluginGroupHint[] = open ? ['choose'] : fixed ? ['scopes'] : [];
  if (bound && all.length > club.length) hints.push('records');
  if (all.length && bound === false) hints.push('recordsAll');
  if (all.length > club.length && bound && !c.group_ids.length) hints.push('recordsNone');
  // Der Dienst darf immer Karten schreiben (`ext:write:<ns>`), für sie gilt dieselbe Freigabe
  if (m.service && bound !== null) hints.push(bound ? 'cards' : 'cardsAll');
  if (club.length) hints.push(bound ? 'clubOff' : 'clubWarn');
  if (hints.length && c.scopes.some((s) => CLUB_WIDE.includes(s))) hints.push('readAll');
  return { hints, club, fixed, bound, open };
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
