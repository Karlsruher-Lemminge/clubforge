import { describe, expect, it } from 'vitest';

import { isVideoLink, parseLinkPreview } from './link-preview';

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

  it('meldet, wenn die Nachricht gemeldet ist: Die App zeigt die Karte dann nur der Autor:in', () => {
    expect(parseLinkPreview(JSON.stringify({ ...card, held: true }), url)?.held).toBe(true);
    expect(parseLinkPreview(JSON.stringify(card), url)?.held).toBeUndefined();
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

it('erkennt Links zu Videos', () => {
  for (const u of ['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc?t=3', 'https://m.youtube.com/shorts/abc', 'https://vimeo.com/123456', 'https://tube.example.org/w/9c9de5e8-0a1e', 'https://tube.example.org/videos/watch/9c9de5e8-0a1e'])
    expect(isVideoLink(u), u).toBe(true);
  for (const u of ['https://www.youtube.com/@verein', 'https://youtu.be/', 'https://vimeo.com/about', 'https://example.org/w/kurz', 'https://notyoutube.com/watch?v=1', 'kein Link'])
    expect(isVideoLink(u), u).toBe(false);
});
