/**
 * Was die App dem Server über sich nennt (Entwurf Diagnose § 3.1): Version, Plattform, Hauptversion des Betriebssystems,
 * bei der Anmeldung und mit jedem Refresh. Kein Gerätemodell. Am Desktop bleibt die Hauptversion leer: Der User-Agent
 * nennt dort feste, veraltete Werte.
 */
import { osMajor } from '@clubforge/core';
import { Platform } from 'react-native';

import { APP_VERSION } from '../config';

/** iOS „27.2“; Android nennt in `Platform.Version` die API-Stufe, die Version steht in `Release`. */
export const osVersion = (): number | null =>
  Platform.OS === 'web' ? null : osMajor(Platform.OS === 'android' ? (Platform.constants as { Release?: string }).Release : Platform.Version);

export const clientInfo = (platform: string) => ({ platform, app_version: APP_VERSION, os_major: osVersion() });
