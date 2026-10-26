/**
 * Online-Commands (SPEC-v2 § 4.5, Spalte „Offline –“): gehen direkt an den Server statt in die Queue, damit die
 * Person das Ergebnis sofort sieht (z. B. „3 Termine entfallen“). Ohne Netz: Hinweis statt Warteschlange.
 */
import { type Locale, MsgError, translate, translateMsg, uuid7 } from '@clubforge/core';
import { useRef } from 'react';

import type { AuthClient } from './auth/types';
import { ApiError } from './auth/types';

/**
 * Absicht eines Formulars (z. B. „Termin anlegen“): Ihr Idempotency-Key bleibt gleich, solange der Ausgang unklar ist
 * (kein Netz, Serverfehler). Kam die Antwort zwar an, aber nicht bis zum Gerät, liefert die Wiederholung so das erste
 * Ergebnis, statt den Command ein zweites Mal auszuführen. Nach einer klaren Antwort gilt ein neuer Key.
 */
export interface Intent {
  key: string | null;
}

export function useIntent(): Intent {
  return useRef<Intent>({ key: null }).current;
}

export async function runOnline<T = Record<string, unknown>>(auth: AuthClient, name: string, payload: unknown, intent?: Intent): Promise<T> {
  const key = intent ? (intent.key ??= uuid7()) : uuid7();
  try {
    const res = await auth.apiSend<{ ok: boolean; result: T }>('POST', `/api/v1/commands/${name}`, payload, { 'Idempotency-Key': key });
    if (intent) intent.key = null;
    return res.result;
  } catch (e) {
    // Fachliche Ablehnung (4xx): der Server hat sie unter diesem Key gespeichert, ein geänderter Versuch braucht einen neuen
    if (intent && e instanceof ApiError && e.status > 0 && e.status < 500) intent.key = null;
    throw e;
  }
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
