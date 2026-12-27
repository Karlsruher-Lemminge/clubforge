/** Rechenhilfen der Verwaltung: ungespeicherte Änderungen erkennen, Listen durchsuchen, Protokoll zusammenfassen. */

const clean = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, clean(x)]),
    );
  return v;
};

/** Gleicher Inhalt, unabhängig von der Reihenfolge der Felder; ein fehlendes Feld zählt wie `undefined`. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(clean(a)) === JSON.stringify(clean(b));
}

/** Ohne Groß- und Kleinschreibung und ohne Akzente. */
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

/** Jedes Wort der Eingabe kommt im Text vor. */
export function matchesWords(text: string, query: string): boolean {
  const hay = fold(text);
  return fold(query).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export interface AuditLine {
  id: string;
  at: string;
  actor_id: string | null;
  action: string;
}

/** Gleiche Einträge hintereinander (selbe Person, selbe Aktion, selber Tag laut `day`) als eine Zeile, der neueste zuerst. */
export function foldAudit<T extends AuditLine>(entries: T[], day: (at: string) => string): T[][] {
  const out: T[][] = [];
  for (const e of entries) {
    const last = out[out.length - 1]?.[0];
    if (last && last.action === e.action && last.actor_id === e.actor_id && day(last.at) === day(e.at)) out[out.length - 1].push(e);
    else out.push([e]);
  }
  return out;
}

/** Eine Zeile `- Text`, `**Text**` oder `[Text](https://…)` in die Auswahl eines Markdown-Textes setzen. */
export type MarkdownMark = 'bold' | 'list' | 'link';

export interface TextRange {
  start: number;
  end: number;
}

export function applyMarkdown(text: string, sel: TextRange, mark: MarkdownMark, words: { text: string; url: string }): { text: string; selection: TextRange } {
  const start = Math.max(0, Math.min(sel.start, sel.end, text.length));
  const end = Math.min(text.length, Math.max(sel.start, sel.end));
  const picked = text.slice(start, end);
  if (mark === 'list') {
    const from = text.lastIndexOf('\n', start - 1) + 1;
    const to = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
    const lines = text.slice(from, to).split('\n');
    const listed = lines.every((l) => l.startsWith('- '));
    const next = lines.map((l) => (listed ? l.slice(2) : l.startsWith('- ') ? l : `- ${l}`)).join('\n');
    // Eine Liste beginnt nach einer Leerzeile oder einem anderen Punkt, sonst hängt sie am Absatz davor
    const before = text.slice(0, from);
    const gap = !listed && before.trim() && !before.endsWith('\n\n') && !/(^|\n)- [^\n]*\n$/.test(before) ? '\n' : '';
    const at = from + gap.length + next.length;
    return { text: before + gap + next + text.slice(to), selection: { start: at, end: at } };
  }
  if (mark === 'bold') {
    if (picked.length > 4 && picked.startsWith('**') && picked.endsWith('**')) {
      const plain = picked.slice(2, -2);
      return { text: text.slice(0, start) + plain + text.slice(end), selection: { start, end: start + plain.length } };
    }
    // Leerraum am Rand bleibt draußen, sonst gelten die Sternchen nicht als Auszeichnung
    const core = picked.trim() || words.text;
    const lead = picked.trim() ? picked.length - picked.trimStart().length : 0;
    const tail = picked.trim() ? picked.slice(picked.trimEnd().length) : '';
    const at = start + lead + 2;
    return { text: `${text.slice(0, start + lead)}**${core}**${tail}${text.slice(end)}`, selection: { start: at, end: at + core.length } };
  }
  const isUrl = /^https?:\/\/\S+$/.test(picked.trim());
  const label = isUrl || !picked.trim() ? words.text : picked.trim();
  const url = isUrl ? picked.trim() : words.url;
  const next = `[${label}](${url})`;
  // markiert, was noch fehlt: den Text bei einer Adresse, sonst die Adresse
  const at = isUrl ? start + 1 : start + label.length + 3;
  return { text: text.slice(0, start) + next + text.slice(end), selection: { start: at, end: at + (isUrl ? label : url).length } };
}
