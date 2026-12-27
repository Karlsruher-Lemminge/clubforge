/** Umfragen-Übersicht (F-POLL-04): Liste aus Chats und „Heute“, wer fehlt, Export; anonym ohne Namen. */
import { readFileSync } from 'node:fs';

import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoHome, openApp, openChannel, openChats, ownerSql } from './helpers';

const stamp = Date.now();
const OPEN = `E2E Übersicht offen ${stamp}`;
const ANON = `E2E Übersicht anonym ${stamp}`;

test.afterAll(async () => {
  await ownerSql('UPDATE message SET deleted_at = now() WHERE body IN ($1, $2)', [OPEN, ANON]);
});

async function create(page: Page, question: string, anonymous = false) {
  await page.getByTestId('poll-new-btn').click();
  await page.getByTestId('poll-new-question').fill(question);
  await page.getByTestId('poll-new-option-0').fill('=Montag');
  await page.getByTestId('poll-new-option-1').fill('Freitag');
  if (anonymous) await page.getByTestId('poll-new-anonymous').click();
  await page.getByTestId('poll-new-submit').click();
  await expect(page.getByTestId('poll').filter({ hasText: question }).getByTestId('poll-voters')).toHaveText('0 Stimmen', { timeout: 60_000 });
}

test('Übersicht, „Wer fehlt noch?“ und CSV', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await create(tom.page, OPEN);
  await create(tom.page, ANON, true);

  // Mia: „Heute“ führt zu allen Umfragen, ein Tipp zur Umfrage im Chat
  await gotoHome(mia.page);
  await mia.page.getByTestId('open-polls-all').click({ timeout: 60_000 });
  const row = (page: Page, q: string) => page.locator('[data-testid^="poll-row-"]', { hasText: q });
  await expect(row(mia.page, OPEN)).toContainText('Deine Stimme fehlt');
  await expectLayout(mia.page, 'Umfragen');
  for (const q of [OPEN, ANON]) {
    await row(mia.page, q).click();
    const poll = mia.page.getByTestId('poll').filter({ hasText: q });
    await poll.getByTestId('poll-option-0').click();
    await expect(poll.getByTestId('poll-count-0')).toHaveText('1');
    await expect(poll.getByTestId('poll-owner')).toHaveCount(0); // nur wer angelegt hat
    await openChats(mia.page);
    await mia.page.getByTestId('chats-polls').click();
    await expect(row(mia.page, q)).toContainText('abgestimmt');
  }

  // Tom: Namen und Datei
  const poll = tom.page.getByTestId('poll').filter({ hasText: OPEN });
  await expect(poll.getByTestId('poll-voters')).toHaveText('1 Stimme', { timeout: 60_000 });
  await poll.getByTestId('poll-missing').click();
  await expect(poll.getByTestId('poll-missing-list')).toContainText('(du)');
  // Erst zehn Namen, dann alle
  const names = async () => (await poll.getByTestId('poll-missing-list').innerText()).split('\n')[0]!.split(', ').length;
  expect(await names()).toBe(10);
  await poll.getByTestId('poll-missing-all').click();
  await expect(poll.getByTestId('poll-missing-all')).toHaveCount(0);
  expect(await names()).toBeGreaterThan(10);
  await expect(poll.getByTestId('poll-missing-list')).not.toContainText('Mia');
  const file = tom.page.waitForEvent('download');
  await poll.getByTestId('poll-export').click();
  const csv = readFileSync((await (await file).path())!, 'utf8');
  expect(csv).toContain("'=Montag");
  expect(csv).toContain('Mia');

  // Anonym: nur Summen
  const anon = tom.page.getByTestId('poll').filter({ hasText: ANON });
  await expect(anon.getByTestId('poll-voters')).toHaveText('1 Stimme', { timeout: 60_000 });
  await anon.getByTestId('poll-missing').click();
  await expect(anon.getByTestId('poll-missing-list')).toHaveText(/^1 von \d+ haben abgestimmt\.$/);
  const sums = tom.page.waitForEvent('download');
  await anon.getByTestId('poll-export').click();
  expect(readFileSync((await (await sums).path())!, 'utf8')).not.toMatch(/Mia|Tom/);

  // Beendet: rutscht in den zweiten Abschnitt
  await poll.getByTestId('poll-close').click();
  await openChats(mia.page);
  await mia.page.getByTestId('chats-polls').click();
  await expect(mia.page.getByTestId('polls-ended')).toContainText(OPEN, { timeout: 60_000 });
  for (const s of [tom, mia]) await s.ctx.close();
});
