/**
 * Seite des Servers, die auf die Anmeldung wartet (`/anmelden?next=…`): die Zustimmung für einen Assistenten
 * (server/clubforge/personal/oauth.py) oder die Anmeldung bei einer App (server/clubforge/oidc). Nur diese Adressen, damit
 * niemand über einen Link woandershin weiterleitet; die Anfrage selbst liegt im Cookie.
 */
export type ServerNext = '/api/v1/oauth/authorize' | '/api/v1/oidc/authorize';
const PAGES: readonly string[] = ['/api/v1/oauth/authorize', '/api/v1/oidc/authorize'] satisfies ServerNext[];

const query = () => new URLSearchParams(window.location.search);

export const serverNext = (): ServerNext | null => {
  const next = window.location.pathname === '/anmelden' ? query().get('next') : null;
  return next && PAGES.includes(next) ? (next as ServerNext) : null;
};

/** Zustimmen verlangt immer eine neue Anmeldung, eine App nur, wenn sie es sagt (`neu=1`). */
export const nextNeedsFresh = (): boolean => {
  const next = serverNext();
  return next === '/api/v1/oauth/authorize' || (next !== null && query().get('neu') === '1');
};
