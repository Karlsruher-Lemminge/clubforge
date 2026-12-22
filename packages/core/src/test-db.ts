/**
 * Nur für Tests: die lokalen Tabellen in SQLite (node:sqlite) hinter der kleinen Schnittstelle, die Commands und Abfragen
 * nutzen. PowerSync legt die Tabellen als Views an; für Abfragen und einfache Schreibzugriffe genügt das hier.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import type { AbstractPowerSyncDatabase } from '@powersync/common';

import { AppSchema } from './schema';

export function testDb() {
  const sql = new DatabaseSync(':memory:');
  for (const t of AppSchema.tables) sql.exec(`CREATE TABLE "${t.name}" (id TEXT PRIMARY KEY, ${t.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
  const all = <T>(q: string, p: unknown[] = []) => sql.prepare(q).all(...(p as SQLInputValue[])) as T[];
  const tx = {
    execute: async (q: string, p: unknown[] = []) => void sql.prepare(q).run(...(p as SQLInputValue[])),
    getOptional: async <T>(q: string, p: unknown[] = []) => all<T>(q, p)[0] ?? null,
    getAll: async <T>(q: string, p: unknown[] = []) => all<T>(q, p),
  };
  // Wie PowerSync: Schreibtransaktionen laufen nacheinander
  let queue: Promise<unknown> = Promise.resolve();
  const writeTransaction = <T>(fn: (t: typeof tx) => Promise<T>) => {
    const run = queue.then(() => fn(tx));
    queue = run.catch(() => undefined);
    return run;
  };
  const insert = (table: string, row: Record<string, string | number | null>) =>
    sql.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
  return { db: { ...tx, writeTransaction } as unknown as AbstractPowerSyncDatabase, all, insert };
}
