/**
 * Desktop-App: verbundene Vereine wie in der Handy-App (SPEC-plattform § 5.3). Liste und Manifeste stehen im Speicher
 * des Webviews (nichts Geheimes), die Refresh-Tokens im Schlüsselbund des Systems (auth.desktop.ts).
 */
import { type ClubEntry, type ClubList, type ClubManifest, emptyClubList, hostKey, parseManifest } from '@clubforge/core';

import { APP_VERSION } from '../config';
import { secrets } from '../desktop/bridge';
import { refreshKey } from './keys';

const LIST_KEY = 'cf-desktop-clubs';
const manifestKey = (host: string) => `cf-desktop-manifest.${hostKey(host)}`;

interface Stored {
  clubs: Omit<ClubEntry, 'manifest'>[];
  active: string | null;
  seeded: boolean;
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readManifest(host: string): ClubManifest | null {
  try {
    const raw = read(manifestKey(host));
    return raw ? parseManifest(JSON.parse(raw), APP_VERSION, host) : null;
  } catch {
    return null; // beschädigt oder für diese App zu neu: beim nächsten Besuch neu laden
  }
}

/** Nur im Web belegt (letztes Manifest aus dem Browser-Speicher). */
export function launchColor(): string | null {
  return null;
}

export async function loadClubs(): Promise<ClubList> {
  try {
    const raw = read(LIST_KEY);
    if (!raw) return emptyClubList();
    const s = JSON.parse(raw) as Stored;
    const clubs = s.clubs.map((c) => ({ ...c, unread: c.unread ?? 0, unsent: c.unsent ?? 0, manifest: readManifest(c.host) }));
    return { clubs, active: clubs.some((c) => c.host === s.active) ? s.active : (clubs[0]?.host ?? null), seeded: true };
  } catch {
    return emptyClubList();
  }
}

export async function saveClubs(list: ClubList): Promise<void> {
  const stored: Stored = { clubs: list.clubs.map(({ manifest: _m, ...rest }) => rest), active: list.active, seeded: true };
  try {
    window.localStorage.setItem(LIST_KEY, JSON.stringify(stored));
    for (const c of list.clubs) {
      if (c.manifest) window.localStorage.setItem(manifestKey(c.host), JSON.stringify(c.manifest));
      else window.localStorage.removeItem(manifestKey(c.host));
    }
  } catch {
    // Speicher voll oder gesperrt: beim nächsten Start fehlt die Änderung, die Anmeldung bleibt im Schlüsselbund
  }
}

/** Entfernt Token und Manifest eines Vereins (die Liste speichert `saveClubs`). */
export async function forgetClub(host: string): Promise<void> {
  await secrets.delete(refreshKey(host));
  try {
    window.localStorage.removeItem(manifestKey(host));
  } catch {
    /* nichts zu tun */
  }
}

/** Nur im Web nötig: Hier wechselt die Person nur über die Anmeldeseite, die Ansicht entsteht danach neu. */
export const reopenAs = (_member: string): boolean => false;
