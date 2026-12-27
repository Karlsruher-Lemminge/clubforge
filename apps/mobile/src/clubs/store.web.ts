/**
 * Web: genau ein Verein, nämlich der Ursprung der Seite (relative API über Caddy). Gespeichert wird nur sein Manifest
 * (Name, Farben, Begriffe), damit der erste Aufbau nach dem Neuladen schon im Aussehen des Vereins erscheint statt kurz
 * mit den Build-Werten; die Liste selbst wird nicht abgelegt. Dazu die zuletzt angemeldete Person: Wie in der App zeigt
 * die Seite dann beim Neuladen ohne Server (Wartung, kein Netz) die lokalen Daten, statt zur Anmeldung zu springen.
 */
import { addClub, type ClubList, type ClubManifest, emptyClubList } from '@clubforge/core';

const KEY = 'cf-club-manifest';
const MEMBER_KEY = 'cf-club-member';

function cachedMember(): string | null {
  try {
    return window.localStorage.getItem(MEMBER_KEY);
  } catch {
    return null;
  }
}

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
  const list = addClub(emptyClubList(), { host: window.location.host, manifest: cachedManifest(), member_id: cachedMember() }, Date.now());
  // Die Browser-Datenbank behält ihren Namen `cf-<member>.db`
  return { ...list, clubs: list.clubs.map((c) => ({ ...c, legacy_db: true })) };
}

export async function saveClubs(list: ClubList): Promise<void> {
  const m = list.clubs[0]?.manifest;
  const member = list.clubs[0]?.member_id;
  try {
    if (m) window.localStorage.setItem(KEY, JSON.stringify(m));
    if (member) window.localStorage.setItem(MEMBER_KEY, member);
    else window.localStorage.removeItem(MEMBER_KEY);
  } catch {
    // ohne Speicher gilt beim nächsten Laden wieder der Build-Wert, bis das Manifest da ist
  }
}

/**
 * Personenwechsel im offenen Tab: Seite neu laden, damit weder Treffer noch getippter Text der vorigen Person stehen
 * bleiben. Die Adresse bleibt, nur das Suchwort nicht: Es ist eine Eingabe der vorigen Person. `false` ohne nutzbaren Speicher: Der nächste Start öffnete wieder die vorige Person und
 * lüde endlos neu.
 */
export function reopenAs(member: string): boolean {
  try {
    window.localStorage.setItem(MEMBER_KEY, member);
  } catch {
    return false;
  }
  if (cachedMember() !== member) return false;
  const url = new URL(window.location.href);
  if (url.pathname === '/search' && url.searchParams.has('q')) {
    url.searchParams.delete('q');
    window.history.replaceState(window.history.state, '', url);
  }
  window.location.reload();
  return true;
}

export async function forgetClub(_host: string): Promise<void> {}
