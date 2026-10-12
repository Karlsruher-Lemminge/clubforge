/**
 * Online-Commands (SPEC-v2 § 4.5, Spalte „Offline –“): gehen direkt an den Server statt in die Queue, damit die
 * Person das Ergebnis sofort sieht (z. B. „3 Termine entfallen“). Ohne Netz: Hinweis statt Warteschlange.
 */
import { uuid7 } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import { ApiError } from './auth/types';

export async function runOnline<T = Record<string, unknown>>(auth: AuthClient, name: string, payload: unknown): Promise<T> {
  const res = await auth.apiSend<{ ok: boolean; result: T }>('POST', `/api/v1/commands/${name}`, payload, {
    'Idempotency-Key': uuid7(),
  });
  return res.result;
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'Dafür brauchst du eine Verbindung.';
    return e.detail ?? `Fehler ${e.status}`;
  }
  return 'Dafür brauchst du eine Verbindung.';
}
