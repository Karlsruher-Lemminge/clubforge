/** Web: genau ein Verein, nämlich der Ursprung der Seite (relative API über Caddy); nichts wird gespeichert. */
import { addClub, type ClubList, emptyClubList } from '@clubforge/core';

export async function loadClubs(): Promise<ClubList> {
  const list = addClub(emptyClubList(), { host: window.location.host, manifest: null }, Date.now());
  // Die Browser-Datenbank behält ihren Namen `cf-<member>.db`
  return { ...list, clubs: list.clubs.map((c) => ({ ...c, legacy_db: true })) };
}

export async function saveClubs(_list: ClubList): Promise<void> {}

export async function forgetClub(_host: string): Promise<void> {}
