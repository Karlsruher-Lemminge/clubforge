/**
 * Suchergebnisse (SPEC-v2 § 6): Markierung der Suchwörter. Die Wörter samt Synonymen liefert der Server (`terms`);
 * markiert wird, wie die Suche sucht: am Wortanfang, ohne Rücksicht auf Groß- und Kleinschreibung. Was sie anders findet
 * (gebeugt, mit Tippfehler), nennt der Server je Treffer (`marks`), die App markiert es mit.
 */
export interface MarkPart {
  text: string;
  mark: boolean;
}

const WORD = /[\p{L}\p{N}_]/u;

/** Suchwörter aus der Eingabe (für Treffer vom Gerät und Server ohne `terms`). */
export const searchWords = (q: string): string[] => q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

/** `inside`: auch mitten im Wort, für Dateinamen und Treffer, die das Wort nur so enthalten („plan“ in „Lageplan.pdf“). */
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

const SNIPPET = 160;
const LEAD = 40;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ausschnitt um die erste Fundstelle (Wortanfang vor mitten im Wort) wie `search.snippet` auf dem Server, für Treffer vom Gerät. */
export function snippetOf(body: string, words: string[], size = SNIPPET): string {
  const text = body.split(/\s+/).filter(Boolean).join(' ');
  const low = text.toLowerCase();
  const starts = words.map((w) => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(w.toLowerCase())}`, 'u').exec(low)?.index ?? -1).filter((i) => i >= 0);
  const found = starts.length ? starts : words.map((w) => low.indexOf(w.toLowerCase())).filter((i) => i >= 0);
  const first = found.length ? Math.min(...found) : 0;
  const start = text.length <= size || first < size - LEAD ? 0 : text.lastIndexOf(' ', first - LEAD - 1) + 1;
  const end = start + size;
  if (end >= text.length) return (start ? '… ' : '') + text.slice(start);
  const stop = text.lastIndexOf(' ', end - 1);
  return `${start ? '… ' : ''}${text.slice(start, stop > first && stop >= start ? stop : end).trimEnd()} …`;
}
