/** Verbindungsart des Sync in Browser und Desktop-App (core `sync-transport`); die Handy-App nimmt den Standard des SDK. */
import { createTransport } from '@clubforge/core';
import { type AbstractPowerSyncDatabase, SyncStreamConnectionMethod } from '@powersync/common';

const KEY = 'cf-sync-http-until';

let shared: ReturnType<typeof createTransport> | undefined;
// Erst beim Verbinden: Der statische Export hat weder `navigator` noch `localStorage`
const transport = () =>
  (shared ??= createTransport(navigator.userAgent, {
    read: () => {
      try {
        return localStorage.getItem(KEY);
      } catch {
        return null;
      }
    },
    write: (v) => {
      try {
        localStorage.setItem(KEY, v);
      } catch {
        // Speicher gesperrt: Der nächste Fehler prüft erneut
      }
    },
  }));

export const connectOptions = () => ({
  connectionMethod: transport().current() === 'websocket' ? SyncStreamConnectionMethod.WEB_SOCKET : SyncStreamConnectionMethod.HTTP,
});

/** Ruft `reconnect`, wenn der Sync an WebSocket scheitert und von nun an über HTTP laufen soll. */
export function watchTransport(db: AbstractPowerSyncDatabase, endpoint: () => Promise<string | undefined>, reconnect: () => void): () => void {
  let active = true;
  const stop = db.registerListener({
    statusChanged(s) {
      // Aus dem SharedWorker kommt `downloadError` nicht an, nur „verbindet“ und wieder „getrennt“
      if (s.connected || s.connecting) return;
      void transport()
        .failed(endpoint)
        .then((switched) => switched && active && reconnect())
        .catch(() => undefined);
    },
  });
  return () => {
    active = false;
    stop();
  };
}
