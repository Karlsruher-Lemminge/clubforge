/** Höhe, um die der Inhalt unter die Fensterknöpfe von iPadOS rückt (iPad Pro 11": Sicherheitsabstand 32, Knöpfe bis etwa 63). */
export const WINDOW_CONTROLS = 26;

interface Size {
  width: number;
  height: number;
}

/**
 * Ab iPadOS 26 legt das System im Fenstermodus Schließen, Minimieren und Vergrößern oben links über die App, und zwar
 * unterhalb des Sicherheitsabstands: genau auf Vereinslogo und „Zurück“. Füllt das Fenster den Bildschirm, blendet es sie
 * aus. React Native reicht den Abstand dafür (`UIView.LayoutRegion`) nicht durch.
 */
export function windowControlsInset(o: { pad: boolean; version: number; window: Size; screen: Size }): number {
  if (!o.pad || o.version < 26) return 0;
  // Die Maße des Bildschirms folgen der Drehung nicht immer sofort: kurze und lange Seite vergleichen
  const small = (s: Size) => Math.min(s.width, s.height);
  const large = (s: Size) => Math.max(s.width, s.height);
  const full = Math.abs(small(o.window) - small(o.screen)) < 2 && Math.abs(large(o.window) - large(o.screen)) < 2;
  return full ? 0 : WINDOW_CONTROLS;
}
