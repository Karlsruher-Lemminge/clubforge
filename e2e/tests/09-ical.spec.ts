import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

test('Kalender-Abo: Link anlegen, Feed abrufen, Link erneuern', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.getByTestId('nav-profil').click();
  await expect(page.getByTestId('ical')).toBeVisible();
  const create = page.getByTestId('ical-create');
  const urlEl = page.getByTestId('ical-url');
  // Erst warten, bis die App den vorhandenen Link kennt (sonst erneuert ein früher Klick ihn unter dem Test weg)
  await expect(urlEl.or(create)).toBeVisible();
  if (await create.isVisible().catch(() => false)) await create.click();
  await expect(urlEl).toContainText('/api/v1/ical/');
  const url = (await urlEl.innerText()).trim();

  const feed = await page.request.get(url);
  expect(feed.status()).toBe(200);
  expect(await feed.text()).toContain('BEGIN:VCALENDAR');

  await page.getByTestId('ical-mode-all').click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/me/ical-token')).json())?.scope?.mode)
    .toBe('all');

  await page.getByTestId('ical-rotate').click();
  await expect(urlEl).not.toHaveText(url);
  expect((await page.request.get(url)).status()).toBe(404);
  await ctx.close();
});
