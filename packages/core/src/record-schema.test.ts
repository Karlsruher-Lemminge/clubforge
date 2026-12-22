/** Dieselben Fälle wie `server/tests/test_plugin_record_cases.py`: App und Server müssen gleich urteilen. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { type RecordIssueCode, type RecordSchema, SYNC_BYTES, validateRecord } from './record-schema';

const { schemas, cases } = JSON.parse(readFileSync(new URL('../../../server/tests/plugin_records/cases.json', import.meta.url), 'utf8')) as {
  schemas: Record<string, RecordSchema>;
  cases: { name: string; schema: string; value: unknown; issues: [string, string][]; max_bytes?: number }[];
};

const MESSAGE: Record<RecordIssueCode, string> = {
  not_json: 'Der Datensatz ist kein gültiges JSON',
  too_large: 'Der Datensatz ist zu groß',
  text: 'Hier fehlt ein Text',
  chars: 'Der Text enthält unzulässige Zeichen',
  length: 'Der Text ist zu kurz oder zu lang',
  format: 'Der Text hat nicht das verlangte Format',
  choice: 'Der Wert steht nicht zur Auswahl',
  number: 'Hier fehlt eine Zahl',
  integer: 'Hier fehlt eine ganze Zahl',
  range: 'Die Zahl liegt außerhalb des erlaubten Bereichs',
  boolean: 'Hier fehlt Ja oder Nein',
  list: 'Hier fehlt eine Liste',
  items: 'Die Liste hat zu wenige oder zu viele Einträge',
  object: 'Hier fehlt ein Objekt',
  required: 'Dieses Feld ist Pflicht',
  unknown: 'Dieses Feld gibt es nicht',
};

describe('validateRecord', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const got = validateRecord(schemas[c.schema], c.value, c.max_bytes).map((i) => [i.path, MESSAGE[i.code]]);
    expect(got.sort()).toEqual([...c.issues].sort());
  });

  it('Werte, die JSON nicht kennt', () => {
    const cycle: Record<string, unknown> = {};
    cycle.t = cycle;
    let deep: unknown = [];
    for (let i = 0; i < 100_000; i++) deep = [deep];
    for (const bad of [cycle, { t: deep }, { n: NaN }, { n: Infinity }, { t: undefined }, { t: () => 1 }, undefined])
      expect(validateRecord(schemas.alle, bad)).toEqual([{ path: '', code: 'not_json' }]);
  });

  it('begrenzt Größe und Zahl der Fehler', () => {
    expect(validateRecord(schemas.text, { a: 'ä'.repeat(9000) }, SYNC_BYTES)).toEqual([{ path: '', code: 'too_large' }]);
    expect(validateRecord(schemas.text, { a: 'ä'.repeat(9000) })).toEqual([]);
    const list: RecordSchema = { type: 'object', properties: { a: { type: 'array', items: { type: 'integer' } } } };
    expect(validateRecord(list, { a: Array(500).fill('x') })).toHaveLength(20);
  });
});
