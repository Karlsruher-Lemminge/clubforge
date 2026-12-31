import { describe, expect, it } from 'vitest';

import { CLUB_BLOCKS, HOME_BLOCKS, layoutBlocks } from './home-blocks';

describe('Register der Blöcke (§ 8)', () => {
  it('ohne Konfiguration die Reihenfolge des Entwurfs', () => {
    expect(layoutBlocks(HOME_BLOCKS)).toEqual(['hints', 'days', 'polls', 'news', 'apps']);
    expect(layoutBlocks(CLUB_BLOCKS)).toEqual(['members', 'news', 'groups', 'apps', 'pages', 'admin']);
  });

  it('Hinweise und die Tagesliste stehen fest, der Rest lässt sich umordnen', () => {
    expect(layoutBlocks(HOME_BLOCKS, { order: ['news', 'days', 'polls', 'hints'] })).toEqual(['hints', 'days', 'news', 'polls', 'apps']);
  });

  it('nur „Aus dem Verein“ und „Apps“ lassen sich ausblenden', () => {
    expect(layoutBlocks(HOME_BLOCKS, { hidden: ['hints', 'days', 'polls', 'news', 'apps'] })).toEqual(['hints', 'days', 'polls']);
    expect(layoutBlocks(CLUB_BLOCKS, { hidden: ['groups', 'admin', 'news'] })).toEqual(['members', 'groups', 'apps', 'pages', 'admin']);
  });

  it('Unbekanntes und Doppeltes wird übergangen, Fehlendes steht an seiner Standardstelle', () => {
    expect(layoutBlocks(HOME_BLOCKS, { order: ['plugin:x', 'apps', 'apps', 'polls'] })).toEqual(['hints', 'days', 'apps', 'polls', 'news']);
    expect(layoutBlocks(HOME_BLOCKS, { order: ['apps'] })).toEqual(['hints', 'days', 'polls', 'news', 'apps']);
  });
});
