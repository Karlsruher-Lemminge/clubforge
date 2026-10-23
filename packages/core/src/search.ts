/**
 * Suchergebnisse (SPEC-v2 § 6): Markierung der Suchwörter. Die Wörter samt Synonymen liefert der Server (`terms`);
 * markiert wird, wie die Suche sucht: am Wortanfang, ohne Rücksicht auf Groß- und Kleinschreibung. Tippfehler findet
 * die Suche, markiert werden sie nicht.
 */
export interface MarkPart {
  text: string;
  mark: boolean;
}

const WORD = /[\p{L}\p{N}_]/u;

/** Suchwörter aus der Eingabe (für Treffer vom Gerät und Server ohne `terms`). */
export const searchWords = (q: string): string[] => q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

/** `inside`: auch mitten im Wort, wie die Suche nach Dateinamen („plan“ in „Lageplan.pdf“). */
export function highlightParts(text: string, terms: string[], inside = false): MarkPart[] {
  // Längere Wörter zuerst: „radtour“ vor „rad“
  const words = [...new Set(terms.map((w) => w.toLowerCase()).filter((w) => w.length >= 2))].sort((a, b) => b.length - a.length);
  const low = text.toLowerCase();
  // Ändert die Kleinschreibung die Länge (selten, z. B. „İ“), passen die Stellen nicht mehr: dann ohne Markierung
  if (!words.length || !text || low.length !== text.length) return [{ text, mark: false }];
  const out: MarkPart[] = [];
  let plain = 0;
  let i = 0;
  while (i < low.length) {
    const w = inside || i === 0 || !WORD.test(low[i - 1]) ? words.find((x) => low.startsWith(x, i)) : undefined;
    if (!w) {
      i++;
      continue;
    }
    if (i > plain) out.push({ text: text.slice(plain, i), mark: false });
    out.push({ text: text.slice(i, i + w.length), mark: true });
    i += w.length;
    plain = i;
  }
  if (plain < text.length) out.push({ text: text.slice(plain), mark: false });
  return out;
}
