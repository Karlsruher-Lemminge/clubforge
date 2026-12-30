import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { occurrenceChange, type OccurrenceValues, overriddenFields } from './occurrence-edit';
import { Q_OCCURRENCE } from './queries';
import { AppSchema } from './schema';

const series: OccurrenceValues = {
  title: 'Techniktraining',
  location: 'Hallenbad',
  description: 'Flossen mitbringen',
  meeting: { url: 'https://meet.google.com/abc-defg-hij' },
  capacity: 12,
  guests: 0,
  responsible_ids: ['tom'],
  local_start: '2027-01-12T18:30:00',
  duration_min: 90,
};
const change = (after: Partial<OccurrenceValues>, before: Partial<OccurrenceValues> = {}) => occurrenceChange({ ...series, ...before }, { ...series, ...after }, series);

describe('Einzelner Termin einer Serie (F-EVT-04)', () => {
  it('unverändert: nichts zu speichern', () => {
    expect(change({})).toEqual({ update: null, responsibles: null });
    expect(change({ meeting: { url: 'https://meet.google.com/abc-defg-hij', phone: '' } })).toEqual({ update: null, responsibles: null });
  });

  it('sendet nur, was sich ändert; die Zeit nur mit neuer Zeit (AK1)', () => {
    expect(change({ location: 'Freibad' }).update).toEqual({ location: 'Freibad' });
    expect(change({ duration_min: 60 }).update).toEqual({ local_start: series.local_start, duration_min: 60 });
  });

  it('leer heißt „dieses Mal keins“, nicht „wie die Serie“', () => {
    expect(change({ location: null, description: null, meeting: null }).update).toEqual({ location: '', description: '', meeting: false });
  });

  it('gleicht der Wert wieder der Serie, fällt die Abweichung weg', () => {
    const before = { title: 'Ausnahme', location: '', description: null, meeting: null, capacity: 20, guests: 3, responsible_ids: ['anna'] };
    expect(change({}, before)).toEqual({
      update: { title: null, location: null, description: null, meeting: null, capacity: null, allow_guests: null, max_guests: null },
      responsibles: [],
    });
  });

  it('Gäste: 0 schaltet sie ab, sonst gilt die Zahl', () => {
    expect(change({ guests: 4 }).update).toEqual({ allow_guests: true, max_guests: 4 });
    expect(occurrenceChange({ ...series, guests: 2 }, { ...series, guests: 0 }, { ...series, guests: 2 }).update).toEqual({ allow_guests: false, max_guests: null });
  });

  it('Vertretung (F-EVT-08 AK1): eigene Verantwortliche, die Reihenfolge zählt nicht', () => {
    expect(change({ responsible_ids: ['anna'] })).toEqual({ update: null, responsibles: ['anna'] });
    expect(change({ responsible_ids: ['tom', 'anna'] }, { responsible_ids: ['anna', 'tom'] }).responsibles).toBeNull();
    // niemand mehr eingetragen: wieder die der Serie
    expect(change({ responsible_ids: [] }).responsibles).toBeNull();
    expect(change({ responsible_ids: [] }, { responsible_ids: ['anna'] }).responsibles).toEqual([]);
  });

  it('einmaliger Termin: nur, was schon am Termin abweicht, bleibt dort', () => {
    const after = { ...series, title: 'Neu', location: 'Freibad', guests: 2 };
    expect(occurrenceChange(series, after, series, [])).toEqual({ update: { title: 'Neu' }, responsibles: null });
    expect(occurrenceChange(series, after, series, ['guests']).update).toEqual({ title: 'Neu', allow_guests: true, max_guests: 2 });
  });

  it('ohne Grenze, wo das Event eine hat: am Termin bleibt nur „wie das Event“', () => {
    expect(change({ capacity: null }, { capacity: 20 }).update).toEqual({ capacity: null });
  });
});

describe('Abweichungen eines Termins', () => {
  it('auch „keins“ ist eine Abweichung', () => {
    expect(overriddenFields({ location_override: '', meeting_override: '{}', allow_guests_override: 0 })).toEqual(['location', 'meeting', 'guests']);
  });
  it('leere Spalten sind keine', () => {
    expect(overriddenFields({ location_override: null, capacity_override: null, occ_responsible_ids: '[]' })).toEqual([]);
    expect(overriddenFields({ occ_responsible_ids: '["anna"]' })).toEqual(['responsible_ids']);
  });
});

describe('Ort eines Termins für die Karte (Q_OCCURRENCE)', () => {
  const sql = new DatabaseSync(':memory:');
  for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
  sql.exec(`INSERT INTO place (id, name, lat, lon) VALUES ('p1', 'Hallenbad', 49, 8), ('p2', 'Freibad', 49.1, 8.1);
    INSERT INTO event (id, title, location, place_id) VALUES ('e', 'Training', 'Hallenbad', 'p1');
    INSERT INTO occurrence (id, event_id, location_override) VALUES ('serie', 'e', NULL), ('frei', 'e', 'Freibad'), ('text', 'e', 'Parkplatz'), ('keiner', 'e', '')`);
  const place = (id: string) => sql.prepare(Q_OCCURRENCE).get(id, 'ich') as { location: string | null; place_name: string | null };

  it('folgt dem abweichenden Ort, nicht dem der Serie', () => {
    expect(['serie', 'frei', 'text', 'keiner'].map((id) => [place(id).location, place(id).place_name])).toEqual([['Hallenbad', 'Hallenbad'], ['Freibad', 'Freibad'], ['Parkplatz', null], ['', null]]);
  });
});
