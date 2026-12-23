/** Plugins über die API, nur online: Anzeige und Zustimmung haben auf dem Gerät keine Kopie. */
import type { InstalledPlugin, MyPlugin } from '@clubforge/core';
import type { PluginApi } from '@clubforge/plugin-host';
import { useCallback, useEffect, useState } from 'react';

import type { AuthClient } from '../auth/types';
import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useSession } from '../session';

export const pluginApi = (auth: AuthClient): PluginApi => ({
  get: (path) => auth.apiGet(path),
  send: (method, path, body) => auth.apiSend(method, path, body),
});

function useLoaded<T>(path: string): { data: T | null; error: unknown; reload: () => Promise<void> } {
  const { auth } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const reload = useCallback(async () => {
    try {
      setData(await auth.apiGet<T>(path));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [auth, path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload };
}

export const useInstalledPlugins = () => useLoaded<InstalledPlugin[]>('/api/v1/plugins');
export const useMyPlugins = () => useLoaded<MyPlugin[]>('/api/v1/me/plugins');

/** Begriffe des Vereins für `consentText` */
export function useConsentTerms(): Record<string, string> {
  const g = useTerms();
  const { event } = useAllTerms();
  return { groups: g.other, event: event.one, events: event.other };
}
