import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Monatsansicht (SPEC-darstellung, früher D4): am Handy über den Knopf im Kopf. Ein Tag mit Terminen zeigt sie unter dem
 * Raster wie die Liste; Blättern ändert den Monat, „Heute“ führt zurück, zurück endet beim frühesten Termin. Aus einem
 * Termin zurück steht derselbe Monat mit dem gewählten Tag da.
 */
test('Kalender: Monatsansicht zeigt die Termine eines Tages und blättert', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  // erster Tag mit Terminen aus der Liste (Tage der Woche ohne Termin stehen dort als „Nichts geplant“)
  await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
  const ids = await page
    .locator('[data-testid^="day-"]')
    .filter({ has: page.locator('[data-testid^="occ-"]') })
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  const key = ids.find((i) => /^day-\d{4}-\d{2}-\d{2}$/.test(i))!.slice(4);

  await page.getByTestId('mode-month').click();
  await expect(page.getByTestId('month-view')).toBeVisible();
  const title = await page.getByTestId('month-title').innerText();
  await expect(page.getByTestId('week-strip')).toHaveCount(0);

  // der Tag liegt in diesem Raster oder einem der nächsten Monate
  for (let i = 0; i < 3 && !(await page.getByTestId(`month-day-${key}`).isVisible()); i++) await page.getByTestId('month-next').click();
  const cell = page.getByTestId(`month-day-${key}`);
  // die Zahl der Termine steht im Namen des Tages (Screenreader)
  await expect(cell).toHaveAttribute('aria-label', /, \d+ /);
  await cell.click();
  await expect(page.getByTestId('month-day-list').locator('[data-testid^="occ-"]').first()).toBeVisible();
  const month = await page.getByTestId('month-title').innerText();
  // „Heute“ steht immer da (die Pfeile springen nicht), im laufenden Monat nur gedämpft
  await expect(page.getByTestId('month-today')).toBeVisible();
  if (month === title) await expect(page.getByTestId('month-today')).toBeDisabled();
  // ein Tipp öffnet den Termin wie in der Liste
  const occ = await page.getByTestId('month-day-list').locator('[data-testid^="occ-"]').first().getAttribute('data-testid');
  await page.getByTestId(occ!).click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('month-view')).toBeVisible();
  await expect(page.getByTestId('month-title')).toHaveText(month);
  await expect(page.getByTestId('month-day-list').getByTestId(occ!)).toBeVisible();

  await page.getByTestId('month-next').click();
  await expect(page.getByTestId('month-title')).not.toHaveText(title);
  await page.getByTestId('month-today').click();
  await expect(page.getByTestId('month-title')).toHaveText(title);
  // zurück geht es online bis zum Monat des frühesten Termins (davor holt der Kalender die Termine vom Server, 46-kalender-archiv)
  for (let i = 0; i < 36 && (await page.getByTestId('month-prev').isEnabled()); i++) await page.getByTestId('month-prev').click();
  await expect(page.getByTestId('month-prev')).toBeDisabled();

  await page.getByTestId('mode-list').click();
  await expect(page.getByTestId('week-strip')).toBeVisible();
  await ctx.close();
});
