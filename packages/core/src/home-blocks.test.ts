import { describe, expect, it } from 'vitest';

import { CLUB_BLOCKS, HOME_BLOCKS, layoutBlocks } from './home-blocks';

describe('Register der Blöcke (§ 8)', () => {
  it('ohne Konfiguration die Reihenfolge des Entwurfs', () => {
    expect(layoutBlocks(HOME_BLOCKS)).toEqual(['hints', 'next', 'answers', 'news', 'apps']);
    expect(layoutBlocks(CLUB_BLOCKS)).toEqual(['groups', 'members', 'news', 'apps', 'pages', 'admin']);
  });

  it('Hinweise und „Als Nächstes“ stehen fest, der Rest lässt sich umordnen', () => {
    expect(layoutBlocks(HOME_BLOCKS, { order: ['news', 'next', 'answers', 'hints'] })).toEqual(['hints', 'next', 'news', 'answers', 'apps']);
  });

  it('nur „Neu im Verein“ und „Apps“ lassen sich ausblenden', () => {
    expect(layoutBlocks(HOME_BLOCKS, { hidden: ['hints', 'next', 'answers', 'news', 'apps'] })).toEqual(['hints', 'next', 'answers']);
    expect(layoutBlocks(CLUB_BLOCKS, { hidden: ['groups', 'admin', 'news'] })).toEqual(['groups', 'members', 'apps', 'pages', 'admin']);
  });

  it('Unbekanntes und Doppeltes wird übergangen, Fehlendes steht an seiner Standardstelle', () => {
    expect(layoutBlocks(HOME_BLOCKS, { order: ['plugin:x', 'apps', 'apps', 'answers'] })).toEqual(['hints', 'next', 'apps', 'answers', 'news']);
    expect(layoutBlocks(HOME_BLOCKS, { order: ['apps'] })).toEqual(['hints', 'next', 'answers', 'news', 'apps']);
  });
});
