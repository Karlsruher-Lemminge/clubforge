/** Späte Absage (SPEC.md § 5): die verantwortliche Person sieht sie in der Glocke, „Rückgängig“ meldet nichts. */
import { expect, test } from '@playwright/test';

import { answer, fromHeader, openApp, openOccurrence, ownerSql, tempEvent } from './helpers';

// Der Worker meldet einmal je Minute, der Test wartet zweimal darauf
test.describe.configure({ timeout: 300_000 });

const TITLE = `E2E Späte Absage ${Date.now()}`;

test.afterAll(async () => {
  await ownerSql('UPDATE event SET deleted_at = now() WHERE title = $1', [TITLE]);
});

test('Mia sagt kurz vor Beginn ab, Tom erfährt es', async ({ browser }) => {
  const { occ } = await tempEvent(TITLE, 5, 'tom');
  const mia = await openApp(browser, 'mia');
  const row = () => ownerSql<{ was: string }>('SELECT was FROM late_decline WHERE occurrence_id = $1', [occ]);
  // Die Ruhezeit von zwei Minuten überspringen
  const skip = () => ownerSql("UPDATE late_decline SET changed_at = changed_at - interval '3 minutes' WHERE occurrence_id = $1", [occ]);
  const notices = () => ownerSql("SELECT n.id FROM notification n WHERE n.title LIKE '%kurzfristig abgesagt' AND n.body LIKE $1", [`${TITLE}%`]);

  await openOccurrence(mia.page, occ);
  await answer(mia.page, 'going');
  await expect.poll(async () => (await row()).length, { timeout: 60_000 }).toBe(1);
  await skip();
  await expect.poll(async () => (await row()).length, { timeout: 90_000 }).toBe(0); // zugesagt: erledigt, ohne Meldung

  await answer(mia.page, 'declined');
  await expect.poll(row, { timeout: 60_000 }).toEqual([{ was: 'going' }]);
  expect(await notices()).toEqual([]);
  await skip();
  await expect.poll(async () => (await notices()).length, { timeout: 90_000 }).toBe(1);

  const tom = await openApp(browser, 'tom');
  await fromHeader(tom.page, 'nav-glocke');
  const item = tom.page.getByText('hat kurzfristig abgesagt').first();
  await expect(item).toBeVisible({ timeout: 60_000 });
  await item.click();
  await expect(tom.page.getByTestId('occurrence')).toContainText(TITLE);
  for (const s of [mia, tom]) await s.ctx.close();
});
