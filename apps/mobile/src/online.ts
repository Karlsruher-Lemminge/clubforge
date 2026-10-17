/**
 * Online-Commands (SPEC-v2 § 4.5, Spalte „Offline –“): gehen direkt an den Server statt in die Queue, damit die
 * Person das Ergebnis sofort sieht (z. B. „3 Termine entfallen“). Ohne Netz: Hinweis statt Warteschlange.
 */
import { type Locale, MsgError, translate, translateMsg, uuid7 } from '@clubforge/core';

import type { AuthClient } from './auth/types';
import { ApiError } from './auth/types';

export async function runOnline<T = Record<string, unknown>>(auth: AuthClient, name: string, payload: unknown): Promise<T> {
  const res = await auth.apiSend<{ ok: boolean; result: T }>('POST', `/api/v1/commands/${name}`, payload, {
    'Idempotency-Key': uuid7(),
  });
  return res.result;
}

/**
 * Erkennt einen deutschen `detail` (ältere Server oder Texte ohne Übersetzung), damit die englische Oberfläche ihn
 * nicht zeigt und auf den Status ausweicht. Nur ein Notbehelf: der Server übersetzt nach Accept-Language.
 */
const GERMAN = /[äöüß„]|\b(nicht|kein|keine|keinen|bitte|für|und|oder|wurde|ist|nur|darf|dürfen|gibt|höchstens|schon|unbekannt\w*|hast|bist|zu viele)\b/i;

const STATUS_KEY: [number, string][] = [
  [401, 'errors.expired'],
  [403, 'errors.forbidden'],
  [404, 'errors.not_found'],
  [429, 'errors.rate'],
];

/** Text für die Person: die Meldung des Servers, sonst eine verständliche statt „Fehler 500“. */
export function errorText(e: unknown, locale: Locale = 'de'): string {
  if (e instanceof MsgError) return translateMsg(locale, e.msg);
  if (!(e instanceof ApiError) || e.status === 0) return translate(locale, 'errors.offline');
  if (locale === 'en' && e.code) {
    const got = translate('en', `errors.code.${e.code}`, undefined, '\u0000');
    if (got !== '\u0000') return got;
  }
  // ältere Server schicken bei 422 eine Liste statt eines Satzes
  if (typeof e.detail === 'string' && e.detail && (locale === 'de' || !GERMAN.test(e.detail))) return e.detail;
  const key = STATUS_KEY.find(([status]) => status === e.status)?.[1] ?? (e.status >= 500 ? 'errors.server' : 'errors.generic');
  return translate(locale, key);
}
