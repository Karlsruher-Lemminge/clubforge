import { describe, expect, it } from 'vitest';

import { parseLinkPreview } from './link-preview';

const url = 'https://example.org/lauf';
const card = { url, title: 'Herbstlauf', domain: 'example.org' };

describe('parseLinkPreview', () => {
  it('liest die Karte und lässt Unbekanntes weg', () => {
    expect(parseLinkPreview(JSON.stringify({ ...card, description: 'Am Sonntag', image: 'x', w: 512, h: 268, html: '<b>' }), `Seht mal: ${url}.`)).toEqual({
      ...card,
      description: 'Am Sonntag',
      site: undefined,
      image: 'x',
      w: 512,
      h: 268,
    });
  });

  it('keine Karte: entfernt, unvollständig, kaputt oder ohne den Link im Text', () => {
    expect(parseLinkPreview(null, url)).toBeNull();
    expect(parseLinkPreview('null', url)).toBeNull();
    expect(parseLinkPreview('{', url)).toBeNull();
    expect(parseLinkPreview(JSON.stringify({ url, off: true }), url)).toBeNull();
    expect(parseLinkPreview(JSON.stringify({ url, domain: 'example.org' }), url)).toBeNull();
    expect(parseLinkPreview(JSON.stringify({ ...card, url: 'javascript:alert(1)' }), 'javascript:alert(1)')).toBeNull();
    expect(parseLinkPreview(JSON.stringify(card), 'https://example.org/anders')).toBeNull();
    expect(parseLinkPreview(JSON.stringify(card), `${url}/2`)).toBeNull();
  });
});
