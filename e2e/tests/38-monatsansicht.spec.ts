import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

/**
 * Kalender am Handy (SPEC-darstellung § 1.2): „Liste | Kalender“ über den Tagen. Der Kalender ist der Monat; ein Tipp auf
 * einen Tag klappt ihn auf dessen Woche zu, darunter stehen die Termine dieser Woche wie in der Liste. Zugeklappt blättern
 * die Pfeile Wochen, aufgeklappt Monate; „Heute“ führt zurück, zurück endet beim frühesten Termin. Aus einem Termin zurück
 * steht derselbe Stand da.
 */
test('Kalender: Monat klappt auf die Woche zu und blättert', async ({ browser }) => {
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
  await expect(page.getByTestId('mode-month')).toHaveAttribute('aria-selected', 'true');
  const title = await page.getByTestId('month-title').innerText();
  await expect(page.getByTestId('week-strip')).toHaveCount(0);
  // aufgeklappt: Raster und schon die Woche darunter, der runde Knopf verdeckt keinen Tag
  await expect(page.getByTestId('month-fold')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('month-day-list')).toBeVisible();

  // der Tag liegt in diesem Raster oder einem der nächsten Monate
  for (let i = 0; i < 3 && !(await page.getByTestId(`month-day-${key}`).isVisible()); i++) await page.getByTestId('month-next').click();
  const cell = page.getByTestId(`month-day-${key}`);
  // die Zahl der Termine steht im Namen des Tages (Screenreader)
  await expect(cell).toHaveAttribute('aria-label', /, \d+ /);
  await cell.click();
  // zugeklappt: nur noch die Woche des Tages, ihre Tage stehen ab Montag gleich darunter im Bild
  await expect(page.getByTestId('month-fold')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('month-kw')).toBeVisible();
  await expect(page.locator('[data-testid^="month-day-2"]')).toHaveCount(7);
  const list = page.getByTestId('month-day-list');
  const sections = list.locator('[data-testid^="day-2"]');
  await expect(sections).toHaveCount(7);
  await expect(sections.first()).toBeInViewport();
  // der angetippte Tag ist als einziger hervorgehoben; ab Mittwoch kann er unter den Tagen davor erst nach dem Scrollen
  // im Bild sein, je nach Wochentag des Testlaufs
  const colors = await sections.evaluateAll((els) =>
    els.map((e) => ({ id: e.getAttribute('data-testid'), color: getComputedStyle(e.querySelector('[role="heading"]')!).color })),
  );
  const marked = colors.find((c) => c.id === `day-${key}`)!.color;
  expect(colors.filter((c) => c.color === marked).map((c) => c.id)).toEqual([`day-${key}`]);
  // auch für Screenreader: genau eine Tageszelle ist gewählt
  await expect(cell).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-testid^="month-day-2"][aria-pressed="true"]')).toHaveCount(1);
  const row = list.getByTestId(`day-${key}`).locator('[data-testid^="occ-"]').first();
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
  const month = await page.getByTestId('month-title').innerText();
  const kw = await page.getByTestId('month-kw').innerText();
  // ein Tipp öffnet den Termin wie in der Liste
  const occ = await row.getAttribute('data-testid');
  await row.click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('month-view')).toBeVisible();
  await expect(page.getByTestId('month-title')).toHaveText(month);
  await expect(page.getByTestId('month-kw')).toHaveText(kw);
  await expect(page.getByTestId('month-day-list').getByTestId(occ!)).toBeVisible();

  // zugeklappt blättern die Pfeile Wochen
  await page.getByTestId('month-week-next').click();
  await expect(page.getByTestId('month-kw')).not.toHaveText(kw);
  await expect(page.getByTestId('month-week-today')).toBeEnabled();
  await page.getByTestId('month-week-today').click();
  await expect(page.getByTestId('month-week-today')).toBeDisabled();

  // aufgeklappt Monate
  await page.getByTestId('month-fold').click();
  await expect(page.getByTestId('month-kw')).toHaveCount(0);
  await expect(page.getByTestId('month-title')).toHaveText(title);
  await expect(page.getByTestId('month-today')).toBeDisabled();
  await page.getByTestId('month-next').click();
  await expect(page.getByTestId('month-title')).not.toHaveText(title);
  // in einem anderen Monat steht die Woche des ersten Termintags darunter
  await expect(page.getByTestId('month-day-list')).toBeVisible();
  await page.getByTestId('month-today').click();
  await expect(page.getByTestId('month-title')).toHaveText(title);
  // zurück geht es online bis zum Monat des frühesten Termins (davor holt der Kalender die Termine vom Server, 46-kalender-archiv)
  for (let i = 0; i < 36 && (await page.getByTestId('month-prev').isEnabled()); i++) await page.getByTestId('month-prev').click();
  await expect(page.getByTestId('month-prev')).toBeDisabled();

  await page.getByTestId('mode-list').click();
  await expect(page.getByTestId('week-strip')).toBeVisible();
  await ctx.close();
});
