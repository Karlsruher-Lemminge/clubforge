/** Archivierte Chats: Zeile „Archiviert“ unter der Liste, Rückweg über „Zurückholen“ und „Rückgängig“ (F-CHAT-02 AK3). */
import { expect, test } from '@playwright/test';

import { chatByTitle, openApp, openChats, ownerSql } from './helpers';

const TITLE = 'Schwimmen Frühgruppe';
const EMAIL = 'mia.mitglied@example.org';

const FLAG = `FROM conversation c, rudel r, member m
  WHERE c.id = p.conversation_id AND r.id = c.rudel_id AND m.id = p.member_id AND c.kind = 'channel' AND r.name = $1 AND m.email = $2`;
const reset = () => ownerSql(`UPDATE conversation_participant p SET archived = false, updated_at = now() ${FLAG} AND p.archived`, [TITLE, EMAIL]);
const archived = () =>
  ownerSql<{ archived: boolean }>(
    `SELECT p.archived FROM conversation_participant p JOIN conversation c ON c.id = p.conversation_id
     JOIN rudel r ON r.id = c.rudel_id JOIN member m ON m.id = p.member_id
     WHERE c.kind = 'channel' AND r.name = $1 AND m.email = $2`,
    [TITLE, EMAIL],
  ).then((r) => r[0]?.archived ?? false);

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });
test.beforeEach(reset);
test.afterEach(reset);

test('Archivieren in den Details, unter „Archiviert“ finden und zurückholen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const archive = async () => {
    await openChats(page);
    await chatByTitle(page, TITLE).click();
    await expect(page.getByTestId('conversation-page')).toBeVisible();
    await page.getByTestId('rudel-menu').click();
    await page.getByTestId('chat-archive').click();
    await expect(page.getByTestId('chats')).toBeVisible();
    await expect(chatByTitle(page, TITLE)).toHaveCount(0);
  };

  // „Rückgängig“ bringt die Zeile gleich zurück
  await archive();
  await expect(page.getByTestId('chats-undo-hint')).toContainText('Archiviert');
  await page.getByTestId('chats-undo').click();
  await expect(chatByTitle(page, TITLE)).toBeVisible();
  await expect.poll(archived, { timeout: 30_000 }).toBe(false);

  // Unter der Liste steht, wie viele archiviert sind; dort öffnet ein Tipp den Chat wie sonst
  await archive();
  await expect.poll(archived, { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId('chats-archived')).toContainText(/Archiviert \(\d+\)/);
  await page.getByTestId('chats-archived').click();
  await expect(page.getByTestId('chats-archive')).toBeVisible();
  await chatByTitle(page, TITLE).click();
  await expect(page.getByTestId('conversation-page')).toBeVisible();

  // Zurück führt ins Archiv, von dort zu den Chats
  await page.getByTestId('back').click();
  await expect(page.getByTestId('chats-archive')).toBeVisible();
  await page.getByTestId('back').click();
  await expect(page.getByTestId('chats')).toBeVisible();

  await page.getByTestId('chats-archived').click();
  await chatByTitle(page, TITLE).click();
  await page.getByTestId('rudel-menu').click();
  await page.getByTestId('chat-unarchive').click();
  await expect(page.getByTestId('chat-archive')).toBeVisible(); // bleibt offen, der Knopf wechselt zurück
  await expect.poll(archived, { timeout: 30_000 }).toBe(false);
  await page.getByTestId('chat-details-close').click();
  await openChats(page);
  await expect(chatByTitle(page, TITLE)).toBeVisible();
  await ctx.close();
});
