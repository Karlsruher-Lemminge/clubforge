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
  await expect(page).toHaveURL(/\/groups\/[0-9a-f-]{36}/);
  await page.getByTestId('back').click();
  await expect(page).toHaveURL(/\/groups$/);
  await ctx.close();
});

test('Sprung zu einer Nachricht im Kanal, danach beginnt der Reiter wieder unten', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'mia');
  await openFromChats(page);
  const text = `E2E Sprung ${Date.now()}`;
  await say(page, text);
  await expect(page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  // `pending` fehlt auch, bevor die App die Nachricht überhaupt eingereiht hat
  const sent = () => ownerSql<{ id: string; conversation_id: string }>('SELECT id, conversation_id FROM message WHERE body = $1', [text]);
  await expect.poll(async () => (await sent()).length, { timeout: 30_000 }).toBe(1);
  const [m] = await sent();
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
  await page.getByTestId('dm-topic-subject').fill(`E2E Weg ${Date.now()}`);
  await page.getByTestId('dm-start').click();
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
  // Der Kasten hat Abstand zur Linie darunter, sonst wirkt er wie eine Nachricht
  const [box, head] = [(await bar.boundingBox())!, (await page.getByTestId('channel-head').boundingBox())!];
  expect(head.y + head.height - box.y - box.height).toBeGreaterThanOrEqual(8);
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

test('„Thema starten“ im „+“: Gruppe wählen, Betreff, los', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await openChats(page);
  await page.getByTestId('chat-new').click();
  await page.getByTestId('chat-new-topic').click();
  await expect(page.getByTestId('dm-start')).toBeDisabled();
  await expect(page.locator('[data-testid^="dm-person-"]')).toHaveCount(0);
  await page.getByTestId('dm-groups').getByText(TITLE, { exact: true }).click();
  const subject = `E2E Plus ${Date.now()}`;
  await page.getByTestId('dm-topic-subject').fill(subject);
  await page.getByTestId('dm-start').click();
  await expect(page.getByTestId('topic-group')).toContainText(TITLE);
  await expect(page.getByTestId('conversation-page')).toContainText(subject);
  await ctx.close();
});

test('Ruhige Gruppen: zugeklappt am Ende; Beitritt und neue Nachricht halten eine Gruppe sichtbar', async ({ browser }) => {
  // Eigene private Gruppen ohne Nachricht: Im Kanal des Testvereins stünden sonst echte Nachrichten im Weg
  const run = Date.now();
  const groups: { rudel: string; chat: string }[] = [];
  const add = async (n: number) => {
    const [r] = await ownerSql<{ id: string }>(`INSERT INTO rudel (id, name, slug, visibility) VALUES (gen_random_uuid(), $1, $2, 'private') RETURNING id`, [`E2E Ruhig ${n} ${run}`, `e2e-ruhig-${n}-${run}`]);
    await ownerSql(`INSERT INTO rudel_membership (id, rudel_id, member_id) SELECT gen_random_uuid(), $1, id FROM member WHERE email = $2`, [r.id, PERSONAS.mia]);
    const [c] = await ownerSql<{ id: string }>(`INSERT INTO conversation (id, kind, rudel_id, created_at) VALUES (gen_random_uuid(), 'channel', $1, now() - interval '200 days') RETURNING id`, [r.id]);
    await ownerSql('SELECT cf_default_grants($1)', [r.id]);
    groups.push({ rudel: r.id, chat: c.id });
  };
  const joined = (chat: string, days: number) =>
    ownerSql(`UPDATE conversation_participant SET last_read_at = now() - make_interval(days => $2), updated_at = now() WHERE conversation_id = $1`, [chat, days]);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    for (const n of [1, 2, 3, 4]) await add(n);
    for (const x of groups) await joined(x.chat, 100);
    const [a, b, c, d] = groups.map((x) => x.chat);
    await openChats(page);
    const fold = page.getByTestId('chats-quiet');
    const quiet = page.getByTestId('chats-quiet-list');
    await expect(fold).toContainText('ruhige Gruppen', { timeout: 60_000 });
    await expect(page.getByTestId(`chat-${a}`)).toHaveCount(0, { timeout: 30_000 });
    await fold.click();
    for (const id of [a, b, c, d]) await expect(quiet.getByTestId(`chat-${id}`)).toBeVisible();
    await page.getByTestId('chip-dm').click();
    await expect(fold).toHaveCount(0);
    await page.getByTestId('chip-all').click();

    // Frisch beigetreten: sichtbar, auch wenn dort lange nichts war
    await joined(a, 1);
    await expect(page.getByTestId('chats-read').getByTestId(`chat-${a}`)).toBeVisible({ timeout: 60_000 });
    // Eine neue Nachricht holt die nächste zurück
    await quiet.getByTestId(`chat-${b}`).click();
    await say(page, 'Wieder da');
    await openChats(page);
    await expect(page.getByTestId('chats-read').getByTestId(`chat-${b}`)).toBeVisible();
  } finally {
    await ctx.close();
    const ids = [groups.map((x) => x.rudel)];
    await ownerSql('DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE rudel_id = ANY($1::uuid[]))', ids);
    for (const t of ['conversation', 'rudel_membership', 'rudel_capability_grant']) await ownerSql(`DELETE FROM ${t} WHERE rudel_id = ANY($1::uuid[])`, ids);
    await ownerSql('DELETE FROM rudel WHERE id = ANY($1::uuid[])', ids);
  }
});
