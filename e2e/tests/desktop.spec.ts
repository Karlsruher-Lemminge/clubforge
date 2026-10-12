import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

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
