import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Installierbare Web-App (Issue #8): Der Service Worker meldet sich nach dem Start an, legt die App-Hülle in einen Cache
 * je Build (index.html, JS-Bundle, PowerSync-Worker und -WASM), und ein Kaltstart ohne Netz zeigt die letzten Daten.
 * Der Netzschalter ist der Proxy aus openApp: Er trennt auch den Service Worker und den Sync-Worker.
 */
test('PWA: Service Worker, App-Hülle im Cache, Kaltstart offline zeigt die letzten Daten', async ({ browser }) => {
  const { ctx, page, setOffline } = await openApp(browser, 'mia', undefined, true);
  try {
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? null), {
        timeout: 90_000,
        message: 'Service Worker aktiv (Anmeldung kurz nach dem Start, Hülle vorgeladen)',
      })
      .toBe('activated');

    const shell = await page.evaluate(async () => {
      const keys = (await caches.keys()).filter((k) => k.startsWith('cf-shell-'));
      const paths = keys.length ? (await (await caches.open(keys[0])).keys()).map((r) => new URL(r.url).pathname) : [];
      return { keys, paths };
    });
    expect(shell.keys, 'genau ein Cache der App-Hülle (alte Fassungen räumt activate ab)').toHaveLength(1);
    expect(shell.paths).toContain('/');
    expect(shell.paths.some((p) => /^\/_expo\/static\/js\/web\/entry-[0-9a-f]+\.js$/.test(p)), 'JS-Bundle').toBe(true);
    expect(shell.paths, 'Worker der lokalen Datenbank').toContain('/@powersync/worker.js');
    expect(shell.paths.some((p) => p.startsWith('/@powersync/') && p.endsWith('.wasm')), 'wa-sqlite').toBe(true);
    expect(shell.paths.some((p) => p.endsWith('.ttf')), 'Schriften').toBe(true);
    // Server-Pfade nie aus dem Cache
    expect(shell.paths.filter((p) => /^\/(api|maps|branding|\.well-known)\//.test(p))).toEqual([]);

    const card = page.locator('[data-testid^="occ-"]').first();
    await expect(card).toBeVisible({ timeout: 60_000 });
    const occ = await card.getAttribute('data-testid');

    setOffline!(true);
    await page.goto('/');
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 'Seite kommt aus dem Service Worker').toBe(true);
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    // auch eine Unteradresse öffnet ohne Netz
    await page.goto('/kalender');
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId(occ!)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('sync-status')).toContainText('offline', { timeout: 60_000 });
    // Die Anmeldeseite bleibt aus: die zuletzt angemeldete Person sieht ihre lokalen Daten
    await expect(page.getByTestId('login-email')).toHaveCount(0);

    setOffline!(false);
    await expect(page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
  } finally {
    setOffline!(false);
    await ctx.close();
  }
});
