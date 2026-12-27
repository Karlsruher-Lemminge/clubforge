import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

const NARROW = { width: 744, height: 1000 };
const WIDE = { width: 1133, height: 744 };

// iPad drehen oder Fenster ziehen: Reiterleiste und Seitenleiste wechseln, die Seite darf dabei nicht neu aufgebaut werden
test('Angefangene Eingaben überstehen den Wechsel zwischen schmal und breit', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom', NARROW);
  await page.goto('/events/new');
  const title = page.getByTestId('ev-title');
  await title.fill('Drehprobe');

  await page.setViewportSize(WIDE);
  await expect(page.getByTestId('nav-scroll')).toBeVisible();
  await expect(title).toHaveValue('Drehprobe');

  await page.setViewportSize(NARROW);
  await expect(page.getByTestId('nav-scroll')).toBeHidden();
  await expect(title).toHaveValue('Drehprobe');
  await ctx.close();
});
