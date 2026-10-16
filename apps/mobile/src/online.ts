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

/** Text für die Person: die Meldung des Servers, sonst eine verständliche statt „Fehler 500“. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'Dafür brauchst du eine Verbindung.';
    if (typeof e.detail === 'string' && e.detail) return e.detail; // ältere Server schicken bei 422 eine Liste
    if (e.status === 401) return 'Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.';
    if (e.status === 403) return 'Dafür fehlt dir die Berechtigung.';
    if (e.status === 404) return 'Das gibt es nicht mehr.';
    if (e.status === 429) return 'Zu viele Versuche. Bitte warte kurz und versuche es dann noch einmal.';
    if (e.status >= 500) return 'Der Server hat gerade ein Problem. Bitte versuche es gleich noch einmal.';
    return 'Das hat nicht geklappt. Bitte versuche es noch einmal.';
  }
  return 'Dafür brauchst du eine Verbindung.';
}
