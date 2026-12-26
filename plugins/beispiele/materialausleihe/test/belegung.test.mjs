import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addDays, between, free, nextFree } from '../plugin/belegung.js';

const today = '2027-05-06';
const loan = (von, bis) => ({ von, bis });

test('Tage über Monatsende und Zeitumstellung', () => {
  assert.equal(addDays('2027-03-27', 2), '2027-03-29');
  assert.equal(addDays('2027-12-31', 1), '2028-01-01');
  assert.equal(between('2027-03-27', '2027-03-29'), 2);
});

test('Es zählt der vollste Tag, nicht die Zahl der Ausleihen', () => {
  const loans = [loan('2027-05-07', '2027-05-07'), loan('2027-05-08', '2027-05-08')];
  assert.equal(free(2, loans, '2027-05-07', '2027-05-08', today), 1);
  assert.equal(free(1, loans, '2027-05-07', '2027-05-07', today), 0);
  assert.equal(free(1, loans, '2027-05-09', '2027-05-09', today), 1);
});

test('Der letzte Tag gehört dazu', () => {
  assert.equal(free(1, [loan('2027-05-07', '2027-05-09')], '2027-05-09', '2027-05-10', today), 0);
});

test('Überfälliges fehlt noch heute, morgen nicht mehr', () => {
  const late = [loan('2027-05-01', '2027-05-04')];
  assert.equal(free(1, late, today, today, today), 0);
  assert.equal(free(1, late, '2027-05-07', '2027-05-07', today), 1);
});

test('Nächster freier Zeitraum in gleicher Länge', () => {
  const loans = [loan('2027-05-06', '2027-05-07'), loan('2027-05-09', '2027-05-09')];
  assert.equal(nextFree(1, loans, '2027-05-06', '2027-05-06', today, 10), '2027-05-08');
  assert.equal(nextFree(1, loans, '2027-05-06', '2027-05-07', today, 10), '2027-05-10');
  assert.equal(nextFree(1, loans, '2027-05-06', '2027-05-07', today, 3), null);
});
