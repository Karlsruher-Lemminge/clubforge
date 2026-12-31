/**
 * Mehrere Vereine in einer App (SPEC-plattform § 5): Instanz-Manifest prüfen, Adressen normalisieren und die Liste
 * der verbundenen Vereine führen. Reine Funktionen ohne Speicher und Netz; die App legt Liste und Manifeste ab.
 */

import { isOfficeEmail } from './club-config';
import { CLUBFORGE_COLORS } from './theme';

/** Fehlercodes, auf die die Oberfläche mit einem verständlichen Text antwortet. */
export type ClubErrorCode =
  | 'empty' // keine Adresse eingegeben
  | 'invalid_host' // keine gültige Adresse
  | 'insecure' // nicht https
  | 'unreachable' // Manifest nicht erreichbar (setzt die App)
  | 'invalid_manifest' // kein oder fehlerhaftes Manifest
  | 'unsupported_schema' // neueres Manifest-Format, App zu alt
  | 'app_too_old'; // min_app_version höher als die App

export class ClubError extends Error {
  /** `detail` bei `app_too_old`: die verlangte Mindestversion der App. */
  constructor(readonly code: ClubErrorCode, readonly detail?: string) {
    super(code);
    this.name = 'ClubError'; // feste Klasse fürs Protokoll, minifiziert hieße sie sonst Error
  }
}

export interface ThemeColors {
  primary: string;
  /** Kopfzeile (hell: auch Seitenleiste; dunkel: noch dunkler als der Hintergrund). */
  navy: string;
  accent: string;
  /** Nur für Ungelesen-Zähler. */
  signal: string;
  /** Seitenhintergrund im dunklen Modus. */
  background?: string;
}

/** Ein Anmeldeweg: Link per Mail oder ein OIDC-Anbieter, den der Server vermittelt (SPEC-anmeldung). */
export interface AuthMethod {
  id: string;
  type: 'email' | 'oidc';
  label: string;
  icon: 'mail' | 'google' | 'microsoft' | 'key';
}

const METHOD_ICONS = new Set(['mail', 'google', 'microsoft', 'key']);

/** Anmeldewege aus Manifest oder `/api/v1/auth/config`; Unbekanntes fällt weg. */
export function parseAuthMethods(raw: unknown): AuthMethod[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((m): AuthMethod[] => {
    if (!isObj(m)) return [];
    const id = str(m.id);
    const label = str(m.label);
    if (!id || !/^[a-z][a-z0-9-]{1,30}$/.test(id) || !label || (m.type !== 'email' && m.type !== 'oidc')) return [];
    const icon = typeof m.icon === 'string' && METHOD_ICONS.has(m.icon) ? (m.icon as AuthMethod['icon']) : 'key';
    return [{ id, type: m.type, label: label.slice(0, 80), icon }];
  });
}

export interface ClubManifest {
  schema: 1;
  server_version: string;
  min_app_version: string;
  club: {
    name: string;
    short_name: string;
    logo: string | null;
    /** Symbol für den Browser-Tab (nur Web); fehlt es, bleibt das Standard-Symbol. */
    favicon: string | null;
    wordmark: { light: string | null; dark: string | null };
  };
  theme: {
    light: ThemeColors;
    dark: ThemeColors;
    font: BrandFont;
    scheme: ColorScheme;
    schemeDefault: SchemeDefault;
    /** Schrift der Instanz, wenn der Server eine anbietet; fehlt bei älteren Servern und gespeicherten Manifesten. */
    customFont?: ClubFont | null;
  };
  /** Je Sprache: z. B. `group.one`, `group.other`. */
  terms: Record<string, Record<string, string>>;
  /** Anmeldewege des Vereins (SPEC-anmeldung § 5); gespeicherte Manifeste älterer Server haben keine (leer). */
  auth: { methods: AuthMethod[]; redirect_uri_native: string | null };
  /** `push_gateway`: Push-Gateway für die Desktop-App (SPEC-desktop § 2.3); fehlt es, bekommt sie dort keine Mitteilungen. */
  endpoints: { api: string; sync: string; push_gateway: string | null };
  /** Wege, über die das Push-Gateway Handys erreicht (`apns`, `fcm`); fehlt der eigene, bietet die App keine Mitteilungen an. */
  push_gateway_transports: string[];
  modules: string[];
  /** Server nimmt Anhänge, Bilder und Strecken an; `false` blendet die Knöpfe aus, vorhandene Anhänge bleiben sichtbar. */
  attachments: boolean;
  /** Server kennt die Lesebestätigung (`/messages/{id}/readers`); fehlt bei älteren Servern. */
  read_receipts?: boolean;
  /** Adresse der Mitgliederverwaltung, für die Hinweise vor der Anmeldung */
  member_office?: string | null;
  /** Module, die der Server technisch nicht anbieten kann (z. B. Anhänge ohne S3); die Verwaltung zeigt den Grund. */
  unavailable?: string[];
  /** Kartenkacheln vom Vereinsserver (SPEC.md § 8.8); `false` = Strecken ohne Hintergrundkarte. */
  maps: ClubMaps | false;
  /** Server hat einen Embedding-Dienst für die semantische Suche (F-SRCH-02); fehlt bei älteren Servern. */
  semantic_search?: boolean;
  /** Der Server nimmt eigene Bilder für Gruppen an (F-RUD-05 AK5); ältere kennen sie nicht */
  group_images?: boolean;
  /** Der Server findet Gesichter in Profilbildern (F-MEM-04 AK3); ältere nennen es nicht */
  face_check?: boolean;
  /** Datenschutz, Impressum, Kontolöschung (SPEC-plattform § 5.1); fehlt bei älteren Servern und gespeicherten Manifesten. */
  legal?: ClubLegal;
}

export interface ClubMaps {
  /** PMTiles-Datei (Range-Requests) */
  pmtiles: string;
  /** Glyphen-Vorlage mit `{fontstack}` und `{range}` */
  glyphs: string;
  /** Sprite-Basis; die App hängt `/light` bzw. `/dark` an */
  sprite: string;
  /** Pflicht-Namensnennung (ODbL), steht sichtbar auf jeder Karte */
  attribution: string;
  attribution_url: string | null;
  build: string | null;
}

export interface ClubLegal {
  privacy: string | null;
  imprint: string | null;
  account_deletion: string | null;
}

/**
 * Farben ohne eigene Vereinsmarke: die clubforge-Marke (Tinte, Ember). Fehlende Felder im Manifest werden damit gefüllt.
 * Vereinsfarben kommen nur über die Marke des Vereins, nie als Standard des Produkts.
 */
export const DEFAULT_COLORS: { light: ThemeColors; dark: ThemeColors } = CLUBFORGE_COLORS;

/**
 * Gebündelte Schriftpaare (SPEC-darstellung F-DAR-01 AK5): Überschriften und Zahlen, dazu Text. Der Verein wählt eins in
 * seiner Marke; `fjalla-lato` ist der Standard des Produkts. Nur offene Schriften (SIL OFL).
 */
export const FONT_SETS = {
  'fjalla-lato': { heading: 'Fjalla One', body: 'Lato' },
  'bigshoulders-barlow': { heading: 'Big Shoulders', body: 'Barlow Semi Condensed' },
} as const;
export type FontSetId = keyof typeof FONT_SETS;
export const DEFAULT_FONT_SET: FontSetId = 'fjalla-lato';
export const isFontSet = (v: unknown): v is FontSetId => typeof v === 'string' && Object.hasOwn(FONT_SETS, v);

/**
 * Schrift der Instanz (F-DAR-01 AK5): Der Betrieb legt sie auf dem Vereinsserver ab (`CLUB_CUSTOM_FONT_*`), weil ihre
 * Lizenz nur für diesen Verein gilt; sie kommt nie in App oder Image. Das Manifest nennt die Dateien
 * (`theme.custom_font`), die App lädt sie zur Laufzeit. Ohne Dateien gilt das Standardpaar.
 */
export const CUSTOM_FONT = 'custom';
export type BrandFont = FontSetId | typeof CUSTOM_FONT;
export const isBrandFont = (v: unknown): v is BrandFont => v === CUSTOM_FONT || isFontSet(v);

/** Eine Datei in beiden Formaten: woff2 für Web und Desktop, ttf für iOS und Android. */
export interface FontFiles {
  woff2: string;
  ttf: string;
}
export interface ClubFont {
  name: string;
  /** Titel und Zahlen, Text, Hervorhebungen. */
  files: { display: FontFiles; regular: FontFiles; bold: FontFiles };
  /** Faktoren auf die Schriftgrößen wie bei den gebündelten Paaren (`Faces` in der App). */
  displayScale: number;
  bodyScale: number;
}

/** Namen der Schriften für die Anzeige; die Schrift der Instanz ohne Dateien zeigt den Standard. */
export function fontNames(font: BrandFont, custom: ClubFont | null | undefined): { heading: string; body: string } {
  if (font !== CUSTOM_FONT) return FONT_SETS[font];
  return custom ? { heading: custom.name, body: custom.name } : FONT_SETS[DEFAULT_FONT_SET];
}

/**
 * Farbschema der Marke: `choice` lässt jede Person wählen (hell, dunkel, wie System); `dark` bzw. `light` legt es für alle
 * fest, die App blendet die Umschaltung dann aus. „Gut lesbar“ bleibt immer wählbar (SPEC-darstellung F-DAR-02 AK3).
 */
export const COLOR_SCHEMES = ['choice', 'dark', 'light'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];
export const isColorScheme = (v: unknown): v is ColorScheme => typeof v === 'string' && (COLOR_SCHEMES as readonly string[]).includes(v);
/**
 * Start bei `choice` für alle, die selbst nichts gewählt haben (F-DAR-02 AK4): `system` folgt dem Gerät, `dark`/`light`
 * gibt der Verein vor. Die Wahl der Person auf ihrem Gerät geht immer vor.
 */
export const SCHEME_DEFAULTS = ['system', 'dark', 'light'] as const;
export type SchemeDefault = (typeof SCHEME_DEFAULTS)[number];
export const isSchemeDefault = (v: unknown): v is SchemeDefault => typeof v === 'string' && (SCHEME_DEFAULTS as readonly string[]).includes(v);
/** Wahl der Person auf dem Gerät; `club` folgt dem Start des Vereins (Vorgabe für alle, die nichts gewählt haben). */
export type SchemePref = 'club' | 'system' | 'light' | 'dark';
export const SCHEME_PREFS: readonly SchemePref[] = ['club', 'light', 'dark', 'system'];

/** Dunkel? Festlegung des Vereins vor der Wahl der Person vor dem Start des Vereins vor dem Gerät. */
export function resolveDark(brand: { scheme: ColorScheme; schemeDefault: SchemeDefault }, pref: SchemePref, osDark: boolean): boolean {
  if (brand.scheme !== 'choice') return brand.scheme === 'dark';
  const p = pref === 'club' ? brand.schemeDefault : pref;
  return p === 'system' ? osDark : p === 'dark';
}

export const MANIFEST_PATH = '/.well-known/clubforge.json';

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Eingabe zu einem Host (mit Port, falls nicht 443): `https://` ist optional, Pfad, Abfrage und Anker entfallen.
 * `http://` und Zugangsdaten in der Adresse sind abgelehnt, ebenso Hosts ohne Punkt (kein Namensraum im Netz).
 */
export function normalizeHost(input: string): string {
  let s = input.trim();
  if (!s) throw new ClubError('empty');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s);
  if (scheme) {
    if (scheme[1].toLowerCase() !== 'https') throw new ClubError('insecure');
    s = s.slice(scheme[0].length);
  }
  s = s.split(/[/?#]/, 1)[0].toLowerCase();
  if (s.includes('@')) throw new ClubError('invalid_host');
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(s);
  if (!m) throw new ClubError('invalid_host');
  const [, name, port] = m;
  const host = name.replace(/\.$/, '');
  if (host.length > 253 || !HOSTNAME.test(host) || host.split('.').some((l) => l.length > 63)) throw new ClubError('invalid_host');
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) throw new ClubError('invalid_host');
  return port && port !== '443' ? `${host}:${Number(port)}` : host;
}

export const manifestUrl = (host: string) => `https://${host}${MANIFEST_PATH}`;

/** Schlüssel für Dateinamen und Schlüsselbund: nur Zeichen, die dort überall erlaubt sind. */
export const hostKey = (host: string) => host.replace(/[^a-z0-9._-]/g, '_');

/** Version „1.2.3“ vergleichen; fehlende Teile zählen als 0. Negativ: a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const isHttps = (v: string) => /^https:\/\/[^\s/]+/i.test(v);

function httpsUrl(v: unknown): string {
  const s = str(v);
  if (!s) throw new ClubError('invalid_manifest');
  if (!isHttps(s)) throw new ClubError('insecure');
  return s;
}

/** Host einer https-Adresse in der Form von `normalizeHost` (Port nur, wenn nicht 443); ungültig → ''. */
function hostOf(url: string): string {
  try {
    return normalizeHost(url);
  } catch {
    return '';
  }
}

const hostRedirectUri = (host: string) => `org.clubforge.app:/oauth/${host.split(':')[0]}`;

function optionalHttpsUrl(v: unknown): string | null {
  return v === undefined || v === null ? null : httpsUrl(v);
}

/** Push-Gateway ist optional wie die Karte: Ein unsicherer Wert schaltet nur die Mitteilungen der Desktop-App ab. */
function pushGateway(v: unknown): string | null {
  try {
    return optionalHttpsUrl(v);
  } catch {
    return null;
  }
}

/** Karten sind optional: Ein unvollständiges oder unsicheres `maps` schaltet sie aus, statt den Verein zu sperren. */
function maps(v: unknown): ClubMaps | false {
  if (!isObj(v)) return false;
  const pmtiles = str(v.pmtiles);
  const glyphs = str(v.glyphs);
  const sprite = str(v.sprite);
  const urls = [pmtiles, glyphs, sprite];
  if (!pmtiles || !glyphs || !sprite || !urls.every((u) => u && isHttps(u))) return false;
  if (!glyphs.includes('{fontstack}') || !glyphs.includes('{range}')) return false;
  const link = str(v.attribution_url);
  return {
    pmtiles,
    glyphs,
    sprite: sprite.replace(/\/+$/, ''),
    attribution: str(v.attribution) ?? '© OpenStreetMap-Mitwirkende',
    attribution_url: link && isHttps(link) ? link : null,
    build: str(v.build) ?? null,
  };
}

/**
 * Schrift der Instanz ist optional: Unvollständiges fällt auf das Standardpaar zurück. Dateien nur vom Host der API,
 * damit ein Manifest keine Schriften von fremden Servern laden lässt.
 */
function customFont(v: unknown, api: string): ClubFont | null {
  if (!isObj(v) || !isObj(v.files)) return null;
  const files = v.files;
  const own = (u: unknown) => {
    const s = str(u);
    return s && isHttps(s) && hostOf(s) === hostOf(api) ? s : null;
  };
  const face = (role: string): FontFiles | null => {
    const f = files[role];
    if (!isObj(f)) return null;
    const woff2 = own(f.woff2);
    const ttf = own(f.ttf);
    return woff2 && ttf ? { woff2, ttf } : null;
  };
  const name = str(v.name);
  const display = face('display');
  const regular = face('regular');
  const bold = face('bold');
  if (!name || !display || !regular || !bold) return null;
  const scale = (x: unknown) => (typeof x === 'number' && x >= 0.5 && x <= 1.5 ? x : 1);
  return { name, files: { display, regular, bold }, displayScale: scale(v.display_scale), bodyScale: scale(v.body_scale) };
}

/** Links unter `legal`: nur https; Unbrauchbares fällt weg, statt das ganze Manifest abzulehnen. */
function legal(v: unknown): ClubLegal {
  const o = isObj(v) ? v : {};
  const link = (x: unknown) => {
    const s = str(x);
    return s && isHttps(s) ? s : null;
  };
  const privacy = isObj(o.privacy) ? (o.privacy.de ?? Object.values(o.privacy)[0]) : o.privacy;
  return { privacy: link(privacy), imprint: link(o.imprint), account_deletion: link(o.account_deletion) };
}

function colors(v: unknown, fallback: ThemeColors): ThemeColors {
  if (v === undefined) return fallback;
  if (!isObj(v)) throw new ClubError('invalid_manifest');
  const pick = (k: keyof ThemeColors): string | undefined => {
    const c = v[k];
    if (c === undefined || c === null) return fallback[k];
    if (typeof c !== 'string' || !HEX.test(c)) throw new ClubError('invalid_manifest');
    return c.toLowerCase();
  };
  const background = pick('background');
  return {
    primary: pick('primary') as string,
    navy: pick('navy') as string,
    accent: pick('accent') as string,
    signal: pick('signal') as string,
    ...(background ? { background } : {}),
  };
}

/**
 * Prüft ein geladenes Manifest (Schema, https, Farben, `min_app_version`) und füllt fehlende Farben mit dem
 * Standard. Wirft `ClubError`; der Rückgabewert hat nur noch bekannte Felder.
 *
 * Mit `host` (der eingegebene Vereins-Host, nativ) muss die API am selben Host liegen, und die Rückleitung ist immer
 * `org.clubforge.app:/oauth/<host ohne Port>`: Sonst könnte ein fremdes Manifest die Rückleitung eines anderen Vereins
 * eintragen und dessen Einmal-Code abfangen. Diese Form nimmt jede Instanz an (`login_broker.native_redirects`).
 */
export function parseManifest(raw: unknown, appVersion: string, host?: string): ClubManifest {
  if (!isObj(raw)) throw new ClubError('invalid_manifest');
  if (typeof raw.schema !== 'number' || raw.schema < 1) throw new ClubError('invalid_manifest');
  if (raw.schema > 1) throw new ClubError('unsupported_schema');
  const min = str(raw.min_app_version) ?? '0.0.0';
  if (!/^\d+(\.\d+){0,2}$/.test(min)) throw new ClubError('invalid_manifest');
  if (compareVersions(appVersion, min) < 0) throw new ClubError('app_too_old', min);

  const club = raw.club;
  const auth = raw.auth;
  const endpoints = raw.endpoints;
  if (!isObj(club) || !isObj(auth) || !isObj(endpoints)) throw new ClubError('invalid_manifest');
  const name = str(club.name);
  if (!name) throw new ClubError('invalid_manifest');
  const wordmark = isObj(club.wordmark) ? club.wordmark : {};
  const theme = isObj(raw.theme) ? raw.theme : {};

  const terms: ClubManifest['terms'] = {};
  if (isObj(raw.terms)) {
    for (const [lang, entries] of Object.entries(raw.terms)) {
      if (!isObj(entries)) continue;
      terms[lang] = Object.fromEntries(Object.entries(entries).filter((e): e is [string, string] => typeof e[1] === 'string'));
    }
  }
  let redirect = str(auth.redirect_uri_native);
  // Nur die eigene Rückleitung der App: ein Manifest darf den Login nicht an ein fremdes Schema schicken
  if (redirect && !redirect.startsWith('org.clubforge.app:/')) throw new ClubError('invalid_manifest');
  const api = httpsUrl(endpoints.api);
  if (host !== undefined) {
    if (hostOf(api) !== host) throw new ClubError('invalid_manifest');
    redirect = hostRedirectUri(host);
  }
  const custom = customFont(theme.custom_font, api);
  const fontSet = isObj(theme.fonts) ? theme.fonts.set : undefined;
  return {
    schema: 1,
    server_version: str(raw.server_version) ?? '0.0.0',
    min_app_version: min,
    club: {
      name,
      short_name: str(club.short_name) ?? name,
      logo: optionalHttpsUrl(club.logo),
      favicon: optionalHttpsUrl(club.favicon),
      wordmark: { light: optionalHttpsUrl(wordmark.light), dark: optionalHttpsUrl(wordmark.dark) },
    },
    theme: {
      light: colors(theme.light, DEFAULT_COLORS.light),
      dark: colors(theme.dark, DEFAULT_COLORS.dark),
      // Unbekannte Werte (neuerer Server) fallen auf den Standard zurück, statt das Manifest abzulehnen
      font: isFontSet(fontSet) || (fontSet === CUSTOM_FONT && custom) ? fontSet : DEFAULT_FONT_SET,
      scheme: isColorScheme(theme.scheme) ? theme.scheme : 'choice',
      schemeDefault: isSchemeDefault(theme.scheme_default) ? theme.scheme_default : 'system',
      customFont: custom,
    },
    terms,
    auth: { methods: parseAuthMethods(auth.methods), redirect_uri_native: redirect ?? null },
    endpoints: { api, sync: httpsUrl(endpoints.sync), push_gateway: pushGateway(endpoints.push_gateway) },
    push_gateway_transports: Array.isArray(raw.push_gateway_transports)
      ? raw.push_gateway_transports.filter((m): m is string => typeof m === 'string')
      : [],
    modules: Array.isArray(raw.modules) ? raw.modules.filter((m): m is string => typeof m === 'string') : [],
    attachments: raw.attachments === true,
    read_receipts: raw.read_receipts === true,
    member_office: isOfficeEmail(raw.member_office) ? raw.member_office : null,
    unavailable: Array.isArray(raw.unavailable) ? raw.unavailable.filter((m): m is string => typeof m === 'string') : [],
    maps: maps(raw.maps),
    semantic_search: raw.semantic_search === true,
    group_images: raw.group_images === true,
    face_check: raw.face_check === true,
    legal: legal(raw.legal),
  };
}

/** API-Basis ohne `/api/v1`: Die App hängt Pfade wie `/api/v1/commands/…` selbst an. */
export const apiBase = (m: ClubManifest) => m.endpoints.api.replace(/\/+$/, '').replace(/\/api\/v1$/, '');

/** API-Basis eines Vereins; ohne geladenes Manifest gilt der Host selbst (die API liegt am Host, SPEC-plattform § 5.1). */
export const clubApiBase = (club: Pick<ClubEntry, 'host' | 'manifest'>) => (club.manifest ? apiBase(club.manifest) : `https://${club.host}`);

/** Begriff des Vereins („Rudel“, „Gruppe“ …); `fallback` gilt, wenn das Manifest ihn nicht kennt. */
export function term(m: ClubManifest | null, key: 'group.one' | 'group.other', fallback: string, locale = 'de'): string {
  return m?.terms[locale]?.[key] ?? m?.terms.de?.[key] ?? fallback;
}

// ---------------------------------------------------------------------------------------------------------------
// Liste der verbundenen Vereine
// ---------------------------------------------------------------------------------------------------------------

/** Platz für die spätere Push-Registrierung je Verein (noch nicht genutzt). */
export interface PushRegistration {
  token: string;
  registered_at: number;
}

export interface ClubEntry {
  host: string;
  /** Zuletzt geladenes Manifest; `null`, solange keins geladen wurde (z. B. übernommene Einzel-Installation). */
  manifest: ClubManifest | null;
  /** Bekannt, sobald die Anmeldung einmal gelungen ist. */
  member_id: string | null;
  /** ms seit Epoche. */
  last_used: number;
  /** Zuletzt bekannter Ungelesen-Zähler (die Datenbank eines inaktiven Vereins ist geschlossen). */
  unread: number;
  /** Änderungen, die beim letzten Mal noch nicht gesendet waren: Bei geschlossener Datenbank sendet niemand, bis der Verein wieder offen ist. */
  unsent: number;
  /** Lokale Datenbank heißt noch `cf-<member>.db` (Installation vor der Mehr-Vereine-Funktion). */
  legacy_db: boolean;
  push: PushRegistration | null;
}

export interface ClubList {
  clubs: ClubEntry[];
  active: string | null;
  /** Der vorbelegte Verein aus der Build-Konfiguration wurde schon einmal angelegt (kommt nach dem Entfernen nicht zurück). */
  seeded: boolean;
}

export const emptyClubList = (): ClubList => ({ clubs: [], active: null, seeded: false });

export const findClub = (list: ClubList, host: string | null) => list.clubs.find((c) => c.host === host) ?? null;

export const activeClub = (list: ClubList) => findClub(list, list.active);

/** Neuen Verein anlegen und aktivieren; ein schon verbundener wird nur aktualisiert und aktiviert. */
export function addClub(list: ClubList, club: { host: string; manifest: ClubManifest | null; member_id?: string | null }, now: number): ClubList {
  const old = findClub(list, club.host);
  const entry: ClubEntry = {
    host: club.host,
    manifest: club.manifest ?? old?.manifest ?? null,
    member_id: club.member_id ?? old?.member_id ?? null,
    last_used: now,
    unread: old?.unread ?? 0,
    unsent: old?.unsent ?? 0,
    legacy_db: old?.legacy_db ?? false,
    push: old?.push ?? null,
  };
  return { ...list, clubs: old ? list.clubs.map((c) => (c.host === club.host ? entry : c)) : [...list.clubs, entry], active: club.host };
}

/** Wechsel zu einem verbundenen Verein; unbekannte Hosts ändern nichts. */
export function activateClub(list: ClubList, host: string, now: number): ClubList {
  if (!findClub(list, host)) return list;
  return { ...list, active: host, clubs: list.clubs.map((c) => (c.host === host ? { ...c, last_used: now } : c)) };
}

export function updateClub(list: ClubList, host: string, patch: Partial<Pick<ClubEntry, 'manifest' | 'member_id' | 'push' | 'unread' | 'unsent'>>): ClubList {
  // Abgemeldet: Mit den lokalen Daten ist auch das Ungesendete weg
  const gone = patch.member_id === null ? { unsent: 0 } : null;
  return { ...list, clubs: list.clubs.map((c) => (c.host === host ? { ...c, ...patch, ...gone } : c)) };
}

/** Verein entfernen; war er aktiv, wird der zuletzt genutzte übrige aktiv (oder keiner). */
export function removeClub(list: ClubList, host: string): ClubList {
  const clubs = list.clubs.filter((c) => c.host !== host);
  if (list.active !== host) return { ...list, clubs };
  const next = [...clubs].sort((a, b) => b.last_used - a.last_used)[0];
  return { ...list, clubs, active: next?.host ?? null };
}

/**
 * Erster Start mit fester `EXPO_PUBLIC_API_URL` (Build-Konfiguration): Der Verein wird einmalig angelegt und aktiv.
 * Mit gespeichertem Token aus der Einzel-Installation bleibt die Person angemeldet und behält ihre lokale
 * Datenbank (`legacy_db`). Ohne API-Adresse, mit nicht-https-Adresse oder bei schon geführter Liste ändert sich nichts.
 */
export function seedFromBuild(list: ClubList, build: { apiUrl: string | undefined; hasLegacyToken: boolean }, now: number): ClubList {
  if (list.seeded || !build.apiUrl) return list;
  let host: string;
  try {
    host = normalizeHost(build.apiUrl);
  } catch {
    return list;
  }
  const seeded = { ...list, seeded: true };
  if (findClub(list, host)) return seeded;
  const added = addClub(seeded, { host, manifest: null }, now);
  const clubs = added.clubs.map((c) => (c.host === host ? { ...c, legacy_db: build.hasLegacyToken } : c));
  // Eine schon vorhandene aktive Auswahl bleibt, sonst wird der übernommene Verein aktiv
  return { ...added, clubs, active: list.active ?? host };
}

const isUuid = (v: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);

/** Name der lokalen Datenbank: eine Datei je Verein und Mitglied (geteiltes Gerät, mehrere Vereine). */
export function clubDbFilename(club: Pick<ClubEntry, 'host' | 'legacy_db'>, member: string): string {
  // Die Kennung nennt der Server des Vereins: `../…` träfe die Datei eines anderen
  if (!isUuid(member)) throw new ClubError('invalid_manifest');
  return club.legacy_db ? `cf-${member}.db` : `cf-${hostKey(club.host)}-${member}.db`;
}

/** Rückleitung der nativen App; bevorzugt vom Server, sonst die Form `org.clubforge.app:/oauth/<host ohne Port>`. */
export function nativeRedirectUri(club: Pick<ClubEntry, 'host' | 'manifest'>): string {
  return club.manifest?.auth.redirect_uri_native ?? hostRedirectUri(club.host);
}

/**
 * Schema, ein Schrägstrich, Pfad. Android macht aus der hinterlegten Form `scheme:/oauth/…`
 * beim Öffnen `scheme://oauth/…` (der Host wird `oauth`); verglichen wird beides gleich.
 * Query und Fragment fallen weg, sie gehören nicht zur Identität der Rückleitung.
 */
function canonicalNativeUrl(url: string): string {
  const bare = url.trim().split('#')[0].split('?')[0];
  const collapsed = bare.replace(/^([a-z][a-z0-9+.-]*:)\/+/i, (_, scheme: string) => `${scheme.toLowerCase()}/`);
  return collapsed.replace(/\/+$/, '');
}

/** OAuth-Rückleitung der App, egal wie viele Schrägstriche das System nach dem Schema setzt. */
export function isNativeAuthCallback(url: string): boolean {
  return /^org\.clubforge\.app:\/oauth\/[^/]+$/.test(canonicalNativeUrl(url));
}

/** Ob `received` genau die angeforderte Rückleitung ist (Host muss stimmen, Schrägstriche nicht). */
export function nativeRedirectMatches(received: string, redirectUri: string): boolean {
  if (!isNativeAuthCallback(received) || !isNativeAuthCallback(redirectUri)) return false;
  return canonicalNativeUrl(received) === canonicalNativeUrl(redirectUri);
}

/**
 * Ziel für den Router. Die Rückleitung ist keine Seite: zur Laufzeit bleibt der aktuelle
 * Bildschirm (die Anmeldung liest die Adresse selbst), beim Kaltstart die Startseite.
 */
export function nativeAuthRoute(path: string, initial: boolean): string | null {
  if (!isNativeAuthCallback(path)) return path;
  return initial ? '/' : null;
}

/**
 * Ziel für den Router bei einer Adresse vom System. `org.clubforge.app://share` meldet nur, dass etwas zum Teilen bereitliegt
 * (ShareActivity, Share Extension): Die Seite öffnet erst die App selbst, wenn jemand angemeldet ist und wirklich etwas da ist.
 */
export function nativeRoute(path: string, initial: boolean): string | null {
  if (isShareSignal(path)) return initial ? '/' : null;
  return nativeAuthRoute(path, initial);
}

export const isShareSignal = (url: string): boolean => /^(org\.clubforge\.app:)?\/{0,3}share(?:[/?#]|$)/.test(url);
