import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { appHelpers, CLUB_ADMIN, CONTACT_LIMIT, type ContactPerson, type ContactRole, contactSections, peopleOf } from './contacts';
import { Q_CONTACT_PEOPLE, Q_CONTACT_ROLES, Q_DIRECTORY, Q_PROFILE, Q_PROFILE_ROLES } from './queries';
import { AppSchema } from './schema';

const person = (id: string, last: string, roles: string[] = [], admin = 0, help: number | null = 1): ContactPerson => ({
  id, display_name: id, first_name: id, last_name: last, avatar_color: null, departments: null, role_ids: JSON.stringify(roles), is_club_admin: admin, app_help: help,
});
const role = (id: string, show: number | null = 1): ContactRole => ({ id, name: id, description: null, show_as_contact: show });
const ids = (x: { id: string }[]) => x.map((p) => p.id);

describe('Ansprechpersonen', () => {
  it('Rollen in ihrer Reihenfolge, ohne leere und abgewählte', () => {
    const people = [person('b', 'Zander', ['v']), person('a', 'Ähre', ['v', 't']), person('c', 'Cron')];
    const got = contactSections([role('v'), role('leer'), role('aus', 0), role('t', null)], people);
    expect(got.map((s) => s.role.id)).toEqual(['v', 't']);
    expect(ids(got[0].people)).toEqual(['a', 'b']);
  });

  it('große Rollen zeigen nur die Zahl', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => person(`p${i}`, `N${i}`, ['t']));
    expect(contactSections([role('t')], many(CONTACT_LIMIT - 1))[0].people).toHaveLength(CONTACT_LIMIT - 1);
    expect(contactSections([role('t')], many(CONTACT_LIMIT))[0]).toMatchObject({ count: CONTACT_LIMIT, people: [] });
  });

  it('Hilfe zur App: gewählte Admins, sonst alle', () => {
    expect(ids(appHelpers([person('a', 'A', [], 1, 0), person('b', 'B', [], 1), person('c', 'C')]))).toEqual(['b']);
    expect(ids(appHelpers([person('a', 'A', [], 1, 0), person('b', 'B', [], 1, 0), person('c', 'C')]))).toEqual(['a', 'b']);
    expect(ids(appHelpers([person('a', 'A', [], 1, null)]))).toEqual(['a']); // Server ohne die Spalte
    expect(appHelpers([person('c', 'C')])).toEqual([]);
  });

  it('kaputte Rollenliste stört nicht', () => {
    expect(peopleOf('v', [{ ...person('a', 'A'), role_ids: '{' }, { ...person('b', 'B'), role_ids: null }])).toEqual([]);
  });
});

describe('Abfragen dazu', () => {
  const sql = new DatabaseSync(':memory:');
  for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
  const add = (id: string, last: string, roles: string[], admin: number) => {
    sql.prepare('INSERT INTO sync_member_public (id, display_name, first_name, last_name, role_ids) VALUES (?, ?, ?, ?, ?)').run(id, id, id, last, JSON.stringify(roles));
    sql.prepare('INSERT INTO member (id, display_name, is_club_admin, app_help) VALUES (?, ?, ?, 1)').run(id, id, admin);
  };
  const club = (id: string, name: string, sort: number, shown: number) =>
    sql.prepare('INSERT INTO club_role (id, name, sort, show_in_profile, show_as_contact) VALUES (?, ?, ?, ?, 1)').run(id, name, sort, shown);
  club('t', 'A-Trainer', 2, 1);
  club('v', 'Vorstand', 1, 1);
  club('x', 'Verborgen', 0, 0);
  add('ada', 'Admin', ['t', 'v'], 1);
  add('tom', 'Trainer', ['t'], 0);
  add('mia', 'Mitglied', [], 0);
  // ein Admin, den andere noch nicht sehen, steht nicht in der Projektion
  sql.prepare("INSERT INTO member (id, display_name, is_club_admin, app_help) VALUES ('neu', 'neu', 1, 1)").run();
  const rows = (q: string, ...p: string[]) => sql.prepare(q).all(...p) as Record<string, unknown>[];
  const found = (r: string) => rows(Q_DIRECTORY, '', '', '', r).map((x) => x.id);

  it('Reihenfolge des Vereins, verborgene Rollen nie', () => {
    expect(rows(Q_CONTACT_ROLES).map((r) => r.id)).toEqual(['v', 't']);
    expect(rows(Q_PROFILE_ROLES).map((r) => r.id)).toEqual(['v', 't']);
    expect(rows(Q_PROFILE, 'ada')[0]).toMatchObject({ roles: 'Vorstand, A-Trainer', is_club_admin: 1 });
  });

  it('nur Personen mit Rolle oder Admin-Recht, die andere sehen', () => {
    expect(rows(Q_CONTACT_PEOPLE).map((r) => r.id).sort()).toEqual(['ada', 'tom']);
  });

  it('Verzeichnis: Filter nach Rolle und nach Vereins-Admins', () => {
    expect(found('t')).toEqual(['ada', 'tom']);
    expect(found(CLUB_ADMIN)).toEqual(['ada']);
    expect(found('')).toEqual(['ada', 'mia', 'tom']);
    expect(rows(Q_DIRECTORY, 'tom', '', '', '')[0].is_club_admin).toBe(0);
  });
});
