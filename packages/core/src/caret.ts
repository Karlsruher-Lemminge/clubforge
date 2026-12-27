/**
 * Mehrzeilige Felder über der Tastatur halten. React Native meldet nur die Stelle im Text, nicht die Lage des Cursors;
 * am Ende des Textes (beim Schreiben der Normalfall) ist sie genau, sonst aus der Zeilenlänge geschätzt.
 */

/** Unterkante der Cursorzeile als Anteil der Feldhöhe; `perLine`: ungefähre Zeichen je Zeile */
export function caretShare(text: string, index: number, perLine: number): number {
  if (index >= text.length) return 1;
  const rows = (s: string) => s.split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / Math.max(1, perLine))), 0);
  return Math.min(1, rows(text.slice(0, index)) / rows(text));
}

/**
 * Um wie viel die Seite rollen muss (positiv: nach unten), damit das Feld sichtbar ist oder, wenn es nicht ganz in den
 * freien Bereich passt, die Cursorzeile. Die Schätzung (`share` < 1) bekommt zwei Zeilen Spielraum.
 */
export function revealMove(field: { top: number; height: number }, share: number, line: number, view: { top: number; bottom: number }, gap = 12): number {
  let from = field.top;
  let to = field.top + field.height;
  if (field.height + 2 * gap > view.bottom - view.top) {
    const slack = share < 1 ? 2 * line : 0;
    to = Math.min(to, field.top + field.height * share + slack);
    from = Math.max(from, field.top + field.height * share - line - slack);
  }
  const below = to + gap - view.bottom;
  const above = from - gap - view.top;
  if (below > 0) return Math.max(0, Math.min(below, above));
  return above < 0 ? above : 0;
}
