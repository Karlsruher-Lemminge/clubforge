/**
 * Verzeichnis und Profil (SPEC.md F-MEM): Felder, Freigabestufen, Prüfung und Zusammenführung der Projektionen.
 * Die Regeln der Prüfung spiegeln server/clubforge/profile.py; verbindlich ist der Server.
 */
import { type Msg, msg } from './i18n';

export const PROFILE_FIELDS = ['phone', 'contact_email', 'birthday', 'city', 'address', 'strava', 'instagram', 'about', 'disciplines'] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
/** Ohne Angabe des Vereins gibt es alle Felder außer der Adresse (Server `club_config.OPT_IN_FIELDS`). */
export const DEFAULT_PROFILE_FIELDS: readonly ProfileField[] = PROFILE_FIELDS.filter((f) => f !== 'address');
/** Eigenes Feld des Vereins, gespeichert als `own.<id>` (Server `club_config.OwnField`) */
export type OwnFieldKey = `own.${string}`;
export type AnyProfileField = ProfileField | OwnFieldKey;
export interface OwnField {
  id: string;
  label: string;
  kind: 'text' | 'select' | 'date';
  options?: string[];
}
export const OWN_MAX = 200;
export const ownKey = (f: Pick<OwnField, 'id'>): OwnFieldKey => `own.${f.id}`;
export const isOwn = (field: string): field is OwnFieldKey => field.startsWith('own.');

/** Wert eines eigenen Felds zum Lesen; der Wert ist immer Text, ein Datum als `YYYY-MM-DD` */
export function ownText(f: OwnField, value: unknown, fmtDate: (day: string) => string): string {
  if (typeof value !== 'string') return '';
  return f.kind === 'date' && /^\d{4}-\d\d-\d\d$/.test(value) ? fmtDate(value) : value;
}

/** Wie `validateField`, für ein eigenes Feld */
export function validateOwn(f: OwnField, input: string): Msg | null {
  const v = input.trim();
  if (f.kind === 'select') return f.options?.includes(v) ? null : msg('profile.fieldError.choose');
  if (f.kind === 'date') return v ? null : msg('profile.fieldError.date');
  return v && v.length <= OWN_MAX ? null : msg('profile.fieldError.own', { max: OWN_MAX });
}

export type ProfileVisibility = 'nobody' | 'members' | 'my_rudel';
export const PROFILE_VISIBILITIES: ProfileVisibility[] = ['nobody', 'members', 'my_rudel'];

/** Sportarten bzw. Disziplinen sind Vereinsinhalt: Sie kommen aus der Vereinskonfiguration (`disciplinesOf`). */
export interface DisciplineOption {
  id: string;
  label: string;
}

export const ABOUT_MAX = 500;

export interface Birthday {
  day: number;
  month: number;
  year?: number;
  /** Andere sehen das Jahr nicht; der Server gibt es dann nicht heraus. */
  day_month_only: boolean;
}

/** Postanschrift; Grenzen wie `server/clubforge/address.py` */
export interface Address {
  street: string;
  zip: string;
  city: string;
  country?: string;
}
export const ADDRESS_MAX = { street: 128, zip: 20, city: 100, country: 60 } as const;

/** Zeilen wie auf einem Brief, mit `, ` verbunden für eine Zeile */
export function formatAddress(a: Address | null | undefined, separator = '\n'): string {
  return a ? [a.street, [a.zip, a.city].filter(Boolean).join(' '), a.country].filter(Boolean).join(separator) : '';
}

export interface ProfileValues {
  phone?: string;
  contact_email?: string;
  birthday?: Birthday;
  city?: string;
  address?: Address;
  strava?: string;
  instagram?: string;
  about?: string;
  disciplines?: string[];
  [own: OwnFieldKey]: unknown;
}

/** Gespeicherter Wert eines Feldes in der Form des Bearbeitungsdialogs (Text, Geburtstag oder Auswahl). */
export type FieldInput = string | string[] | Birthday | Address;

export function parseFields(json: string | null | undefined): ProfileValues {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as ProfileValues) : {};
  } catch {
    return {};
  }
}

/**
 * Was ein Gerät über eine andere Person weiß: die Felder für alle Mitglieder (sync_member_public) und die Felder
 * „nur meine Rudel“ aus jedem gemeinsamen Rudel (sync_member_rudel_field). Eine Zeile pro Rudel, der Inhalt ist
 * derselbe; spätere Zeilen ändern nichts.
 */
export function mergeFields(publicFields: string | null | undefined, rudelFields: (string | null | undefined)[]): ProfileValues {
  return rudelFields.reduce<ProfileValues>((acc, f) => ({ ...parseFields(f), ...acc }), parseFields(publicFields));
}

/** „1. Juli 1980“ oder ohne Jahr „1. Juli“ */
export function formatBirthday(b: Birthday, locale = 'de-DE'): string {
  const year = b.day_month_only ? undefined : b.year;
  // 2000 als Ersatzjahr: ein Schaltjahr, sonst würde aus dem 29. Februar der 1. März
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(Date.UTC(year ?? 2000, b.month - 1, b.day)));
}

const PHONE = /^\+?[0-9 ()/.-]{5,30}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
const HANDLE = /^[A-Za-z0-9._]{1,30}$/;

function url(raw: string): URL | null {
  try {
    return new URL(raw.includes('//') ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/**
 * Prüft eine Eingabe; liefert den Hinweis (Schlüssel im Katalog) oder null. Leere Eingaben löschen das Feld und werden nicht geprüft.
 * `disciplines`: die Sportarten des Vereins.
 */
export function validateField(field: ProfileField, input: FieldInput, disciplines: readonly DisciplineOption[] = []): Msg | null {
  const text = typeof input === 'string' ? input.trim() : '';
  switch (field) {
    case 'phone':
      return PHONE.test(text) && (text.match(/\d/g)?.length ?? 0) >= 5 ? null : msg('profile.fieldError.phone');
    case 'contact_email':
      return text.length <= 254 && EMAIL.test(text) ? null : msg('profile.fieldError.email');
    case 'city':
      return text.length >= 1 && text.length <= 80 ? null : msg('profile.fieldError.city');
    case 'address': {
      const a = input as Partial<Address>;
      const parts = Object.entries(ADDRESS_MAX) as [keyof Address, number][];
      if (typeof a !== 'object' || !a.street?.trim() || !a.zip?.trim() || !a.city?.trim()) return msg('profile.fieldError.address');
      return parts.every(([k, max]) => (a[k] ?? '').trim().length <= max) ? null : msg('profile.fieldError.addressLong');
    }
    case 'about':
      return text.length >= 1 && text.length <= ABOUT_MAX ? null : msg('profile.fieldError.about', { max: ABOUT_MAX });
    case 'strava': {
      const u = url(text);
      return u && u.protocol === 'https:' && ['strava.com', 'www.strava.com'].includes(u.hostname) && u.pathname.replace(/\//g, '') !== ''
        ? null
        : msg('profile.fieldError.strava');
    }
    case 'instagram': {
      let name = text;
      if (name.includes('instagram.com')) {
        const u = url(name);
        if (!u || !['instagram.com', 'www.instagram.com'].includes(u.hostname)) return msg('profile.fieldError.instagramLink');
        name = u.pathname.split('/').filter(Boolean)[0] ?? '';
      }
      return HANDLE.test(name.replace(/^@/, '')) ? null : msg('profile.fieldError.instagram');
    }
    case 'disciplines':
      return Array.isArray(input) && input.length >= 1 && input.every((d) => disciplines.some((x) => x.id === d)) ? null : msg('profile.fieldError.disciplines');
    case 'birthday': {
      const b = input as Birthday;
      if (typeof b !== 'object' || !Number.isInteger(b.day) || !Number.isInteger(b.month)) return msg('profile.fieldError.birthday');
      const year = b.year ?? 2000; // 2000 ist ein Schaltjahr: der 29.2. bleibt ohne Jahr möglich
      const d = new Date(Date.UTC(year, b.month - 1, b.day));
      if (d.getUTCFullYear() !== year || d.getUTCMonth() !== b.month - 1 || d.getUTCDate() !== b.day) return msg('profile.fieldError.date');
      if (b.year !== undefined && (b.year < 1900 || b.year > new Date().getUTCFullYear())) return msg('profile.fieldError.year');
      return null;
    }
  }
}

/** Palette des Vereins (F-MEM-04 AK2); ohne gespeicherte Farbe leitet sich die Farbe aus der Mitglieds-ID ab. */
const AVATAR_PALETTE = ['#095291', '#2a7fc1', '#3a9a5b', '#e0662b', '#8a5cc2', '#c23b5c', '#1b6d8f', '#a0522d'];

export function avatarColor(id: string | null | undefined, stored?: string | null): string {
  if (stored) return stored;
  let h = 0;
  for (const c of id ?? '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}
