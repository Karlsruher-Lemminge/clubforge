import { AppSchema, type StreamFetch, watchStream } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { PowerSyncDatabase } from '@powersync/react-native';
import { fetch } from 'expo/fetch';

import { databaseFolder, keepFromBackup } from './files';

/** Wie der Standard des SDK, dazu mit Zeitgrenze: Eine still gestorbene Verbindung hielte den Abgleich sonst minutenlang fest. */
const watched = watchStream(fetch as unknown as StreamFetch);
const fetchImplementation = { supportsStreams: true, run: ({ resource, request }: { resource: Parameters<StreamFetch>[0]; request?: RequestInit }) => watched(resource, request) };

/** Lokale Datenbank auf dem Gerät (OP-SQLite). */
export function openDatabase(dbFilename: string) {
  const db = new PowerSyncDatabase({ schema: AppSchema, database: { dbFilename, dbLocation: databaseFolder(dbFilename) }, remote: { fetchImplementation } });
  void db.waitForReady().then(keepFromBackup, () => undefined);
  return db;
}

/** Verbindungsart des Sync: Standard des SDK (HTTP-Stream über `expo/fetch`, nicht über WebKit; vgl. transport.ts). */
export const connectOptions = () => ({});
export const watchTransport = (_db: AbstractPowerSyncDatabase, _endpoint: () => Promise<string | undefined>, _reconnect: () => void) => () => undefined;
