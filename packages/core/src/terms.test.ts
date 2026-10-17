import { describe, expect, it } from 'vitest';

import { cap, DEFAULT_GROUP, fmtTerms, forAll, groupTerms, groupTermsOf } from './terms';
import { parseManifest } from './clubs';

describe('groupTerms', () => {
  it('Rudel ist sächlich', () => {
    const g = groupTerms('Rudel', 'Rudel');
    expect(g.the).toEqual({ nom: 'das Rudel', gen: 'des Rudels', dat: 'dem Rudel', acc: 'das Rudel' });
    expect(g.this.gen).toBe('dieses Rudels');
    expect(g.none.dat).toBe('keinem Rudel');
    expect(g.a.nom).toBe('ein Rudel');
    expect(g.compound).toBe('Rudel');
    expect([g.in, g.into]).toEqual(['im Rudel', 'ins Rudel']);
  });

  it('Gruppe ist weiblich, das Vorderglied ist die Mehrzahl', () => {
    const g = groupTerms('Gruppe', 'Gruppen', 'f');
    expect(g.the).toEqual({ nom: 'die Gruppe', gen: 'der Gruppe', dat: 'der Gruppe', acc: 'die Gruppe' });
    expect(g.this.nom).toBe('diese Gruppe');
    expect(g.none.dat).toBe('keiner Gruppe');
    expect(g.a.acc).toBe('eine Gruppe');
    expect(g.compound).toBe('Gruppen');
    expect([g.in, g.into]).toEqual(['in der Gruppe', 'in die Gruppe']);
    expect(`${g.compound}-Admin`).toBe('Gruppen-Admin');
  });

  it('männlich, Genitiv mit -es nach s', () => {
    const g = groupTerms('Kreis', 'Kreise', 'm');
    expect(g.the.gen).toBe('des Kreises');
    expect(g.this.acc).toBe('diesen Kreis');
    expect([g.in, g.into]).toEqual(['im Kreis', 'in den Kreis']);
    expect(groupTerms('Trupp', 'Trupps', 'm').the.gen).toBe('des Trupps');
  });

  it('„zum/zur“ und „Neuer/Neue/Neues“ nach dem Geschlecht', () => {
    expect([groupTerms('Termin', 'Termine', 'm').to, groupTerms('Gruppe', 'Gruppen', 'f').to, groupTerms('Rudel', 'Rudel').to]).toEqual([
      'zum Termin',
      'zur Gruppe',
      'zum Rudel',
    ]);
    expect([groupTerms('Termin', 'Termine', 'm').new, groupTerms('Gruppe', 'Gruppen', 'f').new, groupTerms('Thema', 'Themen', 'n').new]).toEqual([
      'Neuer Termin',
      'Neue Gruppe',
      'Neues Thema',
    ]);
  });

  it('„Für alle …“ stimmt mit jedem Begriff für Abteilungen', () => {
    expect(forAll(groupTerms('Abteilung', 'Abteilungen', 'f'))).toBe('Für alle Abteilungen');
    expect(forAll(groupTerms('Bereich', 'Bereiche', 'm'))).toBe('Für alle Bereiche');
    expect(forAll(groupTerms('Sparte', 'Sparten', 'f'))).toBe('Für alle Sparten');
  });

  it('cap hebt den ersten Buchstaben', () => {
    expect(cap('das Rudel')).toBe('Das Rudel');
    expect(cap('')).toBe('');
  });
});

describe('groupTermsOf', () => {
  const raw = (terms?: object) => ({
    schema: 1,
    club: { name: 'Radtreff Beispiel', short_name: 'Radtreff' },
    auth: { issuer: 'https://login.example.org', client_id_native: 'x' },
    endpoints: { api: 'https://app.example.org/api/v1', sync: 'https://sync.example.org' },
    ...(terms ? { terms } : {}),
  });

  it('ohne Manifest gilt der Ersatz, sonst der neutrale Standard', () => {
    expect(groupTermsOf(null).the.nom).toBe('die Gruppe');
    expect(groupTermsOf(null).other).toBe('Gruppen');
    expect(groupTermsOf(null, { one: 'Rudel', other: 'Rudel', gender: 'n' }).the.nom).toBe('das Rudel');
  });

  it('liest Begriff und Geschlecht aus dem Manifest', () => {
    const m = parseManifest(raw({ de: { 'group.one': 'Riege', 'group.other': 'Riegen', 'group.gender': 'f' } }), '0.1.0');
    const g = groupTermsOf(m);
    expect(g.one).toBe('Riege');
    expect(g.other).toBe('Riegen');
    expect(g.this.dat).toBe('dieser Riege');
  });

  it('ungültiges Geschlecht und fehlende Mehrzahl fallen zurück', () => {
    const m = parseManifest(raw({ de: { 'group.one': 'Team', 'group.gender': 'x' } }), '0.1.0');
    const g = groupTermsOf(m);
    expect(g.gender).toBe('n');
    expect(g.other).toBe('Team');
  });

  it('Englisch: Artikel ohne Fälle, deutsche Manifest-Nomen bleiben draußen', () => {
    const g = groupTerms('group', 'groups', 'n', undefined, 'en');
    expect(g.the.nom).toBe('the group');
    expect(g.a.nom).toBe('a group');
    expect(g.in).toBe('in the group');
    expect(forAll(g)).toBe('For all groups');
    expect(groupTerms('event', 'events', 'm', undefined, 'en').a.nom).toBe('an event');
    expect(groupTermsOf(null, DEFAULT_GROUP, 'en').one).toBe('group');
    const rudel = parseManifest(raw({ de: { 'group.one': 'Rudel', 'group.other': 'Rudel', 'group.gender': 'n' } }), '0.1.0');
    expect(groupTermsOf(rudel, DEFAULT_GROUP, 'en').one).toBe('group');
    expect(groupTermsOf(null, { one: 'Rudel', other: 'Rudel', gender: 'n' }, 'en').one).toBe('Rudel');
    expect(groupTermsOf(null, { one: 'Rudel', other: 'Rudel', gender: 'n' }, 'en').the.nom).toBe('the Rudel');
  });
});

describe('fmtTerms', () => {
  const g = groupTerms('Gruppe', 'Gruppen', 'f');
  it('setzt Platzhalter ein', () => {
    expect(fmtTerms('Nur meine {other}', g)).toBe('Nur meine Gruppen');
    expect(fmtTerms('Beitrittsanfrage (an {compound}-Admins)', g)).toBe('Beitrittsanfrage (an Gruppen-Admins)');
    expect(fmtTerms('Neuer Termin {in}', g)).toBe('Neuer Termin in der Gruppe');
    expect(fmtTerms('{^this.nom} ist archiviert', g)).toBe('Diese Gruppe ist archiviert');
    expect(fmtTerms('{the.dat}', groupTerms('Rudel', 'Rudel'))).toBe('dem Rudel');
  });
  it('lässt Unbekanntes stehen', () => {
    expect(fmtTerms('{x} {the.zzz} {gender.q}', g)).toBe('{x} {the.zzz} {gender.q}');
  });
  it('setzt die übrigen Begriffe mit Schlüssel ein', () => {
    const all = { event: groupTerms('Event', 'Events', 'n'), member: groupTerms('Mitglied', 'Mitglieder', 'n') };
    expect(fmtTerms('{event.new} {in}', g, all)).toBe('Neues Event in der Gruppe');
    expect(fmtTerms('{^event.the.nom} beginnt', g, all)).toBe('Das Event beginnt');
    expect(fmtTerms('Strecke an {event.a.dat}, {member.one} ausgetreten', g, all)).toBe('Strecke an einem Event, Mitglied ausgetreten');
    expect(fmtTerms('{event.one} {topic.one} {event.the.dat.x}', g, all)).toBe('Event {topic.one} {event.the.dat.x}');
  });
});
