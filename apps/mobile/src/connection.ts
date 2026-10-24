/**
 * Verbindungsanzeige ohne Flackern. Der Abgleich baut seinen Strom regelmäßig neu auf: bei jeder Erneuerung des
 * Tokens (alle paar Minuten, `access_token_ttl_s`) und nach einem Neustart des Sync-Dienstes. Dazwischen meldet
 * PowerSync für einen Moment `connected = false`; „offline“ gilt erst, wenn das länger als `OFFLINE_GRACE_MS` anhält
 * oder der Browser selbst kein Netz meldet.
 */
import { useStatus } from '@powersync/react';
import { useEffect, useState } from 'react';

export const OFFLINE_GRACE_MS = 10_000;

const browserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export function useConnected(graceMs = OFFLINE_GRACE_MS): boolean {
  const connected = useStatus().connected;
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (connected) {
      setShown(true);
      return;
    }
    if (browserOffline()) {
      setShown(false);
      return;
    }
    const id = setTimeout(() => setShown(false), graceMs);
    // Meldet der Browser während der Frist kein Netz mehr, sofort offline
    const offline = () => setShown(false);
    if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('offline', offline);
    return () => {
      clearTimeout(id);
      if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('offline', offline);
    };
  }, [connected, graceMs]);
  return connected || shown;
}
