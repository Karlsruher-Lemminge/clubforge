import { expect, it } from 'vitest';

import { draftChanged } from './draft';

const start = { title: '', rudel_ids: ['a'], place_id: null, video: undefined, repeat: { kind: 'none', days: [] as string[] } };

it('unverändert: gleiche Werte, andere Reihenfolge der Felder, nur Leerzeichen, leer statt fehlend', () => {
  expect(draftChanged(start, { ...start })).toBe(false);
  expect(draftChanged(start, { repeat: { days: [], kind: 'none' }, rudel_ids: ['a'], title: '  ', video: '' })).toBe(false);
});

it('geändert: Text, Auswahl und verschachtelte Werte', () => {
  expect(draftChanged(start, { ...start, title: 'Lauf' })).toBe(true);
  expect(draftChanged(start, { ...start, rudel_ids: [] })).toBe(true);
  expect(draftChanged(start, { ...start, repeat: { kind: 'weekly', days: [] } })).toBe(true);
  expect(draftChanged({ on: false }, { on: true })).toBe(true);
});
