/**
 * Verzeichnis und Profil (SPEC.md F-MEM): Felder, Freigabestufen, Prüfung und Zusammenführung der Projektionen.
 * Die Regeln der Prüfung spiegeln server/clubforge/profile.py; verbindlich ist der Server.
 */

export const PROFILE_FIELDS = ['phone', 'contact_email', 'birthday', 'city', 'strava', 'instagram', 'about', 'disciplines'] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export type ProfileVisibility = 'nobody' | 'members' | 'my_rudel';
export const PROFILE_VISIBILITIES: ProfileVisibility[] = ['nobody', 'members', 'my_rudel'];

export const FIELD_LABEL: Record<ProfileField, string> = {
  phone: 'Telefon',
  contact_email: 'Kontakt-E-Mail',
  birthday: 'Geburtstag',
  city: 'Wohnort',
  strava: 'Strava',
  instagram: 'Instagram',
  about: 'Über mich',
  disciplines: 'Disziplinen',
};

/** Mit Platzhalter für den Begriff des Vereins (`fmtTerms`). */
export const VISIBILITY_LABEL: Record<ProfileVisibility, string> = {
  nobody: 'Niemand',
  members: 'Alle Mitglieder',
  my_rudel: 'Nur meine {other}',
};

export const DISCIPLINES = [
  { id: 'schwimmen', label: 'Schwimmen' },
  { id: 'rad', label: 'Radsport' },
  { id: 'laufen', label: 'Laufen' },
  { id: 'triathlon', label: 'Triathlon' },
  { id: 'langlauf', label: 'Skilanglauf' },
  { id: 'mountainbike', label: 'Mountainbike' },
  { id: 'freiwasser', label: 'Freiwasser' },
  { id: 'kraft', label: 'Kraft' },
  { id: 'wandern', label: 'Wandern' },
] as const;

export const ABOUT_MAX = 500;

export interface Birthday {
  day: number;
  month: number;
  year?: number;
  /** Andere sehen das Jahr nicht; der Server gibt es dann nicht heraus. */
  day_month_only: boolean;
}

export interface ProfileValues {
  phone?: string;
  contact_email?: string;
  birthday?: Birthday;
  city?: string;
  strava?: string;
  instagram?: string;
  about?: string;
  disciplines?: string[];
}

/** Gespeicherter Wert eines Feldes in der Form des Bearbeitungsdialogs (Text, Geburtstag oder Auswahl). */
export type FieldInput = string | string[] | Birthday;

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

export function formatBirthday(b: Birthday): string {
  const dm = `${b.day}.${b.month}.`;
  return b.year && !b.day_month_only ? `${dm}${b.year}` : dm;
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

/** Prüft eine Eingabe; liefert eine Fehlermeldung oder null. Leere Eingaben löschen das Feld und werden nicht geprüft. */
export function validateField(field: ProfileField, input: FieldInput): string | null {
  const text = typeof input === 'string' ? input.trim() : '';
  switch (field) {
    case 'phone':
      return PHONE.test(text) && (text.match(/\d/g)?.length ?? 0) >= 5 ? null : 'Bitte eine Telefonnummer eingeben (Ziffern, Leerzeichen, + ( ) / . -).';
    case 'contact_email':
      return text.length <= 254 && EMAIL.test(text) ? null : 'Bitte eine gültige E-Mail-Adresse eingeben.';
    case 'city':
      return text.length >= 1 && text.length <= 80 ? null : 'Der Wohnort darf höchstens 80 Zeichen haben.';
    case 'about':
      return text.length >= 1 && text.length <= ABOUT_MAX ? null : `„Über mich“ darf höchstens ${ABOUT_MAX} Zeichen haben.`;
    case 'strava': {
      const u = url(text);
      return u && u.protocol === 'https:' && ['strava.com', 'www.strava.com'].includes(u.hostname) && u.pathname.replace(/\//g, '') !== ''
        ? null
        : 'Bitte den Link zu deinem Strava-Profil eingeben (strava.com/athletes/…).';
    }
    case 'instagram': {
      let name = text;
      if (name.includes('instagram.com')) {
        const u = url(name);
        if (!u || !['instagram.com', 'www.instagram.com'].includes(u.hostname)) return 'Bitte deinen Instagram-Namen oder den Link eingeben.';
        name = u.pathname.split('/').filter(Boolean)[0] ?? '';
      }
      return HANDLE.test(name.replace(/^@/, '')) ? null : 'Bitte deinen Instagram-Namen eingeben (Buchstaben, Ziffern, Punkt, Unterstrich).';
    }
    case 'disciplines':
      return Array.isArray(input) && input.length >= 1 && input.every((d) => DISCIPLINES.some((x) => x.id === d)) ? null : 'Bitte mindestens eine Disziplin wählen.';
    case 'birthday': {
      const b = input as Birthday;
      if (typeof b !== 'object' || !Number.isInteger(b.day) || !Number.isInteger(b.month)) return 'Bitte Tag und Monat eingeben.';
      const year = b.year ?? 2000; // 2000 ist ein Schaltjahr: der 29.2. bleibt ohne Jahr möglich
      const d = new Date(Date.UTC(year, b.month - 1, b.day));
      if (d.getUTCFullYear() !== year || d.getUTCMonth() !== b.month - 1 || d.getUTCDate() !== b.day) return 'Das ist kein gültiges Datum.';
      if (b.year !== undefined && (b.year < 1900 || b.year > new Date().getUTCFullYear())) return 'Das Jahr ist ungültig.';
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
