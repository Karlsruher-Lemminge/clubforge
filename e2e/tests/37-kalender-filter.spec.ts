import { expect, type Page, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Kalender-Filter „Meine Termine“: zeigt nur Termine mit eigener Zusage (Dabei, Vielleicht, Warteliste) oder eigener
 * Fahrt bzw. Mitfahrt; die Wahl bleibt nach dem Neuladen. Mia hat im Seed Zusagen und Termine ohne Antwort.
 */
async function rowIds(page: Page): Promise<string[]> {
  const ids = await page.locator('[data-testid^="occ-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  return ids.filter((i) => /^occ-[0-9a-f]{8}-/.test(i));
}

test('Kalender: „Meine Termine“ zeigt nur Zusagen und Fahrten und bleibt nach dem Neuladen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
  const all = await rowIds(page);

  await page.getByTestId('filter-mine').click();
  await expect(page.getByTestId('filter-mine')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await rowIds(page)).length).toBeLessThan(all.length);
  const mine = await rowIds(page);
  expect(mine.length).toBeGreaterThan(0);
  for (const id of mine) {
    const row = page.getByTestId(id);
    const said = row.locator('[data-testid="pill-going"], [data-testid="pill-maybe"], [data-testid="pill-waitlist"]');
    const ride = page.getByTestId(`occ-ride-${id.slice(4)}`);
    expect((await said.count()) + (await ride.count()), `${id} gehört nicht zu „Meine Termine“`).toBeGreaterThan(0);
  }

  await page.reload();
  await expect(page.getByTestId('filter-mine')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await rowIds(page)).length).toBe(mine.length);

  await page.getByTestId('filter-all').click();
  await expect.poll(async () => (await rowIds(page)).length).toBe(all.length);
  await ctx.close();
});
