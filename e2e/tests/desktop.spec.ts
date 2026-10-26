import { expect, test } from '@playwright/test';

import { authFile, expectLayout, openApp, synced } from './helpers';

test('Desktop: Wochenansicht und Seitenleiste', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await expect(page.getByTestId('nav-kalender')).toBeVisible();
  await expect(page.getByTestId('mode-list')).toBeVisible();
  await page.getByTestId('mode-week').click();
  const week = page.getByTestId('week-view');
  await expect(week).toBeVisible();
  await expect(week.getByText(/Schwimmtraining/).first()).toBeVisible();
  await ctx.close();
});

/**
 * „Minimalistisch“ am Desktop (SPEC-darstellung F-DAR-04 AK10): Start in der Liste, die Woche ohne „+“ je Tag, Legende
 * und Tastenhinweis, daneben nur das Monatsblatt; Termine als Flächen. Alles passt ins Fenster.
 */
test('Desktop: Kalender in „Minimalistisch“', async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: authFile('mia'),
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 1280, height: 800 },
    baseURL: process.env.CF_BASE_URL,
  });
  await ctx.addInitScript(() => localStorage.setItem('cf-display', JSON.stringify({ scheme: 'club', readable: false, view: 'calm' })));
  const page = await ctx.newPage();
  try {
    await page.goto('/');
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await expect(page.getByTestId('mode-list')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('calm-days')).toBeVisible();

    await page.getByTestId('mode-week').click();
    const week = page.getByTestId('week-view');
    await expect(week).toBeVisible();
    await expect(page.getByTestId('month-sheet')).toBeVisible();
    await expect(week.locator('[data-testid^="week-item-"]').first()).toBeVisible();
    await expect(week.locator('[data-testid^="week-new-"]')).toHaveCount(0);
    await expect(week.getByText('← → wechseln')).toHaveCount(0);
    await expectLayout(page, 'Woche „Minimalistisch“');

    await page.getByTestId('mode-month').click();
    await expect(page.getByTestId('month-view')).toBeVisible();
    await expectLayout(page, 'Monat „Minimalistisch“');
  } finally {
    await ctx.close();
  }
});
