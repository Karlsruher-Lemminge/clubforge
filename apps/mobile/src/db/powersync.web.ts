import { AppSchema } from '@clubforge/core';
import { PowerSyncDatabase } from '@powersync/web';

/** Lokale Datenbank im Browser (wa-sqlite in einem Worker; Assets aus public/@powersync). */
export function openDatabase(dbFilename: string) {
  return new PowerSyncDatabase({
    schema: AppSchema,
    database: { dbFilename, worker: '/@powersync/worker.js' },
    sync: { worker: '/@powersync/worker.js' },
  });
}

/** Verbindungsart des Sync: Standard des SDK (nur die Mac-App weicht ab, powersync.desktop.ts). */
export const connectOptions = {};
