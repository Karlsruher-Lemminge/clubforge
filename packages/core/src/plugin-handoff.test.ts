import { describe, expect, it } from 'vitest';

import { accessExpiry, anonymousPluginUrl, parsePluginHandoff, parsePluginPagePath, pluginAppUrl, pluginPagePath } from './plugin-handoff';

const SECRET = 'a'.repeat(43);

describe('Übergabe an den Browser', () => {
  it('liest Einmal-Code und Ziel', () => {
    expect(parsePluginHandoff(`#auslagen.neu.${SECRET}`)).toEqual({ kind: 'code', slug: 'auslagen', page: 'neu', code: `auslagen.neu.${SECRET}` });
    expect(parsePluginHandoff(`#auslagen.neu.${SECRET}.beleg_7`)).toMatchObject({ code: `auslagen.neu.${SECRET}.beleg_7` });
  });

  it('liest den Link ohne Person, den die App baut', () => {
    const url = anonymousPluginUrl('https://verein.example.org/', 'kummerkasten', 'start', `${SECRET}.${SECRET}.x-_`);
    expect(url).toBe(`https://verein.example.org/plugins/open#anonym/kummerkasten/start/${SECRET}.${SECRET}.x-_`);
    expect(parsePluginHandoff(new URL(url).hash)).toEqual({ kind: 'anonymous', slug: 'kummerkasten', page: 'start', access: `${SECRET}.${SECRET}.x-_` });
    expect(parsePluginHandoff(new URL(anonymousPluginUrl('https://verein.example.org', 'kummerkasten', 'start')).hash)).toMatchObject({ access: null });
  });

  it.each(['', '#', '#auslagen', `#Auslagen.neu.${SECRET}`, `#auslagen.neu.${SECRET}.a/b`, `#auslagen.neu.kurz`, `#auslagen.neu.${SECRET}.a.b`, '#anonym/../start', '#anonym/a b/start', `#anonym/kummerkasten/start/${SECRET}/x`, '#<img src=x>'])(
    'nimmt %s nicht an',
    (hash) => expect(parsePluginHandoff(hash)).toBeNull(),
  );
});

describe('Seiten eines Plugins', () => {
  it('Hin- und Rückweg', () => {
    expect(parsePluginPagePath(pluginPagePath('auslagen', 'neu', 'beleg_7'))).toEqual({ slug: 'auslagen', page: 'neu', target: 'beleg_7' });
    expect(parsePluginPagePath(pluginPagePath('auslagen', 'neu'))).toEqual({ slug: 'auslagen', page: 'neu' });
    expect(pluginAppUrl('auslagen', 'neu')).toBe('org.clubforge.app:///erweiterung/auslagen/neu');
  });

  it('andere Adressen sind keine', () => {
    for (const path of ['/profil', '/erweiterung/auslagen', '/erweiterung/auslagen/neu/mehr', '/erweiterung/auslagen/neu?x=1', '//erweiterung/a/b']) expect(parsePluginPagePath(path)).toBeNull();
  });
});

it('Ablauf des Zugangs', () => {
  const token = (body: string) => `x.${btoa(body)}.y`;
  expect(accessExpiry(token('{"aud":"plugin-anonym:a","exp":1766620800}'))).toBe(1766620800000);
  for (const bad of ['', 'x', 'a.b.c', token('{"exp":"morgen"}')]) expect(accessExpiry(bad)).toBe(0);
});
