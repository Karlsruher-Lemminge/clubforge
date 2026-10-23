import Constants from 'expo-constants';
import { Platform } from 'react-native';

/** Fest eingebauter Verein der App (Build-Konfiguration); im Web leer: dort gilt derselbe Ursprung (Caddy). */
export const BUILD_API_URL = Platform.OS === 'web' ? '' : (process.env.EXPO_PUBLIC_API_URL ?? '');

/**
 * Mehrere Vereine verbinden und wechseln (nur App). Mit fester `EXPO_PUBLIC_API_URL` verhält sich die App wie ein
 * Einzel-Vereins-Build, außer `EXPO_PUBLIC_MULTI_CLUB=1` ist gesetzt; ohne feste Adresse ist es immer an.
 */
export const MULTI_CLUB = Platform.OS !== 'web' && (!BUILD_API_URL || process.env.EXPO_PUBLIC_MULTI_CLUB === '1');

export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';
/** Commit-Kurz-ID des Builds (CI setzt EXPO_PUBLIC_BUILD); leer bei lokalen Builds. */
export const APP_BUILD = process.env.EXPO_PUBLIC_BUILD || '';

/**
 * Adressen für „Über die App“. Solange das Repository privat ist, bleibt `SOURCE_URL` leer; die Seite zeigt dann
 * „Quelltext wird mit dem Pilot veröffentlicht“. Zum Einschalten hier die Adresse eintragen (oder EXPO_PUBLIC_SOURCE_URL).
 */
export const SOURCE_URL = process.env.EXPO_PUBLIC_SOURCE_URL || '';
export const PROJECT_URL = 'https://cygnusb.github.io/clubforge-site/';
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
