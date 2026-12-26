/**
 * Bausteine `ui.form` und `ui.table` aus dem Manifest eines Plugins (Entwurf Plugin-System § 4.3), gespiegelt aus
 * `clubforge/plugins/manifest.py` (`FormBlock`, `TableBlock`). Der Server hat das Manifest geprüft; hier fällt nur weg,
 * was diese Fassung der App nicht vollständig zeigen kann.
 *
 * Ein Formular hält seine Eingaben als Text je Feld (`FormValues`), auch Ja/Nein und Auswahl: So sind Entwurf und
 * Zwischenstände („2,“) einfach. Erst `formRecord` macht daraus den Datensatz.
 */
import type { AbstractPowerSyncDatabase, Transaction } from '@powersync/common';

import { dateLocale } from './format';
import { type Locale, type Msg, msg, translate } from './i18n';
import { type RecordSchema, type RecordIssue, MAX_RECORD_TEXT, ONLINE_BYTES, recordType, SYNC_BYTES, validateRecord } from './record-schema';
import { fmtDateValue, isDateValue } from './wallclock';

export interface PluginText {
  de: string;
  en?: string;
}
export const FORM_KINDS = ['text', 'multiline', 'number', 'date', 'select', 'boolean', 'member'] as const;
export type FormKind = (typeof FORM_KINDS)[number];

export interface PluginOption {
  value: string;
  label: PluginText;
}
export interface PluginFormField {
  field: string;
  label: PluginText;
  kind: FormKind;
  help?: PluginText;
  options?: PluginOption[];
}
export interface PluginFormBlock {
  id: string;
  type: 'ui.form';
  title: PluginText;
  text?: PluginText;
  collection: string;
  fields: PluginFormField[];
  submit?: PluginText;
}
export interface PluginTableBlock {
  id: string;
  type: 'ui.table';
  title: PluginText;
  collection: string;
  columns: { field: string; label: PluginText }[];
}
export type PluginBlock = PluginFormBlock | PluginTableBlock;

export type PluginOwnerType = 'club' | 'rudel' | 'event' | 'occurrence' | 'member';
/** Woran ein Datensatz hängt; `id` fehlt genau bei `club`. */
export interface PluginOwner {
  type: PluginOwnerType;
  id: string | null;
}
export interface PluginCollection {
  schema: RecordSchema;
  owner: PluginOwnerType;
  /** true: offline über `ext.submit`; false: nur online über REST, nie in der Warteschlange */
  sync?: boolean;
  /** Darf ich hier etwas anlegen? Vom Server für die angemeldete Person entschieden. */
  write?: boolean;
  /** Das Schreibrecht kommt aus einer Plugin-Rolle: Es ersetzt die Mitgliedschaft in der Gruppe, nie die Freigabe. */
  write_by_role?: boolean;
  /** Ohne Rolle schreibt nur, wer den Besitzer (Gruppe, Termin) bearbeiten darf. */
  write_needs_edit?: boolean;
}

export const pluginText = (t: PluginText, locale: Locale): string => (locale === 'en' && t.en) || t.de;

// ---------------------------------------------------------------- Lesen

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function text(v: unknown): PluginText | null {
  if (!isObj(v) || typeof v.de !== 'string' || !v.de) return null;
  return typeof v.en === 'string' && v.en ? { de: v.de, en: v.en } : { de: v.de };
}

/** Alle Einträge oder keiner: Ein Formular, dem still ein Feld fehlt, gäbe etwas anderes ab, als die Person glaubt. */
function all<T>(v: unknown, read: (x: unknown) => T | null): T[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out = v.map(read);
  return out.includes(null) ? null : (out as T[]);
}

function option(v: unknown): PluginOption | null {
  const label = isObj(v) ? text(v.label) : null;
  return isObj(v) && label && typeof v.value === 'string' ? { value: v.value, label } : null;
}

/** Block lesen; null bei anderen Typen, unbekannter Feldart oder fehlender Sammlung. */
export function parsePluginBlock(raw: unknown, collections: Record<string, PluginCollection>): PluginBlock | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || typeof raw.collection !== 'string' || !Object.hasOwn(collections, raw.collection)) return null;
  const { id, collection } = raw;
  const title = text(raw.title);
  const schema = collections[collection].schema;
  const known = (f: unknown): f is string => typeof f === 'string' && Object.hasOwn(schema.properties ?? {}, f);
  if (!title) return null;

  if (raw.type === 'ui.table') {
    const columns = all(raw.columns, (c) => {
      const label = isObj(c) ? text(c.label) : null;
      return isObj(c) && label && known(c.field) ? { field: c.field, label } : null;
    });
    return columns && { id, type: 'ui.table', title, collection, columns };
  }
  if (raw.type !== 'ui.form') return null;
  const fields = all(raw.fields, (f): PluginFormField | null => {
    if (!isObj(f) || !known(f.field)) return null;
    const label = text(f.label);
    const kind = FORM_KINDS.find((k) => k === f.kind);
    const options = kind === 'select' ? all(f.options, option) : null;
    if (!label || !kind || (kind === 'select' && !options)) return null;
    const help = text(f.help);
    return { field: f.field, label, kind, ...(help && { help }), ...(options && { options }) };
  });
  if (!fields || (schema.required ?? []).some((r) => !fields.some((f) => f.field === r))) return null;
  const intro = text(raw.text);
  const submit = text(raw.submit);
  return { id, type: 'ui.form', title, collection, fields, ...(intro && { text: intro }), ...(submit && { submit }) };
}

// ---------------------------------------------------------------- Formular

export type FormValues = Record<string, string>;

const property = (c: PluginCollection, field: string): RecordSchema => c.schema.properties?.[field] ?? {};

/** Muss die Person das Feld ausfüllen? Pflicht, aber `null` erlaubt, heißt: darf leer bleiben. */
export const fieldRequired = (c: PluginCollection, field: string): boolean =>
  !!c.schema.required?.includes(field) && !recordType(property(c, field)).nullable;

/** Kann die Zahl negativ sein (Tastatur am Handy)? */
export const fieldSigned = (c: PluginCollection, field: string): boolean => (property(c, field).minimum ?? -1) < 0;
export const fieldInteger = (c: PluginCollection, field: string): boolean => recordType(property(c, field)).type === 'integer';

/**
 * Zahl, wie Menschen sie tippen: Komma und Punkt gelten in beiden Sprachen. Nur wo das Zeichen auch Tausender trennen
 * könnte („1.000“ auf Deutsch), lieber nachfragen, als aus tausend eins zu machen.
 */
function parseNumber(s: string, locale: Locale): number | null {
  const v = s.replace(/^[−–]/, '-');
  if (!/^[+-]?\d+([.,]\d+)?$/.test(v)) return null;
  if ((locale === 'de' ? /^[+-]?[1-9]\d{0,2}\.\d{3}$/ : /^[+-]?[1-9]\d{0,2},\d{3}$/).test(v)) return null;
  return Number(v.replace(',', '.'));
}

/** Optionen sind im Manifest immer Text, das Schema kann Zahlen verlangen. */
function optionValue(schema: RecordSchema, value: string): string | number {
  return recordType(schema).type === 'string' ? value : Number(value);
}

export type FormResult =
  | { ok: true; data: Record<string, unknown> }
  /** Fehler je Feld in der Reihenfolge des Formulars; `general` betrifft das Ganze */
  | { ok: false; errors: Record<string, Msg>; general: Msg | null };

/** Eingaben in den Datensatz übersetzen und wie der Server prüfen. */
export function formRecord(block: PluginFormBlock, c: PluginCollection, values: FormValues, locale: Locale): FormResult {
  const data: Record<string, unknown> = {};
  const errors: Record<string, Msg> = {};
  for (const f of block.fields) {
    const raw = (values[f.field] ?? '').trim();
    const schema = property(c, f.field);
    if (!raw) {
      if (fieldRequired(c, f.field)) errors[f.field] = msg(f.kind === 'text' || f.kind === 'multiline' || f.kind === 'number' ? 'pluginBlocks.error.fill' : 'pluginBlocks.error.choose');
      else if (c.schema.required?.includes(f.field)) data[f.field] = null;
      continue;
    }
    if (f.kind === 'number') {
      const n = parseNumber(raw, locale);
      if (n === null) errors[f.field] = msg('pluginBlocks.error.number');
      else data[f.field] = n;
    } else if (f.kind === 'boolean') data[f.field] = raw === 'true';
    else if (f.kind !== 'select') data[f.field] = raw;
    else if (f.options?.some((o) => o.value === raw)) data[f.field] = optionValue(schema, raw);
    else errors[f.field] = msg('pluginBlocks.error.option');
  }
  let general: Msg | null = null;
  for (const issue of validateRecord(c.schema, data, c.sync ? SYNC_BYTES : ONLINE_BYTES)) {
    const field = issue.path.split('/')[1];
    if (!field) general = msg(issue.code === 'too_large' ? 'pluginBlocks.error.tooLarge' : 'pluginBlocks.error.invalid');
    else errors[field] ??= issueText(property(c, field), issue, data[field], locale);
  }
  const failed = block.fields.filter((f) => errors[f.field]);
  if (!failed.length && !general) return { ok: true, data };
  return { ok: false, errors: Object.fromEntries(failed.map((f) => [f.field, errors[f.field]])), general };
}

function issueText(schema: RecordSchema, issue: RecordIssue, value: unknown, locale: Locale): Msg {
  if (issue.code === 'length' && typeof value === 'string') {
    const now = [...value].length;
    const max = schema.maxLength ?? MAX_RECORD_TEXT;
    return now > max ? msg('pluginBlocks.error.long', { count: max, now }) : msg('pluginBlocks.error.short', { count: schema.minLength ?? 0 });
  }
  if (issue.code === 'range' && typeof value === 'number') {
    const { minimum, maximum } = schema;
    const min = minimum === undefined ? '' : fmtNumber(minimum, locale);
    const max = maximum === undefined ? '' : fmtNumber(maximum, locale);
    if (min && max) return msg('pluginBlocks.error.between', { min, max });
    if (min && value < minimum!) return msg('pluginBlocks.error.min', { min });
    if (max && value > maximum!) return msg('pluginBlocks.error.max', { max });
  }
  if (issue.code === 'integer') return msg('pluginBlocks.error.integer');
  if (issue.code === 'choice') return msg('pluginBlocks.error.option');
  if (issue.code === 'format' && schema.format === 'date') return msg('pluginBlocks.error.date');
  if (issue.code === 'format' && schema.format === 'uri') return msg('pluginBlocks.error.uri');
  return msg('pluginBlocks.error.invalid');
}

// ---------------------------------------------------------------- Entwurf

export interface PluginDraft {
  values: FormValues;
  /** Der Server hat die Einsendung abgelehnt, die Eingaben sind wieder da */
  rejected: { code: string | null; detail: string | null } | null;
}

/** Nur Felder und Auswahlen, die das Formular noch kennt: Ein Update des Plugins kann es geändert haben. */
export function knownValues(block: PluginFormBlock, raw: unknown): FormValues {
  const out: FormValues = {};
  for (const f of block.fields) {
    const v = isObj(raw) && Object.hasOwn(raw, f.field) ? raw[f.field] : null;
    if (typeof v === 'string' && v && (!f.options || f.options.some((o) => o.value === v))) out[f.field] = v;
  }
  return out;
}

/** Inhalt einer Zeile in `draft`: was gerade im Formular steht und was abgeschickt, aber noch nicht beantwortet ist. */
export interface StoredPluginDraft {
  values: FormValues;
  sent: { command: string; values: FormValues }[];
}

type DraftTx = Pick<Transaction, 'getOptional' | 'execute'>;

export async function readPluginDraft(tx: DraftTx, id: string): Promise<StoredPluginDraft> {
  const row = await tx.getOptional<{ body: string }>('SELECT body FROM draft WHERE id = ?', [id]);
  let body: unknown = null;
  try {
    body = row && JSON.parse(row.body);
  } catch {
    // Unlesbar zählt wie leer
  }
  const values = (v: unknown) => (isObj(v) ? (v as FormValues) : {});
  const sent = isObj(body) && Array.isArray(body.sent) ? body.sent : [];
  return {
    values: values(isObj(body) ? body.values : null),
    sent: sent.flatMap((s: unknown) => (isObj(s) && typeof s.command === 'string' ? [{ command: s.command, values: values(s.values) }] : [])),
  };
}

export async function writePluginDraft(tx: DraftTx, id: string, draft: StoredPluginDraft) {
  await tx.execute('DELETE FROM draft WHERE id = ?', [id]);
  if (Object.keys(draft.values).length || draft.sent.length)
    await tx.execute('INSERT INTO draft (id, body, updated_at) VALUES (?, ?, ?)', [id, JSON.stringify(draft), new Date().toISOString()]);
}

/**
 * Entwurf einer Sammlung mit `sync: true` aus der lokalen Datenbank. Angenommene Einsendungen fallen dabei weg. Eine
 * abgelehnte kommt ins Formular zurück, sobald es leer ist: Wer schon den nächsten Eintrag schreibt, behält ihn, und die
 * abgelehnte wartet, bis er abgeschickt oder verworfen ist.
 */
export async function loadPluginDraft(db: AbstractPowerSyncDatabase, id: string, block: PluginFormBlock): Promise<PluginDraft | null> {
  return db.writeTransaction(async (tx) => {
    const stored = await readPluginDraft(tx, id);
    let values = knownValues(block, stored.values);
    let rejected: PluginDraft['rejected'] = null;
    const sent: StoredPluginDraft['sent'] = [];
    for (const s of stored.sent) {
      const pending = await tx.getOptional('SELECT id FROM pending_command WHERE id = ? AND settled IS NULL', [s.command]);
      const result = pending ? null : await tx.getOptional<{ ok: number; code: string | null; detail: string | null }>('SELECT ok, code, detail FROM command_result WHERE id = ?', [s.command]);
      if (!pending && (!result || result.ok)) continue;
      const back = knownValues(block, s.values);
      if (result && !Object.keys(values).length && Object.keys(back).length) {
        values = back;
        rejected = { code: result.code, detail: result.detail };
      } else sent.push(s);
    }
    if (rejected || sent.length !== stored.sent.length || !Object.keys(values).length) await writePluginDraft(tx, id, { values, sent });
    return Object.keys(values).length ? { values, rejected } : null;
  });
}

// ---------------------------------------------------------------- REST

/**
 * Datensätze einer Sammlung über REST (Schnittstellen § 4). `ids=member`: Die App bekommt und sendet Mitglieds-IDs; ohne
 * den Parameter gälten die Kennungen des Plugins. `member` ohne ID heißt „ich selbst“.
 */
export function pluginRecordsUrl(plugin: string, collection: string, list?: { limit: number; owner?: PluginOwner; cursor?: string | null }): string {
  const q = ['ids=member'];
  if (list) {
    q.push(`limit=${list.limit}`);
    if (list.owner) q.push(`owner_type=${list.owner.type}`);
    if (list.owner?.id && list.owner.type !== 'club' && list.owner.type !== 'member') q.push(`owner_id=${encodeURIComponent(list.owner.id)}`);
    if (list.cursor) q.push(`cursor=${encodeURIComponent(list.cursor)}`);
  }
  return `/api/v1/plugins/${encodeURIComponent(plugin)}/records/${encodeURIComponent(collection)}?${q.join('&')}`;
}

/**
 * Löschen über REST. Nur mit `ids=member` erkennt der Server die App: Sonst antwortet er bei Eigenem wie bei Fremdem mit
 * `404 not_found`, und das heißt hier „schon weg“.
 */
export const pluginRecordUrl = (plugin: string, collection: string, id: string): string =>
  `/api/v1/plugins/${encodeURIComponent(plugin)}/records/${encodeURIComponent(collection)}/${encodeURIComponent(id)}?ids=member`;

// ---------------------------------------------------------------- Tabelle

export interface PluginRow {
  id: string;
  /** Selbst angelegt: Das genügt zum Löschen, außer an Privatem, und das zeigt die App nicht. */
  mine: boolean;
  data: Record<string, unknown>;
}

/** Zeilen aus dem Sync (`data` als JSON-Text) oder von der API; Unlesbares fällt weg. */
export function pluginRows(rows: { id: string; data: unknown; mine?: unknown }[]): PluginRow[] {
  return rows.flatMap((r) => {
    try {
      const data: unknown = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      return isObj(data) ? [{ id: r.id, data, mine: !!r.mine }] : [];
    } catch {
      return [];
    }
  });
}

export interface PluginColumn {
  field: string;
  label: PluginText;
  schema: RecordSchema;
  /** Aus einem Formular derselben Sammlung: die Tabelle selbst nennt nur Feld und Überschrift */
  options?: PluginOption[];
  member?: boolean;
}

export function pluginColumns(table: PluginTableBlock, c: PluginCollection, blocks: PluginBlock[]): PluginColumn[] {
  const fields = blocks.flatMap((b) => (b.type === 'ui.form' && b.collection === table.collection ? b.fields : []));
  return table.columns.map(({ field, label }) => {
    const same = fields.filter((f) => f.field === field);
    const options = same.find((f) => f.options)?.options;
    return { field, label, schema: property(c, field), ...(options && { options }), ...(same.some((f) => f.kind === 'member') && { member: true }) };
  });
}

export interface CellContext {
  locale: Locale;
  /** Anzeigename je Mitglieds-ID */
  names: ReadonlyMap<string, string>;
}
export interface PluginCell {
  /** leer, wenn nichts angegeben ist */
  text: string;
  /** Wonach sortiert wird; null steht immer am Ende */
  sort: string | number | null;
}

function fmtNumber(v: number, locale: Locale): string {
  // Ohne Trennung unter 10.000, sonst würde aus dem Jahr 2026 „2.026“
  return new Intl.NumberFormat(dateLocale(locale), { maximumFractionDigits: 20, useGrouping: Math.abs(v) >= 10_000 }).format(v);
}

/** Wert als Text. Was nicht (mehr) zum Schema passt, erscheint roh, statt zu verschwinden. */
export function pluginCell(col: PluginColumn, v: unknown, ctx: CellContext): PluginCell {
  if (v === null || v === undefined || v === '') return { text: '', sort: null };
  const options = col.options ?? [];
  const at = options.findIndex((o) => optionValue(col.schema, o.value) === v);
  if (at >= 0) return { text: pluginText(options[at].label, ctx.locale), sort: at };
  if (typeof v === 'number') return { text: fmtNumber(v, ctx.locale), sort: v };
  if (typeof v === 'boolean') return { text: translate(ctx.locale, v ? 'pluginBlocks.yes' : 'pluginBlocks.no'), sort: Number(v) };
  if (Array.isArray(v)) {
    const parts = v.map((x) => pluginCell({ ...col, schema: col.schema.items ?? {} }, x, ctx).text).join(', ');
    return { text: parts, sort: parts || null };
  }
  if (typeof v !== 'string') return { text: JSON.stringify(v), sort: null };
  if (col.member) {
    const name = ctx.names.get(v);
    return { text: name ?? translate(ctx.locale, 'pluginBlocks.table.unknownMember'), sort: name ?? null };
  }
  if (col.schema.format === 'date' && isDateValue(v)) return { text: fmtDateValue(v, dateLocale(ctx.locale)), sort: v };
  if (col.schema.format === 'date-time' && !Number.isNaN(Date.parse(v))) {
    const at = new Date(v);
    return { text: new Intl.DateTimeFormat(dateLocale(ctx.locale), { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(at), sort: at.getTime() };
  }
  const order = col.schema.enum?.indexOf(v) ?? -1;
  return { text: v, sort: order >= 0 ? order : v };
}

export interface PluginSort {
  field: string;
  dir: 'asc' | 'desc';
}

/** Ohne `sort` bleibt die Reihenfolge der Quelle; gleiche Werte behalten sie immer. */
export function sortPluginRows(rows: PluginRow[], columns: PluginColumn[], sort: PluginSort | null, ctx: CellContext): PluginRow[] {
  const col = columns.find((c) => c.field === sort?.field);
  if (!sort || !col) return rows;
  const collator = new Intl.Collator(dateLocale(ctx.locale), { numeric: true });
  const keyed = rows.map((row) => ({ row, key: pluginCell(col, row.data[col.field], ctx).sort }));
  keyed.sort((a, b) => {
    if (a.key === null || b.key === null) return Number(a.key === null) - Number(b.key === null);
    const d = typeof a.key === 'number' && typeof b.key === 'number' ? a.key - b.key : collator.compare(String(a.key), String(b.key));
    return sort.dir === 'asc' ? d : -d;
  });
  return keyed.map((k) => k.row);
}
