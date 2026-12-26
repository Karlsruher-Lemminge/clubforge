/**
 * Läuft gegen den echten PowerSync-Kern (die wasm-Datei, die `@powersync/web` ausliefert) und die echte Upload-Hilfe des SDK
 * (`SqliteBucketStorage`): Benennt ein Update die internen Schlüssel um, wird das hier rot.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setCommitment } from './commands';
import { ClubforgeConnector } from './connector';
import { AppSchema } from './schema';
import { clearSettled, CONFIRM_WAIT_MS, pendingTarget, renewConfirmation, UNKNOWN_TARGET, watchConfirmation, watchSettled } from './sync-confirm';

const app = createRequire(new URL('../../../apps/mobile/package.json', import.meta.url));
const web = createRequire(app.resolve('@powersync/web'));
const wa = join(dirname(web.resolve('@journeyapps/wa-sqlite')), '..');
const load = (file: string) => import(/* @vite-ignore */ pathToFileURL(file).href);

type Row = Record<string, unknown>;
async function realDb() {
  const [{ default: factory }, api, sdk] = await Promise.all([
    load(join(wa, 'dist/wa-sqlite.mjs')),
    load(join(wa, 'src/sqlite-api.js')),
    load(web.resolve('@powersync/shared-internals')),
  ]);
  const module = await factory({ wasmBinary: readFileSync(join(wa, 'dist/wa-sqlite.wasm')) });
  const sqlite = api.Factory(module);
  module.ccall('powersync_init_static', 'int', []);
  const handle = await sqlite.open_v2(':memory:');
  const raw = async (sql: string, params: unknown[] = []) => {
    const rows: unknown[][] = [];
    let names: string[] = [];
    for await (const stmt of sqlite.statements(handle, sql)) {
      sqlite.bind_collection(stmt, params);
      names = sqlite.column_names(stmt);
      while ((await sqlite.step(stmt)) === 100 /* SQLITE_ROW */) rows.push(sqlite.row(stmt));
    }
    return { names, rows };
  };
  const all = async (sql: string, params?: unknown[]) => {
    const { names, rows } = await raw(sql, params);
    return rows.map((r) => Object.fromEntries(r.map((v, i) => [names[i], v])) as Row);
  };
  const tx = {
    execute: async (sql: string, params?: unknown[]) => ({ rows: { length: (await all(sql, params)).length } }),
    executeRaw: async (sql: string, params?: unknown[]) => ({ rawRows: (await raw(sql, params)).rows }),
    get: async (sql: string, params?: unknown[]) => (await all(sql, params))[0],
    getOptional: async (sql: string, params?: unknown[]) => (await all(sql, params))[0] ?? null,
    getAll: all,
  };
  const transaction = async <T>(fn: (t: typeof tx) => Promise<T>) => {
    await raw('BEGIN');
    try {
      const out = await fn(tx);
      await raw('COMMIT');
      return out;
    } catch (e) {
      await raw('ROLLBACK');
      throw e;
    }
  };
  const db = { ...tx, connected: true, writeTransaction: transaction, readTransaction: transaction, registerListener: () => () => undefined };
  const upload = new sdk.SqliteBucketStorage(db, { log: () => undefined });
  const schema = JSON.stringify(AppSchema.toJSON());
  await transaction((t) => t.execute('SELECT powersync_init()'));
  await transaction((t) => t.execute('SELECT powersync_replace_schema(?)', [schema]));
  const control = (op: string, payload: string | null) =>
    transaction(async (t) => String((await t.executeRaw('SELECT powersync_control(?, ?)', [op, payload])).rawRows[0]![0]));

  return {
    db: db as unknown as AbstractPowerSyncDatabase,
    raw,
    all,
    /** Wie der Connector: alles gesendet, Warteschlange geleert (`tx.complete()`) */
    uploaded: async () => upload.handleCrudCheckpoint((await all('SELECT max(id) AS id FROM ps_crud'))[0]!.id),
    /** Die Upload-Schleife des SDK: holt nur eine Nummer, wenn das Ziel „unbekannt“ ist */
    fetchNumber: (n: string): Promise<boolean> => upload.updateLocalTarget(async () => n),
    write: () => raw("INSERT INTO command_queue (id, name, payload) VALUES (uuid(), 'message.send', '{}')"),
    connect: () => control('start', JSON.stringify({ parameters: {}, schema: AppSchema.toJSON(), include_defaults: true, active_streams: [] })),
    /** Voller Stand vom Dienst; true, wenn das Gerät ihn übernommen hat */
    checkpoint: async (write_checkpoint?: string) => {
      await control('line_text', JSON.stringify({ checkpoint: { last_op_id: '1', buckets: [], streams: [], ...(write_checkpoint ? { write_checkpoint } : {}) } }));
      const out = await control('line_text', JSON.stringify({ checkpoint_complete: { last_op_id: '1' } }));
      expect(out).toMatch(/applied checkpoint|Could not apply checkpoint due to local data/);
      return out.includes('applied checkpoint');
    },
  };
}

let d: Awaited<ReturnType<typeof realDb>>;

/** Hochgeladen, Nummer erhalten, aber nie bestätigt; danach legt restore.sh den Sync-Speicher neu an. */
async function stuck() {
  await d.write();
  await d.uploaded();
  expect(await d.fetchNumber('7')).toBe(true);
  await d.connect();
  expect(await d.checkpoint()).toBe(false);
}

describe('renewConfirmation am echten PowerSync-Kern', () => {
  beforeEach(async () => {
    d = await realDb();
  });

  it('löst ein Gerät, dessen Bestätigung nie mehr kommt', async () => {
    await stuck();
    expect(await pendingTarget(d.db)).toBe('7');
    expect(await d.fetchNumber('1'), 'ohne Rücksetzen holt das SDK keine neue Nummer').toBe(false);

    expect(await renewConfirmation(d.db)).toBe(true);
    expect(await d.checkpoint(), 'die Sperre bleibt bis zur neuen Bestätigung').toBe(false);
    expect(await d.fetchNumber('1')).toBe(true);
    expect(await d.checkpoint('1')).toBe(true);
    expect(await pendingTarget(d.db)).toBeNull();
  });

  it('lässt bestätigte Geräte in Ruhe', async () => {
    await d.write();
    await d.uploaded();
    await d.fetchNumber('7');
    await d.connect();
    expect(await d.checkpoint('7')).toBe(true);
    expect(await renewConfirmation(d.db)).toBe(false);
    expect(await d.checkpoint(), 'auch ein neuer Sync-Speicher ohne Nummer hält sie nicht auf').toBe(true);
  });

  it('fasst ein Gerät ohne eigene Änderungen nicht an', async () => {
    expect(await renewConfirmation(d.db)).toBe(false);
    await d.connect();
    expect(await d.checkpoint()).toBe(true);
  });

  it('lässt Ungesendetes und dessen Sperre stehen, auch nach einer unbestätigten Nummer', async () => {
    await stuck();
    await d.write();
    const before = await d.all('SELECT * FROM ps_crud');
    expect(before).toHaveLength(1);
    expect(await pendingTarget(d.db)).toBeNull();
    expect(await renewConfirmation(d.db)).toBe(false);
    expect(await d.all('SELECT * FROM ps_crud')).toEqual(before);
    expect(await d.checkpoint('9'), 'nichts übernehmen, solange etwas ungesendet ist').toBe(false);
  });

  it('zwei Tabs nacheinander: der zweite ändert nichts mehr, eine neue Nummer genügt', async () => {
    await stuck();
    expect([await renewConfirmation(d.db), await renewConfirmation(d.db)]).toEqual([true, false]);
    expect(await d.fetchNumber('1')).toBe(true);
    expect(await d.checkpoint('1')).toBe(true);
  });

  it('andere interne Schlüssel oder Funktionen: wirkungslos, ohne Fehler und ohne halbe Änderung', async () => {
    await stuck();
    const kv = () => d.all("SELECT key, CAST(value AS TEXT) AS value FROM ps_kv WHERE key LIKE '%checkpoint%' ORDER BY key");
    const before = await kv();
    const broken = { writeTransaction: (fn: (t: unknown) => unknown) => d.db.writeTransaction((t) => fn({ ...t, execute: (q: string, p: unknown[]) => t.execute(q.replace('target_', 'neu_'), p) }) as Promise<never>) };
    expect(await renewConfirmation(broken as never)).toBe(false);
    expect(await kv()).toEqual(before);
    await d.raw("UPDATE ps_kv SET key = 'neu' WHERE key = 'target_checkpoint_request_id'");
    expect(await renewConfirmation(d.db)).toBe(false);
  });
});

describe('Vorläufige Zusage nach der Antwort des Servers', () => {
  beforeEach(async () => {
    d = await realDb();
  });
  afterEach(() => vi.unstubAllGlobals());

  /** „Dabei“ antippen und übertragen; der Serverstand kommt erst mit `checkpoint`. */
  async function answer(status: number, body: object) {
    await d.connect();
    await d.checkpoint();
    await setCommitment(d.db, 'me', 'o', 'going');
    const [q] = await d.all("SELECT data FROM ps_crud WHERE data LIKE '%command_queue%'");
    const { id, data } = JSON.parse(q!.data as string);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
    const queue = [{ crud: [{ id, table: 'command_queue', opData: data }], complete: () => d.uploaded() }];
    const auth = { apiBase: '', getToken: async () => null, headers: async () => ({}), onSessionRevoked: () => undefined };
    await new ClubforgeConnector(auth, 'me').uploadData({ ...d.db, getNextCrudTransaction: async () => queue.shift() ?? null } as never);
    await clearSettled(d.db);
  }
  /** Was die Karte zeigt: vorläufige Antwort und „wird gesendet“ */
  const card = async () => [(await d.all('SELECT status FROM commitment'))[0]?.status ?? null, (await d.all("SELECT id FROM pending_command WHERE target_id = 'o'")).length];

  it.each([
    ['Ablehnung', 409, { code: 'capacity_full' }],
    ['Warteliste', 202, { result: { status: 'waitlist', waitlist_pos: 1 } }],
  ])('%s: bleibt unfertig, bis der Serverstand da ist', async (_, status, body) => {
    await answer(status, body);
    expect(await d.all('SELECT id FROM command_result'), 'der Hinweis kommt sofort').toHaveLength(1);
    expect(await card()).toEqual(['going', 1]);
    expect(await d.checkpoint(), 'Stand von vor der Antwort').toBe(false);
    await clearSettled(d.db);
    expect(await card()).toEqual(['going', 1]);
    await d.fetchNumber('7');
    expect(await d.checkpoint('7')).toBe(true);
    expect(await clearSettled(d.db)).toBe(true);
    expect(await card()).toEqual([null, 0]);
  });

  it('angenommen: sofort fertig', async () => {
    await answer(202, { result: { status: 'going' } });
    expect(await card()).toEqual(['going', 0]);
  });

  it('räumt nach einem Neustart auf und hält nichts fest, wenn die interne Tabelle fehlt', async () => {
    await answer(409, { code: 'capacity_full' });
    const stop = watchSettled(d.db); // Start der App, noch ohne Serverstand
    await vi.waitFor(async () => expect(await card()).toEqual(['going', 1]));
    await d.fetchNumber('7');
    await d.checkpoint('7');
    await vi.waitFor(async () => expect(await card()).toEqual([null, 0]), 3000);
    stop();
    await d.raw("INSERT INTO pending_command (id, settled) VALUES ('k', 1)");
    const renamed = { ...d.db, getOptional: (q: string) => (q.includes('ps_updated_rows') ? Promise.reject(new Error('no such table')) : d.db.getOptional(q)) };
    expect(await clearSettled(renamed as never)).toBe(true);
  });
});

it('native Apps bringen denselben Kern mit wie die geprüfte wasm-Datei', () => {
  const gradle = readFileSync(join(dirname(app.resolve('@powersync/react-native/package.json')), 'android/build.gradle'), 'utf8');
  expect(`v${/powersync-sqlite-core:([\d.]+)/.exec(gradle)?.[1]}`).toBe(readFileSync(join(wa, 'powersync-version'), 'utf8').trim());
});

describe('watchConfirmation', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const fake = (target: string | null) => ({ connected: true, target, getOptional: async () => (db.target ? { target: db.target } : null) });
  let db: ReturnType<typeof fake>;
  const watch = (target: string | null) => {
    db = fake(target);
    const reconnect = vi.fn();
    return { reconnect, stop: watchConfirmation(db as never, reconnect) };
  };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('verbindet nach einer Minute genau einmal neu', async () => {
    const { reconnect } = watch('7');
    await pass(CONFIRM_WAIT_MS);
    expect(reconnect).not.toHaveBeenCalled();
    await pass(30_000);
    expect(reconnect).toHaveBeenCalledTimes(1);
    await pass(10 * CONFIRM_WAIT_MS);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('auch wenn die Nummer selbst noch fehlt', async () => {
    const { reconnect } = watch(UNKNOWN_TARGET);
    await pass(2 * CONFIRM_WAIT_MS);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('wartet neu nach Trennung, Bestätigung oder neuer Nummer', async () => {
    const { reconnect, stop } = watch('7');
    await pass(45_000);
    db.connected = false;
    await pass(5 * CONFIRM_WAIT_MS);
    db.connected = true;
    await pass(45_000);
    db.target = null;
    await pass(15_000);
    db.target = '8';
    await pass(45_000);
    db.target = '9'; // anderer Tab hat schon zurückgesetzt
    await pass(45_000);
    expect(reconnect).not.toHaveBeenCalled();
    stop();
    await pass(5 * CONFIRM_WAIT_MS);
    expect(reconnect).not.toHaveBeenCalled();
  });
});
