import { type AccessToken, apiArea, type AuthMethod, type AuthProvider, type ClubManifest, diag, WRONG_MEMBER } from '@clubforge/core';

import { activeLocale } from '../locale-active';

/** Bei welchem Verein angemeldet wird: Host (Schlüssel für Token und Datenbank), API-Basis und Manifest, falls geladen. */
export interface AuthTarget {
  host: string;
  apiBase: string;
  manifest: ClubManifest | null;
}

/** Anmeldung je Plattform (SPEC-v2 § 3.5): Cookie-Sitzung im Web, rotierendes Refresh-Token in der App. */
export interface AuthClient extends AuthProvider {
  /** Frisch vom Server: Besteht eine Sitzung, wem gehört sie und was darf sie? Nie das gemerkte Token (`getToken`). */
  restore(): Promise<AccessToken | null>;
  /** Login über einen OIDC-Weg (Web: Weiterleitung, App: System-Browser, Einmal-Code mit PKCE). `fresh`: Der Anbieter soll neu fragen. */
  login(method: AuthMethod, fresh?: boolean): Promise<AccessToken | null>;
  /** Link und Code per Mail anfordern (die Antwort sagt nie, ob die Adresse bekannt ist). */
  startEmail(email: string): Promise<void>;
  /** Code aus der Mail einlösen. */
  verifyEmail(email: string, code: string): Promise<AccessToken | null>;
  /**
   * Wartet auf eine Anmeldung von außen, solange der Login-Bildschirm offen ist: App und Desktop über die Rückleitung
   * (Link aus der Mail „In der App öffnen“, auch nach einem Kaltstart), Web über eine Sitzung aus einem anderen Tab.
   */
  listenReturn(onToken: (t: AccessToken) => void, onError: (message: string) => void): () => void;
  /** Weiteren Anmeldeweg mit dem eigenen Konto verknüpfen (Profil › Anmeldewege); `true`, wenn verknüpft. */
  linkIdentity(provider: string): Promise<boolean>;
  /**
   * Passkey als zweiter Schritt: bestätigen oder neu einrichten (dann mit Ersatzcodes, wenn es der erste zweite Schritt
   * ist). Web direkt, App und Desktop auf einer Seite im System-Browser. `null` = abgebrochen.
   */
  passkey(purpose: 'verify' | 'register'): Promise<{ codes: string[] | null } | null>;
  /** Beendet die Sitzung serverseitig, im Web nur die von `member`; lokale Daten löscht die Sitzungsschicht. */
  logout(member?: string): Promise<void>;
  /** Web: Person der zuletzt gesehenen Sitzung; ein anderer Tab kann sie gewechselt haben. Sonst null (nur eine Sitzung). */
  lastMember(): string | null;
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
    /** Ganze Problem-Antwort, wenn sie mehr sagt als `detail` (z. B. `issues` eines Plugin-Manifests) */
    readonly problem?: Record<string, unknown>,
  ) {
    super(code ?? `http_${status}`);
    this.name = 'ApiError'; // feste Klasse fürs Protokoll, minifiziert hieße sie sonst Error
  }
}

let wrongMember: () => void = () => undefined;
/** Meldet, dass die Sitzung nicht der Person gehört, die der Tab zeigt (`session.tsx` prüft sie dann neu). */
export function listenWrongMember(fn: () => void): () => void {
  wrongMember = fn;
  return () => {
    if (wrongMember === fn) wrongMember = () => undefined;
  };
}

/** Fehler aus einer Problem-Antwort; alle angemeldeten Aufrufe gehen hier durch, auch solche mit eigenem `fetch`. */
export async function failure(res: Response): Promise<ApiError> {
  const p = (await res.json().catch(() => null)) as ({ code?: string; detail?: string } & Record<string, unknown>) | null;
  if (res.status === 409 && p?.code === WRONG_MEMBER) wrongMember();
  return new ApiError(res.status, p?.code, p?.detail || undefined, p ?? undefined);
}

/** fetch mit einheitlichen Fehlern: Netzfehler werden zu ApiError(0), Problem-Antworten zu ApiError(status, code). */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  const call = { method: init?.method ?? 'GET', area: apiArea(url) };
  const began = Date.now();
  try {
    const headers = new Headers(init?.headers);
    if (!headers.has('Accept-Language')) headers.set('Accept-Language', activeLocale());
    res = await fetch(url, { ...init, headers });
  } catch {
    diag.log('api.failed', { ...call, status: 0 });
    throw new ApiError(0);
  }
  if (!res.ok) {
    const e = await failure(res);
    diag.log('api.failed', { ...call, status: res.status, code: e.code });
    throw e;
  }
  diag.log('api.ok', { ...call, ms: Date.now() - began });
  // 204 (z. B. Anmeldeweg löschen) hat keinen Body; json() würfe trotz Erfolg.
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export class SessionRevokedError extends Error {
  constructor() {
    super('session_revoked');
  }
}
