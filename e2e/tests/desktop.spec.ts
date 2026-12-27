import { expect, test } from '@playwright/test';

import { gotoCalendar, openApp, openChannel } from './helpers';

test('Desktop: Wochenansicht und Seitenleiste', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await expect(page.getByTestId('nav-kalender')).toBeVisible();
  await expect(page.getByTestId('mode-list')).toBeVisible();
  await page.getByTestId('mode-week').click();
  const week = page.getByTestId('week-view');
  await expect(week).toBeVisible();
  // Die Woche trennt lange Wörter mit weichen Trennzeichen (core/hyphens.ts)
  await expect(week.getByText(/Schwimm\u00AD?trai\u00AD?ning/).first()).toBeVisible();
  await ctx.close();
});

test('Desktop: Woche in zwei Reihen, Spalten genau untereinander, Titel nicht gekürzt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 900, height: 600 });
  await page.getByTestId('mode-week').click();
  const cols = page.getByTestId('week-view').locator('[data-testid^="week-col-"]');
  await expect(cols).toHaveCount(14);
  const boxes = await cols.evaluateAll((els) => els.slice(0, 7).map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; }));
  expect(boxes[4].y).toBeGreaterThan(boxes[0].y);
  for (const i of [0, 1, 2]) {
    expect(Math.abs(boxes[4 + i].x - boxes[i].x)).toBeLessThan(1);
    expect(Math.abs(boxes[4 + i].w - boxes[i].w)).toBeLessThan(1);
  }
  expect(await page.getByTestId('week-title').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await ctx.close();
});

/**
 * Monat am Desktop (SPEC-darstellung § 1.2): links die Kalenderwochen, im Tag die ersten Titel. Ein Klick in den Tag
 * öffnet die Woche mit diesem Tag, die KW ihre Woche; eine Tagesliste gibt es hier nicht.
 */
test('Desktop: Monat führt in die Woche', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await page.getByTestId('mode-month').click();
  const month = page.getByTestId('month-view');
  await expect(month).toBeVisible();
  await expect(month.getByText(/Schwimmtraining/).first()).toBeVisible();
  await expect(page.getByTestId('month-day-list')).toHaveCount(0);
  // Umfragen stehen auf „Heute“
  await expect(page.locator('[data-testid="open-polls"]:visible')).toHaveCount(0);

  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
  const key = `${today.slice(0, 8)}15`;
  await page.getByTestId(`month-day-${key}`).click();
  await expect(page.getByTestId('week-view')).toBeVisible();
  await expect(page.getByTestId('mode-week')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId(`week-col-${key}`)).toBeVisible();

  await page.getByTestId('mode-month').click();
  const kw = month.locator('[data-testid^="month-kw-"]').last();
  const monday = (await kw.getAttribute('data-testid'))!.slice('month-kw-'.length);
  await kw.click();
  await expect(page.getByTestId(`week-col-${monday}`)).toBeVisible();
  // aus der Woche weiter in einen Termin
  await page.locator('[data-testid^="week-item-"]').first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await ctx.close();
});

test('Desktop: Fokusrahmen an den Pfeilen im Kalender nur mit der Tastatur, dann ganz sichtbar', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await gotoCalendar(page);
  const next = page.getByTestId('week-next');
  await next.click();
  await expect(next).toBeFocused();
  await expect(next).toHaveCSS('outline-style', 'none');
  // Umschalt+Tab und Tab: zurück auf denselben Knopf, jetzt mit der Tastatur
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(next).toBeFocused();
  await expect(next).toHaveCSS('outline-style', 'solid');
  await expect(next).toHaveCSS('outline-offset', '-2px');
  await ctx.close();
});

test('Desktop: im Chat sendet Enter, Umschalt+Enter macht einen Umbruch', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  const first = `Erste Zeile ${Date.now()}`;
  await composer.pressSequentially(first);
  await composer.press('Shift+Enter');
  await composer.pressSequentially('Zweite Zeile');
  await expect(composer).toHaveValue(`${first}\nZweite Zeile`);
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(composer).toBeFocused();
  await expect.poll(() => page.getByTestId('message').filter({ hasText: first }).innerText()).toContain(`${first}\nZweite Zeile`);
  await ctx.close();
});
