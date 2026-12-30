/**
 * Plugins aus Sicht einer Person: Antworten von `GET /api/v1/plugins` und `GET /api/v1/me/plugins` und die Texte der
 * Zustimmung. Ein Recht ohne eigenen Text zeigt seinen Schlüssel: lieber unschön als verschwiegen.
 */
import { type Locale, translate } from './i18n';
import type { ManifestText } from './plugins-admin';

export type PluginPage = { id: string; title: ManifestText } & (
  | { kind: 'app'; path: string }
  | { kind: 'blocks'; blocks: string[] }
  | { kind: 'external_app' | 'link'; url: string }
);
export interface InstalledPlugin {
  slug: string;
  version: string;
  name: ManifestText;
  publisher: string;
  identity: 'required' | 'none';
  scopes: string[];
  pages: PluginPage[];
  /** Rohfassung aus dem Manifest; was davon erscheint, sagt `pluginEntries` */
  slots?: unknown[];
  blocks?: unknown[];
  group_ids?: string[] | null;
  /** Nur mit `private_group` im Manifest */
  group?: { id: string; name: string; admin: boolean } | null;
  /** Nur Werte mit `page: true` */
  settings: Record<string, unknown>;
}
export interface PluginGrant {
  kind: 'identity' | 'act';
  scope: string;
  background: boolean;
  granted_at: string;
  expires_at: string | null;
}
export interface MyPlugin {
  slug: string;
  name: ManifestText;
  /** Aktive Fassung und wer sie anbietet; ein älterer Server nennt beides nicht */
  version?: string;
  publisher?: string;
  enabled: boolean;
  identity: 'required' | 'none';
  /** Wozu die Person zustimmen kann; leer, wenn das Plugin abgeschaltet ist */
  possible: string[];
  grants: PluginGrant[];
  /** Kann Personen oder Rollen benachrichtigen; ein älterer Server nennt beides nicht */
  notifies?: boolean;
  muted?: boolean;
}

/** Server: `consent.SERVICE_ONLY`; gilt immer auch ohne offene Seite */
export const PLUGIN_SERVICE_ONLY = ['commitments:read', 'attendance:read'];

const KEYS: Record<string, string> = {
  identity: 'identity',
  'identity:name': 'name',
  'identity:roles': 'roles',
  'members:read': 'member',
  'members:external_id': 'externalId',
  'members:checks': 'checks',
  'commitments:read': 'commitments',
  'attendance:read': 'attendance',
  'act:commitment.set': 'actCommitment',
  'act:event.create': 'actEventCreate',
  'act:event.update': 'actEventUpdate',
  'act:occurrence.update': 'actOccurrenceUpdate',
  'act:occurrence.cancel': 'actOccurrenceCancel',
  'act:occurrence.set_responsibles': 'actResponsibles',
  'act:news.create': 'actNewsCreate',
  'act:news.publish': 'actNewsPublish',
};
export const PLUGIN_CONSENT_SCOPES = Object.keys(KEYS);

/** Was das Plugin erfährt oder tun darf, als Satzteil. `vars` trägt die Begriffe des Vereins. */
export const consentText = (scope: string, locale: Locale, vars: Record<string, string>): string =>
  Object.hasOwn(KEYS, scope) ? translate(locale, `plugins.scope.${KEYS[scope]}`, vars) : scope;

/** Was die Person von sich aus freigeben kann, auch ohne eine Seite des Plugins zu öffnen */
export const offerable = (p: MyPlugin): string[] =>
  p.possible.filter((s) => PLUGIN_SERVICE_ONLY.includes(s) && !p.grants.some((g) => g.scope === s));
