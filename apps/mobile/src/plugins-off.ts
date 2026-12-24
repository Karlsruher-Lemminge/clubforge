/**
 * Welche Plugins abgeschaltet oder für die Person nicht freigegeben sind (`GET /plugins/off`): Ihre Bausteine bleiben im Sync, die Abfragen `Q_EXT_*` blenden
 * sie nach der gemerkten Antwort aus. Gefragt wird, wo Bausteine stehen: beim Öffnen, bei neuer Verbindung und wenn die
 * App wieder vorn ist.
 */
import { PLUGINS_OFF, storePluginsOff } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync } from '@powersync/react';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useConnected } from './connection';
import { useSession } from './session';

const EVERY_MS = 60_000;
const asked = new WeakMap<object, number>();

export function usePluginsOff(): void {
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const { auth } = useSession();
  const online = useConnected();
  useEffect(() => {
    if (!online) return;
    const ask = () => {
      if (Date.now() - (asked.get(db) ?? 0) < EVERY_MS) return;
      asked.set(db, Date.now());
      // Fehler (offline, älterer Server): der gemerkte Stand gilt weiter, beim nächsten Anlass wird wieder gefragt
      auth.apiGet<unknown>(PLUGINS_OFF).then((a) => storePluginsOff(db, a)).catch(() => asked.delete(db));
    };
    ask();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && ask());
    return () => sub.remove();
  }, [db, auth, online]);
}
