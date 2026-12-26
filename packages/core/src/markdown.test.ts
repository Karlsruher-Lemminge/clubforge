import { describe, expect, it } from 'vitest';

import shared from '../../../server/tests/markdown_cases.json';
import { type Block, type Inline, markdownToPlain, parseInline, parseMarkdown, safeHref, splitLinks, webAddress } from './markdown';

describe('markdown-light', () => {
  it('erkennt Auszeichnungen und lässt den Rest stehen', () => {
    expect(parseInline('ein *fettes _und kursives_* Wort')).toEqual([
      { type: 'text', text: 'ein ' },
      { type: 'bold', children: [{ type: 'text', text: 'fettes ' }, { type: 'italic', children: [{ type: 'text', text: 'und kursives' }] }] },
      { type: 'text', text: ' Wort' },
    ]);
    expect(parseInline('`*x*` ~alt~')).toEqual([{ type: 'code', text: '*x*' }, { type: 'text', text: ' ' }, { type: 'strike', children: [{ type: 'text', text: 'alt' }] }]);
    expect(parseInline('Läufer*innen und Trainer*innen')).toEqual([{ type: 'text', text: 'Läufer*innen und Trainer*innen' }]);
  });

  it('allows only http(s) and mailto links', () => {
    expect(parseInline('[Seite](https://example.org/a?b=1)')).toEqual([
      { type: 'link', href: 'https://example.org/a?b=1', children: [{ type: 'text', text: 'Seite' }] },
    ]);
    expect(parseInline('[Mail](mailto:vorstand@example.org)')[0]).toMatchObject({ type: 'link', href: 'mailto:vorstand@example.org' });
    expect(parseInline('[böse](javascript:alert(1))')).toEqual([{ type: 'text', text: 'böse' }, { type: 'text', text: ')' }]);
    expect(parseInline('[Datei](file:///etc/passwd)')).toEqual([{ type: 'text', text: 'Datei' }]);
    expect(safeHref('JavaScript:alert(1)')).toBeNull();
    expect(safeHref('https://example.org')).toBe('https://example.org');
  });

  it('links bare URLs without trailing punctuation', () => {
    expect(parseInline('Siehe https://example.org/x.')).toEqual([
      { type: 'text', text: 'Siehe ' },
      { type: 'link', href: 'https://example.org/x', children: [{ type: 'text', text: 'https://example.org/x' }] },
      { type: 'text', text: '.' },
    ]);
  });

  it('builds headings, paragraphs and lists', () => {
    const src = '# Titel\nErste Zeile\nzweite Zeile\n\n- eins\n- **zwei**\n1. erstens\n2. zweitens\n\n### Ende';
    expect(parseMarkdown(src)).toEqual([
      { type: 'heading', level: 1, children: [{ type: 'text', text: 'Titel' }] },
      { type: 'paragraph', children: [{ type: 'text', text: 'Erste Zeile\nzweite Zeile' }] },
      { type: 'list', ordered: false, items: [{ marker: '•', children: [{ type: 'text', text: 'eins' }] }, { marker: '•', children: [{ type: 'bold', children: [{ type: 'text', text: 'zwei' }] }] }] },
      { type: 'list', ordered: true, items: [{ marker: '1.', children: [{ type: 'text', text: 'erstens' }] }, { marker: '2.', children: [{ type: 'text', text: 'zweitens' }] }] },
      { type: 'heading', level: 3, children: [{ type: 'text', text: 'Ende' }] },
    ]);
    expect(parseMarkdown('#### kein Titel')).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: '#### kein Titel' }] }]);
    expect(parseMarkdown('')).toEqual([]);
  });

  it('renders plain text previews', () => {
    expect(markdownToPlain('## Hallo\n**Alle** sind [eingeladen](https://example.org).\n\n- Sekt\n- Saft')).toBe(
      'Hallo Alle sind eingeladen. • Sekt • Saft',
    );
  });

  it('bleibt linear bei ungünstigem Text (10.000 Zeichen, wie auf dem Server)', { timeout: 30_000 }, () => {
    // Verhältnis statt fester Zeitgrenze, damit der Test auf einem ausgelasteten Rechner nicht wackelt: achtfache
    // Länge kostet linear etwa das Achtfache, quadratisch etwa das 64-Fache. Neun Messungen, weil bei dreien unter Last
    // auch die schnellste noch gestört war (Verhältnis 27)
    const best = (s: string) => Math.min(...Array.from({ length: 9 }, () => {
      const t = performance.now();
      parseMarkdown(s);
      return performance.now() - t;
    }));
    const cases = [['_a ', 3400], ['*a ', 3400], ['*a* ', 2500], ['*_~a', 2500], ['(*', 5000], ['`a ', 3400], ['**a ', 2500], ['x _a_b', 1700], ['[', 10_000], ['[a](', 2500]] as const;
    for (const [unit, n] of cases) best(unit.repeat(n)); // JIT aufwärmen, sonst ist der erste kleine Lauf der langsamste
    for (const [unit, n] of cases) {
      // Laufen andere Tests daneben, misst auch das manchmal zu viel: dann noch einmal. Quadratisches bleibt immer darüber
      let ratio = Infinity;
      for (let i = 0; i < 4 && ratio >= 24; i++) ratio = best(unit.repeat(n * 8)) / Math.max(best(unit.repeat(n)), 0.05);
      expect(ratio, unit).toBeLessThan(24);
    }
    expect(parseInline('[[a](https://example.org)')).toEqual([
      { type: 'text', text: '[' },
      { type: 'link', href: 'https://example.org', children: [{ type: 'text', text: 'a' }] },
    ]);
  });
});

describe('gemeinsame Beispiele mit dem Server (server/tests/markdown_cases.json)', () => {
  const TAG = { bold: 'strong', italic: 'em', strike: 'del' } as const;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>\n');
  const inline = (xs: Inline[]): string =>
    xs
      .map((x) => {
        if (x.type === 'text') return esc(x.text);
        if (x.type === 'code') return `<code>${esc(x.text)}</code>`;
        if (x.type === 'link') return `<a href="${x.href}" rel="noopener noreferrer">${inline(x.children)}</a>`;
        return `<${TAG[x.type]}>${inline(x.children)}</${TAG[x.type]}>`;
      })
      .join('');
  const block = (b: Block): string => {
    if (b.type === 'heading') return `<h${b.level}>${inline(b.children)}</h${b.level}>`;
    if (b.type !== 'list') return b.type === 'quote' ? `<blockquote>${inline(b.children)}</blockquote>` : `<p>${inline(b.children)}</p>`;
    let expected = 1;
    const items = b.items.map((it) => {
      const n = b.ordered ? parseInt(it.marker, 10) : expected;
      const value = n === expected ? '' : ` value="${n}"`;
      expected = n + 1;
      return `<li${value}>${inline(it.children)}</li>`;
    });
    return b.ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`;
  };
  const html = (s: string, chat: boolean) => parseMarkdown(s, { chat }).map(block).join('');

  it.each(shared.cases)('$text', (c) => {
    if ('same' in c) {
      for (const chat of [false, true]) {
        expect(html(c.text, chat)).toBe(`<p>${esc(c.text)}</p>`);
        expect(markdownToPlain(c.text, { chat })).toBe(c.text);
      }
      return;
    }
    const chat = 'chat' in c;
    expect(html(c.text, chat)).toBe(c.html);
    const plain = ('plainApp' in c ? c.plainApp : c.plain) as string;
    expect(markdownToPlain(c.text, { chat })).toBe(chat ? plain : plain.replace(/\s+/g, ' '));
  });
});

describe('markdown-light, nur https (Anzeige-Bausteine von Integrationen)', () => {
  it('lässt http- und mailto-Links als Text stehen, https bleibt Link', () => {
    const [p] = parseMarkdown('[a](http://x.example) [b](mailto:a@example.org) [c](https://ok.example) http://y.example', {
      httpsOnly: true,
    });
    expect(p.type === 'paragraph' && p.children.filter((x) => x.type === 'link')).toEqual([
      { type: 'link', href: 'https://ok.example', children: [{ type: 'text', text: 'c' }] },
    ]);
    // ohne Option unverändert
    const [q] = parseMarkdown('[a](http://x.example)');
    expect(q.type === 'paragraph' && q.children[0].type).toBe('link');
  });
});

describe('webAddress (Ort eines Termins)', () => {
  it('erkennt Adressen mit und ohne Schema, Ortsnamen bleiben Text', () => {
    expect(webAddress('meet.google.com/agz-xobj-nbd')).toBe('https://meet.google.com/agz-xobj-nbd');
    expect(webAddress(' https://example.org/raum ')).toBe('https://example.org/raum');
    expect(webAddress('http://example.org/x')).toBe('http://example.org/x');
    expect(webAddress('Rheinstrandbad Rappenwört')).toBeNull();
    expect(webAddress('Treffpunkt: example.org/raum')).toBeNull();
    expect(webAddress('St. Leon-Rot')).toBeNull();
    expect(webAddress('javascript:alert(1)')).toBeNull();
    expect(webAddress(null)).toBeNull();
  });

  it('Beschreibung: nackte Links mit Unterstrichen bleiben ganz, Zeilen bleiben erhalten', () => {
    const [p] = parseMarkdown('Protokolle: https://docs.example.org/d/18EKr_bz_B-5sb\nPIN: 122 839 048#');
    expect(p).toEqual({
      type: 'paragraph',
      children: [
        { type: 'text', text: 'Protokolle: ' },
        { type: 'link', href: 'https://docs.example.org/d/18EKr_bz_B-5sb', children: [{ type: 'text', text: 'https://docs.example.org/d/18EKr_bz_B-5sb' }] },
        { type: 'text', text: '\nPIN: 122 839 048#' },
      ],
    });
  });
});

describe('Webadressen im Fließtext', () => {
  const links = (s: string) => splitLinks(s).filter((x) => x.href).map((x) => x.href);

  it('findet Adressen in reinem Text und lässt den Rest unverändert', () => {
    const s = 'Schöner formatiert hier: https://docs.example.org/document/d/1aB_c-D/edit?tab=t.0 – 2*3*4\n3. Januar';
    expect(splitLinks(s)).toEqual([
      { text: 'Schöner formatiert hier: ' },
      { text: 'https://docs.example.org/document/d/1aB_c-D/edit?tab=t.0', href: 'https://docs.example.org/document/d/1aB_c-D/edit?tab=t.0' },
      { text: ' – 2*3*4\n3. Januar' },
    ]);
    expect(splitLinks('ohne Link')).toEqual([{ text: 'ohne Link' }]);
    // `_` am Ende gehört zur Adresse, außer es schließt eine Formatierung
    expect(links('https://youtu.be/dQw4w9WgXc_ und https://example.org/a__')).toEqual(['https://youtu.be/dQw4w9WgXc_', 'https://example.org/a__']);
    expect(links('_https://example.org/x_, _siehe https://example.org/x_.')).toEqual(['https://example.org/x', 'https://example.org/x']);
    expect(links('_offen\nhttps://example.org/a_ *https://example.org/b*')).toEqual(['https://example.org/a_', 'https://example.org/b']);
    expect(splitLinks('')).toEqual([]);
  });

  it('Satzzeichen, Anführungszeichen und Klammern', () => {
    expect(links('Siehe https://example.org/a, https://example.org/b. Und https://example.org/c?')).toEqual(['https://example.org/a', 'https://example.org/b', 'https://example.org/c']);
    expect(links('(siehe https://example.org/a)')).toEqual(['https://example.org/a']);
    expect(links('https://example.org/wiki/Lauf_(Sport)')).toEqual(['https://example.org/wiki/Lauf_(Sport)']);
    expect(links('(https://example.org/wiki/Lauf_(Sport)).')).toEqual(['https://example.org/wiki/Lauf_(Sport)']);
    expect(links('„https://example.org/a“')).toEqual(['https://example.org/a']);
    expect(links('<https://example.org/a>')).toEqual(['https://example.org/a']);
    expect(links('https://example.org/a(')).toEqual(['https://example.org/a']);
  });

  it('nur http(s), „@“ gehört zur Adresse, Großschreibung vom Handy geht', () => {
    expect(links('https://maps.example.org/@49.0,8.4,15z')).toEqual(['https://maps.example.org/@49.0,8.4,15z']);
    expect(links('Https://example.org')).toEqual(['Https://example.org']);
    expect(links('javascript:alert(1) www.example.org xhttps://example.org https:// https://)')).toEqual([]);
  });

  it('Markdown nutzt dieselbe Erkennung', () => {
    const [p] = parseMarkdown('Mehr: https://example.org/wiki/Lauf_(Sport).');
    expect(p.type === 'paragraph' && p.children[1]).toEqual({
      type: 'link',
      href: 'https://example.org/wiki/Lauf_(Sport)',
      children: [{ type: 'text', text: 'https://example.org/wiki/Lauf_(Sport)' }],
    });
  });

  it('bleibt linear', () => {
    const t0 = performance.now();
    for (const unit of ['http://a(', 'http://(', 'http://a)', 'http://', 'http://a.']) {
      splitLinks(unit.repeat(10_000));
      parseMarkdown(unit.repeat(10_000));
    }
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
