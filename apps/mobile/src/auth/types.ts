import type { AccessToken, AuthProvider, ClubManifest } from '@clubforge/core';

import { activeLocale } from '../locale-active';

/** Bei welchem Verein angemeldet wird: Host (Schlüssel für Token und Datenbank), API-Basis und Manifest, falls geladen. */
export interface AuthTarget {
  host: string;
  apiBase: string;
  manifest: ClubManifest | null;
}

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
  apiSend<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
}

/** Fehlgeschlagener API-Aufruf; status 0 heißt: keine Verbindung. code/detail aus der Problem-Antwort (SPEC.md § 7.1). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly detail?: string,
  ) {
    super(code ?? `http_${status}`);
  }
}

/** fetch mit einheitlichen Fehlern: Netzfehler werden zu ApiError(0), Problem-Antworten zu ApiError(status, code). */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    const headers = new Headers(init?.headers);
    if (!headers.has('Accept-Language')) headers.set('Accept-Language', activeLocale());
    res = await fetch(url, { ...init, headers });
  } catch {
    throw new ApiError(0);
  }
  if (!res.ok) {
    const p = (await res.json().catch(() => null)) as { code?: string; detail?: string } | null;
    throw new ApiError(res.status, p?.code, p?.detail || undefined);
  }
  return (await res.json()) as T;
}

export class SessionRevokedError extends Error {
  constructor() {
    super('session_revoked');
  }
}
