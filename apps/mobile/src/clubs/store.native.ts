/**
 * Liste der verbundenen Vereine im Schlüsselbund (expo-secure-store): die Liste selbst, je Verein das zuletzt
 * geladene Manifest und (in auth.native.ts) das Refresh-Token. Sie überlebt App-Updates; die Datenbanken liegen
 * getrennt je Verein und Mitglied.
 */
import {
  type ClubEntry,
  type ClubList,
  type ClubManifest,
  emptyClubList,
  hostKey,
  parseManifest,
  seedFromBuild,
} from '@clubforge/core';
import * as SecureStore from 'expo-secure-store';

import { APP_VERSION, BUILD_API_URL } from '../config';
import { LEGACY_REFRESH_KEY, refreshKey } from './keys';

/** Nur im Web belegt (letztes Manifest aus dem Browser-Speicher). */
export function launchColor(): string | null {
  return null;
}

const LIST_KEY = 'cf.clubs';
const manifestKey = (host: string) => `cf.manifest.${hostKey(host)}`;
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

interface Stored {
  clubs: Omit<ClubEntry, 'manifest'>[];
  active: string | null;
  seeded: boolean;
}

async function readManifest(host: string): Promise<ClubManifest | null> {
  try {
    const raw = await SecureStore.getItemAsync(manifestKey(host));
    return raw ? parseManifest(JSON.parse(raw), APP_VERSION, host) : null;
  } catch {
    return null; // beschädigt oder für diese App zu neu: beim nächsten Besuch neu laden
  }
}

async function readList(): Promise<ClubList> {
  try {
    const raw = await SecureStore.getItemAsync(LIST_KEY);
    if (!raw) return emptyClubList();
    const s = JSON.parse(raw) as Stored;
    const clubs = await Promise.all(s.clubs.map(async (c) => ({ ...c, unread: c.unread ?? 0, unsent: c.unsent ?? 0, manifest: await readManifest(c.host) })));
    return { clubs, active: clubs.some((c) => c.host === s.active) ? s.active : (clubs[0]?.host ?? null), seeded: !!s.seeded };
  } catch {
    return emptyClubList();
  }
}

export async function saveClubs(list: ClubList): Promise<void> {
  const stored: Stored = { clubs: list.clubs.map(({ manifest: _m, ...rest }) => rest), active: list.active, seeded: list.seeded };
  await SecureStore.setItemAsync(LIST_KEY, JSON.stringify(stored), OPTIONS);
  await Promise.all(
    list.clubs.map((c) =>
      c.manifest ? SecureStore.setItemAsync(manifestKey(c.host), JSON.stringify(c.manifest), OPTIONS) : SecureStore.deleteItemAsync(manifestKey(c.host)),
    ),
  );
}

/**
 * Beim Start: Liste lesen. Eine Installation mit fester API-Adresse und gespeichertem Token (Einzel-Verein) wird
 * einmalig als erster Verein übernommen; das Token zieht in den Eintrag dieses Vereins um, die Person bleibt angemeldet.
 */
export async function loadClubs(): Promise<ClubList> {
  let list = await readList();
  if (!list.seeded && BUILD_API_URL) {
    const legacy = await SecureStore.getItemAsync(LEGACY_REFRESH_KEY).catch(() => null);
    const seeded = seedFromBuild(list, { apiUrl: BUILD_API_URL, hasLegacyToken: !!legacy }, Date.now());
    const host = seeded.clubs.length > list.clubs.length ? seeded.clubs[seeded.clubs.length - 1].host : null;
    // Reihenfolge: erst das neue Token, dann die Liste, dann das alte Token löschen – bei Abbruch bleibt nichts liegen
    if (legacy && host) await SecureStore.setItemAsync(refreshKey(host), legacy, OPTIONS);
    list = seeded;
    await saveClubs(list);
    if (legacy) await SecureStore.deleteItemAsync(LEGACY_REFRESH_KEY).catch(() => undefined);
  }
  return list;
}

/** Entfernt Token und Manifest eines Vereins (die Liste speichert `saveClubs`). */
export async function forgetClub(host: string): Promise<void> {
  await Promise.all([SecureStore.deleteItemAsync(refreshKey(host)), SecureStore.deleteItemAsync(manifestKey(host))]).catch(() => undefined);
}

/** Nur im Web nötig: Hier wechselt die Person nur über die Anmeldeseite, die Ansicht entsteht danach neu. */
export const reopenAs = (_member: string): boolean => false;
