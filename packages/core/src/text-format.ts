/**
 * Formatierung beim Schreiben (F-CHAT-03 AK1): setzt oder entfernt die Zeichen aus `markdown.ts` um eine Auswahl, für
 * Tastenkürzel und Formatleiste. Das Ergebnis erkennt `parseMarkdown` immer: Zeichen stehen am Wortrand, ohne Leerzeichen
 * innen und je Zeile für sich.
 */
export type TextMark = '*' | '_' | '~';
export type LineMark = '- ' | '> ' | '# ';

export interface TextEdit {
  text: string;
  /** Auswahl danach: der Text ohne die Zeichen, damit ein zweiter Druck sie wieder entfernt; ein Cursor bleibt einer */
  start: number;
  end: number;
}

const MARKS = '*_~';
const LINE_START = /^\s*(?:[-*]|\d{1,3}[.)]|>)\s+/;
const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
/** Teil eines Worts, auch der Stern in „Läufer*innen“ */
const inWord = (text: string, i: number) => isWord(text[i]) || (i > 0 && MARKS.includes(text[i]) && isWord(text[i - 1]) && isWord(text[i + 1]));
const isSpace = (c: string) => /\s/.test(c);

/** Abstände, in denen `mark` beidseits von `[s, e)` steht: `*_x_*` hat `*` im Abstand 2, `**x**` in 1 und 2. */
function around(text: string, s: number, e: number, mark: string): number[] {
  const out: number[] = [];
  for (let k = 1; s - k >= 0 && MARKS.includes(text[s - k]) && text[s - k] === text[e + k - 1]; k++) if (text[s - k] === mark) out.push(k);
  return out;
}

/** Fett, kursiv oder durchgestrichen umschalten. Ohne Auswahl gilt das Wort am Cursor, sonst entsteht ein leeres Paar. */
export function toggleMark(text: string, start: number, end: number, mark: TextMark): TextEdit {
  const parts: { s: number; e: number; at: number[] }[] = [];
  const caret = start === end;
  for (let from = text.lastIndexOf('\n', start - 1) + 1; from <= end; ) {
    const nl = text.indexOf('\n', from);
    const to = nl < 0 ? text.length : nl;
    // Aufzählungs- und Zitatzeichen am Zeilenanfang bleiben außerhalb
    let s = Math.max(start, from + (LINE_START.exec(text.slice(from, to))?.[0].length ?? 0));
    let e = Math.min(end, to);
    while (s < e && isSpace(text[s])) s++;
    while (e > s && isSpace(text[e - 1])) e--;
    if (!/^[*_~]*$/.test(text.slice(s, e))) {
      while (MARKS.includes(text[s])) s++;
      while (MARKS.includes(text[e - 1])) e--;
    }
    if (caret || isWord(text[s])) while (inWord(text, s - 1)) s--;
    if (caret || isWord(text[e - 1])) while (inWord(text, e)) e++;
    if (s < e) parts.push({ s, e, at: around(text, s, e, mark) });
    from = to + 1;
  }
  if (!parts.length) {
    const at = around(text, end, end, mark);
    if (!at.length) return { text: text.slice(0, end) + mark + mark + text.slice(end), start: end + 1, end: end + 1 };
    parts.push({ s: end, e: end, at });
  }

  const remove = parts.every((p) => p.at.length > 0);
  let out = '';
  let done = 0;
  let first = 0;
  let last = 0;
  parts.forEach(({ s, e, at }, i) => {
    const reach = at[at.length - 1] ?? 0;
    const strip = (x: string, dist: (k: number) => number) => [...x].filter((_, k) => !at.includes(dist(k))).join('');
    let before = text.slice(done, s);
    let after = '';
    done = e;
    if (remove) {
      before = before.slice(0, before.length - reach) + strip(before.slice(before.length - reach), (k) => reach - k);
      after = strip(text.slice(e, e + reach), (k) => k + 1);
      done = e + reach;
    } else if (!at.length) {
      before += mark;
      after = mark;
    }
    out += before;
    if (i === 0) first = out.length;
    out += text.slice(s, e);
    last = out.length;
    out += after;
  });
  if (caret) first = last = first + start - parts[0].s;
  return { text: out + text.slice(done), start: first, end: last };
}

/** Aufzählung, Zitat oder Überschrift für alle Zeilen der Auswahl umschalten. Nummern bleiben („- 3. Januar“), sie sind Inhalt. */
export function toggleLines(text: string, start: number, end: number, mark: LineMark): TextEdit {
  const has = { '- ': /^\s*[-*]\s+/, '> ': /^>\s+/, '# ': /^#{1,3}\s+/ }[mark];
  const from = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', end > start ? end - 1 : end);
  const to = nl < 0 ? text.length : nl;
  const lines = text.slice(from, to).split('\n');
  const filled = lines.filter((l) => l.trim());
  const remove = filled.length > 0 && filled.every((l) => has.test(l));
  const next = lines.map((l) => {
    if (remove) return l.replace(has, '');
    if (has.test(l) || (!l.trim() && filled.length > 0)) return l;
    return mark + l.replace(/^\s*(?:[-*>]|#{1,3})\s+/, '');
  });
  const body = next.join('\n');
  const first = Math.max(from, start + next[0].length - lines[0].length);
  return { text: text.slice(0, from) + body + text.slice(to), start: first, end: Math.max(first, end + body.length - (to - from)) };
}

/** Link in langen Texten: Die Auswahl wird zum Linktext, der Cursor steht dort, wo noch etwas fehlt. Eine ausgewählte Adresse wird zum Ziel. */
export function insertLink(text: string, start: number, end: number): TextEdit {
  const picked = text.slice(start, end).trim().replace(/[[\]\n]/g, ' ');
  const url = /^https?:\/\/[^\s()]+$/i.test(picked);
  const label = url ? '' : picked;
  const href = url ? picked : 'https://';
  const at = start + (label ? label.length + 3 + href.length : 1);
  return { text: `${text.slice(0, start)}[${label}](${href})${text.slice(end)}`, start: at, end: at };
}
