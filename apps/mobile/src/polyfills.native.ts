/**
 * Globale Ergänzungen für iOS und Android, vor allem anderen geladen (app/_layout.tsx).
 *
 * `crypto.getRandomValues`: Hermes und React Native bringen es nicht mit, der Browser schon. Die Bibliothek `uuid`
 * braucht es für jede UUIDv7 (`uuid7()`), also für jeden Command (Idempotency-Key) und jede neue Nachricht; ohne scheitert
 * jede Änderung auf dem Gerät still. expo-crypto liefert die Zufallswerte vom System.
 */
import { getRandomValues } from 'expo-crypto';

type Crypto = { getRandomValues?: (array: Uint8Array) => Uint8Array };
const g = globalThis as unknown as { crypto?: Crypto };
if (typeof g.crypto?.getRandomValues !== 'function') {
  g.crypto = { ...(g.crypto ?? {}), getRandomValues: (array: Uint8Array) => getRandomValues(array) };
}
