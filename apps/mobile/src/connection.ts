/**
 * Verbindungsanzeige ohne Flackern. Der Abgleich baut seinen Strom regelmäßig neu auf: bei jeder Erneuerung des
 * Tokens (alle paar Minuten, `access_token_ttl_s`) und nach einem Neustart des Sync-Dienstes. Dazwischen meldet
 * PowerSync für einen Moment `connected = false`; „offline“ gilt erst, wenn das länger als `OFFLINE_GRACE_MS` anhält
 * oder der Browser selbst kein Netz meldet. Letzteres sofort und auch, solange PowerSync noch verbunden scheint: Der
 * Strom läuft im SharedWorker und merkt den Ausfall erst beim nächsten Timeout.
 */
import { useStatus } from '@powersync/react';
import { useEffect, useState } from 'react';

export const OFFLINE_GRACE_MS = 10_000;

const browserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Netz laut Browser (`navigator.onLine`, Ereignisse `online`/`offline`); nativ immer true. */
function useBrowserOnline(): boolean {
  const [online, setOnline] = useState(() => !browserOffline());
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    setOnline(!browserOffline());
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export function useConnected(graceMs = OFFLINE_GRACE_MS): boolean {
  const connected = useStatus().connected;
  const net = useBrowserOnline();
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (connected) {
      setShown(true);
      return;
    }
    const id = setTimeout(() => setShown(false), graceMs);
    return () => clearTimeout(id);
  }, [connected, graceMs]);
  return net && (connected || shown);
}
