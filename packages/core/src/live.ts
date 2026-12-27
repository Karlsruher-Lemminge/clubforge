/** Live-Standort (SPEC.md F-CHAT-10): wann ein Punkt gesendet wird und wie er angezeigt wird. Server: `live_location.py`. */
import { type Bounds, boundsOf, haversine, type LonLat } from './attachments';

/** Höchstens so oft senden, und nur, wenn sich die Person bewegt hat */
export const LIVE_SEND_MS = 15_000;
export const LIVE_MOVE_M = 20;
/** Jünger gilt als „gerade aktualisiert“ */
export const LIVE_FRESH_MS = 90_000;
export const LIVE_KINDS: readonly string[] = ['event', 'ride', 'dm'];

export interface LivePerson {
  id: string;
  name: string;
  expires_at: string;
  /** null, solange noch kein Punkt da ist */
  lat: number | null;
  lon: number | null;
  /** Meter */
  accuracy: number | null;
  at: string | null;
}

export interface SentPoint {
  at: LonLat;
  /** ms */
  time: number;
}

/** Wie lange der neue Punkt noch warten muss (0: jetzt senden); null: nicht nötig, die Person steht. */
export function sendIn(last: SentPoint | null, next: LonLat, now: number): number | null {
  if (!last) return 0;
  if (haversine(last.at, next) < LIVE_MOVE_M) return null;
  return Math.max(0, last.time + LIVE_SEND_MS - now);
}

/** Volle Minuten bis zum Ende, mindestens 1; 0 erst, wenn es vorbei ist. */
export const minutesLeft = (expiresAt: string, now: number): number => Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 60_000));

/** Alter des Punkts in Minuten; 0: gerade aktualisiert, null: kein Punkt. */
export function pointAge(at: string | null, now: number): number | null {
  if (!at) return null;
  const ms = now - Date.parse(at);
  return ms < LIVE_FRESH_MS ? 0 : Math.round(ms / 60_000);
}

export const livePoint = (p: LivePerson): LonLat | null => (p.lat === null || p.lon === null ? null : [p.lon, p.lat]);

/** Ausschnitt um alle Punkte, nie enger als rund 500 m: Sonst sähe man nur einen Punkt ohne Umgebung. */
export function liveBounds(points: LonLat[]): Bounds | null {
  const b = boundsOf(points);
  if (!b) return null;
  const lat = 0.0025;
  const lon = lat / Math.max(0.2, Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180));
  const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  return [Math.min(b[0], cx - lon), Math.min(b[1], cy - lat), Math.max(b[2], cx + lon), Math.max(b[3], cy + lat)];
}
