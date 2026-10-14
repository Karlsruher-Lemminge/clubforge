/**
 * Web: genau ein Verein, nämlich der Ursprung der Seite (relative API über Caddy). Gespeichert wird nur sein Manifest
 * (Name, Farben, Begriffe), damit der erste Aufbau nach dem Neuladen schon im Aussehen des Vereins erscheint statt kurz
 * mit den Build-Werten; die Liste selbst wird nicht abgelegt.
 */
import { addClub, type ClubList, type ClubManifest, emptyClubList } from '@clubforge/core';

const KEY = 'cf-club-manifest';

function cachedManifest(): ClubManifest | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as ClubManifest) : null;
  } catch {
    return null; // privater Modus oder gesperrter Speicher
  }
}

/** Hintergrundfarbe des zuletzt gesehenen Vereins (synchron, für den allerersten Frame). */
export function launchColor(): string | null {
  return cachedManifest()?.theme.light.navy ?? null;
}

export async function loadClubs(): Promise<ClubList> {
  const list = addClub(emptyClubList(), { host: window.location.host, manifest: cachedManifest() }, Date.now());
  // Die Browser-Datenbank behält ihren Namen `cf-<member>.db`
  return { ...list, clubs: list.clubs.map((c) => ({ ...c, legacy_db: true })) };
}

export async function saveClubs(list: ClubList): Promise<void> {
  const m = list.clubs[0]?.manifest;
  try {
    if (m) window.localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    // ohne Speicher gilt beim nächsten Laden wieder der Build-Wert, bis das Manifest da ist
  }
}

export async function forgetClub(_host: string): Promise<void> {}
