import { expect, test } from '@playwright/test';

import { authFile, expectLayout, gotoCalendar, synced } from './helpers';
import { openSingle } from './notify-helpers';

/**
 * Darstellung beim ersten Start und Ansicht „Minimalistisch“ (SPEC-darstellung F-DAR-04): Ein Gerät ohne gespeicherte Darstellung
 * zeigt vor der App die vier Darstellungen mit „Standard“ vorgewählt. „Minimalistisch“ zeigt den Kalender als Tage mit farbigen
 * Zeilen, den Hinweis zu den Gruppen darunter, und den Termin mit farbigem Kopf; Chats,
 * Neuigkeiten, Glocke und Einstellungen passen ins Fenster. Die Wahl bleibt nach dem Neuladen und lässt
 * sich unter Profil › Darstellung ändern (auch „Minimalistisch und gut lesbar“) und zurücknehmen.
 */
test('Erster Start: Darstellung wählen, „Minimalistisch“ bleibt und lässt sich zurücknehmen', async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: authFile('mia'),
    ignoreHTTPSErrors: true,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 390, height: 844 },
    baseURL: process.env.CF_BASE_URL,
  });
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
    for (const look of ['standard', 'readable', 'calm', 'calmReadable']) await expect(page.getByTestId(`display-choice-sample-${look}`)).toBeVisible();
    await expectLayout(page, 'Auswahl der Darstellung');

    await page.getByTestId('display-choice-calm').click();
    await expect(page.getByTestId('display-choice-calm')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('display-choice-confirm').click();
    await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
    await synced(page);
    await expectLayout(page, '„Heute“ in der Ansicht „Minimalistisch“');
    await gotoCalendar(page);
    await expect(page.getByTestId('calm-days')).toBeVisible();
    await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
    await expectLayout(page, 'Kalender in der Ansicht „Minimalistisch“');
    // Der Hinweis zu den Gruppen steht unter den Tagen, nicht darüber
    const days = (await page.getByTestId('calm-days').boundingBox())!;
    const hint = page.getByTestId('calendar-groups-hint');
    if (await hint.count()) expect((await hint.boundingBox())!.y).toBeGreaterThan(days.y);

    // Termin: Gruppe, Titel und Zeit im farbigen Kopf
    await page.locator('[data-testid^="occ-"]').first().click();
    await expect(page.getByTestId('occ-hero')).toBeVisible();
    await expectLayout(page, 'Termin in der Ansicht „Minimalistisch“');
    await page.getByTestId('back').click();

    await page.reload();
    await expect(page.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('display-choice')).toHaveCount(0);
    await expect(page.getByTestId('calm-days')).toBeVisible();

    // Chats, Neuigkeiten und Glocke als ruhige Listen (Filter als Reiter, flache Zeilen)
    await page.getByTestId('nav-chats').click();
    await expect(page.getByTestId('chip-all')).toBeVisible();
    await expectLayout(page, 'Chats in der Ansicht „Minimalistisch“');
    await page.goto('/neuigkeiten');
    await expect(page.getByTestId('news-feed')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Neuigkeiten in der Ansicht „Minimalistisch“');
    await page.goto('/glocke');
    await expect(page.getByTestId('bell')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Glocke in der Ansicht „Minimalistisch“');
    await page.goto('/profil/benachrichtigungen');
    await expect(page.getByTestId('notification-settings-page')).toBeVisible({ timeout: 60_000 });
    await expectLayout(page, 'Benachrichtigungen in der Ansicht „Minimalistisch“');
    await openSingle(page);
    await expectLayout(page, 'Einzelne Benachrichtigungen in der Ansicht „Minimalistisch“');
    await page.goto('/kalender');
    await expect(page.getByTestId('calm-days')).toBeVisible({ timeout: 60_000 });

    await page.getByTestId('nav-profil').click();
    await page.getByTestId('profile-display-open').click();
    await expect(page.getByTestId('display-calm')).toHaveAttribute('aria-checked', 'true');
    // Vierte Wahl: „Minimalistisch und gut lesbar“
    await page.getByTestId('display-calmReadable').click();
    await expect(page.getByTestId('display-calmReadable')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('nav-kalender').click();
    await expect(page.getByTestId('calm-days')).toBeVisible();
    await page.getByTestId('nav-profil').click();
    await page.getByTestId('profile-display-open').click();
    await page.getByTestId('display-standard').click();
    await expect(page.getByTestId('display-standard')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('nav-kalender').click();
    await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
    await expect(page.getByTestId('calm-days')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});
