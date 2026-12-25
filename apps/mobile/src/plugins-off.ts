/**
 * Was Plugins in der App zeigen, gemerkt für offline:
 *
 * - `GET /plugins/off`: abgeschaltet oder für die Person nicht freigegeben. Ihre Bausteine bleiben im Sync, die Abfragen
 *   `Q_EXT_*` blenden sie nach der gemerkten Antwort aus.
 * - `GET /plugins`: Menüeinträge und feste Karten aus dem Manifest (`plugin-entries.ts` in core).
 *
 * Gefragt wird, wo so etwas steht: beim Öffnen, beim Wechsel der Seite, bei neuer Verbindung und wenn die App wieder vorn
 * ist, höchstens einmal je Minute. Dazwischen kann ein entzogener Eintrag noch dastehen; die Seite dahinter öffnet nicht.
 */
import { PLUGINS_ANSWER, PLUGINS_OFF, storePluginEntries, storePluginsOff } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync } from '@powersync/react';
import { usePathname } from 'expo-router';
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
  const path = usePathname();
  useEffect(() => {
    if (!online) return;
    const ask = () => {
      if (Date.now() - (asked.get(db) ?? 0) < EVERY_MS) return;
      asked.set(db, Date.now());
      // Fehler (offline, älterer Server): der gemerkte Stand gilt weiter, beim nächsten Anlass wird wieder gefragt
      const get = (url: string, store: (db: AbstractPowerSyncDatabase, answer: unknown) => Promise<void>) => auth.apiGet<unknown>(url).then((a) => store(db, a));
      Promise.all([get(PLUGINS_OFF, storePluginsOff), get(PLUGINS_ANSWER, storePluginEntries)]).catch(() => asked.delete(db));
    };
    ask();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && ask());
    return () => sub.remove();
  }, [db, auth, online, path]);
}
