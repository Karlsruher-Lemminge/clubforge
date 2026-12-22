import { expect, test } from '@playwright/test';

import { authFile, expectLayout, openApp, openChannel, synced } from './helpers';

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
 * Monat am Desktop (SPEC-darstellung § 1.2): links die Kalenderwochen, im Tag die ersten Titel. Ein Klick in den Tag
 * öffnet die Woche mit diesem Tag, die KW ihre Woche; Umfragen stehen unter dem Monat, eine Tagesliste gibt es hier nicht.
 */
test('Desktop: Monat führt in die Woche', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia', { width: 1280, height: 800 });
  await page.getByTestId('mode-month').click();
  const month = page.getByTestId('month-view');
  await expect(month).toBeVisible();
  await expect(month.getByText(/Schwimmtraining/).first()).toBeVisible();
  await expect(page.getByTestId('month-day-list')).toHaveCount(0);
  const polls = page.getByTestId('open-polls');
  if (await polls.count()) expect((await polls.boundingBox())!.y).toBeGreaterThan((await month.boundingBox())!.y);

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
