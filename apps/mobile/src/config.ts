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

/**
 * Vereinsname und Farben aus der Build-Konfiguration (SPEC-v2 § 1: ein Produkt, Branding pro Verein). Im Web und
 * solange noch kein Manifest geladen ist, gilt das; sonst das Manifest des aktiven Vereins (src/clubs/branding.ts).
 */
export const CLUB = {
  name: process.env.EXPO_PUBLIC_CLUB_NAME || 'Clubforge',
  primary: process.env.EXPO_PUBLIC_CLUB_PRIMARY || '#095291',
  dark: process.env.EXPO_PUBLIC_CLUB_DARK || '#021934',
  accent: process.env.EXPO_PUBLIC_CLUB_ACCENT || '#76cae5',
  /** Nur für Ungelesen-Zähler. */
  signal: process.env.EXPO_PUBLIC_CLUB_SIGNAL || '#e8590c',
  /** Optionales weißes Logo (URL oder Pfad unter dem Web-Ursprung, SVG oder Bild); ohne Logo die Wortmarke. */
  logo: process.env.EXPO_PUBLIC_CLUB_LOGO || undefined,
};
