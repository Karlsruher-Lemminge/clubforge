import { expect, test } from '@playwright/test';

import { clearReportLimit, fillReportLimit, openApp, openChannel, resetReportLimit, say } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** F-CHAT-08: Mia meldet eine Nachricht von Ole im Rudel-Kanal, Rudel-Admin Tom entfernt sie über die Rudel-Seite,
 *  Mia sieht das Ergebnis unter „Meine Meldungen“. */
test('Melden: Mia meldet, Tom entfernt im Rudel, Mia sieht das Ergebnis', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const mia = await openApp(browser, 'mia');
  const tom = await openApp(browser, 'tom');
  const text = `E2E Meldung ${Date.now()}`;

  await openChannel(ole.page, 'Schwimmen Frühgruppe');
  await say(ole.page, text);

  // Melden (AK2): Grund wählen, danach ist die Nachricht für Mia zugeklappt
  await resetReportLimit('mia');
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  const msg = mia.page.getByTestId('message').filter({ hasText: text });
  await expect(msg).toBeVisible({ timeout: 60_000 });
  await msg.click();
  await mia.page.getByTestId('msg-report').click();
  await mia.page.getByTestId('report-reason-insult').click();
  await mia.page.getByTestId('report-comment').fill('E2E: unfreundlich');
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible();
  await mia.page.getByTestId('report-done').click();
  await expect(mia.page.getByTestId('message').filter({ hasText: text })).toHaveCount(0);
  await expect(mia.page.getByTestId('reported-message').first()).toBeVisible();

  // Prüfen und entscheiden (AK5/AK6) auf der Rudel-Seite
  await tom.page.getByTestId('nav-rudel').click();
  await tom.page.getByTestId('rudel-list').getByText('Schwimmen Frühgruppe', { exact: true }).click();
  await tom.page.getByTestId('tab-mitglieder').click();
  const item = tom.page.getByTestId('report-queue').locator('[data-testid^="report-item-"]', { hasText: text });
  await expect(item).toBeVisible({ timeout: 60_000 });
  await item.click();
  await expect(tom.page.getByTestId('review-content')).toContainText(text);
  await tom.page.getByTestId('review-measures').click();
  await tom.page.getByTestId('review-remove').click();
  await tom.page.getByTestId('review-remove-reason').fill('Beleidigung im Kanal');
  await tom.page.getByTestId('review-submit').click();
  await expect(tom.page.getByTestId('review-result')).toContainText('Inhalt entfernt');

  // Ergebnis für Mia (AK7)
  await mia.page.getByTestId('nav-profil').click();
  await mia.page.getByTestId('profile-reports-open').click();
  await expect(mia.page.getByTestId('my-report-status').first()).toHaveText('Inhalt entfernt', { timeout: 60_000 });
  await expect(mia.page.getByTestId('my-reports').getByText(text)).toHaveCount(0); // der Inhalt ist geleert
  for (const s of [ole, mia, tom]) await s.ctx.close();
});

/** Meldungen über die Warteschlange: Wer meldet, erfährt das Ergebnis (Tageslimit online und offline), und dieselbe
 *  Meldung von einem zweiten Gerät zählt nicht doppelt. */
test('Melden: Tageslimit online und offline, doppelt melden', async ({ browser }) => {
  const ole = await openApp(browser, 'ole');
  const mia = await openApp(browser, 'mia', undefined, true);
  const mia2 = await openApp(browser, 'mia', undefined, true);
  const stamp = Date.now();
  const [t1, t2, t3] = [`E2E Limit ${stamp}`, `E2E Offline ${stamp}`, `E2E Doppelt ${stamp}`];
  await openChannel(ole.page, 'Schwimmen Frühgruppe');
  for (const s of [t1, t2, t3]) await say(ole.page, s);
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  const message = (page: typeof mia.page, s: string) => page.getByTestId('message').filter({ hasText: s });
  const report = async (page: typeof mia.page, s: string) => {
    await message(page, s).click();
    await page.getByTestId('msg-report').click();
    await page.getByTestId('report-reason-spam').click();
    await page.getByTestId('report-submit').click();
  };
  await expect(message(mia.page, t3)).toBeVisible({ timeout: 60_000 });

  try {
    // Online am Tageslimit: Der Dialog nennt den Grund statt „Danke“
    await fillReportLimit('mia');
    await report(mia.page, t1);
    await expect(mia.page.getByTestId('report-rejected')).toContainText('Heute sind keine weiteren Meldungen möglich (Tageslimit)');
    await mia.page.getByTestId('report-done').click();
    // Die Nachricht klappt wieder auf, und die Warteschlange hängt nicht: Mias nächste Nachricht kommt bei Ole an
    await expect(message(mia.page, t1)).toBeVisible({ timeout: 60_000 });
    const after = `E2E nach dem Limit ${stamp}`;
    await say(mia.page, after);
    await expect(message(ole.page, after)).toBeVisible({ timeout: 60_000 });
    await expect(mia.page.getByTestId('toast')).toHaveCount(0);

    // Offline: „wird gesendet, sobald du online bist“; lehnt der Server danach ab, kommt ein Hinweis
    mia.setOffline!(true);
    await report(mia.page, t2);
    await expect(mia.page.getByTestId('report-queued')).toBeVisible();
    await mia.page.getByTestId('report-done').click();
    mia.setOffline!(false);
    await expect(mia.page.getByTestId('toast')).toContainText('Deine Meldung wurde nicht angenommen: Heute sind keine weiteren Meldungen', {
      timeout: 90_000,
    });
    await mia.page.getByTestId('toast').click();
  } finally {
    mia.setOffline!(false);
    await clearReportLimit();
  }

  // Doppelt: Das zweite Gerät meldet offline dasselbe; der Server zählt es einmal, ohne Fehlerhinweis
  await resetReportLimit('mia');
  await openChannel(mia2.page, 'Schwimmen Frühgruppe');
  await expect(message(mia2.page, t3)).toBeVisible({ timeout: 60_000 });
  mia2.setOffline!(true);
  await report(mia.page, t3);
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible();
  await mia.page.getByTestId('report-done').click();
  await report(mia2.page, t3);
  await expect(mia2.page.getByTestId('report-queued')).toBeVisible();
  await mia2.page.getByTestId('report-done').click();
  mia2.setOffline!(false);
  await expect(mia2.page.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
  await expect(mia2.page.getByTestId('toast')).toHaveCount(0);
  await expect(mia2.page.getByTestId('reported-message').first()).toBeVisible();
  // Schon gemeldet: Melden wird für diesen Inhalt nicht mehr angeboten
  await expect(message(mia.page, t3)).toHaveCount(0);
  for (const s of [ole, mia, mia2]) await s.ctx.close();
});
