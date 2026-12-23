/**
 * Markdown-light für Nachrichten, Neuigkeiten, Termine und Info-Seiten (F-CHAT-03 AK1, F-NEWS-01 AK1), mit den Zeichen
 * von WhatsApp: *fett*, _kursiv_, ~durchgestrichen~, `Code`, Listen (-, *, 1.) und Zitate (>). `**fett**` und `__fett__`
 * gelten weiter. Dazu in langen Texten Überschriften (#, ##, ###) und [Text](Adresse), im Chat (`chat`) nicht: Dort
 * könnte ein Link ein falsches Ziel vortäuschen.
 *
 * Formatierung verändert den Inhalt nie: Zeichen gelten nur als Paar und am Wortrand, sonst bleiben sie stehen
 * („Läufer*innen und Trainer*innen“, `2*3*4`, „5 €*, 3 €*“, `~5 km`), ebenso nach einem Backslash (¯\_(ツ)_/¯).
 * Listen behalten die getippten Nummern („3. Januar“).
 *
 * Bewusst klein und ohne Abhängigkeit: Ergebnis ist ein Baum, den die App mit eigenen Komponenten zeichnet, nie HTML.
 * Links nur mit http(s) oder mailto; alles andere bleibt Text. Mit `httpsOnly` (Texte von Integrationen in
 * Anzeige-Bausteinen) nur https-Links. Gegenstück auf dem Server: `markdown.py`; beide prüft
 * `server/tests/markdown_cases.json`.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold' | 'italic' | 'strike'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export interface ListItem {
  /** „•“ oder die getippte Nummer („3.“) */
  marker: string;
  children: Inline[];
}

export type Block = (
  | { type: 'paragraph' | 'quote'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'list'; ordered: boolean; items: ListItem[] }
) & {
  /** Nur im Chat: Leerzeilen davor */
  blank?: number;
};

const SAFE_HREF = /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i;
const SAFE_HTTPS = /^https:\/\/[^\s]+$/i;

export interface MarkdownOptions {
  /** Nachricht: ohne Überschriften und [Text](Adresse), Leerzeilen bleiben erhalten. */
  chat?: boolean;
  /** Nur https-Links; http, mailto und andere Ziele bleiben Text. */
  httpsOnly?: boolean;
}
// Wie plain_text auf dem Server: Linktext und Ziel ohne `[`, damit `[[[…` und `[a](…` nicht quadratisch werden
const LINK = /\[([^[\]\n]+)\]\(([^)\s[]+)\)/y;
const URL_START = /https?:\/\/[\p{L}\p{N}[]/iuy;
const URL_END = /[\s<>]/;
/** Satzzeichen, offene Klammern, schließende Anführungszeichen und Formatzeichen am Ende gehören nicht zur Adresse. `_`
 * nur, wenn davor eines offen ist: YouTube-Kennungen enden auch auf `_`. */
const AFTER_URL = '(.,;:!?…"\'“”„‘’«»*~`';
const HEADING = /^(#{1,3})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,3}[.)])\s+(.*)$/;
/** „> 20 Personen“ ist kein Zitat, sonst verschwände das „mehr als“; in der zweiten Zeile eines Zitats schon. */
const QUOTE = /^>\s+([^\s\d].*)$/;
const QUOTE_MORE = /^>\s?(.*)$/;

export const safeHref = (href: string, opts: MarkdownOptions = {}): string | null =>
  (opts.httpsOnly ? SAFE_HTTPS : SAFE_HREF).test(href) ? href : null;

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Webadresse ab `i` im Fließtext oder null. Klammern zählen nur paarweise dazu: `(siehe https://…/a)` endet vor der
 * Klammer, `https://…/Lauf_(Sport)` nicht. `open`: so viele `_` am Ende schließen eine Formatierung. Linear: Jede Suche
 * verbraucht, was sie gelesen hat. Gegenstück auf dem Server: `bare_url` in markdown.py. */
function bareUrl(s: string, i: number, open: number): string | null {
  URL_START.lastIndex = i;
  if (!URL_START.test(s)) return null;
  let end = URL_START.lastIndex;
  for (let parens = 0; end < s.length && !URL_END.test(s[end]); end++) {
    if (s[end] === '(') parens++;
    else if (s[end] === ')' && --parens < 0) break;
  }
  while (AFTER_URL.includes(s[end - 1]) || (s[end - 1] === '_' && open-- > 0)) end--;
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
  let seen = 0;
  let open = 0; // Länge des offenen `_` oder `__` vor der Adresse
  for (const m of s.matchAll(/https?:\/\//gi)) {
    const at = m.index;
    if (at < from || isWord(s[at - 1])) continue;
    for (; seen < at; seen++) {
      if (s[seen] === '\n' && (open === 1 || s[seen + 1] === '\n')) open = 0;
      if (s[seen] !== '_') continue;
      const mark = s[seen + 1] === '_' ? '__' : '_';
      if (open === mark.length && closes(s, seen, mark)) open = 0;
      else if (opens(s, seen, mark)) open = mark.length;
      seen += mark.length - 1;
    }
    const url = bareUrl(s, at, open);
    if (!url) continue;
    if (at > from) out.push({ text: s.slice(from, at) });
    out.push({ text: url, href: url });
    from = seen = at + url.length;
  }
  if (from < s.length) out.push({ text: s.slice(from) });
  return out;
}

const KIND = { '*': 'bold', _: 'italic', '~': 'strike' } as const;
const FORMATTED = /[*_~`[]|https?:/i;
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);
/** Mehr als Leerzeichen und ASCII-Satzzeichen: `*_*` und `(*)` sind keine Formatierung. */
const SOLID = /[^\s!-/:-@[-`{-~]/;

/** Beginnt bei `i` eine Formatierung? Nach einem Satzzeichen oder Symbol nur vor einem Wort, sonst wäre „5 €*, 3 €*“ fett. */
function opens(s: string, i: number, mark: string): boolean {
  const before = s[i - 1];
  const after = s[i + mark.length];
  if (isSpace(after) || after === mark[0] || ')]}'.includes(after)) return false;
  if (isWord(before) || before === mark[0] || before === '\\') return false;
  return isWord(after) || before === undefined || /[\s([{„*_~`]/.test(before);
}

/** Kann bei `i` eine Formatierung enden? Einzelne Zeichen nur am Wortende. */
function closes(s: string, i: number, mark: string): boolean {
  const before = s[i - 1];
  const after = s[i + mark.length];
  return !isSpace(before) && before !== mark[0] && before !== '\\' && !'([{'.includes(before) && after !== mark[0] && !(mark.length === 1 && isWord(after));
}

/**
 * Je Stelle das nächste Schlusszeichen von `mark` oder -1, von hinten bestimmt: So bleibt das Zerlegen linear. Einzelne
 * Zeichen gelten bis zum Zeilenende und nur am Wortende, doppelte bis zur Leerzeile und auch im Wort (`**Vor**wort`).
 * Ein weiteres öffnendes Zeichen beendet die Suche: In „~5 km, heute ~nicht~“ gehört das letzte `~` zum zweiten.
 */
function closers(s: string, mark: string, skip?: Uint8Array): Int32Array {
  const c = mark[0];
  const single = mark.length === 1;
  const next = new Int32Array(s.length + 1).fill(-1);
  for (let i = s.length - 1; i >= 0; i--) {
    next[i] = next[i + 1];
    if (s[i] === '\n' && (single || s[i + 1] === '\n')) next[i] = -1;
    if (s[i] !== c || skip?.[i] || (!single && s[i + 1] !== c)) continue;
    if (closes(s, i, mark)) next[i] = i;
    else if (opens(s, i, mark)) next[i] = -1;
  }
  return next;
}

export function parseInline(s: string, opts: MarkdownOptions = {}): Inline[] {
  if (!FORMATTED.test(s)) return s ? [{ type: 'text', text: s }] : [];
  // Adressen und Code zuerst: Zeichen darin formatieren nicht
  const spans = new Map<number, Inline & { end: number }>();
  const skip = new Uint8Array(s.length);
  const ticks = closers(s, '`');
  let at = 0;
  const urls = new Map<number, string>();
  for (const p of splitLinks(s)) {
    if (p.href) urls.set(at, p.href);
    at += p.text.length;
  }
  for (let i = 0; i < s.length; ) {
    const url = urls.get(i);
    const tick = s[i] === '`' && opens(s, i, '`') ? ticks[i + 1] : -1;
    if (url) spans.set(i, { ...(safeHref(url, opts) ? { type: 'link', href: url, children: [{ type: 'text', text: url }] } : { type: 'text', text: url }), end: i + url.length });
    else if (tick > 0) spans.set(i, { type: 'code', text: s.slice(i + 1, tick), end: tick + 1 });
    const end = spans.get(i)?.end ?? i + 1;
    if (end > i + 1) skip.fill(1, i, end);
    i = end;
  }
  const next: Record<string, Int32Array> = {};
  for (const mark of ['**', '__', '*', '_', '~']) next[mark] = closers(s, mark, skip);
  const solid = new Int32Array(s.length + 1).fill(s.length);
  for (let i = s.length - 1; i >= 0; i--) solid[i] = SOLID.test(s[i]) ? i : solid[i + 1];

  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  for (let i = 0; i < s.length; ) {
    const span = spans.get(i);
    if (span) {
      const { end, ...node } = span;
      if (node.type === 'text') buf += node.text;
      else {
        flush();
        out.push(node);
      }
      i = end;
      continue;
    }
    const c = s[i];
    if (c === '*' || c === '_' || c === '~') {
      const mark = c !== '~' && s[i + 1] === c ? c + c : c;
      const from = i + mark.length;
      const end = opens(s, i, mark) ? next[mark][from] : -1;
      if (end > from && solid[from] < end) {
        flush();
        out.push({ type: mark.length === 2 ? 'bold' : KIND[c], children: parseInline(s.slice(from, end), opts) });
        i = end + mark.length;
        continue;
      }
    }
    if (c === '[' && !opts.chat) {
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
    buf += c;
    i += 1;
  }
  flush();
  return out;
}

interface Group {
  type: 'paragraph' | 'quote' | 'heading' | 'bullets' | 'numbers';
  level: number;
  blank: number;
  lines: string[];
  markers: string[];
}

export function parseMarkdown(src: string, opts: MarkdownOptions = {}): Block[] {
  const groups: Group[] = [];
  let blank = 0;
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line) {
      blank++;
      continue;
    }
    const last: Group | undefined = groups[groups.length - 1];
    let type: Group['type'] = 'paragraph';
    let text = line;
    let marker = '';
    let m: RegExpExecArray | null;
    if (!opts.chat && (m = HEADING.exec(line))) [type, marker, text] = ['heading', m[1], m[2]];
    else if ((m = BULLET.exec(line))) [type, marker, text] = ['bullets', '•', m[1]];
    else if ((m = ORDERED.exec(line))) [type, marker, text] = ['numbers', m[1], m[2]];
    else if ((m = (last?.type === 'quote' && !blank ? QUOTE_MORE : QUOTE).exec(line))) [type, text] = ['quote', m[1]];
    // Im Chat gehören Leerzeilen zum Text, sonst trennen sie Absätze
    const joins = last?.type === type && type !== 'heading' && (!blank || (!!opts.chat && type === 'paragraph'));
    const g = joins ? last : { type, level: marker.length, blank, lines: [], markers: [] };
    if (joins) g.lines.push(...Array<string>(blank).fill(''));
    else groups.push(g);
    g.lines.push(text);
    g.markers.push(marker);
    blank = 0;
  }
  return groups.map((g): Block => {
    const before = opts.chat && g.blank ? { blank: g.blank } : {};
    if (g.type === 'bullets' || g.type === 'numbers')
      return { type: 'list', ordered: g.type === 'numbers', items: g.lines.map((x, i) => ({ marker: g.markers[i], children: parseInline(x, opts) })), ...before };
    const children = parseInline(g.lines.join('\n'), opts);
    return g.type === 'heading' ? { type: 'heading', level: g.level as 1 | 2 | 3, children, ...before } : { type: g.type, children, ...before };
  });
}

/** Webadresse als Ort eines Termins (Videokonferenz): mit oder ohne Schema, ohne Leerzeichen, mit Domain und Pfad.
 * Ergebnis ist die https-Adresse zum Öffnen oder null; ein gewöhnlicher Ortsname bleibt Text. */
export function webAddress(s: string | null | undefined): string | null {
  const v = (s ?? '').trim();
  if (/^https?:\/\/[^\s]+$/i.test(v)) return v;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s]*$/i.test(v) ? `https://${v}` : null;
}

/**
 * Klartext für Vorschauen: ohne Formatzeichen, Links nur mit ihrem Text. Lange Texte werden eine Zeile (Startseite, Feed),
 * Nachrichten (`chat`) behalten ihre Zeilen. Gegenstück auf dem Server: `markdown.to_plain`.
 */
export function markdownToPlain(src: string, opts: MarkdownOptions = {}): string {
  const inline = (xs: Inline[]): string => xs.map((x) => ('text' in x ? x.text : inline(x.children))).join('');
  const s = parseMarkdown(src, opts)
    .map((b) => '\n'.repeat(b.blank ?? 0) + (b.type === 'list' ? b.items.map((it) => `${it.marker} ${inline(it.children)}`).join('\n') : inline(b.children)))
    .join('\n');
  return (opts.chat ? s : s.replace(/\s+/g, ' ')).trim();
}
