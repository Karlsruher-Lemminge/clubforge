import { expect, type Page, test } from '@playwright/test';

import { authFile, expectLayout, gotoCalendar, synced } from './helpers';
import { openSingle } from './notify-helpers';

const phone = {
  storageState: authFile('mia'),
  ignoreHTTPSErrors: true,
  locale: 'de-DE',
  timezoneId: 'Europe/Berlin',
  viewport: { width: 390, height: 844 },
  baseURL: process.env.CF_BASE_URL,
};

/** „Gut lesbar“ setzt Texte in Atkinson Hyperlegible, und die Datei ist geladen (nicht nur der Name gesetzt). */
async function expectReadableFont(page: Page, testId: string) {
  await expect(page.getByTestId(testId).getByText('Gut lesbar', { exact: true })).toHaveCSS('font-family', /AtkinsonHyperlegible/);
  expect(await page.evaluate(() => [...document.fonts].some((f) => f.family.includes('AtkinsonHyperlegible') && f.status === 'loaded'))).toBe(true);
}

/**
 * Darstellung beim ersten Start (SPEC-darstellung F-DAR-04): Ein Gerät ohne gespeicherte Darstellung zeigt vor der App
 * „Standard“ (vorgewählt) und „Gut lesbar“. Mit „Gut lesbar“ passen die Bildschirme ins Fenster, die Wahl bleibt nach dem
 * Neuladen und lässt sich unter Profil › Darstellung zurücknehmen.
 */
test('Erster Start: Darstellung wählen, „Gut lesbar“ bleibt und lässt sich zurücknehmen', async ({ browser }) => {
  const ctx = await browser.newContext(phone);
  // Wie ein neues Gerät: die gespeicherte Wahl einmal entfernen (nicht beim Neuladen)
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('e2e-display-cleared')) return;
    localStorage.removeItem('cf-display');
    sessionStorage.setItem('e2e-display-cleared', '1');
  });
  const page = await ctx.newPage();
  try {
    await page.goto('/');
    await expect(page.getByTestId('display-choice')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('home')).toHaveCount(0);
    await expect(page.getByTestId('display-choice-standard')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[data-testid^="display-choice-sample-"]')).toHaveCount(2);
    await expectLayout(page, 'Auswahl der Darstellung');

    await page.getByTestId('display-choice-readable').click();
    await expect(page.getByTestId('display-choice-readable')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('display-choice-confirm').click();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await expectLayout(page, '„Heute“ mit „Gut lesbar“');
    await gotoCalendar(page);
    await expectLayout(page, 'Kalender mit „Gut lesbar“');
    await page.locator('[data-testid^="occ-"]').first().click();
    await expect(page.getByTestId('occ-hero')).toBeVisible();
    await expectLayout(page, 'Termin mit „Gut lesbar“');
    await page.getByTestId('back').click();

    await page.reload();
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('display-choice')).toHaveCount(0);

    await page.getByTestId('nav-chats').click();
    await expect(page.getByTestId('chip-all')).toBeVisible();
    await expectLayout(page, 'Chats mit „Gut lesbar“');
    await page.goto('/neuigkeiten');
    await expect(page.getByTestId('news-feed')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Neuigkeiten mit „Gut lesbar“');
    await page.goto('/glocke');
    await expect(page.getByTestId('bell')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Glocke mit „Gut lesbar“');
    await page.goto('/profil/benachrichtigungen');
    await expect(page.getByTestId('notification-settings-page')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Benachrichtigungen mit „Gut lesbar“');
    await openSingle(page);
    await expectLayout(page, 'Einzelne Benachrichtigungen mit „Gut lesbar“');

    await page.goto('/profil/darstellung');
    await expect(page.getByTestId('display-readable')).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
    await expectReadableFont(page, 'display-readable');
    await page.getByTestId('display-standard').click();
    await expect(page.getByTestId('display-standard')).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await expect(page.getByTestId('display-standard')).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
  } finally {
    await ctx.close();
  }
});

/** Bis 0.8.9 gab es „Minimalistisch“ (`view: 'calm'`): Solche Geräte sehen den Standard, „Gut lesbar“ und Dunkel bleiben (AK2). */
test('Früher „Minimalistisch“: Standard ohne neue Frage, „Gut lesbar“ und Dunkel bleiben', async ({ browser }) => {
  const ctx = await browser.newContext(phone);
  await ctx.addInitScript(() => localStorage.setItem('cf-display', JSON.stringify({ scheme: 'dark', readable: true, view: 'calm' })));
  const page = await ctx.newPage();
  try {
    await page.goto('/profil/darstellung');
    await expect(page.getByTestId('display-readable')).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
    await expect(page.getByTestId('display-scheme-dark')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[data-testid^="display-calm"]')).toHaveCount(0);
    await expect(page.getByTestId('display-choice')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});
