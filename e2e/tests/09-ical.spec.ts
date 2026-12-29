import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

test('Kalender-Abo: Link anlegen, Feed abrufen, Link erneuern, Abo beenden', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-ical-open').click();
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

  // Der alte Link gilt nach der Rückfrage sofort nicht mehr, „Abbrechen“ lässt ihn stehen
  await page.getByTestId('ical-rotate').click();
  await page.getByTestId('ical-rotate-cancel').click();
  await expect(urlEl).toHaveText(url);
  await page.getByTestId('ical-rotate').click();
  await page.getByTestId('ical-rotate-confirm').click();
  await expect(urlEl).not.toHaveText(url);
  expect((await page.request.get(url)).status()).toBe(404);
  const fresh = (await urlEl.innerText()).trim();
  await page.getByTestId('ical-end').click();
  await page.getByTestId('ical-end-confirm').click();
  await expect(page.getByTestId('ical-ended')).toBeVisible();
  await expect(create).toBeVisible();
  expect((await page.request.get(fresh)).status()).toBe(404);
  await ctx.close();
});
