/**
 * Vereinskonfiguration als Daten (SPEC-plattform § 4.2/4.3): Typen des Schlüsselkatalogs (Server: club_config.py) und
 * die wirksamen Werte auf dem Gerät. Quelle ist die synchronisierte Tabelle `club_setting`; bis der erste Sync da ist,
 * gilt das Instanz-Manifest (Begriffe, Module), danach der neutrale Standard im Code.
 */
import type { AppRelease } from './app-update';
import type { ClubManifest } from './clubs';
import { type HolidayRegion, isHolidayRegion } from './holidays';
import type { MatrixRow } from './notification-matrix';
import type { OwnField, ProfileField } from './profile';
import { DEFAULT_GROUP, type Gender, type GroupTerms, groupTerms, type TermLocale } from './terms';

// ---------------------------------------------------------------- Begriffe

export type TermKey = 'group' | 'department' | 'member' | 'event' | 'channel' | 'topic';
export const TERM_KEYS: TermKey[] = ['group', 'department', 'member', 'event', 'channel', 'topic'];
export interface TermValue {
  one: string;
  other: string;
  gender: Gender;
  compound?: string;
}

/** Neutrale Standardwerte; „Gruppe“ kommt aus dem Manifest, sonst aus `DEFAULT_GROUP` (ebenfalls neutral). */
export const DEFAULT_TERMS: Record<Exclude<TermKey, 'group'>, TermValue> = {
  department: { one: 'Abteilung', other: 'Abteilungen', gender: 'f' },
  member: { one: 'Mitglied', other: 'Mitglieder', gender: 'n' },
  event: { one: 'Termin', other: 'Termine', gender: 'm' },
  channel: { one: 'Kanal', other: 'Kanäle', gender: 'm' },
  topic: { one: 'Thema', other: 'Themen', gender: 'n' },
};

/** Dieselben Begriffe auf Englisch, ohne deutsche Fälle. Vom Verein gesetzte Nomen bleiben das Wort, nur die Artikel wechseln. */
export const DEFAULT_TERMS_EN: Record<Exclude<TermKey, 'group'>, TermValue> = {
  department: { one: 'department', other: 'departments', gender: 'n' },
  member: { one: 'member', other: 'members', gender: 'n' },
  event: { one: 'event', other: 'events', gender: 'n' },
  channel: { one: 'channel', other: 'channels', gender: 'n' },
  topic: { one: 'topic', other: 'topics', gender: 'n' },
};

export const TERM_LABEL: Record<TermKey, string> = {
  group: 'Gruppe',
  department: 'Abteilung',
  member: 'Mitglied',
  event: 'Termin',
  channel: 'Kanal',
  topic: 'Thema',
};

export type AllTerms = Record<TermKey, GroupTerms>;

// ---------------------------------------------------------------- Module

export type ModuleKey = 'rides' | 'polls' | 'news' | 'attachments' | 'guests' | 'direct_messages' | 'directory' | 'ical' | 'integrations' | 'gcal' | 'link_previews' | 'attendance' | 'videos' | 'personal_api' | 'apps' | 'live_location' | 'drive';
/** Reihenfolge der Verwaltung; Name und Erklärung `admin.modules.item.<key>.label|help` im Katalog. */
export const MODULES: { key: ModuleKey }[] = (
  ['rides', 'polls', 'news', 'attachments', 'guests', 'direct_messages', 'directory', 'ical', 'integrations', 'gcal', 'link_previews', 'attendance', 'videos', 'personal_api', 'apps', 'live_location', 'drive'] as const
).map((key) => ({ key }));
/** Dieselben Module nach Thema; Überschrift `admin.modules.topic.<key>`. Jedes Modul steht in genau einem (Test). */
export const MODULE_TOPICS: { key: 'events' | 'exchange' | 'members' | 'connect'; modules: ModuleKey[] }[] = [
  { key: 'events', modules: ['rides', 'guests', 'attendance', 'ical', 'gcal'] },
  { key: 'exchange', modules: ['news', 'polls', 'direct_messages', 'attachments', 'videos', 'link_previews', 'live_location'] },
  { key: 'members', modules: ['directory'] },
  { key: 'connect', modules: ['apps', 'integrations', 'personal_api', 'drive'] },
];
/** Standardmäßig aus, bis ein Admin sie einschaltet (wie `club_config.DEFAULT_OFF` auf dem Server). */
export const DEFAULT_OFF: ModuleKey[] = ['integrations', 'gcal', 'attendance', 'videos', 'personal_api', 'apps', 'live_location', 'drive'];
export const MODULE_KEYS = MODULES.map((m) => m.key);
export type Modules = Record<ModuleKey, boolean>;

// ---------------------------------------------------------------- Werte

export interface Brand {
  name?: string;
  short_name?: string;
  primary?: string;
  dark?: string;
  accent?: string;
  signal?: string;
  primary_dark?: string;
  header_dark?: string;
  signal_dark?: string;
  /** sha256 einer hochgeladenen Datei (`/api/v1/branding/<sha256>`) */
  logo?: string;
  logo_light?: string;
  favicon?: string;
  /** Schriftpaar aus `FONT_SETS` (clubs.ts) oder `custom` (Schrift der Instanz, `CUSTOM_FONT`); ohne Angabe der Standard */
  font?: string;
  /** `choice` (Standard), `dark` oder `light`: siehe `COLOR_SCHEMES` */
  scheme?: string;
  /** Start bei `choice`: `system` (Standard), `dark` oder `light`, siehe `SCHEME_DEFAULTS` */
  scheme_default?: string;
}

export interface Discipline {
  id: string;
  label: string;
}
export interface InfoPage {
  id: string;
  title: string;
  hint?: string | null;
  body: string;
}
/** Symbole für Links des Vereins, Server `club_config.LinkIcon`; ohne Angabe das für „öffnet außerhalb“ */
export const LINK_ICONS = ['book', 'calendar', 'heart', 'info', 'mail', 'message', 'users'] as const;
export type LinkIcon = (typeof LINK_ICONS)[number];
export interface MenuLink {
  title: string;
  url: string;
  hint?: string | null;
  icon?: LinkIcon | null;
}
export interface EventDefaults {
  rsvp_deadline_min?: number | null;
  waitlist?: boolean;
  allow_guests?: boolean;
  reminder_min?: number;
}
export type Channels = Partial<Record<'push' | 'mail' | 'bell', boolean>>;

/**
 * Datenschutz und Impressum (Server: `club_config.Legal`): Angaben der öffentlichen Seiten /privacy und
 * /delete-account und der Links im Manifest. Was fehlt, nimmt der Server aus den Startwerten (`CF_CLUB_ADDRESS`,
 * `CF_PRIVACY_CONTACT`, `CF_LEGAL_*`). `privacy_text` ergänzt den Standardtext je Sprache (Markdown-light).
 */
export interface Legal {
  address?: string;
  contact?: string;
  hosting?: string;
  privacy_url?: string;
  imprint_url?: string;
  account_deletion_url?: string;
  privacy_text?: { de?: string; en?: string };
}
export const LEGAL_TEXT_MAX = 20_000;

export interface ClubConfig {
  terms?: Partial<Record<TermKey, TermValue>>;
  brand?: Brand;
  modules?: Partial<Modules>;
  profile?: { disciplines?: Discipline[]; fields?: ProfileField[] };
  profile_fields?: { items?: OwnField[] };
  info_pages?: { pages?: InfoPage[] };
  menu_links?: { links?: MenuLink[] };
  event_defaults?: EventDefaults;
  notify_defaults?: { rules?: Record<string, Channels> };
  /** `semantic: false` schaltet die semantische Suche ab (F-SRCH-02); sonst an, wenn der Server sie anbietet */
  search?: { synonyms?: string[][]; semantic?: boolean };
  legal?: Legal;
  /** Gruppen-DM: `dm_history_for_new` zeigt Hinzukommenden die bisherigen Nachrichten (Standard: nein) */
  chats?: { dm_history_for_new?: boolean };
  /** Lesebestätigung im Verein (Standard: an); durchgesetzt vom Server */
  read_receipts?: { enabled?: boolean };
  real_names?: { enabled?: boolean };
  /** Mitgliederverwaltung: Mail-Adresse und Seite zur Selbstbedienung (Standard: keine, dann ohne Link) */
  member_office?: { email?: string; url?: string };
  /** Zweiter Schritt beim Anmelden: wer ihn außer den Vereins-Admins (immer) braucht (Migration 0113) */
  sign_in?: { second_factor_all?: boolean; second_factor_roles?: string[] };
  /** Mitglieder ohne erste Anmeldung (Migration 0047): für andere verborgen, ohne Mails (Standard: beides aus) */
  members?: { hidden_until_login?: boolean; no_mail_until_login?: boolean };
  /** Bilder erst nach Freigabe (Migration 0061, Standard: aus) */
  moderation?: { image_approval?: boolean };
  /** Speicher je Person in GB für alle Uploads zusammen, gleich welcher Art (Standard: `PERSON_GB.default`) */
  files?: { person_gb?: number };
  /** Zugang für Assistenten über /mcp innerhalb des Moduls `personal_api` (Standard: an); wer sich über die Anmeldeseite verbinden darf */
  personal_api?: { mcp?: boolean; assistants?: string[]; local_assistants?: boolean };
  /** Videos im Chat: Höchstdauer und wie viele der Server gleichzeitig umwandelt (Standard: `VIDEO_SECONDS`, `VIDEO_PARALLEL`) */
  videos?: { max_seconds?: number; parallel?: number };
  /** Gesetzliche Feiertage im Kalender (holidays.ts): Bundesland, dazu Tage, die nur in einem Teil davon gelten (Standard: keine) */
  calendar?: { holidays?: string | null; local_holidays?: string[] };
  /** Welche Version der installierten Apps wo bereitliegt (app-update.ts); im Web nicht nötig */
  app_releases?: { ios?: AppRelease; android?: AppRelease; macos?: AppRelease; windows?: AppRelease };
}
export type ConfigKey = keyof ClubConfig;
// Als Record, damit der Compiler einen fehlenden Schlüssel meldet: Ein vergessener käme nie in der App an
const KNOWN: Record<ConfigKey, true> = {
  terms: true, brand: true, modules: true, profile: true, info_pages: true, menu_links: true, event_defaults: true, notify_defaults: true, search: true, legal: true, chats: true, members: true, moderation: true, files: true, videos: true, personal_api: true, profile_fields: true, calendar: true, read_receipts: true, real_names: true, sign_in: true, app_releases: true, member_office: true,
};
export const CONFIG_KEYS = Object.keys(KNOWN) as ConfigKey[];

/** Zeilen aus `club_setting` (Wert als JSON-Text) zu einem Objekt; Unbekanntes und Kaputtes fällt weg. */
export function parseClubConfig(rows: { key: string | null; value: string | null }[]): ClubConfig {
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    if (!r.key || !(CONFIG_KEYS as string[]).includes(r.key) || !r.value) continue;
    try {
      const v = JSON.parse(r.value);
      if (v && typeof v === 'object' && !Array.isArray(v)) out[r.key] = v;
    } catch {
      // kaputter Wert: Standard
    }
  }
  return out as ClubConfig;
}

/**
 * Gesendete, aber noch nicht synchronisierte Werte der Verwaltung (optimistisch). Ohne sie liest ein Schalter nach dem
 * ersten Tippen noch den alten Stand aus dem Sync, und ein zweites schnelles Tippen schickt denselben Wert noch einmal.
 * `updatedAt` kommt aus der Antwort von `config.set`: Erst wenn der Sync für den Schlüssel diesen Stand (oder einen
 * neueren) zeigt, gilt wieder der Sync. Ein Wertvergleich allein reicht nicht: Bei „aus, an, aus“ käme sonst der
 * Zwischenstand „an“ kurz zurück. `value: undefined` steht für `config.unset` (ohne Zeile, dort zählt der Wert).
 * Höchstens `PENDING_CONFIG_MS` lang, danach gewinnt der Sync.
 */
export type PendingConfig = Partial<Record<ConfigKey, { value: object | undefined; updatedAt?: string; at: number }>>;
export const PENDING_CONFIG_MS = 30_000;

/** JSON-Gleichheit unabhängig von der Reihenfolge der Schlüssel (der Sync liefert jsonb, das sortiert um). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `updated_at` je Schlüssel aus den Zeilen von `club_setting`. */
export function configUpdatedAt(rows: { key: string | null; updated_at: string | null }[]): Partial<Record<ConfigKey, string>> {
  return Object.fromEntries(rows.filter((r) => r.key && r.updated_at).map((r) => [r.key, r.updated_at])) as Partial<Record<ConfigKey, string>>;
}

/** Noch offene Einträge: Was der Sync schon erreicht hat oder älter als die Frist ist, fällt weg. Unverändert → dasselbe Objekt. */
export function settlePending(synced: ClubConfig, syncedAt: Partial<Record<ConfigKey, string>>, pending: PendingConfig, now: number): PendingConfig {
  const reached = (k: ConfigKey, p: { value: object | undefined; updatedAt?: string }) => {
    if (p.updatedAt === undefined) return sameJson(synced[k], p.value);
    const at = syncedAt[k];
    return at !== undefined && Date.parse(at) >= Date.parse(p.updatedAt);
  };
  const keep = (Object.entries(pending) as [ConfigKey, { value: object | undefined; updatedAt?: string; at: number }][]).filter(
    ([k, p]) => now - p.at < PENDING_CONFIG_MS && !reached(k, p),
  );
  return keep.length === Object.keys(pending).length ? pending : (Object.fromEntries(keep) as PendingConfig);
}

/** Wirksame Konfiguration: Sync-Stand mit den offenen gesendeten Werten darüber. */
export function withPending(synced: ClubConfig, pending: PendingConfig): ClubConfig {
  const out: Record<string, unknown> = { ...synced };
  for (const [k, p] of Object.entries(pending)) {
    if (!p) continue;
    if (p.value === undefined) delete out[k];
    else out[k] = p.value;
  }
  return out as ClubConfig;
}

/**
 * Inhaltlich gleiche Werte behalten ihr Objekt. Formulare der Verwaltung laden ihren Entwurf neu, sobald sich der Wert
 * ihres Schlüssels ändert; sonst verwürfe jede Änderung an irgendeiner Einstellung Ungespeichertes.
 */
export function keepUnchanged(before: ClubConfig, now: ClubConfig): ClubConfig {
  const old = before as Record<string, unknown>;
  return Object.fromEntries(Object.entries(now).map(([k, v]) => [k, sameJson(old[k], v) ? old[k] : v])) as ClubConfig;
}

const asGender = (v: string | undefined): Gender | undefined => (v === 'm' || v === 'f' || v === 'n' ? v : undefined);

/**
 * Englische Begriffe. Konfiguration (vom Verein gesetzte Nomen, sprachneutral) vor `terms.en` vor dem englischen
 * Standard. `terms.de` fließt nicht ein: „Gruppe“ wird „group“, ein Build-Fallback wie „Rudel“ bleibt das Wort.
 */
function allTermsEn(m: ClubManifest | null, cfg: ClubConfig, fallbackGroup: TermValue): AllTerms {
  const en = m?.terms.en ?? {};
  const one = (key: TermKey): GroupTerms => {
    const c = cfg.terms?.[key];
    if (c) return groupTerms(c.one, c.other, 'n', c.compound, 'en');
    const fromManifest = en[`${key}.one`];
    if (fromManifest) return groupTerms(fromManifest, en[`${key}.other`] ?? fromManifest, 'n', en[`${key}.compound`], 'en');
    if (key === 'group') {
      const generic = fallbackGroup.one === DEFAULT_GROUP.one && fallbackGroup.other === DEFAULT_GROUP.other;
      const o = generic ? 'group' : fallbackGroup.one;
      const other = generic ? 'groups' : fallbackGroup.other;
      return groupTerms(o, other, 'n', generic ? undefined : fallbackGroup.compound, 'en');
    }
    const base = DEFAULT_TERMS_EN[key];
    return groupTerms(base.one, base.other, 'n', base.compound, 'en');
  };
  return Object.fromEntries(TERM_KEYS.map((k) => [k, one(k)])) as AllTerms;
}

/**
 * Alle Begriffe: Konfiguration vor Manifest (`terms.de`, `<begriff>.one` …) vor Standard. `group` fällt ohne beides auf
 * `fallbackGroup` (Build-Werte) zurück. `locale` „en“ nimmt den englischen Weg; ohne Argument bleibt alles Deutsch.
 */
export function allTermsOf(m: ClubManifest | null, cfg: ClubConfig = {}, fallbackGroup = DEFAULT_GROUP, locale: TermLocale = 'de'): AllTerms {
  if (locale === 'en') return allTermsEn(m, cfg, fallbackGroup);
  const t = m?.terms.de ?? {};
  const one = (key: TermKey): GroupTerms => {
    const c = cfg.terms?.[key];
    if (c) return groupTerms(c.one, c.other, c.gender, c.compound);
    const base = key === 'group' ? fallbackGroup : DEFAULT_TERMS[key];
    const o = t[`${key}.one`] ?? base.one;
    const other = t[`${key}.other`] ?? (t[`${key}.one`] ? o : base.other);
    // Ein eigener Begriff ohne gültiges Geschlecht gilt als sächlich (wie config.Club.env_group auf dem Server)
    const gender = asGender(t[`${key}.gender`]) ?? (t[`${key}.one`] ? 'n' : base.gender);
    return groupTerms(o, other, gender, t[`${key}.compound`] ?? base.compound);
  };
  return Object.fromEntries(TERM_KEYS.map((k) => [k, one(k)])) as AllTerms;
}

/**
 * Wirksame Modulschalter: der synchronisierte Schalter, sonst das Manifest (Liste der eingeschalteten Module; ältere
 * Server kennen die Module noch nicht, dann sind alle an außer `DEFAULT_OFF`). Anhänge brauchen zusätzlich den Server
 * (S3), deshalb gilt dort das Manifest immer mit.
 */
export function modulesOf(m: ClubManifest | null, cfg: ClubConfig = {}): Modules {
  const listed = m?.modules ?? [];
  const known = listed.some((x) => (MODULE_KEYS as string[]).includes(x));
  const server = (k: ModuleKey) => (known ? listed.includes(k) : !DEFAULT_OFF.includes(k));
  // technisch möglich? Anhänge nur, wenn der Server S3 hat (Manifest `attachments`, nicht in `unavailable`). Bewusst
  // nicht über `modules`: Dort fehlt ein ausgeschaltetes Modul, und Wiedereinschalten soll sofort wirken.
  const capable = (k: ModuleKey) => !(m?.unavailable ?? []).includes(k) && (k !== 'attachments' || !!m?.attachments);
  const on = Object.fromEntries(
    MODULE_KEYS.map((k) => {
      const set = cfg.modules?.[k];
      return [k, (set ?? server(k)) && capable(k)];
    }),
  ) as Modules;
  return { ...on, videos: on.videos && on.attachments };
}

export const disciplinesOf = (cfg: ClubConfig): Discipline[] => cfg.profile?.disciplines ?? [];

/** Eigene Profilfelder des Vereins, in der Reihenfolge der Verwaltung */
export const ownFieldsOf = (cfg: ClubConfig): OwnField[] => cfg.profile_fields?.items ?? [];

/** Angebotene Profilfelder; ohne Sportarten entfällt „Disziplinen“, die Adresse gibt es nur auf ausdrücklichen Wunsch. */
export function profileFieldsOf<F extends string>(cfg: ClubConfig, all: readonly F[]): F[] {
  const on = cfg.profile?.fields as string[] | undefined;
  return all.filter((f) => (on ? on.includes(f) : f !== 'address') && (f !== 'disciplines' || disciplinesOf(cfg).length > 0));
}

export const readReceiptsOn = (cfg: ClubConfig): boolean => cfg.read_receipts?.enabled !== false;

/** Zweiter Schritt: Pflicht für alle oder je Vereinsrolle; Vereins-Admins immer (Server: `cf_second_factor_required`) */
export const secondStepRules = (cfg: ClubConfig): { all: boolean; roles: string[] } => ({
  all: cfg.sign_in?.second_factor_all === true,
  roles: Array.isArray(cfg.sign_in?.second_factor_roles) ? cfg.sign_in.second_factor_roles : [],
});

/** Klarnamen: Der Anzeigename folgt Vor- und Nachname aus der Mitgliederverwaltung (Server: `cf_real_names`, Standard nein) */
export const realNamesOn = (cfg: ClubConfig): boolean => cfg.real_names?.enabled === true;

/** Steht mein Name fest? Ohne Vor- oder Nachnamen bleibt er auch bei Klarnamen wählbar (`profile_set_display_name`). */
export const nameIsFixed = (cfg: ClubConfig, m: { first_name?: string | null; last_name?: string | null } | undefined): boolean =>
  realNamesOn(cfg) && !!m?.first_name?.trim() && !!m.last_name?.trim();

// Wie `MemberOffice` auf dem Server: nur Zeichen, die in `mailto:` nichts anhängen
const OFFICE_EMAIL = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
export const isOfficeEmail = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && OFFICE_EMAIL.test(v);
/** Adresse der Mitgliederverwaltung; leer = nicht hinterlegt */
export const officeEmail = (cfg: ClubConfig): string => (isOfficeEmail(cfg.member_office?.email) ? cfg.member_office.email : '');
/** Seite, auf der Mitglieder ihre Daten selbst ändern; leer = nicht hinterlegt */
export const officeUrl = (cfg: ClubConfig): string => (cfg.member_office?.url && isHttpsUrl(cfg.member_office.url) ? cfg.member_office.url : '');
/** Satz am ersten Vorkommen von `word` teilen; null, wenn es fehlt */
export function splitAtWord(text: string, word: string): [string, string, string] | null {
  const i = word ? text.indexOf(word) : -1;
  return i < 0 ? null : [text.slice(0, i), word, text.slice(i + word.length)];
}

/** Gruppen-DM: Sehen Hinzukommende die bisherigen Nachrichten? (Server: `cf_dm_history_for_new`, Standard nein) */
export const dmHistoryForNew = (cfg: ClubConfig): boolean => cfg.chats?.dm_history_for_new === true;
/** Mitglieder erst nach der ersten Anmeldung zeigen? (Server: `cf_hidden_until_login`, Standard nein) */
export const hiddenUntilLogin = (cfg: ClubConfig): boolean => cfg.members?.hidden_until_login === true;
/** Keine Mails an Mitglieder, die sich noch nie angemeldet haben? (Standard nein) */
export const noMailUntilLogin = (cfg: ClubConfig): boolean => cfg.members?.no_mail_until_login === true;

/** Bilder in Gruppenkanälen, Neuigkeiten, Terminen und Profilen erst nach Freigabe? (Server: `cf_image_needs_approval`) */
export const imageApproval = (cfg: ClubConfig): boolean => cfg.moderation?.image_approval === true;
/** Dürfen sich Assistenten über /mcp verbinden, solange das Modul an ist? (Server: `club_config.mcp_on`) */
export const mcpOn = (cfg: ClubConfig): boolean => cfg.personal_api?.mcp !== false;
/** Einziger Vorschlag (Server: `club_config.ASSISTANTS`); leer = niemand */
export const ASSISTANTS = ['claude.ai'];
export const assistants = (cfg: ClubConfig): string[] => cfg.personal_api?.assistants ?? ASSISTANTS;
/** Name eines Servers aus der Eingabe (Regel wie `club_config.Host`), null = ungültig */
export function parseHost(v: string): string | null {
  const host = v.trim().toLowerCase();
  return host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host) ? host : null;
}
/** Speicher je Person in GB (Server: `club_config.Files`, gleiche Grenzen) */
export const PERSON_GB = { default: 2, min: 1, max: 1000 };
export const personGb = (cfg: ClubConfig): number => cfg.files?.person_gb ?? PERSON_GB.default;
/** Eingabe der Verwaltung; null = keine ganze Zahl in den Grenzen */
export function parseWithin(v: string, { min, max }: { min: number; max: number }): number | null {
  const n = /^\d{1,4}$/.test(v.trim()) ? Number(v) : NaN;
  return n >= min && n <= max ? n : null;
}
export const parsePersonGb = (v: string): number | null => parseWithin(v, PERSON_GB);

/** Videos im Chat (Server: `club_config.Videos`, gleiche Grenzen) */
export const VIDEO_SECONDS = { default: 30, min: 10, max: 300 };
export const VIDEO_PARALLEL = { default: 1, min: 1, max: 4 };
export const videoSeconds = (cfg: ClubConfig): number => cfg.videos?.max_seconds ?? VIDEO_SECONDS.default;
export const videoParallel = (cfg: ClubConfig): number => cfg.videos?.parallel ?? VIDEO_PARALLEL.default;

/** Bundesland der Feiertage; `null` zeigt keine (auch bei einem Land, das diese App nicht kennt). */
export const holidayRegion = (cfg: ClubConfig): HolidayRegion | null => (isHolidayRegion(cfg.calendar?.holidays) ? cfg.calendar.holidays : null);
export const localHolidays = (cfg: ClubConfig): string[] => cfg.calendar?.local_holidays ?? [];

export const DEFAULT_EVENT = { rsvp_deadline_min: null as number | null, waitlist: true, allow_guests: false, reminder_min: 120 };

export function eventDefaultsOf(cfg: ClubConfig): typeof DEFAULT_EVENT {
  const d = cfg.event_defaults ?? {};
  return {
    rsvp_deadline_min: d.rsvp_deadline_min ?? DEFAULT_EVENT.rsvp_deadline_min,
    waitlist: d.waitlist ?? DEFAULT_EVENT.waitlist,
    allow_guests: d.allow_guests ?? DEFAULT_EVENT.allow_guests,
    reminder_min: d.reminder_min ?? DEFAULT_EVENT.reminder_min,
  };
}

/** Benachrichtigungs-Matrix mit den Standardkanälen des Vereins (die Person kann sie weiter ändern). */
export function matrixWithDefaults(rows: MatrixRow[], cfg: ClubConfig): MatrixRow[] {
  const rules = cfg.notify_defaults?.rules ?? {};
  return rows.map((r) => (rules[r.key] ? { ...r, ...Object.fromEntries(Object.entries(rules[r.key]).filter(([, v]) => typeof v === 'boolean')) } : r));
}

/** Formularstand der Verwaltung: jedes Feld als Text, leer = Startwert des Servers. */
export type LegalForm = Required<Omit<Legal, 'privacy_text'>> & { privacy_text: { de: string; en: string } };

/** Gespeicherte Angaben zu Datenschutz und Impressum mit neutralem Standard (leer = Startwert des Servers). */
export function legalOf(cfg: ClubConfig): LegalForm {
  const l = cfg.legal ?? {};
  return {
    address: l.address ?? '',
    contact: l.contact ?? '',
    hosting: l.hosting ?? '',
    privacy_url: l.privacy_url ?? '',
    imprint_url: l.imprint_url ?? '',
    account_deletion_url: l.account_deletion_url ?? '',
    privacy_text: { de: l.privacy_text?.de ?? '', en: l.privacy_text?.en ?? '' },
  };
}

/**
 * Formularstand zum Speichern: Leeres fällt weg (dann gilt der Startwert), Zeilen ohne Ränder. Gleiche Regeln wie
 * `club_config.Legal` (Anschrift mehrzeilig, Kontakt und Hosting einzeilig).
 */
export function cleanLegal(l: LegalForm): Legal {
  const out: Legal = {};
  const line = (v: string) => v.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const address = l.address
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .join('\n');
  if (address) out.address = address;
  for (const k of ['contact', 'hosting'] as const) if (line(l[k])) out[k] = line(l[k]);
  for (const k of ['privacy_url', 'imprint_url', 'account_deletion_url'] as const) if (l[k].trim()) out[k] = l[k].trim();
  const text: { de?: string; en?: string } = {};
  if (l.privacy_text.de.trim()) text.de = l.privacy_text.de.trim();
  if (l.privacy_text.en.trim()) text.en = l.privacy_text.en.trim();
  if (text.de || text.en) out.privacy_text = text;
  return out;
}

/** Eigene Adressen sind optional; wenn angegeben, nur https (wie `HttpsUrl` auf dem Server). */
export const legalUrlsValid = (l: Legal): boolean =>
  (['privacy_url', 'imprint_url', 'account_deletion_url'] as const).every((k) => !l[k] || isHttpsUrl(l[k]));

// ---------------------------------------------------------------- Prüfung (Spiegel von club_config.py)

const HEX = /^#[0-9a-fA-F]{6}$/;
const WORD = /^[A-Za-zÄÖÜäöüßÀ-ÿ' -]{1,40}$/;
export const isColor = (s: string) => HEX.test(s);
export const isTermWord = (s: string) => WORD.test(s.trim()) && s.trim().length > 0;
export const isHttpsUrl = (s: string) => /^https:\/\/[^\s/]+\.[^\s]+$/.test(s.trim()) && s.trim().length <= 500;
export const isSlug = (s: string) => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(s);

/** Aus einer Beschriftung eine ID für Sportarten und Info-Seiten: „Skilanglauf“ → „skilanglauf“. */
export function slugify(label: string): string {
  const s = label
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'x';
}
