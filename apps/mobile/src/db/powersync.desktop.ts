import { AppSchema } from '@clubforge/core';
import { PowerSyncDatabase } from '@powersync/web';

/**
 * Desktop-App: wie im Web, aber ohne Mehr-Tab-Modus. Unter `tauri://` darf ein SharedWorker kein IndexedDB öffnen
 * (SPEC-desktop § 2.1); die Datenbank läuft deshalb in einem eigenen Worker, der Sync im Fenster. Den Worker bündelt
 * der Desktop-Export in eine Datei mit eingebetteter wasm-Datei (apps/desktop/scripts/inline-powersync-worker.mjs).
 */
export function openDatabase(dbFilename: string) {
  return new PowerSyncDatabase({
    schema: AppSchema,
    database: { dbFilename, worker: '/@powersync/worker.js', enableMultiTabs: false },
    sync: { worker: '/@powersync/worker.js' },
  });
}

export { connectOptions, watchTransport } from './transport';
