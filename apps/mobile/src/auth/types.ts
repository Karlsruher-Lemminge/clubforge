import type { AccessToken, AuthProvider } from '@clubforge/core';

/** Anmeldung je Plattform (SPEC-v2 § 3.5): Cookie-Sitzung im Web, rotierendes Refresh-Token in der App. */
export interface AuthClient extends AuthProvider {
  /** Beim Start: besteht schon eine Sitzung? */
  restore(): Promise<AccessToken | null>;
  /** Startet den Login (Web: Weiterleitung, App: System-Browser mit PKCE). */
  login(): Promise<AccessToken | null>;
  /** Beendet die Sitzung serverseitig; lokale Daten löscht die Sitzungsschicht. */
  logout(): Promise<void>;
  /** Lesender API-Aufruf mit der passenden Anmeldung (z. B. Suche). */
  apiGet<T>(path: string): Promise<T>;
  /** Schreibender API-Aufruf außerhalb der Command-Queue (nur online, z. B. Einstellungen). */
  apiSend<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

export class SessionRevokedError extends Error {
  constructor() {
    super('session_revoked');
  }
}
