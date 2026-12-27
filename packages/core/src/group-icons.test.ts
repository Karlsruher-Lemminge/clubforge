import { describe, expect, it } from 'vitest';

import { findGroupIcons, GROUP_ICONS, GROUP_ICONS_FIRST, NO_GROUP_ICON } from './group-icons';
import { translate } from './i18n';

const find = (q: string, l: 'de' | 'en' = 'de') => findGroupIcons(q, (k) => translate(l, `rudel.icons.${k}`), (k) => translate(l, `rudel.iconWords.${k}`));

describe('Symbole der Gruppen', () => {
  it('nennt jedes Symbol einmal, in der Form, die der Server annimmt', () => {
    expect(new Set(GROUP_ICONS).size).toBe(GROUP_ICONS.length);
    expect(GROUP_ICONS.filter((k) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(k) || k.length > 40)).toEqual([]);
    expect(GROUP_ICONS_FIRST[0]).toBe(NO_GROUP_ICON);
  });

  it('gibt jedem Symbol einen eigenen Namen', () => {
    for (const l of ['de', 'en'] as const) {
      const names = GROUP_ICONS.map((k) => translate(l, `rudel.icons.${k}`));
      expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    }
  });

  it('findet über Name, Suchwort und Wortanfang, in beiden Sprachen', () => {
    expect(find('Hund')[0]).toBe('dog');
    expect(find('schach')).toEqual(['chess-knight']);
    expect(find('kasse')).toContain('wallet');
    expect(find('bogenschiessen')).toEqual(['bow-arrow']);
    expect(find('mücke')).toEqual([]);
    expect(find('dog', 'en')[0]).toBe('dog');
    expect(find('  ')).toHaveLength(GROUP_ICONS.length);
  });

  it('stellt Treffer im Namen voran und verlangt alle Wörter', () => {
    expect(find('laufen')[0]).toBe('laufen');
    expect(find('kaffee kuchen')).toEqual(['cake']);
  });
});
