/**
 * Im Web sofort, aber nach dem Abbau des Blatts: Das gibt beim Schließen den Fokus zurück und nähme ihn sonst dem
 * Eingabefeld wieder weg. Noch im selben Tipp, sonst öffnet Safari am iPhone die Tastatur nicht.
 */
// @ts-expect-error -- ohne Typen, react-native-web bringt nur die Bibliothek mit
import { flushSync } from 'react-dom';

export function afterSheet(close: () => void, run: () => void): void {
  flushSync(close);
  run();
}
