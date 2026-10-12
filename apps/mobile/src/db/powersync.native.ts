import { AppSchema } from '@clubforge/core';
import { PowerSyncDatabase } from '@powersync/react-native';

/** Lokale Datenbank auf dem Gerät (OP-SQLite). */
export function openDatabase(me: string) {
  return new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename: `cf-${me}.db` } });
}
