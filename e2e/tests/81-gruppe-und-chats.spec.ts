/** Chats und Gruppen: eine Seite je Gruppe, nächster Termin im Kanal, Entdecken aus den Chats, ruhige Gruppen (F-CHAT-02, F-RUD-01/02). */
import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, openApp, openChannel, openChats, ownerSql, PERSONAS, say, viaClub } from './helpers';

const TITLE = 'Schwimmen Frühgruppe';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const openFromChats = async (page: Page) => {
  await openChats(page);
  await chatByTitle(page, TITLE).click();
  await expect(page.getByTestId('rudel-page')).toBeVisible();
};

test('Aus den Chats und aus dem Verein öffnet sich dieselbe Gruppenseite, Zurück führt zur Herkunft', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await openFromChats(page);
  await expect(page).toHaveURL(/\/chats\/[0-9a-f-]{36}/);
  await expect(page.getByTestId('channel')).toBeVisible();
  for (const tab of ['kanal', 'themen', 'mitglieder', 'info']) await expect(page.getByTestId(`tab-${tab}`)).toBeVisible();
  await page.getByTestId('tab-mitglieder').click();
  await expect(page.getByTestId('members-tab')).toBeVisible();

  // Ein Menü für alles: Stumm, Archiv und Mitgliedschaft
  await page.getByTestId('rudel-menu').click();
  for (const id of ['chat-notify', 'chat-archive', 'rudel-hide']) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId('chat-menu')).toHaveCount(0);
  await page.getByTestId('chat-details-close').click();
  await page.getByTestId('back').click();
  await expect(page).toHaveURL(/\/chats$/);

  await openChannel(page, TITLE);
  await expect(page).toHaveURL(/\/rudel\/[0-9a-f-]{36}/);
  await page.getByTestId('back').click();
  await expect(page).toHaveURL(/\/rudel$/);
  await ctx.close();
});

test('Sprung zu einer Nachricht im Kanal, danach beginnt der Reiter wieder unten', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await openFromChats(page);
  const text = `E2E Sprung ${Date.now()}`;
  await say(page, text);
  await expect(page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  const [m] = await ownerSql<{ id: string; conversation_id: string }>('SELECT id, conversation_id FROM message WHERE body = $1', [text]);
  await page.goto(`/chats/${m.conversation_id}?m=${m.id}`);
  await expect(page.getByTestId('tab-kanal')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('message').filter({ hasText: text })).toBeInViewport();
  await ctx.close();
});

test('Thema: eigenes Gespräch mit Weg zur Gruppe', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await openFromChats(page);
  await page.getByTestId('tab-themen').click();
  await page.getByTestId('topic-new').click();
  await page.getByTestId('topic-subject').fill(`E2E Weg ${Date.now()}`);
  await page.getByTestId('topic-create').click();
  await expect(page.getByTestId('topic-group')).toContainText(TITLE);
  await page.getByTestId('topic-group').click();
  await expect(page.getByTestId('rudel-page')).toContainText(TITLE);
  await expect(page).toHaveURL(/\/chats\//);
  await ctx.close();
});

test('Nächster Termin über den Nachrichten öffnet den Termin; die Gruppenliste nennt ihn auch', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await openFromChats(page);
  const bar = page.getByTestId('channel-next');
  await expect(bar).toBeVisible({ timeout: 30_000 });
  await bar.click();
  await expect(page.getByTestId('occurrence')).toBeVisible();
  await viaClub(page, 'nav-rudel');
  await expect(page.locator('[data-testid^="rudel-facts-"]').first()).toContainText(/\d+ Mitglied/);
  await expect(page.locator('[data-testid^="rudel-facts-"]').filter({ hasText: /\d\d:\d\d/ }).first()).toBeVisible();
  await expect(page.locator('[data-testid^="rudel-last-"]')).toHaveCount(0);
  await ctx.close();
});

test('Weitere Gruppen: über „+“ und am Ende des Filters „Gruppen“ zu „Entdecken“', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  const discovered = async () => {
    await expect(page.getByTestId('discover-list')).toBeVisible();
    await expect(page.getByTestId('rudel-tab-discover')).toHaveAttribute('aria-selected', 'true');
  };
  await openChats(page);
  await expect(page.getByTestId('chats-discover')).toHaveCount(0); // nur unter „Gruppen“
  await page.getByTestId('chip-rudel').click();
  await expect(page.getByTestId('chats-discover')).toContainText(/Noch \d+ Gruppen? zur Auswahl/);
  await page.getByTestId('chats-discover').click();
  await discovered();
  await page.getByTestId('rudel-tab-mine').click();
  await openChats(page);
  await page.getByTestId('chat-new').click();
  await page.getByTestId('chat-new-join').click();
  await discovered();
  await ctx.close();
});

test('Ruhige Gruppen: zugeklappt am Ende, eine neue Nachricht holt die Gruppe zurück', async ({ browser }) => {
  const mine = `FROM rudel_membership rm JOIN member m ON m.id = rm.member_id WHERE m.email = $1`;
  const rows = await ownerSql<{ id: string; name: string; at: string | null }>(
    `SELECT c.id, r.name, c.last_message_at::text AS at FROM conversation c JOIN rudel r ON r.id = c.rudel_id
     WHERE c.kind = 'channel' AND r.archived_at IS NULL AND r.name <> $2 AND c.rudel_id IN (SELECT rm.rudel_id ${mine}) ORDER BY r.name LIMIT 3`,
    [PERSONAS.mia, TITLE],
  );
  expect(rows).toHaveLength(3);
  const ids = rows.map((r) => r.id);
  await ownerSql(`UPDATE conversation SET last_message_at = now() - interval '100 days' WHERE id = ANY($1::uuid[])`, [ids]);
  await ownerSql(`UPDATE conversation_participant SET last_read_at = now() WHERE conversation_id = ANY($1::uuid[]) AND member_id = (SELECT id FROM member WHERE email = $2)`, [ids, PERSONAS.mia]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    await openChats(page);
    const fold = page.getByTestId('chats-quiet');
    await expect(fold).toContainText('ruhige Gruppen', { timeout: 60_000 });
    await expect(page.getByTestId(`chat-${ids[0]}`)).toHaveCount(0);
    await fold.click();
    for (const id of ids) await expect(page.getByTestId('chats-quiet-list').getByTestId(`chat-${id}`)).toBeVisible();
    await page.getByTestId('chip-dm').click();
    await expect(fold).toHaveCount(0);
    await page.getByTestId('chip-all').click();

    await ownerSql('UPDATE conversation SET last_message_at = now() WHERE id = $1', [ids[0]]);
    await expect(page.getByTestId('chats-read').getByTestId(`chat-${ids[0]}`)).toBeVisible({ timeout: 60_000 });
  } finally {
    for (const r of rows) await ownerSql('UPDATE conversation SET last_message_at = $2::timestamptz WHERE id = $1', [r.id, r.at]);
    await ctx.close();
  }
});
