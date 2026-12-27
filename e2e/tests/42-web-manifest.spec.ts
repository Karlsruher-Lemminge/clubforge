import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Web-App-Manifest je Verein (F-AUTH-05, Issue #4): index.html verweist auf das Manifest des Servers, das Manifest
 * ist gültig (standalone, Bereich „/“), und die Symbole sind PNGs in der angegebenen Größe.
 */

/** Breite und Höhe aus dem IHDR-Block eines PNG. */
function pngSize(body: Buffer): [number, number] {
  expect(body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  return [body.readUInt32BE(16), body.readUInt32BE(20)];
}

test('Manifest: Link in index.html, gültig, Symbole in der richtigen Größe', async ({ request }) => {
  const html = await (await request.get('/')).text();
  const href = html.match(/<link rel="manifest" href="([^"]+)"/)?.[1];
  expect(href).toBe('/api/v1/webapp/manifest.webmanifest');
  const touch = html.match(/<link rel="apple-touch-icon"[^>]* href="([^"]+)"/)?.[1];
  expect(touch).toBeTruthy();
  expect(html).toContain('name="apple-mobile-web-app-title"');
  // Vom Server, nicht der SPA-Rückfall (index.html)
  const res = await request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  const m = await res.json();
  const club = await (await request.get('/.well-known/clubforge.json')).json();
  expect(m.name).toBe(club.club.name);
  expect(m.short_name).toBe(club.club.short_name);
  expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone', theme_color: club.theme.light.navy });
  expect(m.share_target).toMatchObject({ action: '/share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url' } });
  const purposes = m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes}/${i.purpose}`).sort();
  expect(purposes).toEqual(['192x192/any', '192x192/maskable', '512x512/any', '512x512/maskable']);
  for (const icon of m.icons as { src: string; sizes: string; type: string }[]) {
    expect(icon.src.startsWith('/api/v1/webapp/')).toBe(true);
    const r = await request.get(icon.src);
    expect(r.status(), icon.src).toBe(200);
    expect(r.headers()['content-type']).toBe('image/png');
    const [w, h] = pngSize(await r.body());
    expect(`${w}x${h}`).toBe(icon.sizes);
  }
  const apple = await request.get(touch!);
  expect(apple.status()).toBe(200);
  expect(pngSize(await apple.body())).toEqual([180, 180]);
});

test('Manifest: Name unter dem Symbol kommt zur Laufzeit aus der Vereinsmarke', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    const club = await (await page.request.get('/.well-known/clubforge.json')).json();
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', club.club.short_name || club.club.name);
    expect(await (await page.request.get('/')).text()).toContain('<link rel="icon" href="/api/v1/webapp/icon-192.png"');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/api/v1/webapp/manifest.webmanifest');
  } finally {
    await ctx.close();
  }
});
