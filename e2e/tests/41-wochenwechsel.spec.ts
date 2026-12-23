import { expect, type Page, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Wochenwechsel (Entwurf „Wochenwechsel“). Handy: Pfeile (die Wischgeste tut dasselbe), „Heute“ nur abseits der
 * laufenden Woche, ein Tipp auf einen Tag scrollt die Liste dorthin, das Blatt springt zu einem Datum. Desktop: Pfeile,
 * Tasten, Monatsblatt mit ganzen Wochen. Aus einem Termin zurück bleibt die gewählte Woche.
 */
const shown = async (page: Page) => {
  const id = await page.locator('[data-testid^="week-day-"]').first().getAttribute('data-testid');
  return id!.slice('week-day-'.length);
};
const plus = (key: string, n: number) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test('Wochenwechsel am Handy: Pfeile, Heute, Tag antippen, Springen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await expect(page.getByTestId('week-strip')).toBeVisible();
  await expect(page.getByTestId('week-today')).toHaveCount(0);
  const monday = await shown(page);

  await page.getByTestId('week-next').click();
  await expect.poll(() => shown(page)).toBe(plus(monday, 7));
  await expect(page.getByTestId('week-today')).toBeVisible();
  // Die Liste beginnt am Montag der Woche, ein Tipp auf den Sonntag scrollt dorthin
  const sunday = plus(monday, 13);
  await expect(page.getByTestId(`day-${plus(monday, 7)}`)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`week-day-${sunday}`).click();
  await expect(page.locator('[data-testid^="week-day-"][aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByTestId(`week-day-${sunday}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`day-${sunday}`)).toBeInViewport();
  await page.locator('[data-testid^="occ-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect.poll(() => shown(page)).toBe(plus(monday, 7));

  await page.getByTestId('week-today').click();
  await expect.poll(() => shown(page)).toBe(monday);
  await expect(page.getByTestId('week-today')).toHaveCount(0);

  await page.getByTestId('week-jump').click();
  await expect(page.getByTestId('jump-sheet')).toBeVisible();
  await page.getByTestId('jump-four-weeks').click();
  await expect(page.getByTestId('jump-sheet')).toHaveCount(0);
  await expect.poll(() => shown(page)).toBe(plus(monday, 28));
  await ctx.close();
});

test('Wochenwechsel am Desktop: Pfeile, Tasten, Woche im Monatsblatt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 860 });
  await page.getByTestId('mode-week').click();
  const title = page.getByTestId('week-title');
  await expect(title).toBeVisible();
  const now = await title.textContent();
  await expect(page.getByTestId('week-sub')).toContainText('diese Woche');

  await page.getByTestId('week-next').click();
  await expect(title).not.toHaveText(now!);
  await expect(page.getByTestId('week-sub')).toContainText('Nächste Woche');
  await page.keyboard.press('ArrowLeft');
  await expect(title).toHaveText(now!);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(title).not.toHaveText(now!);
  await page.keyboard.press('t');
  await expect(title).toHaveText(now!);

  // Letzte Zeile des Monatsblatts, die nicht die laufende Woche ist (in der letzten Woche eines Monats ist sie es)
  const current = (await page.locator('[data-testid^="week-col-"]').first().getAttribute('data-testid'))!.slice('week-col-'.length);
  const keys = (await page.locator('[data-testid^="mini-week-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!))).map((k) =>
    k.slice('mini-week-'.length),
  );
  const picked = keys.filter((k) => k !== current).at(-1)!;
  await page.getByTestId(`mini-week-${picked}`).click();
  await expect(title).not.toHaveText(now!);
  await expect(page.getByTestId(`week-col-${picked}`)).toBeVisible();
  const picks = await title.textContent();
  await page.locator('[data-testid^="week-item-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect(title).toHaveText(picks!);
  await page.getByTestId('week-today').click();
  await expect(title).toHaveText(now!);
  await ctx.close();
});
