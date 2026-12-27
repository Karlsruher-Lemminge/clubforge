/** Live-Standort (F-CHAT-10): teilen, beim anderen sehen, beenden; ohne Erlaubnis eine klare Meldung; Modul aus: nichts. */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoHome, layoutProblems, openApp, openOccurrence, ownerSql, tempEvent } from './helpers';

test.describe.configure({ timeout: 240_000 });

const module = (on: boolean) =>
  ownerSql(`INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', jsonb_build_object('live_location', $1::boolean))
            ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value, updated_at = now()`, [on]);
const rows = async () => Number((await ownerSql<{ n: string }>('SELECT count(*) AS n FROM live_location'))[0]!.n);
let occ = '';
let event = '';

test.beforeAll(async () => {
  await module(true);
  ({ occ, event } = await tempEvent('E2E Ausfahrt', 2, 'tom'));
});

test.afterAll(async () => {
  await ownerSql(`UPDATE club_setting SET value = value - 'live_location', updated_at = now() WHERE key = 'modules'`);
  await ownerSql('DELETE FROM live_location');
  await ownerSql('UPDATE event SET deleted_at = now() WHERE id = $1', [event]);
});

async function openEventChat(page: Page) {
  await openOccurrence(page, occ);
  await page.getByTestId('event-chat').click({ timeout: 60_000 });
  await expect(page.getByTestId('conversation-page')).toBeVisible({ timeout: 30_000 });
}

test('Mia teilt, Tom sieht es, nach „Beenden“ ist der Punkt weg', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  const tom = await openApp(browser, 'tom');
  await mia.ctx.grantPermissions(['geolocation']);
  await mia.ctx.setGeolocation({ latitude: 49.012345, longitude: 8.401234, accuracy: 20 });
  // Der Chat des Termins hat noch keine Nachricht: Er entsteht mit dem Teilen
  await openEventChat(mia.page);
  await mia.page.getByTestId('live-share').click({ timeout: 30_000 });
  await expect(mia.page.getByTestId('live-end')).toContainText('Bis zum Ende des Termins');
  await expectLayout(mia.page, 'Wie lange teilen');
  await mia.page.getByTestId('live-15').click();
  await expect(mia.page.getByTestId('live-bar')).toContainText('Du teilst deinen Standort, noch 15 Min.', { timeout: 30_000 });
  await expect(mia.page.getByTestId('live-note')).toHaveCount(0);
  await expect.poll(async () => (await ownerSql<{ lat: number }>('SELECT lat FROM live_location'))[0]?.lat, { timeout: 30_000 }).toBe(49.0123);

  await openEventChat(tom.page);
  await expect(tom.page.getByTestId('live-title')).toHaveText('Mia teilt den Standort', { timeout: 60_000 });
  await expect(tom.page.getByTestId('live-person')).toContainText('noch 15 Min., gerade aktualisiert');
  await expect(tom.page.getByTestId('live-bar')).toHaveCount(0);
  // Mit Karte ist die Namensnennung überall ein kleiner Verweis auf der Karte
  await tom.page.waitForTimeout(400);
  expect((await layoutProblems(tom.page)).filter((p) => !p.includes('[map-attribution]'))).toEqual([]);

  // Neu geladen sendet derselbe Tab weiter, nach einer Bewegung den neuen Punkt
  await mia.page.reload();
  await expect(mia.page.getByTestId('live-bar')).toBeVisible({ timeout: 60_000 });
  // „Heute“ erinnert daran und führt zum Chat zurück
  await gotoHome(mia.page);
  await expect(mia.page.getByTestId('home-live')).toContainText('Du teilst deinen Standort, noch 15 Min.');
  await expectLayout(mia.page, 'Heute mit Live-Standort');
  await mia.page.getByTestId('home-live').click();
  await expect(mia.page.getByTestId('live-bar')).toBeVisible({ timeout: 30_000 });
  await mia.ctx.setGeolocation({ latitude: 49.02, longitude: 8.41, accuracy: 20 });
  await expect.poll(async () => (await ownerSql<{ lat: number }>('SELECT lat FROM live_location'))[0]?.lat, { timeout: 60_000 }).toBe(49.02);
  expect(await rows()).toBe(1);

  // Ohne Antwort vom Server hört das Gerät trotzdem auf zu senden, und „Beenden“ bleibt für den nächsten Versuch
  const live = /\/conversations\/[^/]+\/live$/;
  await mia.page.route(live, (r) => (r.request().method() === 'DELETE' ? r.abort() : r.continue()));
  const sent: string[] = [];
  await mia.page.getByTestId('live-stop').click();
  await expect(mia.page.getByTestId('live-stop')).toBeEnabled();
  await expect(mia.page.getByTestId('live-note')).toBeVisible();
  mia.page.on('request', (r) => r.url().endsWith('/live/point') && sent.push(r.url()));
  await mia.ctx.setGeolocation({ latitude: 49.03, longitude: 8.42, accuracy: 20 });
  await mia.page.waitForTimeout(20_000);
  expect(sent).toEqual([]);
  await mia.page.unroute(live);
  await mia.page.getByTestId('live-stop').click();
  await expect(mia.page.getByTestId('live-bar')).toHaveCount(0);
  expect(await rows()).toBe(0);
  await expect(tom.page.getByTestId('live-title')).toHaveText('Live-Standort beendet', { timeout: 60_000 });
  await tom.page.getByTestId('live-dismiss').click();
  await expect(tom.page.getByTestId('live-area')).toHaveCount(0);
});

test('Einen Tag teilen: gilt nach dem Schließen weiter, bis zum „Beenden“', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  await mia.ctx.grantPermissions(['geolocation']);
  await mia.ctx.setGeolocation({ latitude: 49.012345, longitude: 8.401234, accuracy: 20 });
  await openEventChat(mia.page);
  await mia.page.getByTestId('live-share').click({ timeout: 30_000 });
  await expect(mia.page.getByTestId('live-480')).toHaveText('8 Stunden');
  await mia.page.getByTestId('live-1440').click();
  await expect(mia.page.getByTestId('live-bar')).toContainText('noch 1 Tag', { timeout: 30_000 });
  const url = mia.page.url();
  await mia.page.close();
  await ownerSql('UPDATE live_location SET lat = NULL, lon = NULL, accuracy = NULL, at = NULL');
  const again = await mia.ctx.newPage();
  await again.goto(url);
  await expect(again.getByTestId('live-bar')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await ownerSql<{ lat: number }>('SELECT lat FROM live_location'))[0]?.lat, { timeout: 30_000 }).toBe(49.0123);
  await again.getByTestId('live-stop').click();
  await expect(again.getByTestId('live-bar')).toHaveCount(0);
  await gotoHome(again);
  await expect(again.getByTestId('home-live')).toHaveCount(0);
});

test('Ohne Erlaubnis: klare Meldung, und niemand gilt als „teilt“', async ({ browser }) => {
  const mia = await openApp(browser, 'mia');
  await openEventChat(mia.page);
  await mia.page.getByTestId('live-share').click({ timeout: 30_000 });
  await mia.page.getByTestId('live-60').click();
  await expect(mia.page.getByTestId('live-problem')).toContainText('darf deinen Standort nicht nutzen', { timeout: 30_000 });
  expect(await rows()).toBe(0);
});

test('Modul aus: kein Knopf', async ({ browser }) => {
  await module(false);
  const mia = await openApp(browser, 'mia');
  await openEventChat(mia.page);
  await expect(mia.page.getByTestId('chat-menu').or(mia.page.getByTestId('msg-input')).first()).toBeVisible();
  await expect(mia.page.getByTestId('live-share')).toHaveCount(0);
  await module(true);
});
