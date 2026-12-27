/**
 * Aus einem Blatt heraus weiter zu etwas, das den Fokus oder selbst ein Blatt braucht. In der App zeigt iOS das nächste
 * erst, wenn das erste weg ist (wie `leaveFromSheet`).
 */
export function afterSheet(close: () => void, run: () => void): void {
  close();
  setTimeout(run, 400);
}
