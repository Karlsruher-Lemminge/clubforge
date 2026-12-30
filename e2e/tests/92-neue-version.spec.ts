/** Hinweis „Neue Version bereit“, stiller Wechsel, Versionen in „Über die App“ und Verwaltung › System. */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql } from './helpers';

/**
 * Wartende Fassung vortäuschen: ein Service Worker, der schon läuft, und ein neuer dahinter. `posted` zählt, wie oft die
 * App ihn übernehmen wollte; neu geladen wird dann über `controllerchange` nicht, sondern erst nach 3 s.
 */
async function fakeUpdate(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { posted: number };
    w.posted = Number(sessionStorage.getItem('posted')) || 0;
    const worker = {
      state: 'installed',
      addEventListener() {},
      postMessage() {
        w.posted += 1;
        sessionStorage.setItem('posted', String(w.posted));
      },
    };
    const reg = { waiting: w.posted ? null : worker, installing: null, addEventListener() {}, update: async () => undefined };
    const fake = { controller: {}, register: async () => reg, getRegistration: async () => reg, ready: new Promise(() => {}), addEventListener() {}, removeEventListener() {} };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: () => fake });
    void caches.open('cf-shell-a');
    void caches.open('cf-shell-b');
  });
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
}
const posted = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('posted')) || 0);

test('Karte: Was ist neu, Später mit Punkt an „Ich“, Aktualisieren unter „Über die App“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.route('**/api/v1/version', async (route) => {
    const r = await route.fetch();
    await route.fulfill({ response: r, json: { ...(await r.json()), version: '99.1.0' } });
  });
  await fakeUpdate(page);
  await page.mouse.wheel(0, 10); // jemand benutzt die Seite: kein stiller Wechsel
  const card = page.getByTestId('update-card');
  await expect(card).toContainText('Version 99.1.0 ist bereit', { timeout: 30_000 });
  await expectLayout(page, 'Karte Neue Version');
  expect(await posted(page)).toBe(0);

  await page.getByTestId('update-news').click();
  await expect(page.getByTestId('whats-new')).toContainText('•');
  await expectLayout(page, 'Was ist neu');
  await page.getByTestId('whats-new-close').click();

  await page.getByTestId('update-later').click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('update-dot')).toBeVisible();
  await page.goto('/profile/about');
  await page.mouse.wheel(0, 10);
  await expect(page.getByTestId('about-app-state')).toHaveText('99.1.0 da', { timeout: 30_000 });
  await expectLayout(page, 'Über die App');
  await page.goto('/');
  await page.mouse.wheel(0, 10);
  await expect(page.getByTestId('update-dot')).toBeVisible({ timeout: 30_000 });
  await expect(card).toHaveCount(0);
  await page.goto('/profile/about');
  await page.mouse.wheel(0, 10);
  await page.getByTestId('about-update-now').click();
  await expect.poll(() => posted(page)).toBe(1);
  await ctx.close();
});

test('Beim Öffnen wechselt die App still, mit Text im Eingabefeld nicht', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await fakeUpdate(page);
  await expect.poll(() => posted(page).catch(() => 0), { timeout: 30_000 }).toBe(1);
  await ctx.close();

  const b = await openApp(browser, 'mia');
  await b.page.addInitScript(() => addEventListener('load', () => document.body.insertAdjacentHTML('beforeend', '<textarea>Entwurf</textarea>')));
  await fakeUpdate(b.page);
  await expect(b.page.getByTestId('update-card')).toBeVisible({ timeout: 30_000 });
  await b.page.waitForTimeout(4000); // länger als die Rückfrage an andere Fenster
  expect(await posted(b.page)).toBe(0);
  await b.ctx.close();
});

test('Rechner: Hinweis in der Seitenleiste, sonst die Version als Link', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada', { width: 1280, height: 800 });
  await page.getByTestId('nav-version').click();
  await expect(page.getByTestId('about-app-state')).toHaveText('aktuell', { timeout: 30_000 });
  await expectLayout(page, 'Über die App, breit');
  await fakeUpdate(page);
  await page.mouse.wheel(0, 10);
  await expect(page.getByTestId('update-card')).toContainText('Neue Version bereit', { timeout: 30_000 });
  await expectLayout(page, 'Hinweis in der Seitenleiste');
  await page.getByTestId('update-now').click();
  await expect.poll(() => posted(page)).toBe(1);
  await ctx.close();
});

test('Verwaltung › System: Version der installierten Apps eintragen', async ({ browser }) => {
  const stored = async () => (await ownerSql<{ value: object }>("SELECT value FROM club_setting WHERE key = 'app_releases'"))[0]?.value;
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/system');
    await page.getByTestId('system-releases').click();
    await page.getByTestId('release-version-ios').fill('1.2');
    await page.getByTestId('release-url-ios').fill('https://apps.example.org/ios');
    await page.getByTestId('release-save').click();
    await expect(page.getByTestId('release-invalid')).toBeVisible();
    await expectLayout(page, 'Verwaltung System');
    await page.getByTestId('release-version-ios').fill('1.2.0');
    await page.getByTestId('release-save').click();
    await expect.poll(stored, { timeout: 30_000 }).toMatchObject({ ios: { version: '1.2.0', url: 'https://apps.example.org/ios' } });
    await expect(page.getByTestId('release-save')).toBeDisabled();
  } finally {
    await ownerSql("DELETE FROM club_setting WHERE key = 'app_releases'");
    await ctx.close();
  }
});
