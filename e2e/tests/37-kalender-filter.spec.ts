import { expect, type Page, test } from '@playwright/test';

import { openApp, ownerSql, PERSONAS, tempEvent } from './helpers';

/**
 * Kalender-Filter „Meine Termine“: zeigt nur Termine mit eigener Zusage (Dabei, Vielleicht, Warteliste), eigener
 * Fahrt bzw. Mitfahrt oder eigener Verantwortung; die Wahl bleibt nach dem Neuladen. Mia hat im Seed Zusagen und Termine ohne Antwort.
 */
async function rowIds(page: Page): Promise<string[]> {
  const ids = await page.locator('[data-testid^="occ-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!));
  return ids.filter((i) => /^occ-[0-9a-f]{8}-/.test(i));
}

test('Kalender: „Meine Termine“ zeigt nur Zusagen und Fahrten und bleibt nach dem Neuladen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await expect(page.locator('[data-testid^="occ-"]').first()).toBeVisible();
  const all = await rowIds(page);

  await page.getByTestId('filter-mine').click();
  await expect(page.getByTestId('filter-mine')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await rowIds(page)).length).toBeLessThan(all.length);
  const mine = await rowIds(page);
  expect(mine.length).toBeGreaterThan(0);
  // Verantwortlich (abweichend am Termin vor dem Event), ohne Verantwortliche: selbst angelegt
  const responsible = new Set(
    (
      await ownerSql<{ id: string }>(
        `SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id JOIN member m ON m.email = $1,
                LATERAL (SELECT CASE WHEN o.responsible_ids <> '[]' THEN o.responsible_ids ELSE e.responsible_ids END AS ids) r
          WHERE r.ids ? m.id::text OR (r.ids = '[]' AND e.created_by = m.id)`,
        [PERSONAS.mia],
      )
    ).map((r) => r.id),
  );
  for (const id of mine) {
    const row = page.getByTestId(id);
    const said = row.locator('[data-testid="pill-going"], [data-testid="pill-maybe"], [data-testid="pill-waitlist"]');
    const ride = page.getByTestId(`occ-ride-${id.slice(4)}`);
    // Abgesagte zeigen „Abgesagt“ statt der Antwort: Dort sagt die Datenbank, ob es Mias Termin ist
    const cancelled = (await row.getByTestId('pill-cancelled').count())
      ? (await ownerSql(`SELECT 1 FROM commitment c JOIN member_email me ON me.member_id = c.member_id WHERE c.occurrence_id = $1 AND me.email_normalized = $2 AND c.status <> 'declined'`, [id.slice(4), PERSONAS.mia])).length
      : 0;
    expect((await said.count()) + (await ride.count()) + cancelled + (responsible.has(id.slice(4)) ? 1 : 0), `${id} gehört nicht zu „Meine Termine“`).toBeGreaterThan(0);
  }

  await page.reload();
  await expect(page.getByTestId('filter-mine')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await rowIds(page)).length).toBe(mine.length);

  await page.getByTestId('filter-all').click();
  await expect.poll(async () => (await rowIds(page)).length).toBe(all.length);
  await ctx.close();
});

test('Kalender: „Meine“ zeigt auch Termine, für die ich verantwortlich bin', async ({ browser }) => {
  const { occ } = await tempEvent(`E2E Verantwortlich ${Date.now()}`, 20, 'tom');
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  for (const s of [tom, mia]) {
    await expect(s.page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 });
    await s.page.getByTestId('filter-mine').click();
  }
  await expect(tom.page.getByTestId(`occ-${occ}`)).toBeVisible();
  await expect(mia.page.getByTestId(`occ-${occ}`)).toHaveCount(0);
  await mia.page.getByTestId('filter-all').click();
  for (const s of [tom, mia]) await s.ctx.close();
});
