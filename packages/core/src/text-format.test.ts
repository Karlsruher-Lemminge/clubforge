import { describe, expect, it } from 'vitest';

import { parseMarkdown } from './markdown';
import { type LineMark, type TextMark, insertLink, toggleLines, toggleMark } from './text-format';

/** Auswahl als `[…]`, Cursor als `|`. */
const read = (s: string) => {
  const start = s.search(/[[|]/);
  const text = s.replace(/[[\]|]/g, '');
  return { text, start, end: s.includes('|') ? start : s.indexOf(']') - 1 };
};
const show = (e: { text: string; start: number; end: number }) =>
  e.start === e.end ? `${e.text.slice(0, e.start)}|${e.text.slice(e.start)}` : `${e.text.slice(0, e.start)}[${e.text.slice(e.start, e.end)}]${e.text.slice(e.end)}`;
const mark = (s: string, m: TextMark = '*') => {
  const { text, start, end } = read(s);
  return show(toggleMark(text, start, end, m));
};
const lines = (s: string, m: LineMark = '- ') => {
  const { text, start, end } = read(s);
  return show(toggleLines(text, start, end, m));
};

describe('toggleMark', () => {
  it('setzt die Zeichen um die Auswahl und entfernt sie beim zweiten Mal', () => {
    expect(mark('Treff [18 Uhr] hier')).toBe('Treff *[18 Uhr]* hier');
    expect(mark('Treff *[18 Uhr]* hier')).toBe('Treff [18 Uhr] hier');
    expect(mark('Treff [*18 Uhr*] hier')).toBe('Treff [18 Uhr] hier');
    expect(mark('Treff **[18 Uhr]** hier')).toBe('Treff [18 Uhr] hier');
    expect(mark('*[beides]*', '_')).toBe('*_[beides]_*');
    expect(mark('*_[beides]_*')).toBe('_[beides]_');
  });

  it('Leerzeichen bleiben außen, angeschnittene Wörter gelten ganz', () => {
    expect(mark('Treff[ 18 Uhr ]hier')).toBe('Treff *[18 Uhr]* hier');
    expect(mark('Tr[eff 18 U]hr')).toBe('*[Treff 18 Uhr]*');
  });

  it('ohne Auswahl: das Wort am Cursor, sonst ein leeres Paar', () => {
    expect(mark('Hallo Wel|t')).toBe('Hallo *Wel|t*');
    expect(mark('Hallo *Welt|*')).toBe('Hallo Welt|');
    expect(mark('Hallo |')).toBe('Hallo *|*');
    expect(mark('Hallo *|*')).toBe('Hallo |');
    expect(mark('|')).toBe('*|*');
  });

  it('mehrere Zeilen je für sich, ohne Aufzählungszeichen', () => {
    expect(mark('[- Helm\n\n2. Licht\n> gut]')).toBe('- *[Helm*\n\n2. *Licht*\n> *gut]*');
    expect(mark('- *[Helm*\n\n2. *Licht*\n> *gut]*')).toBe('- [Helm\n\n2. Licht\n> gut]');
    expect(mark('[*eins*\nzwei]')).toBe('*[eins*\n*zwei]*');
  });

  it('das Ergebnis ist immer formatiert', () => {
    for (const s of ['[Läufer]*innen', 'a [b c] d', '([x])', 'Preis [5 €], [', 'die [Läuf]erin']) {
      const { text, start, end } = read(s);
      const [p] = parseMarkdown(toggleMark(text, start, end, '*').text);
      expect(p.type === 'paragraph' && p.children.some((x) => x.type === 'bold'), s).toBe(true);
    }
  });
});

describe('toggleLines', () => {
  it('setzt und entfernt Aufzählung und Zitat für alle Zeilen der Auswahl', () => {
    expect(lines('Mit:\n[Helm\n\nLicht]')).toBe('Mit:\n- [Helm\n\n- Licht]');
    expect(lines('Mit:\n- [Helm\n\n- Licht]')).toBe('Mit:\n[Helm\n\nLicht]');
    expect(lines('Hel|m')).toBe('- Hel|m');
    expect(lines('- Hel|m')).toBe('Hel|m');
    expect(lines('|')).toBe('- |');
    expect(lines('- |')).toBe('|');
    expect(lines('- eins|', '> ')).toBe('> eins|');
    expect(lines('3. Januar|')).toBe('- 3. Januar|');
    expect(lines('[eins\n]zwei')).toBe('- [eins\n]zwei');
  });
});

describe('lange Texte', () => {
  it('schaltet eine Überschrift um und ersetzt dabei eine Aufzählung', () => {
    expect(toggleLines('Treffpunkt', 0, 0, '# ').text).toBe('# Treffpunkt');
    expect(toggleLines('## Treffpunkt', 0, 0, '# ').text).toBe('Treffpunkt');
    expect(toggleLines('- Treffpunkt', 0, 0, '# ').text).toBe('# Treffpunkt');
  });
  it('macht aus der Auswahl einen Link und stellt den Cursor an die fehlende Stelle', () => {
    const a = insertLink('Siehe Plan hier', 6, 10);
    expect(a.text).toBe('Siehe [Plan](https://) hier');
    expect(a.text.slice(0, a.start)).toBe('Siehe [Plan](https://');
    const b = insertLink('https://example.org/a', 0, 21);
    expect(b).toEqual({ text: '[](https://example.org/a)', start: 1, end: 1 });
    expect(insertLink('', 0, 0)).toEqual({ text: '[](https://)', start: 1, end: 1 });
  });
});
