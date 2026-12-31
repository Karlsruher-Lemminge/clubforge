/** Lesebestätigung (F-CHAT-04 AK3 bis AK6): Namen unter der eigenen Nachricht, eigener Schalter, Hinweis auf „Heute“. */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, gotoHome, openApp, openChannel, ownerSql, PERSONAS, say } from './helpers';

test.describe.configure({ timeout: 240_000 });

const text = `E2E gelesen ${Date.now()}`;
const HINTS = "UPDATE member_setting SET dismissed_hints = $2::jsonb WHERE member_id = (SELECT id FROM member WHERE email = $1)";

test.afterAll(async () => {
  await ownerSql('DELETE FROM read_receipt');
  await ownerSql(HINTS, [PERSONAS.ole, '[]']);
  await ownerSql('UPDATE message SET deleted_at = now() WHERE body LIKE $1', [`${text}%`]);
});

const bubble = (page: Page, body: string) => page.getByTestId('msg-row').filter({ hasText: body });

test('Namen erscheinen, der Schalter wirkt in beide Richtungen', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await say(tom.page, text);
  await expect(bubble(tom.page, text).getByTestId('msg-read')).toHaveCount(0);

  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await expect(bubble(mia.page, text)).toBeVisible({ timeout: 60_000 });
  await expect(bubble(mia.page, text).getByTestId('msg-read')).toHaveCount(0); // fremde Nachricht
  const line = bubble(tom.page, text).getByTestId('msg-read');
  await expect(line).toHaveText('Mia', { timeout: 60_000 });
  await expect(line).toHaveAccessibleName('Gelesen von 1: Mia');
  await expect(bubble(tom.page, text)).toContainText(/\d\d:\d\d/); // Uhrzeit bleibt daneben
  await line.click();
  await expect(tom.page.getByTestId('reader')).toHaveCount(1);
  await expect(tom.page.getByTestId('reader')).toContainText('Mia');
  await expect(tom.page.getByTestId('readers-note')).toContainText('noch nicht gelesen oder ohne Angabe');
  await expectLayout(tom.page, 'Gelesen von');
  await tom.page.getByTestId('readers-sheet-close').click();

  // Mia schaltet aus: weg bei Tom, auch über das Menü der Nachricht
  await mia.page.goto('/profile');
  const sw = mia.page.getByTestId('profile-receipts');
  await expect(sw).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
  await sw.click();
  await expect.poll(async () => (await ownerSql<{ n: string }>('SELECT count(*) AS n FROM read_receipt WHERE NOT enabled'))[0]!.n).toBe('1');
  await expect(line).toHaveCount(0, { timeout: 60_000 });
  await bubble(tom.page, text).getByTestId('message').click();
  await tom.page.getByTestId('msg-readers').click();
  await expect(tom.page.getByTestId('readers-note')).toContainText('Noch nicht gelesen oder ohne Angabe');
  await expect(tom.page.getByTestId('reader')).toHaveCount(0);
});

test('Hinweis auf „Heute“ einmal, mit Weg zum Schalter', async ({ browser }) => {
  await ownerSql(HINTS, [PERSONAS.ole, '["hint:home-nav"]']);
  const ole = await openApp(browser, 'ole');
  await gotoHome(ole.page);
  await ole.page.getByTestId('receipts-hint-open').click({ timeout: 60_000 });
  await expect(ole.page.getByTestId('profile-receipts')).toBeVisible({ timeout: 30_000 });
  await gotoHome(ole.page);
  await expect(ole.page.getByTestId('receipts-hint')).toHaveCount(0);
});
