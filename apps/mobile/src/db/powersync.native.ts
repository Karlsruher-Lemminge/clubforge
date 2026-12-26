import { AppSchema } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { PowerSyncDatabase } from '@powersync/react-native';

/** Lokale Datenbank auf dem Gerät (OP-SQLite). */
export function openDatabase(dbFilename: string) {
  return new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename } });
}

/** Verbindungsart des Sync: Standard des SDK (HTTP-Stream über `expo/fetch`, nicht über WebKit; vgl. transport.ts). */
export const connectOptions = () => ({});
export const watchTransport = (_db: AbstractPowerSyncDatabase, _endpoint: () => Promise<string | undefined>, _reconnect: () => void) => () => undefined;
