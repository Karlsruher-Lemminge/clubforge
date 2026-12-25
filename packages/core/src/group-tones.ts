/**
 * Unterscheidbare Gruppenfarben (Umbau 0.8.3): Teilen sich mehrere Gruppen einer Abteilung dieselbe Farbe, behält die
 * erste sie, die weiteren bekommen abgeleitete Töne derselben Farbe. Nur Anzeige, gespeichert bleibt die Farbe der Gruppe.
 *
 * Stabil je Gruppe: Die Reihenfolge folgt der ID (UUIDv7, also dem Anlegen); eine neue Gruppe ändert die Töne der
 * vorhandenen nicht. Archivierte zählen mit. Private Gruppen anderer kennt das Gerät nicht, der Ton kann sich deshalb
 * zwischen Personen unterscheiden.
 */
import { fromHsl, parseHex, toHsl } from './color';

export interface ToneSource {
  id: string;
  color: string | null;
  department_id: string | null;
}

const HEX = /^#[0-9a-f]{6}$/i;
/** Abstand im RGB-Raum, ab dem zwei kleine Farbquadrate nebeneinander als verschieden durchgehen. */
const MIN_DISTANCE = 48;

/** Verschiebung von Farbton (Grad) und Helligkeit; der Farbton bleibt nah an der Farbe der Abteilung. */
const STEPS: [dh: number, dl: number][] = [
  [0, -0.16], [0, 0.16], [16, -0.08], [-16, 0.08], [16, 0.2], [-16, -0.2], [28, 0], [-28, 0], [28, -0.18], [-28, 0.18], [28, 0.18], [-28, -0.18],
  // Grautöne kennen keinen Farbton
  [0, 0.3], [0, -0.32], [0, 0.45], [0, -0.48],
];

export function toneDistance(a: string, b: string): number {
  const [x, y] = [parseHex(a), parseHex(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

function shift(color: string, [dh, dl]: [number, number]): string {
  const [h, s, l] = toHsl(color);
  return fromHsl([(h + dh + 360) % 360, s, Math.min(0.78, Math.max(0.2, l + dl))]);
}

/** Gruppe → angezeigte Farbe; Gruppen ohne gültige Farbe fehlen. */
export function groupTones(groups: readonly ToneSource[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Map<string, string[]>();
  for (const g of [...groups].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!HEX.test(g.color ?? '')) continue;
    const base = (g.color as string).toLowerCase();
    const key = `${g.department_id ?? ''}/${base}`;
    const taken = used.get(key) ?? [];
    // Alle Töne vergeben (mehr als ein Dutzend Gruppen): von vorn
    const tone = taken.length ? (STEPS.map((s) => shift(base, s)).find((c) => taken.every((x) => toneDistance(x, c) >= MIN_DISTANCE)) ?? shift(base, STEPS[(taken.length - 1) % STEPS.length])) : base;
    used.set(key, [...taken, tone]);
    out.set(g.id, tone);
  }
  return out;
}
