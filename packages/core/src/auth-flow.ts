/**
 * Bausteine der Anmeldung über den Server (SPEC-anmeldung § 4): Start-Adresse eines Wegs, PKCE und das Lesen der
 * Rückleitung an die App. Ohne Plattform-Code; Zufall und SHA-256 liefert die App.
 */

/** base64url ohne Auffüllung (RFC 7636), aus Bytes oder aus normalem base64. */
export function base64Url(input: Uint8Array | string): string {
  let b64: string;
  if (typeof input === 'string') b64 = input;
  else {
    let bin = '';
    input.forEach((b) => (bin += String.fromCharCode(b)));
    b64 = btoa(bin);
  }
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface AuthReturn {
  code: string | null;
  state: string | null;
  error: string | null;
  /** Verknüpfen: löst die App mit ihrem PKCE-Prüfwert und ihrer Sitzung ein */
  linkCode: string | null;
  /** Zweiter Schritt aus der Seite im System-Browser (`second-factor/browser`) */
  secondCode: string | null;
}

/** Werte aus `org.clubforge.app:/oauth/<host>?code=…&state=…` (oder `error=…`, `link_code=…`). */
export function parseAuthReturn(url: string): AuthReturn {
  const q = url.split('#')[0].split('?')[1] ?? '';
  const p = new URLSearchParams(q);
  return { code: p.get('code'), state: p.get('state'), error: p.get('error'), linkCode: p.get('link_code'), secondCode: p.get('second_code') };
}

/** Start eines OIDC-Wegs beim Server; `apiBase` ohne `/api/v1` (leer im Web). */
export function oidcStartUrl(apiBase: string, method: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  return `${apiBase}/api/v1/auth/oidc/${encodeURIComponent(method)}/start?${q.toString()}`;
}

/** Vorlagen für OIDC-Anbieter (Server: `login_broker.TEMPLATES`). */
export const AUTH_TEMPLATES = ['google', 'microsoft', 'authentik', 'keycloak', 'zitadel', 'generic'] as const;
export type AuthTemplate = (typeof AUTH_TEMPLATES)[number];
/** Herkunft einer Adresse in `member_email` (Server: `auth_providers.EMAIL_SOURCES`). */
export const AUTH_EMAIL_SOURCES = ['primary', 'private', 'company', 'company_invoice', 'workspace', 'other', 'manual'] as const;
/** Warum ein Weg nicht nutzbar ist (`ProviderCfg.reason`, Verbindungstest). */
export const AUTH_PROVIDER_REASONS = ['no_smtp', 'zitadel_missing', 'incomplete', 'discovery_failed'] as const;
