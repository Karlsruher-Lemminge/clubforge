import { expect, test } from '@playwright/test';

import { answer, fixtureId, openApp, openOccurrence, synced } from './helpers';

test('Kapazität 1: genau eine Zusage, die andere Warteliste', async ({ browser }) => {
  const a = await openApp(browser, 'mia');
  const b = await openApp(browser, 'ole');
  const id = await fixtureId(a.page, 'E2E Kapazität');
  for (const s of [a, b]) await openOccurrence(s.page, id);
  // Ausgangslage: beide nicht dabei
  await answer(a.page, 'declined');
  await answer(b.page, 'declined');
  await expect(a.page.getByTestId('capacity')).toContainText('0 von 1 dabei');

  await Promise.all([a.page.getByTestId('rsvp-going').click(), b.page.getByTestId('rsvp-going').click()]);
  for (const s of [a, b]) {
    await expect(s.page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
    await synced(s.page);
  }
  const status = async () => [await a.page.getByTestId('my-status').innerText(), await b.page.getByTestId('my-status').innerText()];
  // Die optimistische Zusage wird erst mit dem nächsten Checkpoint durch den Serverstand ersetzt
  await expect.poll(async () => (await status()).sort().join('|').replace(/Platz \d+/, ''), { timeout: 30_000 }).toBe('Dabei|Warteliste, ');
  const texts = await status();
  const loser = texts[0].startsWith('Warteliste') ? a : b;
  await expect(loser.page.getByTestId('toast')).toContainText('Warteliste');
  await expect(a.page.getByTestId('capacity')).toContainText('1 von 1 dabei');
  await expect(a.page.getByTestId('capacity')).toContainText('1 auf der Warteliste');

  // Aufräumen: Teilnehmende zuerst, dann die Nachrückerin
  const winner = loser === a ? b : a;
  await answer(winner.page, 'declined');
  await expect(loser.page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 30_000 });
  await answer(loser.page, 'declined');
  await a.ctx.close();
  await b.ctx.close();
});
