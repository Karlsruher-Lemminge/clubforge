/** Feiertage im Kalender: aus, bis der Verein sein Bundesland wählt; dann in Monat, Woche und Liste. */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoCalendar, openApp, ownerSql, viaClub } from './helpers';

let before: { value: unknown }[] = [];

test.beforeAll(async () => {
  before = await ownerSql("SELECT value FROM club_setting WHERE key = 'calendar'");
  await ownerSql("DELETE FROM club_setting WHERE key = 'calendar'");
});
test.afterAll(async () => {
  await ownerSql("DELETE FROM club_setting WHERE key = 'calendar'");
  if (before.length) await ownerSql("INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'calendar', $1)", [JSON.stringify(before[0].value)]);
});

const holidays = (page: Page) => page.locator('[data-testid^="holiday-2"]');

test('Bundesland wählen, Feiertage in Monat und Woche', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  await mia.page.getByTestId('mode-month').click();
  await expect(mia.page.getByTestId('month-view')).toBeVisible();
  await expect(holidays(mia.page)).toHaveCount(0);

  const ada = await openApp(browser, 'ada');
  await viaClub(ada.page, 'club-admin');
  await ada.page.getByTestId('admin-standards').click();
  await ada.page.getByTestId('def-topic-holidays-toggle').click({ timeout: 60_000 });
  await ada.page.getByTestId('holidays-region').click();
  await ada.page.getByTestId('holidays-DE-BY').click();
  await expect.poll(() => ownerSql("SELECT value->>'holidays' AS h FROM club_setting WHERE key = 'calendar'"), { timeout: 30_000 }).toEqual([{ h: 'DE-BY' }]);
  await expect(ada.page.getByTestId('holidays-local-peace_festival')).toBeVisible();
  await expectLayout(ada.page, 'Verwaltung › Standardwerte');

  // spätestens vier Monate weiter liegt ein Feiertag
  await expect(async () => {
    if (!(await holidays(mia.page).count())) {
      await mia.page.getByTestId('month-next').click();
      await expect(holidays(mia.page).first()).toBeVisible({ timeout: 2_000 });
    }
  }).toPass({ timeout: 60_000 });
  const id = (await holidays(mia.page).first().getAttribute('data-testid'))!;
  await expectLayout(mia.page, 'Kalender › Monat mit Feiertag');
  // Antippen zeigt die Woche des Tages, dort steht der Name ausgeschrieben
  await mia.page.getByTestId(`month-day-${id.slice('holiday-'.length)}`).click();
  await expect(mia.page.getByTestId(id).first()).toBeVisible();
  // Tag und Name stehen auf der getönten Fläche
  await expect(mia.page.getByTestId(id).first().locator('..')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  await ada.page.getByTestId('holidays-region').click();
  await ada.page.getByTestId('holidays-none').click();
  await expect(holidays(mia.page)).toHaveCount(0, { timeout: 60_000 });
  await gotoCalendar(mia.page);
  for (const s of [mia, ada]) await s.ctx.close();
});
