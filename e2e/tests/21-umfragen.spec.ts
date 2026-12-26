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

/** Geheime Wahl: endgültige Stimme, bis zum Ende keine Zahlen und danach nur die Summen. */
test('Geheime Wahl: drei Personen stimmen ab, das Ergebnis kommt erst am Ende', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const question = `E2E Wahl ${Date.now()}`;
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await tom.page.getByTestId('poll-new-btn').click();
  await tom.page.getByTestId('poll-new-question').fill(question);
  await tom.page.getByTestId('poll-new-option-0').fill('Vorschlag A');
  await tom.page.getByTestId('poll-new-option-1').fill('Vorschlag B');
  await tom.page.getByTestId('poll-new-secret').click();
  // Was eine geheime Wahl nicht kennt, steht nicht mehr zur Wahl
  for (const id of ['poll-new-multi', 'poll-new-allow-add', 'poll-new-anonymous', 'poll-new-vis-immediate']) await expect(tom.page.getByTestId(id)).toHaveCount(0);
  await tom.page.getByTestId('poll-new-submit').click();

  const people = [tom, await openApp(browser, 'mia'), await openApp(browser, 'ole')];
  for (const [i, s] of people.entries()) {
    if (s !== tom) await openChannel(s.page, 'Schwimmen Frühgruppe');
    const poll = s.page.getByTestId('poll').filter({ hasText: question });
    await expect(poll).toBeVisible({ timeout: 60_000 });
    await expect(poll.getByTestId('poll-cast')).toBeDisabled();
    await poll.getByTestId('poll-option-1').click();
    await poll.getByTestId(`poll-option-${i === 0 ? 0 : 1}`).click();
    // Tom legt an: Seine Nachricht muss erst beim Server sein
    await expect(async () => {
      if (await poll.getByTestId('poll-cast').count()) await poll.getByTestId('poll-cast').click();
      await expect(poll.getByTestId('poll-cast-done')).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(poll.getByTestId('poll-option-1')).toBeDisabled();
    await expect(poll.getByTestId('poll-count-0')).toHaveCount(0);
  }
  // Nach dem Neuladen kennt auch das eigene Gerät nur noch, dass man abgestimmt hat
  const mia = people[1];
  await mia.page.reload();
  const miaPoll = mia.page.getByTestId('poll').filter({ hasText: question });
  await expect(miaPoll.getByTestId('poll-cast-done')).toBeVisible({ timeout: 60_000 });
  await expect(miaPoll.getByRole('radio', { checked: true })).toHaveCount(0);

  await tom.page.getByTestId('poll').filter({ hasText: question }).getByTestId('poll-close').click();
  await expect(miaPoll.getByTestId('poll-count-0')).toHaveText('1', { timeout: 60_000 });
  await expect(miaPoll.getByTestId('poll-count-1')).toHaveText('2');
  await expect(tom.page.getByTestId('poll').filter({ hasText: question }).getByTestId('poll-reopen')).toHaveCount(0);
  for (const s of people) await s.ctx.close();
});
