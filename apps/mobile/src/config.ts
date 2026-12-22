import { httpsUrl } from '@clubforge/core';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Desktop-App (Tauri, SPEC-desktop): Web-Laufzeit, aber angemeldet und verbunden wie die Handy-App (mehrere Vereine,
 * PKCE im System-Browser, Bearer-Tokens). Die Module mit `.desktop.ts` ersetzen dort ihre `.web.ts`-Fassung.
 */
export const DESKTOP = Platform.OS === 'web' && process.env.EXPO_PUBLIC_DESKTOP === '1';

/** Fest eingebauter Verein der App (Build-Konfiguration); im Web leer: dort gilt derselbe Ursprung (Caddy). */
export const BUILD_API_URL = Platform.OS === 'web' ? '' : (process.env.EXPO_PUBLIC_API_URL ?? '');

/**
 * Mehrere Vereine verbinden und wechseln (App und Desktop-App). Mit fester `EXPO_PUBLIC_API_URL` verhält sich die App
 * wie ein Einzel-Vereins-Build, außer `EXPO_PUBLIC_MULTI_CLUB=1` ist gesetzt; ohne feste Adresse ist es immer an.
 */
export const MULTI_CLUB = DESKTOP || (Platform.OS !== 'web' && (!BUILD_API_URL || process.env.EXPO_PUBLIC_MULTI_CLUB === '1'));

/** Seite liegt beim Verein (Web-Export hinter Caddy): API, Manifest und Anmeldung relativ zum eigenen Ursprung. */
export const SAME_ORIGIN = Platform.OS === 'web' && !DESKTOP;

export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
/** Commit-Kurz-ID des Builds (CI setzt EXPO_PUBLIC_BUILD); leer bei lokalen Builds. */
export const APP_BUILD = process.env.EXPO_PUBLIC_BUILD || '';

/** Quelltext in „Über die App“; ohne EXPO_PUBLIC_SOURCE_URL fehlt der Knopf. */
export const SOURCE_URL = process.env.EXPO_PUBLIC_SOURCE_URL || '';
/**
 * Seiten des Herausgebers der App (nicht des Vereins), Pflicht im Store-Build (app.config.ts). Fehlende lässt die App weg.
 */
export const PUBLISHER = {
  privacy: httpsUrl(process.env.EXPO_PUBLIC_PRIVACY_URL),
  support: httpsUrl(process.env.EXPO_PUBLIC_SUPPORT_URL),
  terms: httpsUrl(process.env.EXPO_PUBLIC_TERMS_URL),
};
/** Bedingungen, denen vor der ersten Anmeldung zugestimmt wird: nur in den Handy-Apps, `null` heißt keine Abfrage. */
export const TERMS_TO_ACCEPT = Platform.OS === 'web' ? null : PUBLISHER.terms;
/** Host der Demo-Instanz für „Demo ansehen“ auf dem ersten Bildschirm; leer: kein Knopf. */
export const DEMO_HOST = process.env.EXPO_PUBLIC_DEMO_HOST || '';
export const PROJECT_URL = 'https://karlsruher-lemminge.github.io/clubforge-site/';
export const LICENSE_NAME = 'AGPL-3.0-or-later';

/**
 * Vereinsname und Farben aus der Build-Konfiguration (SPEC-v2 § 1: ein Produkt, Branding pro Verein); ohne Angabe die
 * clubforge-Farben. Im Web und
 * solange noch kein Manifest geladen ist, gilt das; sonst das Manifest des aktiven Vereins (src/clubs/branding.ts).
 */
export const CLUB = {
  name: process.env.EXPO_PUBLIC_CLUB_NAME || 'Clubforge',
  primary: process.env.EXPO_PUBLIC_CLUB_PRIMARY || '#d9540c',
  dark: process.env.EXPO_PUBLIC_CLUB_DARK || '#1b1714',
  accent: process.env.EXPO_PUBLIC_CLUB_ACCENT || '#f26a1b',
  /** Nur für Ungelesen-Zähler. */
  signal: process.env.EXPO_PUBLIC_CLUB_SIGNAL || '#d9540c',
  /** Optionales weißes Logo (URL oder Pfad unter dem Web-Ursprung, SVG oder Bild); ohne Logo die Wortmarke. */
  logo: process.env.EXPO_PUBLIC_CLUB_LOGO || undefined,
};
