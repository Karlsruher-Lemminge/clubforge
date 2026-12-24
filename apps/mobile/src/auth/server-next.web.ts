/**
 * Seite des Servers, die auf die Anmeldung wartet (`/anmelden?next=…`): die Zustimmung für einen Assistenten
 * (server/clubforge/personal/oauth.py). Nur diese eine Adresse, damit niemand über einen Link woandershin weiterleitet.
 */
const CONSENT = '/api/v1/oauth/authorize';

export const serverNext = (): string | null =>
  window.location.pathname === '/anmelden' && new URLSearchParams(window.location.search).get('next') === CONSENT ? CONSENT : null;
