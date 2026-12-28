/** Gruppenwahl beim Anlegen eines Termins: ab elf Gruppen eine Liste mit Suche statt aller Knöpfe. */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { expectLayout, gotoCalendar, openApp, openFormRow, ownerSql, PERSONAS } from './helpers';

const run = Date.now();
const ids = Array.from({ length: 12 }, () => randomUUID());
// Der Buchstabe hält die Nummer vom Zeitstempel fern: „12“ allein träfe dort je nach Uhrzeit jede Gruppe
const name = (i: number) => `E2E Wahl n${String(i + 1).padStart(2, '0')} ${run}`;

test.beforeAll(async () => {
  for (const [i, id] of ids.entries()) {
    await ownerSql(`INSERT INTO rudel (id, name, slug, visibility, kind) VALUES ($1, $2, $3, 'open', 'normal')`, [id, name(i), `e2e-wahl-${i}-${run}`]);
    await ownerSql(`INSERT INTO rudel_membership (id, rudel_id, member_id, role, source) SELECT $1, $2, id, 'admin', 'manual' FROM member WHERE email = $3`, [randomUUID(), id, PERSONAS.tom]);
  }
});

test.afterAll(async () => {
  await ownerSql('DELETE FROM rudel_membership WHERE rudel_id = ANY($1)', [ids]);
  await ownerSql('UPDATE rudel SET archived_at = now() WHERE id = ANY($1)', [ids]);
});

test('Viele Gruppen: suchen, ankreuzen, übernehmen; Schließen ändert nichts', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'tom');
  await gotoCalendar(page);
  await page.getByTestId('event-new-btn').click();
  await openFormRow(page, 'who');
  const all = page.getByTestId('ev-rudel-all');
  await expect(all).toHaveText(/^Alle \d+ Gruppen$/, { timeout: 60_000 });
  await expect(page.getByTestId(`ev-rudel-${ids[11]}`)).toHaveCount(0);

  await all.click();
  await page.getByTestId('ev-rudel-search').fill(name(11));
  const row = page.getByTestId(`ev-rudel-row-${ids[11]}`);
  await row.click();
  await expect(row).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-testid^="ev-rudel-row-"]')).toHaveCount(1);
  await expectLayout(page, 'Gruppen wählen');
  await page.getByTestId('ev-rudel-sheet-close').click();
  await expect(page.getByTestId(`ev-rudel-${ids[11]}`)).toHaveCount(0);

  await all.click();
  await page.getByTestId(`ev-rudel-row-${ids[10]}`).click();
  await page.getByTestId(`ev-rudel-row-${ids[11]}`).click();
  await page.getByTestId('ev-rudel-done').click();
  // Gewähltes steht im Formular und lässt sich dort wieder abwählen
  await expect(page.getByTestId(`ev-rudel-${ids[10]}`)).toBeVisible();
  await page.getByTestId(`ev-rudel-${ids[10]}`).click();
  await expect(page.getByTestId(`ev-rudel-${ids[10]}`)).toHaveCount(0);
  await expect(page.getByTestId(`ev-rudel-${ids[11]}`)).toBeVisible();
  await ctx.close();
});
