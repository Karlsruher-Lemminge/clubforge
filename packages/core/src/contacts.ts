/**
 * Ansprechpersonen (F-MEM-06): Rollen in der Reihenfolge des Vereins mit ihren Personen, darunter „Hilfe zur App“ mit den
 * Vereins-Admins. Verborgene Rollen kommen gar nicht erst an (`Q_CONTACT_ROLES`, `sync_member_public.role_ids`).
 */
import { byName, type MemberName } from './member-list';

/** Ab so vielen Personen steht statt der Liste nur die Zahl. */
export const CONTACT_LIMIT = 12;
/** Wert des Rollenfilters im Verzeichnis und des Rollenblatts für das Recht „Vereins-Admin“, das keine Rolle ist */
export const CLUB_ADMIN = 'club_admin';

export interface ContactRole {
  id: string;
  name: string;
  description: string | null;
  /** NULL, solange der Server die Spalte nicht kennt: zählt wie an */
  show_as_contact: number | null;
}

export interface ContactPerson extends MemberName {
  avatar_color: string | null;
  departments: string | null;
  /** JSON, nur Rollen, die im Profil sichtbar sind */
  role_ids: string | null;
  is_club_admin: number | null;
  app_help: number | null;
}

export interface ContactSection {
  role: ContactRole;
  count: number;
  /** leer, wenn es zu viele sind */
  people: ContactPerson[];
}

const rolesOf = (p: ContactPerson): string[] => {
  try {
    const v: unknown = JSON.parse(p.role_ids ?? '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** Personen einer Rolle bzw. alle Vereins-Admins (`CLUB_ADMIN`), nach Nachnamen. */
export const peopleOf = (role: string, people: readonly ContactPerson[]): ContactPerson[] =>
  byName(people.filter((p) => (role === CLUB_ADMIN ? p.is_club_admin === 1 : rolesOf(p).includes(role))));

export function contactSections(roles: readonly ContactRole[], people: readonly ContactPerson[]): ContactSection[] {
  return roles
    .filter((r) => r.show_as_contact !== 0)
    .map((role) => {
      const all = peopleOf(role.id, people);
      return { role, count: all.length, people: all.length < CONTACT_LIMIT ? all : [] };
    })
    .filter((s) => s.count > 0);
}

/**
 * Vereins-Admins unter „Hilfe zur App“. Wäre niemand übrig, etwa weil die letzte Person deaktiviert wurde, stehen alle da:
 * Hilfe muss es immer geben.
 */
export function appHelpers(people: readonly ContactPerson[]): ContactPerson[] {
  const admins = peopleOf(CLUB_ADMIN, people);
  const shown = admins.filter((p) => p.app_help !== 0);
  return shown.length ? shown : admins;
}
