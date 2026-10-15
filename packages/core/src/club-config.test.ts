import { describe, expect, it } from 'vitest';

import {
  allTermsOf,
  eventDefaultsOf,
  isColor,
  isHttpsUrl,
  isTermWord,
  matrixWithDefaults,
  MODULES,
  modulesOf,
  parseClubConfig,
  profileFieldsOf,
  slugify,
} from './club-config';
import type { ClubManifest } from './clubs';
import { NOTIFICATION_MATRIX } from './notification-matrix';
import { PROFILE_FIELDS } from './profile';

const manifest = (terms: Record<string, string>, modules: string[], attachments = modules.includes('attachments'), unavailable: string[] = []): ClubManifest =>
  ({ terms: { de: terms }, modules, attachments, unavailable }) as unknown as ClubManifest;

describe('Begriffe', () => {
  it('alle Begriffe mit neutralem Standard, Gruppe aus dem Build', () => {
    const t = allTermsOf(null);
    expect(t.group.one).toBe('Rudel');
    expect(t.event.the.nom).toBe('der Termin');
    expect(t.member.other).toBe('Mitglieder');
    expect(t.department.this.dat).toBe('dieser Abteilung');
    expect(t.channel.a.acc).toBe('einen Kanal');
    expect(t.topic.none.nom).toBe('kein Thema');
  });

  it('Manifest vor Standard, Konfiguration vor Manifest', () => {
    const m = manifest({ 'group.one': 'Gruppe', 'group.other': 'Gruppen', 'group.gender': 'f', 'event.one': 'Training', 'event.gender': 'n' }, []);
    const fromManifest = allTermsOf(m);
    expect(fromManifest.group.compound).toBe('Gruppen');
    expect(fromManifest.event.the.nom).toBe('das Training');
    expect(fromManifest.event.other).toBe('Training'); // ohne Mehrzahl gilt die Einzahl
    const t = allTermsOf(m, { terms: { group: { one: 'Team', other: 'Teams', gender: 'n' } } });
    expect(t.group.the.dat).toBe('dem Team');
    expect(t.event.one).toBe('Training');
  });
});

describe('Module', () => {
  it('ältere Server ohne Modulliste: alles an außer DEFAULT_OFF (Anhänge nur mit S3)', () => {
    const all = modulesOf(manifest({}, ['events', 'chat'], true));
    expect(MODULES.filter((m) => !all[m.key]).map((m) => m.key)).toEqual(['integrations', 'gcal']);
    expect(modulesOf(null).rides).toBe(true);
  });

  it('Manifest, dann der synchronisierte Schalter', () => {
    const m = manifest({}, ['rides', 'polls', 'news', 'guests', 'direct_messages', 'directory', 'ical']);
    expect(modulesOf(m).attachments).toBe(false);
    expect(modulesOf(m).rides).toBe(true);
    const off = modulesOf(m, { modules: { rides: false, polls: true } });
    expect(off.rides).toBe(false);
    expect(off.polls).toBe(true);
    // wieder einschalten wirkt sofort, auch wenn das Manifest noch den alten Stand hat
    expect(modulesOf(manifest({}, ['polls']), { modules: { rides: true } }).rides).toBe(true);
  });

  it('Anhänge brauchen den Server (S3), der Schalter allein reicht nicht', () => {
    const m = manifest({}, ['rides'], false, ['attachments']);
    expect(modulesOf(m, { modules: { attachments: true } }).attachments).toBe(false);
    expect(modulesOf(manifest({}, ['attachments']), { modules: { attachments: true } }).attachments).toBe(true);
  });

  it('Integrationen sind standardmäßig aus, auch bei Servern, die die Module noch nicht kennen', () => {
    expect(modulesOf(null).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).rides).toBe(true);
    expect(modulesOf(manifest({}, ['rides'])).integrations).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'integrations'])).integrations).toBe(true);
    expect(modulesOf(manifest({}, ['rides']), { modules: { integrations: true } }).integrations).toBe(true);
    expect(MODULES.find((m) => m.key === 'integrations')?.label).toBe('Integrationen');
  });

  it('Google-Kalender ist standardmäßig aus, auch bei Servern, die die Module noch nicht kennen', () => {
    expect(modulesOf(null).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['events', 'chat'])).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['rides'])).gcal).toBe(false);
    expect(modulesOf(manifest({}, ['rides', 'gcal'])).gcal).toBe(true);
    expect(modulesOf(manifest({}, ['rides']), { modules: { gcal: true } }).gcal).toBe(true);
    expect(MODULES.find((m) => m.key === 'gcal')?.label).toBe('Google-Kalender');
  });

  it('ausgeschaltete Anhänge lassen sich sofort wieder einschalten (Manifest noch ohne „attachments“ in modules)', () => {
    const stale = manifest({}, ['rides'], true);
    expect(modulesOf(stale, { modules: { attachments: false } }).attachments).toBe(false);
    expect(modulesOf(stale, { modules: { attachments: true } }).attachments).toBe(true);
  });
});

describe('Konfiguration lesen', () => {
  it('JSON je Schlüssel, Unbekanntes und Kaputtes fällt weg', () => {
    const cfg = parseClubConfig([
      { key: 'modules', value: '{"rides": false}' },
      { key: 'terms', value: '{kaputt' },
      { key: 'geheim', value: '{"x": 1}' },
      { key: 'search', value: '[1, 2]' },
    ]);
    expect(cfg).toEqual({ modules: { rides: false } });
  });

  it('Profilfelder: ohne Sportarten keine Disziplinen', () => {
    expect(profileFieldsOf({}, PROFILE_FIELDS)).not.toContain('disciplines');
    const cfg = { profile: { disciplines: [{ id: 'rad', label: 'Radsport' }] } };
    expect(profileFieldsOf(cfg, PROFILE_FIELDS)).toEqual([...PROFILE_FIELDS]);
    expect(profileFieldsOf({ profile: { ...cfg.profile, fields: ['about', 'disciplines'] } }, PROFILE_FIELDS)).toEqual(['about', 'disciplines']);
  });

  it('Standardwerte für neue Termine', () => {
    expect(eventDefaultsOf({})).toEqual({ rsvp_deadline_min: null, waitlist: true, allow_guests: false, reminder_min: 120 });
    expect(eventDefaultsOf({ event_defaults: { allow_guests: true, reminder_min: 60 } })).toMatchObject({ allow_guests: true, reminder_min: 60, waitlist: true });
  });

  it('Standardkanäle des Vereins in der Matrix', () => {
    const rows = matrixWithDefaults(NOTIFICATION_MATRIX, { notify_defaults: { rules: { event_created: { bell: false, push: true } } } });
    const r = rows.find((x) => x.key === 'event_created')!;
    expect([r.push, r.mail, r.bell]).toEqual([true, false, false]);
    expect(rows.find((x) => x.key === 'mention')).toEqual(NOTIFICATION_MATRIX.find((x) => x.key === 'mention'));
  });
});

describe('Prüfung', () => {
  it('Farben, Begriffe, Links, IDs', () => {
    expect(isColor('#117733')).toBe(true);
    expect(isColor('blau')).toBe(false);
    expect(isTermWord('Gruppe')).toBe(true);
    expect(isTermWord('<b>')).toBe(false);
    expect(isHttpsUrl('https://example.org/satzung')).toBe(true);
    expect(isHttpsUrl('http://example.org')).toBe(false);
    expect(slugify('Über den Verein!')).toBe('ueber-den-verein');
  });
});
