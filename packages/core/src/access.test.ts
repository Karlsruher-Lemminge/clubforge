import { describe, expect, it } from 'vitest';

import { type Access, accessSummary } from './access';

const nobody: Access = { everyone: false, club_admins: false, club_roles: [], rudel_ids: [], member_ids: [] };
const names = {
  club_roles: [{ id: 'k', name: 'Kasse' }, { id: 's', name: 'Sportwart' }],
  rudel_ids: [{ id: 'g', name: 'Schwimmen' }],
  member_ids: [{ id: 'm', name: 'Paula Beispiel' }],
};

describe('Zusammenfassung der Freigabe', () => {
  it('nennt Vereins-Admins zuerst, dann Rollen, Gruppen und Personen', () => {
    expect(accessSummary({ ...nobody, club_admins: true, club_roles: ['s'] }, names, 'de')).toBe('Vereins-Admins, Sportwart');
    expect(accessSummary({ ...nobody, club_admins: true, club_roles: ['s'] }, names, 'en')).toBe('Club admins, Sportwart');
    expect(accessSummary({ ...nobody, member_ids: ['m'], rudel_ids: ['g'], club_roles: ['s', 'k'] }, names, 'de')).toBe('Kasse, Sportwart, Schwimmen, Paula Beispiel');
  });

  it('„Alle“ gilt vor einer Auswahl, die noch dasteht', () => {
    expect(accessSummary({ ...nobody, everyone: true, club_roles: ['s'] }, names, 'de')).toBe('Alle');
  });

  it('ohne wirksame Auswahl: niemand', () => {
    expect(accessSummary(nobody, names, 'de')).toBe('Niemand');
    // inzwischen private Gruppe, ausgetretene Person
    expect(accessSummary({ ...nobody, rudel_ids: ['weg'], member_ids: ['weg'] }, names, 'en')).toBe('Nobody');
  });
});
