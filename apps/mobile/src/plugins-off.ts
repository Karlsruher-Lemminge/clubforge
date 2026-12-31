/**
 * Was Plugins in der App zeigen, gemerkt für offline:
 *
 * - `GET /plugins/off`: abgeschaltet oder für die Person nicht freigegeben, dazu, ob sie Plugins betreut. Ihre Bausteine bleiben im Sync, die Abfragen
 *   `Q_EXT_*` blenden sie nach der gemerkten Antwort aus.
 * - `GET /plugins`: Menüeinträge und feste Karten aus dem Manifest (`plugin-entries.ts` in core).
 *
 * Gefragt wird, wo so etwas steht: beim Öffnen, beim Wechsel der Seite, bei neuer Verbindung und wenn die App wieder vorn
 * ist, höchstens einmal je Minute. Dazwischen kann ein entzogener Eintrag noch dastehen; die Seite dahinter öffnet nicht.
 */
import { PLUGINS_ANSWER, PLUGINS_OFF, Q_MANAGES_PLUGINS, storePluginEntries, storePluginsOff } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync, useQuery } from '@powersync/react';
import { usePathname } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { useModule } from './club-config';
import { useConnected } from './connection';
import { useSession } from './session';

const EVERY_MS = 60_000;
const asked = new WeakMap<object, number>();
let changedAt = 0;
const waiting = new Set<() => void>();

/** Nach jeder Änderung in der Verwaltung: Sonst stünde z. B. ein gerade entferntes Plugin noch bis zu einer Minute da. */
export function pluginsChanged(): void {
  changedAt = Date.now();
  waiting.forEach((ask) => ask());
}

export function usePluginsOff(): void {
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const { auth } = useSession();
  const online = useConnected();
  const path = usePathname();
  useEffect(() => {
    if (!online) return;
    const ask = () => {
      const last = asked.get(db) ?? 0;
      if (last > changedAt && Date.now() - last < EVERY_MS) return;
      asked.set(db, Date.now());
      // Fehler (offline, älterer Server): der gemerkte Stand gilt weiter, beim nächsten Anlass wird wieder gefragt
      const get = (url: string, store: (db: AbstractPowerSyncDatabase, answer: unknown) => Promise<void>) => auth.apiGet<unknown>(url).then((a) => store(db, a));
      Promise.all([get(PLUGINS_OFF, storePluginsOff), get(PLUGINS_ANSWER, storePluginEntries)]).catch(() => asked.delete(db));
    };
    ask();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && ask());
    waiting.add(ask);
    return () => {
      waiting.delete(ask);
      sub.remove();
    };
  }, [db, auth, online, path]);
}

/** Betreut die Person Plugins, ohne Vereins-Admin sein zu müssen? Nur Anzeige; der Server prüft jede Anfrage. */
export function useManagesPlugins(): boolean {
  usePluginsOff();
  const on = useModule('integrations');
  return useQuery(Q_MANAGES_PLUGINS).data.length > 0 && on;
}
