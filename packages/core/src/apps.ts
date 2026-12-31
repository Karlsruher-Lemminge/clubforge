/** Apps, bei denen man sich mit clubforge anmeldet (Server `clubforge/oidc`). Geprüft wird nur auf dem Server. */
import type { AbstractPowerSyncDatabase } from '@powersync/common';

import type { Access, PersonalRight } from './access';
import { storeAnswer } from './extensions';

/** Was eine App über die Person erfahren kann, je einzeln vom Admin zugeschaltet; Texte unter `apps.claim`. */
export const APP_CLAIMS = ['name', 'email', 'roles', 'groups', 'external_id'] as const;
export type AppClaim = (typeof APP_CLAIMS)[number];
export const APP_ICONS = ['app', 'calendar', 'wallet', 'folder', 'book', 'message', 'chart', 'globe', 'dumbbell', 'camera'] as const;
export type AppIcon = (typeof APP_ICONS)[number];

/** `GET /api/v1/me/apps` */
export interface MyApp {
  id: string;
  name: string;
  description: string;
  icon: AppIcon;
  start_url: string;
  claims: AppClaim[];
  /** schon einmal angemeldet */
  known: boolean;
  last_login: string | null;
  /** was die Person ihr erlaubt hat, in ihrem Namen zu tun */
  api_rights: PersonalRight[];
}

/** Schlüssel in `server_answer`: Namen der freigegebenen Apps, damit das Menü weiß, ob es welche gibt */
export const MY_APPS = '/api/v1/me/apps';
export const Q_MY_APPS = `SELECT body FROM server_answer WHERE id = '${MY_APPS}'`;
export async function storeMyApps(db: AbstractPowerSyncDatabase, answer: unknown): Promise<void> {
  if (Array.isArray(answer)) await storeAnswer(db, MY_APPS, JSON.stringify(answer.flatMap((a: Partial<MyApp> | null) => (typeof a?.name === 'string' ? [a.name] : []))));
}
export function readMyApps(body: string | null | undefined): string[] {
  try {
    const v: unknown = JSON.parse(body ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Was der Admin eingibt */
export interface AppInput {
  name: string;
  description: string;
  icon: AppIcon;
  start_url: string;
  redirect_uris: string[];
  post_logout_redirect_uris: string[];
  backchannel_logout_uri: string | null;
  require_pkce: boolean;
  claims: AppClaim[];
  unconfirmed_email: boolean;
  /** höchstens das darf sie im Namen der Person; ohne deren Zustimmung nichts */
  api_rights: PersonalRight[];
  enabled: boolean;
}

/** `GET /api/v1/admin/apps`, je App */
export interface AdminApp extends AppInput {
  id: string;
  client_id: string;
  created_at: string;
  /** eine Adresse zeigt auf den eigenen Rechner: nur zum Entwickeln */
  local: boolean;
  access: Access;
  roles: { id: string; key: string; label: string; access: Access }[];
  people: number;
  logout: { open: number; failed: number; last_error: string | null };
}

export const NEW_APP: AppInput = {
  name: '',
  description: '',
  icon: 'app',
  start_url: '',
  redirect_uris: [],
  post_logout_redirect_uris: [],
  backchannel_logout_uri: null,
  require_pkce: true,
  claims: [],
  unconfirmed_email: false,
  api_rights: [],
  enabled: true,
};

export const appInput = (a: AppInput): AppInput => Object.fromEntries((Object.keys(NEW_APP) as (keyof AppInput)[]).map((k) => [k, a[k]])) as unknown as AppInput;

/** Adressen aus einem mehrzeiligen Feld, eine je Zeile */
export const uriLines = (text: string): string[] => [...new Set(text.split(/\s+/).filter(Boolean))];

/** Rolle, wie die App sie im Token liest (Server `RoleIn`) */
export const APP_ROLE_KEY = /^[a-z0-9_-]{1,40}$/;
