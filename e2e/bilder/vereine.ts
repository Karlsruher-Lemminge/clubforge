import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ownerSql } from '../tests/helpers';

/** Drei erfundene Vereine der Startseite; die Logos sind dieselben Dateien wie auf der Webseite. */
const CLUBS = {
  tri: { name: 'Triathlon Musterstadt', short_name: 'Tri Musterstadt', primary: '#1f5fbf', dark: '#0c2340', accent: '#4aa3ff', group: { one: 'Gruppe', other: 'Gruppen', gender: 'f' } },
  rad: { name: 'Radtreff Beispiel', short_name: 'Radtreff', primary: '#1c7a4c', dark: '#12291d', accent: '#5fd08f', group: { one: 'Team', other: 'Teams', gender: 'n' } },
  turn: { name: 'Turnverein Beispielheim', short_name: 'TV Beispielheim', primary: '#b3261e', dark: '#2b1113', accent: '#ff8a80', group: { one: 'Riege', other: 'Riegen', gender: 'f' } },
} as const;
export type Club = keyof typeof CLUBS;

export async function setSetting(key: string, value: object) {
  await ownerSql('DELETE FROM club_setting WHERE key = $1', [key]);
  await ownerSql('INSERT INTO club_setting (id, key, value) VALUES ($1, $2, $3)', [randomUUID(), key, JSON.stringify(value)]);
}

/** Der Testverein trägt Namen, Farben, Logo und Begriffe des gewählten Vereins. */
export async function wear(club: Club) {
  const { group, ...brand } = CLUBS[club];
  const logo = readFileSync(`/site/img/verein-${club}.svg`);
  const sha = createHash('sha256').update(logo).digest('hex');
  await ownerSql("INSERT INTO club_asset (id, sha256, content_type, data) VALUES ($1, $2, 'image/svg+xml', $3) ON CONFLICT DO NOTHING", [randomUUID(), sha, logo]);
  await setSetting('brand', { ...brand, signal: brand.primary, signal_dark: brand.accent, logo: sha, logo_light: sha, favicon: sha });
  await setSetting('terms', { group });
  // Der Server liest die Einstellungen alle fünf Sekunden neu
  await new Promise((r) => setTimeout(r, 8000));
}
