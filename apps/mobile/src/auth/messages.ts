/**
 * Verständliche Meldungen zu Login-Fehlern. Die Codes kommen vom Server (`LOGIN_ERRORS` in server/clubforge/login_broker.py, dazu die Problem-Codes der Anmeldung per Mail):
 * im Web als `/anmelden?fehler=<code>`, in der App aus der Rückleitung (`error=`) oder der Problem-Antwort von /auth/native/redeem und /auth/native/email.
 * Ohne Hook, weil auth.native.ts `loginErrorText` direkt ruft: die Sprache ist `activeLocale()`.
 */
import { translate } from '@clubforge/core';

import { activeLocale } from '../locale-active';

export interface LoginError {
  title: string;
  /** Der nächste Schritt. */
  hint: string;
}

const LOGIN_CODES = [
  'not_member',
  'member_conflict',
  'identity_conflict',
  'email_not_verified',
  'invalid_state',
  'oidc_error',
  'token_exchange_failed',
  'invalid_id_token',
  'app_blocked',
  'server_unavailable',
  'token_reused',
  'cookie_required',
  'domain_not_allowed',
  'claim_missing',
  'identity_taken',
  'method_unavailable',
  'link_expired',
  'login_required',
  'login_failed',
  'invalid_grant',
  'invalid_code',
  'rate_limited',
  'invalid_email',
  'invalid_redirect',
  'foreign_return',
] as const;

export function loginError(code?: string | null): LoginError {
  const key = code && (LOGIN_CODES as readonly string[]).includes(code) ? code : 'fallback';
  const locale = activeLocale();
  return {
    title: translate(locale, `auth.login.${key}.title`),
    hint: translate(locale, `auth.login.${key}.hint`),
  };
}

/** Eine Zeile für die App (Anzeige unter dem Anmelden-Knopf). */
export function loginErrorText(code?: string | null): string {
  const e = loginError(code);
  return `${e.title} ${e.hint}`;
}
