/** Adresse des aktiven Vereins, für Links zum Teilen und um eigene Links im Text zu erkennen (`ownPath`). */
import { useClubs } from './clubs/context';
import { SAME_ORIGIN } from './config';

export function useOwnOrigin(): string | null {
  const host = useClubs().active?.host;
  if (SAME_ORIGIN && typeof window !== 'undefined') return window.location.origin;
  return host ? `https://${host}` : null;
}
