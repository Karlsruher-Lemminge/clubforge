/**
 * Online-Commands (SPEC-v2 § 4.5, Spalte „Offline –“): gehen direkt an den Server statt in die Queue, damit die
 * Person das Ergebnis sofort sieht (z. B. „3 Termine entfallen“). Ohne Netz: Hinweis statt Warteschlange.
 */
import { translate, type Locale, uuid7 } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import { ApiError } from './auth/types';

export async function runOnline<T = Record<string, unknown>>(auth: AuthClient, name: string, payload: unknown): Promise<T> {
  const res = await auth.apiSend<{ ok: boolean; result: T }>('POST', `/api/v1/commands/${name}`, payload, {
    'Idempotency-Key': uuid7(),
  });
  return res.result;
}

/** Deutsche Status-Sätze. Die englische Oberfläche zeigt sie nicht noch einmal, wenn der Server sie als `detail` schickt. */
const DE_STATUS = new Set([
  'Dafür brauchst du eine Verbindung.',
  'Deine Anmeldung ist abgelaufen. Bitte melde dich neu an.',
  'Dafür fehlt dir die Berechtigung.',
  'Das gibt es nicht mehr.',
  'Zu viele Versuche. Bitte warte kurz und versuche es dann noch einmal.',
  'Der Server hat gerade ein Problem. Bitte versuche es gleich noch einmal.',
  'Das hat nicht geklappt. Bitte versuche es noch einmal.',
]);

function looksGerman(s: string): boolean {
  if (DE_STATUS.has(s)) return true;
  if (/[äöüÄÖÜß]/.test(s)) return true;
  return /\b(nicht|keine|kein|Bitte|bitte|für|und|oder|wurde|ist)\b/.test(s);
}

function errorTextEn(e: unknown): string {
  if (!(e instanceof ApiError) || e.status === 0) return translate('en', 'errors.offline');
  if (e.code) {
    const got = translate('en', `errors.code.${e.code}`, undefined, '\u0000');
    if (got !== '\u0000') return got;
  }
  if (typeof e.detail === 'string' && e.detail && !looksGerman(e.detail)) return e.detail;
  if (e.status === 401) return translate('en', 'errors.expired');
  if (e.status === 403) return translate('en', 'errors.forbidden');
  if (e.status === 404) return translate('en', 'errors.not_found');
  if (e.status === 429) return translate('en', 'errors.rate');
  if (e.status >= 500) return translate('en', 'errors.server');
  return translate('en', 'errors.generic');
}

/** Text für die Person: die Meldung des Servers, sonst eine verständliche statt „Fehler 500“. Deutsch bleibt wortgleich. */
export function errorText(e: unknown, locale: Locale = 'de'): string {
  if (locale === 'en') return errorTextEn(e);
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
