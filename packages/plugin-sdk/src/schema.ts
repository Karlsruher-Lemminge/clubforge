/**
 * Kleine Schemas für die Nachrichten der Brücke: ein JSON-Schema als Daten (daraus entsteht die Referenz) und der Typ
 * dazu. Bewusst ohne Bibliothek, weil das SDK als einzelne Module in jedem Plugin-Paket liegt.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'binary';
  description?: string;
  nullable?: boolean;
  enum?: readonly string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  maxItems?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  /** Nur bei `binary` */
  maxBytes?: number;
}

/** Schema mit dem Typ, den es beschreibt (`_type` gibt es nur für den Compiler) */
export interface Schema<T> {
  readonly json: JsonSchema;
  readonly _type?: T;
}
export type Infer<S> = S extends Schema<infer T> ? T : never;

type Shape = Record<string, Schema<unknown>>;
type Infers<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

export const s = {
  string: (max: number, opts: { min?: number; pattern?: string } = {}): Schema<string> => ({
    json: { type: 'string', maxLength: max, minLength: opts.min ?? 0, ...(opts.pattern ? { pattern: opts.pattern } : {}) },
  }),
  integer: (minimum: number, maximum: number): Schema<number> => ({ json: { type: 'integer', minimum, maximum } }),
  number: (): Schema<number> => ({ json: { type: 'number' } }),
  boolean: (): Schema<boolean> => ({ json: { type: 'boolean' } }),
  oneOf: <const T extends string>(values: readonly T[]): Schema<T> => ({ json: { type: 'string', enum: values } }),
  nullable: <T>(inner: Schema<T>): Schema<T | null> => ({ json: { ...inner.json, nullable: true } }),
  array: <T>(items: Schema<T>, maxItems: number): Schema<T[]> => ({ json: { type: 'array', items: items.json, maxItems } }),
  /** Inhalt einer Datei als `ArrayBuffer`; geht nur als eigener Parameter, nie in einem Objekt darin */
  binary: (maxBytes: number): Schema<ArrayBuffer> => ({ json: { type: 'binary', maxBytes } }),
  /** Beliebiges JSON-Objekt; Form und Größe prüft der Server gegen das Schema der Sammlung bzw. den Command */
  data: (): Schema<{ [key: string]: Json }> => ({ json: { type: 'object' } }),
  object: <R extends Shape, O extends Shape = Record<never, never>>(required: R, optional?: O): Schema<Infers<R> & Partial<Infers<O>>> => ({
    json: {
      type: 'object',
      properties: Object.fromEntries(Object.entries({ ...required, ...optional }).map(([k, v]) => [k, v.json])),
      required: Object.keys(required),
    },
  }),
};

export const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  // auch Objekte aus einem anderen Fenster (eigenes Object.prototype)
  return proto === null || Object.getPrototypeOf(proto) === null;
};

/** Grenzen einer Nachricht. `NODES` begrenzt auch mehrfach verwiesene Teile: structured clone erhält Verweise und
 * Zyklen, ein Baum daraus kann exponentiell groß sein. */
export const MAX_DEPTH = 16;
export const MAX_NODES = 20_000;
export const MAX_CHARS = 256_000;

/** Reines JSON innerhalb der Grenzen? Sonst der Grund. Ein `ArrayBuffer` darf nur direkt in einem Feld der obersten Ebene
 * stehen: Tiefer sähe ihn `schemaProblem` bei freiem JSON nicht, und als JSON verschwände er still. */
export function plainProblem(value: unknown): string | null {
  let nodes = 0;
  let chars = 0;
  const walk = (v: unknown, depth: number): string | null => {
    if (++nodes > MAX_NODES) return 'zu viele Werte';
    if (depth > MAX_DEPTH) return 'zu tief verschachtelt';
    if (v === null || typeof v === 'boolean') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? null : 'keine endliche Zahl';
    if (typeof v === 'string') return (chars += v.length) > MAX_CHARS ? 'zu groß' : null;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const p = walk(v[i], depth + 1);
        if (p) return p;
      }
      return null;
    }
    if (depth === 1 && v instanceof ArrayBuffer) return null;
    if (!isPlainObject(v)) return 'kein reines JSON';
    for (const key of Object.keys(v)) {
      if (key === '__proto__') return 'unzulässiger Name';
      if ((chars += key.length) > MAX_CHARS) return 'zu groß';
      if (v[key] === undefined) continue;
      const p = walk(v[key], depth + 1);
      if (p) return p;
    }
    return null;
  };
  return walk(value, 0);
}

/** Wert gegen das Schema prüfen; null oder „Pfad: Grund“. `strict` lehnt unbekannte Felder ab (Anfragen). Antworten
 * dürfen mehr enthalten, weil Version 1 nur ergänzt wird. */
export function schemaProblem(schema: JsonSchema, value: unknown, strict: boolean, path = ''): string | null {
  const fail = (why: string) => `${path || '/'}: ${why}`;
  if (value === null) return schema.nullable ? null : fail('fehlt');
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') return fail('kein Text');
      if (schema.enum && !schema.enum.includes(value)) return fail('unbekannter Wert');
      if (value.length > (schema.maxLength ?? Infinity) || value.length < (schema.minLength ?? 0)) return fail('Länge');
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) return fail('Form');
      return null;
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) return fail('keine Zahl');
      if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) return fail('Bereich');
      return null;
    case 'binary':
      if (!(value instanceof ArrayBuffer)) return fail('kein ArrayBuffer');
      return value.byteLength === 0 || value.byteLength > (schema.maxBytes ?? 0) ? fail('Länge') : null;
    case 'boolean':
      return typeof value === 'boolean' ? null : fail('kein Ja/Nein');
    case 'array': {
      if (!Array.isArray(value)) return fail('keine Liste');
      if (value.length > (schema.maxItems ?? Infinity)) return fail('zu viele Einträge');
      for (let i = 0; i < value.length; i++) {
        const p = schemaProblem(schema.items ?? {}, value[i], strict, `${path}/${i}`);
        if (p) return p;
      }
      return null;
    }
    case 'object': {
      if (!isPlainObject(value)) return fail('kein Objekt');
      const props = schema.properties;
      if (!props) return null;
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key) || value[key] === undefined) return `${path}/${key}: fehlt`;
      for (const key of Object.keys(value)) {
        if (value[key] === undefined) continue;
        if (!Object.hasOwn(props, key)) {
          if (strict) return `${path}/${key}: unbekanntes Feld`;
          continue;
        }
        const p = schemaProblem(props[key], value[key], strict, `${path}/${key}`);
        if (p) return p;
      }
      return null;
    }
    default:
      return null;
  }
}
