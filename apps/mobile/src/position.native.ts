/** Eigener Standort in den Apps (expo-location): nur mit „Beim Verwenden der App“, keine Abfrage im Hintergrund. */
import { LIVE_MOVE_M, LIVE_SEND_MS } from '@clubforge/core';
import * as Location from 'expo-location';

import type { Fix, PositionError } from './position';

export type { Fix, PositionError } from './position';

export async function willAsk(): Promise<boolean> {
  return (await Location.getForegroundPermissionsAsync()).status === Location.PermissionStatus.UNDETERMINED;
}

export async function requestPosition(): Promise<PositionError | null> {
  if (!(await Location.requestForegroundPermissionsAsync()).granted) return 'denied';
  return (await Location.hasServicesEnabledAsync()) ? null : 'unavailable';
}

export function watchPosition(onFix: (f: Fix) => void, onError: (e: PositionError) => void): () => void {
  let live = true;
  let sub: Location.LocationSubscription | null = null;
  Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, distanceInterval: LIVE_MOVE_M, timeInterval: LIVE_SEND_MS },
    (p) => live && onFix({ at: [p.coords.longitude, p.coords.latitude], accuracy: p.coords.accuracy }),
    () => live && onError('unavailable'),
  )
    .then((s) => (live ? (sub = s) : s.remove()))
    .catch(() => {
      if (live) void Location.getForegroundPermissionsAsync().then((p) => onError(p.granted ? 'unavailable' : 'denied'));
    });
  return () => {
    live = false;
    sub?.remove();
  };
}
