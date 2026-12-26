import { AppSchema } from '@clubforge/core';
import { PowerSyncDatabase } from '@powersync/react-native';

/** Lokale Datenbank auf dem Gerät (OP-SQLite). */
export function openDatabase(dbFilename: string) {
  return new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename } });
}

/** Verbindungsart des Sync: Standard des SDK (nur die Mac-App weicht ab, powersync.desktop.ts). */
export const connectOptions = {};
