/**
 * Freigabe: wer ein Plugin, persönliche Keys oder MCP nutzen darf (Entwurf 0.9 § 2, Server `clubforge/access.py`). Geprüft
 * wird nur auf dem Server; hier stehen die Form und der Satz dazu.
 */
import { type Locale, translate } from './i18n';

/** `everyone` gilt vor der Auswahl; alles leer heißt niemand, auch kein Vereins-Admin. */
export interface Access {
  everyone: boolean;
  club_admins: boolean;
  club_roles: string[];
  rudel_ids: string[];
  member_ids: string[];
}

type Named = { id: string; name: string }[];

/**
 * „Vereins-Admins, Sportwart“: wer nach dieser Freigabe darf. IDs ohne Namen fehlen, denn sie zählen nicht mehr
 * (ausgetreten, Gruppe inzwischen privat oder archiviert).
 */
export function accessSummary(a: Access, names: { club_roles: Named; rudel_ids: Named; member_ids: Named }, locale: Locale): string {
  if (a.everyone) return translate(locale, 'admin.access.everyone');
  const picked = (['club_roles', 'rudel_ids', 'member_ids'] as const).flatMap((f) => names[f].filter((n) => a[f].includes(n.id)).map((n) => n.name));
  return [...(a.club_admins ? [translate(locale, 'admin.access.clubAdmins')] : []), ...picked].join(', ') || translate(locale, 'admin.access.nobody');
}

/** Rechte eines Keys, je einzeln vom Verein freizugeben (Server `clubforge/personal`); Texte unter `personal.right`. */
export const PERSONAL_RIGHTS = ['read', 'write', 'people', 'publish'] as const;
export type PersonalRight = (typeof PERSONAL_RIGHTS)[number];
