import { expect, test } from '@playwright/test';

import { openApp } from './helpers';

const card = (page: import('@playwright/test').Page, title: string) =>
  page.locator('[data-testid^="occ-"]', { hasText: title });

test('Rechte: Pia und Mia sehen unterschiedliche Termine', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const pia = await openApp(browser, 'pia');
  // Rudel-Termine: nur für Mitglieder des Rudels
  await expect(card(mia.page, 'Schwimmtraining').first()).toBeVisible();
  await expect(card(pia.page, 'Kassenprüfung').first()).toBeVisible();
  await expect(card(mia.page, 'Kassenprüfung')).toHaveCount(0);
  // Schwimmtraining (Rudel Schwimmen) nicht als eigener Termin. Sichtbar höchstens über ihre Mitfahrt aus dem Seed
  // („schwimmen-ehemals“, Migration 0019); diese Karte trägt den Hinweis „Du fährst …“, je nach Datum im Ausschnitt
  const swim = pia.page
    .locator('[data-testid^="occ-"]')
    .filter({ has: pia.page.getByText('Schwimmtraining', { exact: true }) });
  await expect(swim.filter({ hasNotText: 'Du fährst' })).toHaveCount(0);
  await expect(card(mia.page, 'Wettkampfbesprechung')).toHaveCount(0);
  // Vereinstermin für alle, gelöschter Termin für niemanden
  for (const s of [mia, pia]) {
    await expect(card(s.page, 'Vereinsabend').first()).toBeVisible();
    await expect(card(s.page, 'Gelöschter Termin')).toHaveCount(0);
  }
  // Privater Termin: nur Eingeladene (Mia, Pia), Teilnehmerliste nur für Verantwortliche
  await expect(card(mia.page, 'Geburtstagsüberraschung')).toHaveCount(1);
  await expect(card(pia.page, 'Geburtstagsüberraschung')).toHaveCount(1);
  await card(mia.page, 'Geburtstagsüberraschung').click();
  await expect(mia.page.getByText('Die Teilnehmerliste sehen nur die Verantwortlichen.')).toBeVisible();
  const ole = await openApp(browser, 'ole');
  await expect(card(ole.page, 'Geburtstagsüberraschung')).toHaveCount(0);
  for (const s of [mia, pia, ole]) await s.ctx.close();
});

test('Suche: „schwimen“ findet Schwimmtraining', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.getByTestId('nav-suche').click();
  await page.getByTestId('search-input').fill('schwimen');
  await expect(page.getByTestId('search-hit').filter({ hasText: 'Schwimmtraining' }).first()).toBeVisible({ timeout: 30_000 });
  // Ein Tipp springt zum Termin (F-SRCH-01 AK5)
  await page.getByTestId('search-hit').filter({ hasText: 'Schwimmtraining' }).first().click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await ctx.close();
});

test('Suche: Dateien und Nachrichten führen zu Termin und Unterhaltung', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await page.getByTestId('nav-suche').click();
  // Wortteil im Dateinamen (Speiseplan.pdf am Vereinsabend, Seed mit S3)
  await page.getByTestId('search-input').fill('speiseplan');
  const file = page.getByTestId('search-hit-file').filter({ hasText: 'Speiseplan.pdf' });
  await expect(file).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('search-tab-file')).toBeVisible();
  await file.click();
  await expect(page.getByTestId('occurrence')).toContainText('Vereinsabend');

  await page.getByTestId('nav-suche').click();
  await page.getByTestId('search-input').fill('kontrollwort');
  await page.locator('[data-testid="search-group-message"], [data-testid="search-server-message"]').getByTestId('search-hit').first().click();
  await expect(page.getByTestId('conversation-page')).toBeVisible();
  await ctx.close();
});
