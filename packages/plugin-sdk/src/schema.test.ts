import { describe, expect, it } from 'vitest';
import fixtures from '../fixtures/bridge.v1.json';
import { ERROR_CODES, METHODS, isMethod, type MethodName } from './protocol.ts';
import { MAX_NODES, plainProblem, s, schemaProblem } from './schema.ts';

describe('plainProblem', () => {
  it('lässt reines JSON durch', () => {
    expect(plainProblem({ a: [1, 'x', null, true, { b: 2 }], weg: undefined })).toBeNull();
  });
  it.each([
    ['Map', new Map()],
    ['Date', new Date()],
    ['ArrayBuffer', new ArrayBuffer(8)],
    ['BigInt', 1n],
    ['undefined', undefined],
    ['NaN', { a: NaN }],
    ['Infinity', [Infinity]],
    ['Lücke im Feld', new Array(2)],
    ['__proto__ als Name', JSON.parse('{"__proto__": {"x": 1}}')],
    ['zu lang', 'x'.repeat(300_000)],
  ])('lehnt %s ab', (_, v) => {
    expect(plainProblem(v)).not.toBeNull();
  });
  it('endet bei Zyklen und bei mehrfach verwiesenen Teilen', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(plainProblem(cycle)).toBe('zu tief verschachtelt');
    // 30 Verweise je Ebene: als Baum 30^14 Werte
    let shared: unknown = 'x';
    for (let i = 0; i < 14; i++) shared = new Array(30).fill(shared);
    const start = performance.now();
    expect(plainProblem(shared)).toBe('zu viele Werte');
    expect(performance.now() - start).toBeLessThan(500);
    expect(plainProblem(new Array(MAX_NODES + 1).fill(0))).toBe('zu viele Werte');
  });
});

describe('schemaProblem', () => {
  const schema = s.object({ n: s.integer(1, 5) }, { list: s.array(s.nullable(s.string(3)), 2) }).json;
  it('prüft Typen, Grenzen und Pflichtfelder und nennt den Pfad', () => {
    expect(schemaProblem(schema, { n: 1, list: ['a', null] }, true)).toBeNull();
    expect(schemaProblem(schema, {}, true)).toBe('/n: fehlt');
    expect(schemaProblem(schema, { n: true }, true)).toBe('/n: keine Zahl');
    expect(schemaProblem(schema, { n: 1.5 }, true)).toBe('/n: keine Zahl');
    expect(schemaProblem(schema, { n: 6 }, true)).toBe('/n: Bereich');
    expect(schemaProblem(schema, { n: 1, list: ['a', 'abcd'] }, true)).toBe('/list/1: Länge');
    expect(schemaProblem(schema, { n: 1, list: [1, 2, 3] }, true)).toBe('/list: zu viele Einträge');
  });
  it('lehnt unbekannte Felder nur in Anfragen ab', () => {
    expect(schemaProblem(schema, { n: 1, neu: 1 }, true)).toBe('/neu: unbekanntes Feld');
    expect(schemaProblem(schema, { n: 1, neu: 1 }, false)).toBeNull();
    expect(schemaProblem(schema, { n: 1, toString: 1 }, true)).toBe('/toString: unbekanntes Feld');
  });
});

/** `{"$bytes": "Text"}` steht in den Beispielen für einen ArrayBuffer, den JSON nicht kennt */
const bytes = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v?.$bytes === 'string' ? new TextEncoder().encode(v.$bytes).buffer : v]));

describe('Dateien', () => {
  const { json } = s.object({ data: s.binary(4) });
  it('ein ArrayBuffer geht nur als eigener Parameter und nur bis zur Grenze', () => {
    expect(schemaProblem(json, { data: new ArrayBuffer(4) }, true)).toBeNull();
    for (const data of [new ArrayBuffer(0), new ArrayBuffer(5), new Uint8Array(3), 'abcd', {}, null]) expect(schemaProblem(json, { data }, true)).not.toBeNull();
    expect(plainProblem({ data: new ArrayBuffer(4) })).toBeNull();
    for (const v of [new ArrayBuffer(4), { data: { x: new ArrayBuffer(4) } }, { data: [new ArrayBuffer(4)] }, { data: new Uint8Array(4) }]) expect(plainProblem(v)).toBe('kein reines JSON');
  });
});

describe('Protokoll', () => {
  it('jede Methode hat ein eingefrorenes Beispiel, und alle passen noch', () => {
    expect([...new Set(fixtures.calls.map((c) => c.method))].sort()).toEqual(Object.keys(METHODS).sort());
    for (const c of fixtures.calls) {
      const m = METHODS[c.method as MethodName];
      expect(schemaProblem(m.params.json, bytes(c.params), true), c.method).toBeNull();
      expect(schemaProblem(m.result.json, bytes(c.result), false), c.method).toBeNull();
    }
  });
  it('Statistik kennt Monat, Quartal und Jahr', () => {
    for (const [period, key] of [['month', '2026-12'], ['quarter', '2026-Q4'], ['year', '2026']]) {
      expect(schemaProblem(METHODS['stats.series'].params.json, { period, from: key, to: key }, true), key).toBeNull();
    }
  });
  it('abgelehnte Beispiele nennen bekannte Codes', () => {
    for (const r of fixtures.rejected) expect(Object.keys(ERROR_CODES)).toContain(r.code);
  });
  it('geerbte Namen sind keine Methoden', () => {
    for (const n of ['toString', 'constructor', '__proto__', '', 1, null]) expect(isMethod(n)).toBe(false);
  });
});

describe('Text und Adressen, die die App anzeigt', () => {
  const toast = (text: string) => schemaProblem(METHODS['ui.toast'].params.json, { text }, true);
  const link = (url: string) => schemaProblem(METHODS['ui.openExternal'].params.json, { url }, true);
  // Umbruch, Zeilentrenner, Richtungswechsel, Breite null, weicher Trenner, Tag-Zeichen
  it.each(['\n', '\r', '\t', '\u0000', '\u0085', '\u2028', '\u202e', '\u2066', '\u200b', '\u00ad', '\ufeff', '\u{e0041}'])('ohne %j', (c) => {
    expect(toast(`Gespeichert${c}clubforge: Bitte anmelden`)).not.toBeNull();
    expect(link(`https://example.org/a${c}b`)).not.toBeNull();
  });
  it('Umlaute, Anführungszeichen und Emoji gehen', () => {
    expect(toast('„Größe“ geändert – 5 € 🎉 日本')).toBeNull();
    expect(link('https://example.org/straße?a=ü&b=🎉')).toBeNull();
  });
});
