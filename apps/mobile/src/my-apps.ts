/**
 * Webseiten, bei denen man sich mit dem Vereinskonto anmeldet (Server `clubforge/oidc`): ob es für die Person welche gibt.
 * Gemerkt auf dem Gerät, damit der Eintrag im Menü beim Öffnen gleich dasteht und offline nicht verschwindet.
 */
import { MY_APPS, Q_MY_APPS, readMyApps, storeMyApps } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync, useQuery } from '@powersync/react';
import { useEffect, useMemo } from 'react';

import { useModule } from './club-config';
import { useConnected } from './connection';
import { useSession } from './session';

const EVERY_MS = 5 * 60_000;
const asked = new WeakMap<object, number>();

export function useMyApps(): { names: string[]; isLoading: boolean } {
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const { auth } = useSession();
  const online = useConnected();
  const on = useModule('apps');
  const { data, isLoading } = useQuery<{ body: string | null }>(Q_MY_APPS);
  useEffect(() => {
    if (!on || !online || Date.now() - (asked.get(db) ?? 0) < EVERY_MS) return;
    asked.set(db, Date.now());
    // Fehler: der gemerkte Stand gilt weiter, beim nächsten Öffnen wird wieder gefragt
    auth.apiGet<unknown>(MY_APPS).then((a) => storeMyApps(db, a)).catch(() => asked.delete(db));
  }, [db, auth, online, on]);
  const body = data[0]?.body;
  return useMemo(() => ({ names: on ? readMyApps(body) : [], isLoading }), [on, body, isLoading]);
}
