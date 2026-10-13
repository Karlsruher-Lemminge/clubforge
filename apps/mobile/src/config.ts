import Constants from 'expo-constants';
import { Platform } from 'react-native';

/** API-Basis: im Web derselbe Ursprung (Caddy), in der App aus der Build-Konfiguration. */
export const API_URL = Platform.OS === 'web' ? '' : (process.env.EXPO_PUBLIC_API_URL ?? '');

export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

/** Vereinsname und Farben (SPEC-v2 § 1: ein Produkt, Branding pro Verein). */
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
