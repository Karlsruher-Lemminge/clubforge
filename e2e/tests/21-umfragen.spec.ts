import { expect, test } from '@playwright/test';

import { gotoHome, openApp, openChannel } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** F-POLL-01: Umfrage als Nachricht im Rudel-Kanal; abstimmen direkt in der Nachricht, Ergebnis live bei allen. */
test('Umfrage: Tom legt im Rudel-Kanal an, Mia stimmt über die Startseite ab, Tom sieht das Ergebnis', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const question = `E2E Umfrage ${Date.now()}`;

  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await tom.page.getByTestId('poll-new-btn').click();
  await expect(tom.page.getByTestId('poll-new')).toBeVisible();
  await tom.page.getByTestId('poll-new-question').fill(question);
  await tom.page.getByTestId('poll-new-option-0').fill('Dienstag');
  await tom.page.getByTestId('poll-new-option-1').fill('Donnerstag');
  await tom.page.getByTestId('poll-new-submit').click();
  const tomPoll = tom.page.getByTestId('poll').filter({ hasText: question });
  await expect(tomPoll).toBeVisible({ timeout: 30_000 });
  await expect(tomPoll.getByTestId('poll-voters')).toHaveText('0 Stimmen', { timeout: 60_000 });

  await gotoHome(mia.page);
  // Startseite (F-HOME AK5): offene Umfrage ohne eigene Stimme, führt in die Unterhaltung
  const open = mia.page.getByTestId('open-polls').locator('[data-testid^="open-poll-"]', { hasText: question });
  await expect(open).toBeVisible({ timeout: 60_000 });
  await open.click();
  const miaPoll = mia.page.getByTestId('poll').filter({ hasText: question });
  await expect(miaPoll).toBeVisible({ timeout: 30_000 });
  await miaPoll.getByTestId('poll-option-1').click();
  await expect(miaPoll.getByTestId('poll-count-1')).toHaveText('1');

  await expect(tomPoll.getByTestId('poll-count-1')).toHaveText('1', { timeout: 60_000 });
  await expect(tomPoll.getByTestId('poll-count-0')).toHaveText('0');
  await expect(tomPoll.getByTestId('poll-voters')).toHaveText('1 Stimme');
  for (const s of [tom, mia]) await s.ctx.close();
});
