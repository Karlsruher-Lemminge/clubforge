import { describe, expect, it } from 'vitest';

import { markdownToPlain, parseInline, parseMarkdown, safeHref, webAddress } from './markdown';

describe('markdown-light', () => {
  it('parses bold, italic and nesting', () => {
    expect(parseInline('ein **fettes *und kursives* Wort**!')).toEqual([
      { type: 'text', text: 'ein ' },
      {
        type: 'bold',
        children: [{ type: 'text', text: 'fettes ' }, { type: 'italic', children: [{ type: 'text', text: 'und kursives' }] }, { type: 'text', text: ' Wort' }],
      },
      { type: 'text', text: '!' },
    ]);
    expect(parseInline('_kursiv_ und __fett__')).toEqual([
      { type: 'italic', children: [{ type: 'text', text: 'kursiv' }] },
      { type: 'text', text: ' und ' },
      { type: 'bold', children: [{ type: 'text', text: 'fett' }] },
    ]);
  });

  it('leaves unmatched markers and snake_case alone', () => {
    expect(parseInline('2 * 3 = 6')).toEqual([{ type: 'text', text: '2 * 3 = 6' }]);
    expect(parseInline('datei_name_neu')).toEqual([{ type: 'text', text: 'datei_name_neu' }]);
    expect(parseInline('**offen')).toEqual([{ type: 'text', text: '**offen' }]);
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
      { type: 'list', ordered: false, items: [[{ type: 'text', text: 'eins' }], [{ type: 'bold', children: [{ type: 'text', text: 'zwei' }] }]] },
      { type: 'list', ordered: true, items: [[{ type: 'text', text: 'erstens' }], [{ type: 'text', text: 'zweitens' }]] },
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

  it('bleibt linear bei ungünstigem Text (10.000 Zeichen, wie plain_text auf dem Server)', () => {
    // Verhältnis statt fester Zeitgrenze, damit der Test auf einem ausgelasteten Rechner nicht wackelt: achtfache
    // Länge kostet linear etwa das Achtfache, quadratisch etwa das 64-Fache; die Grenze 24 lässt Last genug Spielraum
    const best = (s: string) => Math.min(...[0, 1, 2].map(() => {
      const t = performance.now();
      parseMarkdown(s);
      return performance.now() - t;
    }));
    const cases = [['_a ', 3400], ['*a ', 3400], ['x _a_b', 1700], ['[', 10_000], ['[a](', 2500]] as const;
    for (const [unit, n] of cases) best(unit.repeat(n)); // JIT aufwärmen, sonst ist der erste kleine Lauf der langsamste
    for (const [unit, n] of cases) {
      const ratio = best(unit.repeat(n * 8)) / Math.max(best(unit.repeat(n)), 0.05);
      expect(ratio, unit).toBeLessThan(24);
    }
    expect(parseInline('[[a](https://example.org)')).toEqual([
      { type: 'text', text: '[' },
      { type: 'link', href: 'https://example.org', children: [{ type: 'text', text: 'a' }] },
    ]);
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
