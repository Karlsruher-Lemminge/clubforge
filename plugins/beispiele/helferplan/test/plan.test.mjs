import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { copyYear, daysBetween, DECLINE_DAYS, firstYear, KINDS, ofYear, status, years } from '../plugin/plan.js';
import { TEXTE } from '../plugin/texte.js';

const ev = (id, data) => ({ id, data: { titel: id, jahr: 2027, art: 'intern', ...KINDS.intern, ...data } });
const entry = (veranstaltung, aufgabe, more = {}) => ({ data: { veranstaltung, aufgabe }, mine: false, ...more });

test('Reihenfolge: nach Tag, offene am Ende nach Namen, nur das gewählte Jahr', () => {
  const list = [ev('Z', {}), ev('B', { tag: '2027-07-07' }), ev('A', {}), ev('C', { tag: '2027-03-13' }), ev('X', { jahr: 2028 })];
  assert.deepEqual(ofYear(list, 2027).map((e) => e.id), ['C', 'B', 'A', 'Z']);
});

test('Alle zählen mit; Hauptverantwortung zählt für sich', () => {
  const e = ev('a', { tag: '2027-07-07' });
  let s = status(e, [entry('a', 'lehrling'), entry('a', 'helfer'), entry('b', 'haupt')], '2027-05-01');
  assert.deepEqual([s.count, s.missing, s.leadMissing, s.leadFull, s.mine], [2, 0, true, false, null]);
  s = status(e, [entry('a', 'haupt', { mine: true })], '2027-05-01');
  assert.deepEqual([s.missing, s.leadMissing, s.leadFull, !!s.mine], [1, false, true, true]);
});

test('Austragen geht bis genau 14 Tage vorher, wie auf dem Server', () => {
  const e = ev('a', { tag: '2027-07-07' });
  assert.equal(status(e, [], '2027-06-23').closed, false);
  assert.equal(status(e, [], '2027-06-24').closed, true);
  assert.equal(status(ev('b', {}), [], '2027-06-24').closed, false);
  assert.equal(daysBetween('2027-03-20', '2027-04-03'), 14); // über die Zeitumstellung
});

test('Mehrtägiges ist erst nach dem letzten Tag vorbei', () => {
  const e = ev('a', { tag: '2027-07-07', bis_tag: '2027-07-09' });
  assert.deepEqual(['2027-07-09', '2027-07-10'].map((d) => status(e, [], d).past), [false, true]);
});

test('Zuerst das Jahr, in dem noch etwas ansteht', () => {
  const old = ev('a', { tag: '2027-03-13' });
  assert.equal(firstYear([], '2027-05-01'), 2027);
  assert.equal(firstYear([old], '2027-05-01'), 2027);
  assert.equal(firstYear([old, ev('b', { jahr: 2028 })], '2027-05-01'), 2028);
  assert.equal(firstYear([ev('b', { jahr: 2028 }), ev('c', {})], '2027-05-01'), 2027);
  assert.deepEqual(years([ev('a', { jahr: 2026 })], '2027-05-01'), [2026, 2027, 2028]);
});

test('Ins neue Jahr: ohne Tag, Rest bleibt', () => {
  const [a, b] = copyYear([ev('a', { tag: '2027-07-07', bis_tag: '2027-07-08', beginn: '17:00', ort: 'Wald' }), ev('b', { zeitraum: 'Juni' })], 2027, () => 'Juli');
  assert.deepEqual(a, { titel: 'a', jahr: 2028, art: 'intern', helfer: 2, haupt: 1, beginn: '17:00', ort: 'Wald', zeitraum: 'Juli' });
  assert.equal(b.zeitraum, 'Juni');
});

test('Frist in Seite, Texten und Manifest ist dieselbe; Englisch hat jeden Text', () => {
  const m = JSON.parse(readFileSync(new URL('../plugin/clubforge-plugin.json', import.meta.url)));
  assert.equal(m.collections.veranstaltungen.link.decline_until_days, DECLINE_DAYS);
  for (const t of Object.values(TEXTE)) assert.ok(t.tooLate.includes(DECLINE_DAYS) && t.errors.decline_closed.includes(DECLINE_DAYS));
  const keys = (o) => Object.keys(o).sort();
  assert.deepEqual(keys(TEXTE['en']), keys(TEXTE['de']));
  assert.deepEqual(keys(TEXTE['en'].errors), keys(TEXTE['de'].errors));
});
