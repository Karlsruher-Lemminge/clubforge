/** Bildschirm im Vereinsheim (Migration 0081): Ada legt ihn an, ein Browser ohne Konto zeigt Termine, der alte Link endet. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql } from './helpers';

test('Bildschirm: Link erstellen, ohne Konto öffnen, widerrufen', async ({ browser }) => {
  await ownerSql("DELETE FROM screen WHERE name = 'Vereinsheim E2E'");
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin/bildschirme');
  await ada.page.getByTestId('screen-add').click();
  await ada.page.getByTestId('screen-name').fill('Vereinsheim E2E');
  await ada.page.getByTestId('screen-days-14').click();
  await ada.page.getByTestId('screen-form').getByText('Schwimmen Frühgruppe', { exact: true }).click(); // Training jede Woche
  await ada.page.getByTestId('screen-save').click();
  const url = (await ada.page.getByTestId('token-value').innerText()).trim();
  expect(url).toMatch(/\/anzeige\/[\w-]{40,}$/);
  await expectLayout(ada.page, 'Bildschirme');

  // Ein fremder Browser im Format eines Fernsehers. Das Skript muss trotz CSP laufen: Es tauscht den Inhalt aus.
  const tv = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await tv.newPage();
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.clock.install();
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Vereinsheim E2E' })).toBeVisible();
  await expect(page.locator('article').first()).toBeVisible();
  await expect(page.locator('footer')).toBeInViewport(); // am Fernseher scrollt niemand
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  await page.evaluate(() => document.querySelector('main')!.setAttribute('data-alt', '1'));
  await page.clock.runFor(61_000);
  await expect(page.locator('main[data-alt]')).toHaveCount(0);
  await expect(page.locator('article').first()).toBeVisible();
  await tv.setOffline(true);
  await page.clock.runFor(61_000);
  await expect(page.getByText('Keine Verbindung.')).toBeVisible();
  await expect(page.locator('article').first()).toBeVisible();
  await tv.setOffline(false);
  expect(problems.filter((p) => /Content Security Policy/i.test(p))).toEqual([]);

  // Auch wo die App schon offen war: Ihr Service Worker darf die Seite nicht durch die App ersetzen
  const own = await ada.page.context().newPage();
  await own.goto('/');
  await own.waitForFunction(() => navigator.serviceWorker?.controller, undefined, { timeout: 60_000 });
  await own.goto(url);
  await expect(own.getByRole('heading', { name: 'Vereinsheim E2E' })).toBeVisible();
  await own.close();

  const [{ id }] = await ownerSql<{ id: string }>("SELECT id FROM screen WHERE name = 'Vereinsheim E2E'");
  await ada.page.getByTestId(`screen-edit-${id}`).click();
  await ada.page.getByTestId(`screen-link-${id}`).click();
  await ada.page.getByTestId(`screen-link-${id}-confirm`).click();
  await expect(ada.page.getByTestId('token-value')).not.toHaveText(url);
  expect((await page.goto(url))!.status()).toBe(404);

  await ada.page.getByTestId(`screen-remove-${id}`).click();
  await ada.page.getByTestId(`screen-remove-${id}-confirm`).click();
  await expect(ada.page.getByTestId(`screen-${id}`)).toHaveCount(0);
});
