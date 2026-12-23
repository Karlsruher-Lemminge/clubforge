import { hostKey } from '@clubforge/core';

/** Schlüsselbund-Eintrag des Refresh-Tokens je Verein (Alt-Installation: `LEGACY_REFRESH_KEY`). */
export const refreshKey = (host: string) => `cf.refresh.${hostKey(host)}`;
export const LEGACY_REFRESH_KEY = 'cf.refresh_token';
/** Laufende Anmeldung (state und PKCE-Prüfwert), damit ein Link aus der Mail auch nach einem Kaltstart einlöst. */
export const pendingKey = (host: string) => `cf.pending.${hostKey(host)}`;
