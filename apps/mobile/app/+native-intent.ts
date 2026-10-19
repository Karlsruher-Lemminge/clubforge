import { nativeAuthRoute } from '@clubforge/core';

/**
 * Die OAuth-Rückleitung (`org.clubforge.app:/oauth/<host>`, von Android als `://` geliefert) ist keine
 * Seite. Ohne diese Umleitung zeigt Expo Router „Unmatched Route“ und den Code im Klartext.
 * Die Anmeldung liest dieselbe Adresse über Linking (src/auth/auth.native.ts).
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  try {
    return nativeAuthRoute(path, initial);
  } catch {
    return initial ? '/' : path;
  }
}
