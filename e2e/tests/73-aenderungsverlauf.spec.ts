/** Änderungsverlauf am Termin: vorher und nachher für Verantwortliche, für andere gar nicht da. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, openOccurrence, ownerSql, tempEvent } from './helpers';

const TITLE = `E2E Verlauf ${Date.now()}`;

test.afterAll(async () => {
  await ownerSql('UPDATE event SET deleted_at = now() WHERE title = $1 OR title = $2', [TITLE, `${TITLE} neu`]);
});

test('Tom ändert den Titel und sieht es im Verlauf, Mia nicht', async ({ browser }) => {
  const { occ } = await tempEvent(TITLE, 30, 'tom');
  const tom = await openApp(browser, 'tom');
  await openOccurrence(tom.page, occ);
  await tom.page.getByTestId('occ-history-toggle').click();
  await expect(tom.page.getByTestId('occ-history-empty')).toBeVisible();

  await tom.page.getByTestId('occ-edit').click();
  await tom.page.getByTestId('occ-title').fill(`${TITLE} neu`);
  await tom.page.getByTestId('occ-save').click();
  await expect(tom.page.getByTestId('occurrence')).toContainText(`${TITLE} neu`, { timeout: 30_000 });
  const toggle = tom.page.getByTestId('occ-history-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const entry = tom.page.getByTestId('occ-history-entry');
  await expect(entry).toHaveCount(1, { timeout: 30_000 });
  await expect(entry).toContainText(TITLE);
  await expect(entry).toContainText(`${TITLE} neu`);
  await expectLayout(tom.page, 'Termin mit Verlauf');

  const mia = await openApp(browser, 'mia');
  await openOccurrence(mia.page, occ);
  await expect(mia.page.getByTestId('occ-history')).toHaveCount(0);
  for (const s of [tom, mia]) await s.ctx.close();
});
