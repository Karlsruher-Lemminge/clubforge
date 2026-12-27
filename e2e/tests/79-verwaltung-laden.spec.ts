/** Verwaltung beim Laden: „nur für Vereins-Admins“ sieht ein Admin nie, auch nicht kurz; ein Mitglied ohne Rolle weiterhin. */
import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

const NOTE = 'Diese Seite ist nur für Vereins-Admins.';
const PAGES: [path: string, testID: string][] = [
  ['/admin', 'admin-home'],
  ['/admin/mitglieder', 'admin-members'],
  ['/admin/anmeldung', 'auth-admin'],
  ['/admin/module', 'admin-modules'],
  ['/admin/protokoll', 'admin-audit'],
  ['/admin/system', 'admin-system-page'],
];

test('Verwaltung laden: Einem Admin erscheint „nur für Vereins-Admins“ nie', async ({ browser }) => {
  test.setTimeout(240_000);
  const { ctx, page } = await openApp(browser, 'ada');
  // Jede Änderung der Seite prüfen: Ein kurzes Aufblitzen fände eine Prüfung am Ende nicht
  await page.addInitScript((note) => {
    const w = window as unknown as { __denied: boolean; __checks: number };
    w.__denied = false;
    w.__checks = 0;
    new MutationObserver(() => {
      w.__checks++;
      if (document.body?.textContent?.includes(note)) w.__denied = true;
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, NOTE);
  for (const [path, id] of PAGES) {
    await page.goto(path);
    await expect(page.getByTestId(id)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId(id).locator('[data-testid="skeleton"]')).toHaveCount(0, { timeout: 60_000 });
    const seen = await page.evaluate(() => {
      const w = window as unknown as { __denied: boolean; __checks: number };
      return { denied: w.__denied, watched: w.__checks > 0 };
    });
    expect(seen, path).toEqual({ denied: false, watched: true });
  }
  await ctx.close();
});

test('Verwaltung laden: Ohne Admin-Rolle steht der Hinweis da', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  for (const path of ['/admin', '/admin/module']) {
    await page.goto(path);
    await expect(page.getByText(NOTE)).toBeVisible({ timeout: 60_000 });
  }
  await expect(page.getByTestId('admin-areas')).toHaveCount(0);
  await ctx.close();
});
