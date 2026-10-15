import { expect, test } from '@playwright/test';

import { openApp, openChannel, resetReportLimit, say } from './helpers';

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
