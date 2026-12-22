/**
 * Prüfung eines Datensatzes gegen das Schema seiner Sammlung, gleich wie `clubforge/plugins/record_schema.py: validate`.
 * Die App prüft damit vor dem Absenden; entscheiden tut der Server. Beide Seiten lesen dieselben Fälle
 * (`server/tests/plugin_records/cases.json`), eine Regel ändert sich also nur gemeinsam.
 *
 * Das Schema selbst hat der Server bei der Installation geprüft (`check_schema`). Einzige Abweichung: Bei `date-time`
 * nimmt Python auch seltene ISO-Formen an (Wochentage, ohne Bindestriche), die App nur die übliche.
 */
export const RECORD_FORMATS = ['date', 'date-time', 'uuid', 'uri'] as const;
export type RecordType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';

export interface RecordSchema {
  type?: RecordType | (RecordType | 'null')[];
  title?: string;
  description?: string;
  enum?: (string | number)[];
  properties?: Record<string, RecordSchema>;
  required?: string[];
  additionalProperties?: false;
  items?: RecordSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  format?: (typeof RECORD_FORMATS)[number];
  minimum?: number;
  maximum?: number;
}

export type RecordIssueCode =
  | 'not_json'
  | 'too_large'
  | 'text'
  | 'chars'
  | 'length'
  | 'format'
  | 'choice'
  | 'number'
  | 'integer'
  | 'range'
  | 'boolean'
  | 'list'
  | 'items'
  | 'object'
  | 'required'
  | 'unknown';
export interface RecordIssue {
  /** Pfad wie `/groesse/0`; leer für das Ganze */
  path: string;
  code: RecordIssueCode;
}

export const MAX_RECORD_TEXT = 10_000;
const MAX_ITEMS = 500;
const MAX_NUMBER = Number.MAX_SAFE_INTEGER;
const MAX_ISSUES = 20;
/** Grenze einer Sammlung mit `sync: true` (`extension_record`) und einer nur online (`plugin_record`) */
export const SYNC_BYTES = 16_384;
export const ONLINE_BYTES = 65_536;

/** Mit `u` trifft das nur einzelne Surrogate, keine Paare; NUL und sie nimmt Postgres in jsonb nicht an */
const LONE_SURROGATE = /[\ud800-\udfff]/u;
/** Was Python `isspace` nennt; `\s` weicht davon ab */
const SPACE = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

/** (Typ, darf null sein); ohne `type` gilt mit `enum` Text. */
export function recordType(schema: RecordSchema): { type: RecordType | null; nullable: boolean } {
  const t = schema.type ?? (schema.enum ? 'string' : undefined);
  if (Array.isArray(t)) return { type: t.find((x): x is RecordType => x !== 'null') ?? null, nullable: t.includes('null') };
  return { type: t ?? null, nullable: false };
}

/** Nur Werte, die JSON unverändert überträgt: `JSON.stringify` ließe `undefined` weg und machte aus NaN `null`. */
function isJson(v: unknown): boolean {
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'string') return !LONE_SURROGATE.test(v);
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(isJson);
  return typeof v === 'object' && Object.entries(v).every(([k, x]) => !LONE_SURROGATE.test(k) && isJson(x));
}

function utf8Length(s: string): number {
  let n = 0;
  for (const c of s) {
    const p = c.codePointAt(0)!;
    n += p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Größe als JSON in UTF-8; null bei allem, was kein sauberes JSON ist (auch Zyklen und zu tiefe Werte). */
function jsonBytes(v: unknown): number | null {
  try {
    return isJson(v) ? utf8Length(JSON.stringify(v)) : null;
  } catch {
    return null;
  }
}

function validDay(y: number, m: number, d: number): boolean {
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

function isHttps(v: string): boolean {
  const m = /^[\x00-\x20]*https:\/\/([^/?#]*)/i.exec(v);
  if (!m || SPACE.test(v)) return false;
  const at = m[1].lastIndexOf('@');
  const user = at < 0 ? '' : m[1].slice(0, at);
  const host = m[1].slice(at + 1);
  if (user.replace(':', '')) return false;
  if (/[[\]]/.test(m[1])) return /^\[[0-9a-f:.]+\](:[^[\]]*)?$/i.test(host);
  // Zeichen, die erst nach der Normalisierung zu Trennern werden, täuschen einen anderen Host vor
  const plain = m[1].replace(/[@:#?]/g, '');
  const normal = plain.normalize('NFKC');
  return !!host.split(':')[0] && (normal === plain || !/[/?#@:]/.test(normal));
}

function formatOk(format: string, v: string): boolean {
  if (format === 'uuid') return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
  if (format === 'uri') return isHttps(v);
  const day = /^(\d{4})-(\d\d)-(\d\d)/.exec(v);
  if (!day || !validDay(+day[1], +day[2], +day[3])) return false;
  const rest = v.slice(10);
  // mit Zeitzone, damit der Zeitpunkt eindeutig ist
  return format === 'date' ? rest === '' : /^T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d([.,]\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(rest);
}

/** Wert prüfen; leere Liste heißt gültig, höchstens 20 Einträge. */
export function validateRecord(schema: RecordSchema, value: unknown, maxBytes: number = ONLINE_BYTES): RecordIssue[] {
  const size = jsonBytes(value);
  if (size === null) return [{ path: '', code: 'not_json' }];
  if (size > maxBytes) return [{ path: '', code: 'too_large' }];
  const issues: RecordIssue[] = [];
  check(schema, value, '', issues);
  return issues.slice(0, MAX_ISSUES);
}

function check(schema: RecordSchema, v: unknown, path: string, issues: RecordIssue[]): void {
  const { type, nullable } = recordType(schema);
  if (issues.length >= MAX_ISSUES || (v === null && nullable)) return;
  const bad = (code: RecordIssueCode, at = '') => void issues.push({ path: path + at, code });

  if (type === 'string') {
    if (typeof v !== 'string') return bad('text');
    if (v.includes('\0')) return bad('chars');
    const length = [...v].length;
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? MAX_RECORD_TEXT)) return bad('length');
    if (schema.format && !formatOk(schema.format, v)) return bad('format');
    if (schema.enum && !schema.enum.includes(v)) bad('choice');
  } else if (type === 'number' || type === 'integer') {
    if (typeof v !== 'number') return bad('number');
    if (type === 'integer' && !Number.isInteger(v)) return bad('integer');
    if (v < Math.max(schema.minimum ?? -MAX_NUMBER, -MAX_NUMBER) || v > (schema.maximum ?? MAX_NUMBER)) return bad('range');
    if (schema.enum && !schema.enum.includes(v)) bad('choice');
  } else if (type === 'boolean') {
    if (typeof v !== 'boolean') bad('boolean');
  } else if (type === 'array') {
    if (!Array.isArray(v)) return bad('list');
    if (v.length < (schema.minItems ?? 0) || v.length > (schema.maxItems ?? MAX_ITEMS)) return bad('items');
    v.forEach((x, i) => check(schema.items ?? {}, x, `${path}/${i}`, issues));
  } else {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('object');
    const fields = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!Object.hasOwn(v, name)) bad('required', `/${name}`);
    for (const [name, x] of Object.entries(v)) {
      // der Name kommt aus der Eingabe, deshalb nur gekürzt zurückgeben
      if (!Object.hasOwn(fields, name)) bad('unknown', `/${[...name].slice(0, 60).join('')}`);
      else check(fields[name], x, `${path}/${name}`, issues);
    }
  }
}
