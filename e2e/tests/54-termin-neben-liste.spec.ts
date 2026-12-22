import { expect, type Page, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Termin neben der Kalenderliste (SPEC-darstellung § 1.1): nur in der Ansicht „Liste“ und ab derselben Breite wie Chats und
 * Gruppen; Woche und Monat bleiben ganzbreit.
 */
const DESKTOP = { width: 1280, height: 800 };
const rows = (page: Page) => page.getByTestId('split-list').locator('[data-testid^="occ-"][role="button"]');

async function openList(page: Page) {
  await page.goto('/kalender');
  await page.getByTestId('mode-list').click();
  await expect(page.getByTestId('calendar-split')).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
}

test('Liste: Termin öffnet rechts, Zeile markiert, Liste bleibt stehen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom', DESKTOP);
  await openList(page);
  await expect(page.getByTestId('split-empty')).toBeVisible();

  const list = page.getByTestId('split-list').getByTestId('calendar');
  const row = rows(page).nth(5);
  await row.scrollIntoViewIfNeeded();
  await list.evaluate((el) => el.scrollBy(0, 120));
  const before = await list.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  const id = (await row.getAttribute('data-testid'))!.slice('occ-'.length);
  await row.click();

  await expect(page).toHaveURL(new RegExp(`/termin/${id}$`));
  await expect(page.getByTestId('split-detail').getByTestId('occurrence')).toBeVisible();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[aria-current="true"]')).toHaveCount(1);
  expect(Math.abs((await list.evaluate((el) => el.scrollTop)) - before)).toBeLessThan(5);

  // Zweiter Termin, dann zurück zum ersten und zur Liste ohne Auswahl
  const other = rows(page).nth(6);
  const otherId = (await other.getAttribute('data-testid'))!.slice('occ-'.length);
  await other.click();
  await expect(page).toHaveURL(new RegExp(`/termin/${otherId}$`));
  await page.goBack();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await page.getByTestId('split-detail').getByTestId('back').click();
  await expect(page).toHaveURL(/\/kalender$/);
  await expect(page.getByTestId('split-empty')).toBeVisible();
  await ctx.close();
});

test('Bearbeiten und Anlegen sind ganze Seiten', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  await page.getByTestId('occ-edit').click();
  await expect(page).toHaveURL(/\/termin\/bearbeiten\//);
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('split-list')).toBeVisible();
  await page.getByTestId('split-list').getByTestId('event-new-btn').click();
  await expect(page).toHaveURL(/\/termin\/neu/);
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await ctx.close();
});

test('Woche: ganze Breite, auch mit offenem Termin gewechselt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.getByTestId('mode-week').click();
  await expect(page).toHaveURL(/\/kalender$/);
  await expect(page.getByTestId('week-view')).toBeVisible();
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  // Aus der Woche geöffnet: ganze Seite
  await page.locator('[data-testid^="week-item-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await expect(page.getByTestId('split-list')).toHaveCount(0);
  await ctx.close();
});

test('Direkter Aufruf: ganze Seite, Zurück führt in den Kalender', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', DESKTOP);
  await openList(page);
  await rows(page).first().click();
  const url = page.url();
  // Neuer Tab wie aus einer Mitteilung: keine gemerkte Ansicht, kein Verlauf
  const direct = await ctx.newPage();
  await direct.goto(url);
  await expect(direct.getByTestId('occurrence')).toBeVisible();
  await expect(direct.getByTestId('split-list')).toHaveCount(0);
  await direct.getByTestId('back').click();
  await expect(direct).toHaveURL(/\/kalender$/);
  await ctx.close();
});

for (const width of [390, 900])
  test(`${width} px: Termin als ganze Seite`, async ({ browser }) => {
    const { ctx, page } = await openApp(browser, 'mia', { width, height: 800 });
    await page.goto('/kalender');
    await page.getByTestId('mode-list').click();
    await expect(page.getByTestId('split-list')).toHaveCount(0);
    await page.locator('[data-testid^="occ-"][role="button"]').first().click();
    await expect(page.getByTestId('occurrence')).toBeVisible();
    await expect(page.getByTestId('split-list')).toHaveCount(0);
    await ctx.close();
  });
