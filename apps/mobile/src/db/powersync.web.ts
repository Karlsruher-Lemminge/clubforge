import { AppSchema } from '@clubforge/core';
import { PowerSyncDatabase } from '@powersync/web';

/** Lokale Datenbank im Browser (wa-sqlite in einem Worker; Assets aus public/@powersync). */
export function openDatabase(me: string) {
  return new PowerSyncDatabase({
    schema: AppSchema,
    database: { dbFilename: `cf-${me}.db`, worker: '/@powersync/worker.js' },
    sync: { worker: '/@powersync/worker.js' },
  });
}
