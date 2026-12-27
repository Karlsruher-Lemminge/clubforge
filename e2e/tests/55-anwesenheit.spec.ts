import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS } from './helpers';

/** Anwesenheit (F-RSVP-06): Der Termin des Fixtures ist seit einer Stunde vorbei, Mia und Pia hatten zugesagt. */
const occurrence = async () =>
  (await ownerSql<{ id: string }>("SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.title LIKE 'E2E Anwesenheit %' AND e.deleted_at IS NULL"))[0].id;
const memberId = async (p: keyof typeof PERSONAS) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS[p]]))[0].id;
const entries = async (id: string) =>
  Object.fromEntries((await ownerSql<{ member_id: string; present: boolean }>('SELECT member_id, present FROM attendance WHERE occurrence_id = $1', [id])).map((r) => [r.member_id, r.present]));
const setModule = (on: boolean) =>
  ownerSql("UPDATE club_setting SET value = value || jsonb_build_object('attendance', $1::boolean), updated_at = now() WHERE key = 'modules'", [on]);

const open = async (page: Page, id: string) => {
  await page.goto(`/events/${id}`);
  await expect(page.getByTestId('occurrence')).toBeVisible({ timeout: 60_000 });
};

test.beforeEach(async () => {
  await setModule(true);
  await ownerSql('DELETE FROM attendance WHERE occurrence_id = $1', [await occurrence()]);
  await ownerSql('UPDATE occurrence SET cancelled_at = NULL WHERE id = $1', [await occurrence()]);
});
// Standard ist aus: Die übrigen Tests laufen ohne das Modul
test.afterAll(() => setModule(false));

test('Tom hakt offline ab und ergänzt Ole; nach der Verbindung steht es auf dem Server, Mia sieht nur ihren Eintrag', async ({ browser }) => {
  const [id, mia, pia, ole] = [await occurrence(), await memberId('mia'), await memberId('pia'), await memberId('ole')];
  const tom = await openApp(browser, 'tom', { width: 390, height: 844 }, true);
  const page = tom.page;
  await open(page, id);
  const summary = page.getByTestId('attendance-summary');
  // Zusagen stehen schon da, gelten aber nicht als bestätigt
  await expect(summary).toHaveText('0 da, 0 nicht da, 2 offen', { timeout: 60_000 });

  tom.setOffline!(true);
  await page.getByTestId(`attendance-present-${mia}`).click();
  await page.getByTestId(`attendance-absent-${pia}`).click();
  await page.getByTestId('attendance-search').fill('Ole');
  await page.getByTestId(`attendance-add-${ole}`).click();
  await expect(summary).toHaveText('2 da, 1 nicht da, 0 offen');
  await expect(page.getByTestId(`attendance-row-${ole}`)).toContainText('ohne Zusage');
  await expectLayout(page, 'Anwesenheit');
  await page.getByTestId('attendance').screenshot({ path: 'reports/anwesenheit.png' });
  expect(await entries(id)).toEqual({});

  tom.setOffline!(false);
  await expect.poll(() => entries(id), { timeout: 90_000 }).toEqual({ [mia]: true, [pia]: false, [ole]: true });
  // Noch einmal tippen nimmt zurück
  await page.getByTestId(`attendance-absent-${pia}`).click();
  await expect.poll(() => entries(id), { timeout: 60_000 }).toEqual({ [mia]: true, [ole]: true });
  await expect(summary).toHaveText('2 da, 0 nicht da, 1 offen');

  const m = await openApp(browser, 'mia');
  await open(m.page, id);
  await expect(m.page.getByTestId('my-attendance')).toHaveText('Eingetragen: Du warst da.', { timeout: 60_000 });
  await expect(m.page.getByTestId('attendance')).toHaveCount(0);
  await m.ctx.close();
  await tom.ctx.close();
});

test('Modul aus: Abschnitt und eigener Eintrag verschwinden, der Eintrag bleibt', async ({ browser }) => {
  const [id, mia] = [await occurrence(), await memberId('mia')];
  const tom = await openApp(browser, 'tom');
  await open(tom.page, id);
  await tom.page.getByTestId(`attendance-present-${mia}`).click({ timeout: 60_000 });
  await expect.poll(() => entries(id), { timeout: 60_000 }).toEqual({ [mia]: true });
  await setModule(false);
  await expect(tom.page.getByTestId('attendance')).toHaveCount(0, { timeout: 60_000 });
  expect(await entries(id)).toEqual({ [mia]: true });
  await tom.ctx.close();
});

test('Nach einer Absage lässt sich ein Eintrag berichtigen und zurücknehmen, neue gehen nicht', async ({ browser }) => {
  const [id, mia, pia] = [await occurrence(), await memberId('mia'), await memberId('pia')];
  const { ctx, page } = await openApp(browser, 'tom');
  await open(page, id);
  await page.getByTestId(`attendance-present-${mia}`).click({ timeout: 60_000 });
  await expect.poll(() => entries(id), { timeout: 60_000 }).toEqual({ [mia]: true });
  await ownerSql('UPDATE occurrence SET cancelled_at = now(), updated_at = now() WHERE id = $1', [id]);
  await expect(page.getByTestId('attendance-search')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId(`attendance-present-${pia}`)).toHaveCount(0);
  await page.getByTestId(`attendance-absent-${mia}`).click();
  await expect.poll(() => entries(id), { timeout: 60_000 }).toEqual({ [mia]: false });
  await page.getByTestId(`attendance-absent-${mia}`).click();
  await expect.poll(() => entries(id), { timeout: 60_000 }).toEqual({});
  await expect(page.getByTestId('attendance')).toHaveCount(0);
  await ctx.close();
});
