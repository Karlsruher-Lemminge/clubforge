/**
 * Markdown-light für Neuigkeiten (F-NEWS-01 AK1): Absätze, Überschriften (#, ##, ###), Listen (-, *, 1.), **fett**,
 * *kursiv* und Links. Bewusst klein und ohne Abhängigkeit: Ergebnis ist ein Baum, den die App mit eigenen Komponenten
 * zeichnet – nie HTML. Links nur mit http(s) oder mailto; alles andere bleibt Text. Mit `{ httpsOnly: true }` (Texte von
 * Integrationen in Anzeige-Bausteinen) nur https-Links.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: Inline[] }
  | { type: 'italic'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] };

const SAFE_HREF = /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i;
const SAFE_HTTPS = /^https:\/\/[^\s]+$/i;

export interface MarkdownOptions {
  /** Nur https-Links; http, mailto und andere Ziele bleiben Text. */
  httpsOnly?: boolean;
}
// Wie plain_text auf dem Server: Linktext und Ziel ohne `[`, damit `[[[…` und `[a](…` nicht quadratisch werden
const LINK = /\[([^[\]\n]+)\]\(([^)\s[]+)\)/y;
const MARK = /[*_\n]/g;
const URL_START = /https?:\/\/[\p{L}\p{N}[]/iuy;
const URL_END = /[\s<>]/;
/** Satzzeichen, offene Klammern und schließende Anführungszeichen am Ende gehören zum Satz, nicht zur Adresse. */
const AFTER_URL = '(.,;:!?…"\'“”„‘’«»';
const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const ORDERED = /^\s*\d{1,3}[.)]\s+(.*)$/;

export const safeHref = (href: string, opts: MarkdownOptions = {}): string | null =>
  (opts.httpsOnly ? SAFE_HTTPS : SAFE_HREF).test(href) ? href : null;

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Webadresse ab `i` im Fließtext oder null. Klammern zählen nur paarweise dazu: `(siehe https://…/a)` endet vor der
 * Klammer, `https://…/Lauf_(Sport)` nicht. Linear: Jede Suche verbraucht, was sie
 * gelesen hat. Gegenstück auf dem Server: `bare_url` in markdown.py. */
function bareUrl(s: string, i: number): string | null {
  URL_START.lastIndex = i;
  if (!URL_START.test(s)) return null;
  let end = URL_START.lastIndex;
  for (let open = 0; end < s.length && !URL_END.test(s[end]); end++) {
    if (s[end] === '(') open++;
    else if (s[end] === ')' && --open < 0) break;
  }
  while (AFTER_URL.includes(s[end - 1])) end--;
  return s.slice(i, end);
}

export interface LinkPart {
  text: string;
  /** gesetzt, wenn `text` eine Webadresse ist */
  href?: string;
}

/** Zerlegt reinen Text (Chat) in Text und Webadressen, ohne Markdown: `2*3*4` und „3. Januar“ bleiben, wie sie sind. */
export function splitLinks(s: string): LinkPart[] {
  const out: LinkPart[] = [];
  let from = 0;
  for (const m of s.matchAll(/https?:\/\//gi)) {
    const at = m.index;
    if (at < from || isWord(s[at - 1])) continue;
    const url = bareUrl(s, at);
    if (!url) continue;
    if (at > from) out.push({ text: s.slice(from, at) });
    out.push({ text: url, href: url });
    from = at + url.length;
  }
  if (from < s.length) out.push({ text: s.slice(from) });
  return out;
}

export function parseInline(s: string, opts: MarkdownOptions = {}): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const two = s.slice(i, i + 2);
    if (two === '**' || two === '__') {
      const end = s.indexOf(two, i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: 'bold', children: parseInline(s.slice(i + 2, end), opts) });
        i = end + 2;
        continue;
      }
    }
    const c = s[i];
    // Kursiv: das Zeichen danach und davor ist kein Leerzeichen; `_` nur an Wortgrenzen (snake_case bleibt Text).
    // Inhalt ohne `*`, `_` und Zeilenumbruch wie auf dem Server: die Suche endet am nächsten dieser Zeichen (linear)
    if ((c === '*' || c === '_') && s[i + 1] && s[i + 1] !== ' ' && s[i + 1] !== c && !(c === '_' && isWord(s[i - 1]))) {
      MARK.lastIndex = i + 1;
      const end = MARK.exec(s)?.index ?? -1;
      if (end > i + 1 && s[end] === c && s[end - 1] !== ' ' && !(c === '_' && isWord(s[end + 1]))) {
        flush();
        out.push({ type: 'italic', children: parseInline(s.slice(i + 1, end), opts) });
        i = end + 1;
        continue;
      }
    }
    if (c === '[') {
      LINK.lastIndex = i;
      const m = LINK.exec(s);
      if (m) {
        flush();
        const href = safeHref(m[2], opts);
        if (href) out.push({ type: 'link', href, children: parseInline(m[1], opts) });
        else out.push(...parseInline(m[1], opts));
        i += m[0].length;
        continue;
      }
    }
    if ((c === 'h' || c === 'H') && !isWord(s[i - 1])) {
      const url = bareUrl(s, i);
      if (url && safeHref(url, opts)) {
        flush();
        out.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
        i += url.length;
        continue;
      }
    }
    buf += c;
    i += 1;
  }
  flush();
  return out;
}

export function parseMarkdown(src: string, opts: MarkdownOptions = {}): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: Inline[][] } | null = null;
  const endPara = () => {
    if (para.length) blocks.push({ type: 'paragraph', children: parseInline(para.join('\n'), opts) });
    para = [];
  };
  const endList = () => {
    if (list) blocks.push({ type: 'list', ...list });
    list = null;
  };
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      endPara();
      endList();
      continue;
    }
    const h = HEADING.exec(line);
    if (h) {
      endPara();
      endList();
      blocks.push({ type: 'heading', level: h[1].length as 1 | 2 | 3, children: parseInline(h[2], opts) });
      continue;
    }
    const b = BULLET.exec(line);
    const o = b ? null : ORDERED.exec(line);
    if (b || o) {
      endPara();
      const ordered = !!o;
      if (list && list.ordered !== ordered) endList();
      list ??= { ordered, items: [] };
      list.items.push(parseInline((b ?? o)![1], opts));
      continue;
    }
    endList();
    para.push(line);
  }
  endPara();
  endList();
  return blocks;
}

/** Webadresse als Ort eines Termins (Videokonferenz): mit oder ohne Schema, ohne Leerzeichen, mit Domain und Pfad.
 * Ergebnis ist die https-Adresse zum Öffnen oder null; ein gewöhnlicher Ortsname bleibt Text. */
export function webAddress(s: string | null | undefined): string | null {
  const v = (s ?? '').trim();
  if (/^https?:\/\/[^\s]+$/i.test(v)) return v;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s]*$/i.test(v) ? `https://${v}` : null;
}

/** Klartext für Vorschauen (Startseite, Feed): ohne Auszeichnungen, Absätze als Leerzeichen. */
export function markdownToPlain(src: string): string {
  const inline = (xs: Inline[]): string => xs.map((x) => (x.type === 'text' ? x.text : inline(x.children))).join('');
  return parseMarkdown(src)
    .map((b) => (b.type === 'list' ? b.items.map((it) => `• ${inline(it)}`).join(' ') : inline(b.children)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
