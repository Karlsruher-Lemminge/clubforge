/**
 * Eigener Standort im Browser und in der Desktop-App (`navigator.geolocation`); nativ: position.native.ts. Nur solange
 * jemand teilt und die App vorn ist, nie im Hintergrund.
 */
import type { LonLat } from '@clubforge/core';

export type PositionError = 'denied' | 'unavailable';

export interface Fix {
  at: LonLat;
  /** Meter */
  accuracy: number | null;
}

const OPTIONS: PositionOptions = { enableHighAccuracy: true, maximumAge: 15_000, timeout: 30_000 };
const reason = (e: GeolocationPositionError): PositionError => (e.code === e.PERMISSION_DENIED ? 'denied' : 'unavailable');
const fix = (p: GeolocationPosition): Fix => ({ at: [p.coords.longitude, p.coords.latitude], accuracy: p.coords.accuracy });
const available = () => typeof navigator !== 'undefined' && !!navigator.geolocation;

/** Fragt das System gleich noch? Dann erklärt die App es vorher. */
export async function willAsk(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state === 'prompt';
  } catch {
    return available();
  }
}

/** Holt die Erlaubnis (Rückfrage des Browsers); null: erteilt. */
export function requestPosition(): Promise<PositionError | null> {
  if (!available()) return Promise.resolve('unavailable');
  return new Promise((done) =>
    navigator.geolocation.getCurrentPosition(
      () => done(null),
      // Erlaubt, aber noch kein Empfang: Der erste Punkt kommt dann später
      (e) => done(reason(e) === 'denied' ? 'denied' : e.code === e.TIMEOUT ? null : 'unavailable'),
      { ...OPTIONS, timeout: 10_000 },
    ),
  );
}

export function watchPosition(onFix: (f: Fix) => void, onError: (e: PositionError) => void): () => void {
  if (!available()) {
    onError('unavailable');
    return () => undefined;
  }
  const id = navigator.geolocation.watchPosition((p) => onFix(fix(p)), (e) => onError(reason(e)), OPTIONS);
  return () => navigator.geolocation.clearWatch(id);
}
