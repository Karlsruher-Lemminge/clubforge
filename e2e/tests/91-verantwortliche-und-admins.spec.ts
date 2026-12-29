/** Für andere antworten, Themen umbenennen, Wartung ändern, fremde Neuigkeiten löschen, Hinweis auf ausgeschalteten Push. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, openChannel, openOccurrence, ownerSql, PERSONAS, tempEvent, unfold, viaClub } from './helpers';

const RUN = `E2E 91 ${Date.now()}`;
const memberId = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;

test.afterAll(async () => {
  await ownerSql('UPDATE event SET deleted_at = now() WHERE title LIKE $1', [`${RUN}%`]);
  await ownerSql('DELETE FROM maintenance_window WHERE message LIKE $1', [`${RUN}%`]);
  await ownerSql('DELETE FROM news_post WHERE title LIKE $1', [`${RUN}%`]);
});

test('Verantwortliche antworten für andere; die Liste nennt, wer eingetragen hat', async ({ browser }) => {
  const mia = await memberId(PERSONAS.mia);
  const { occ } = await tempEvent(`${RUN} Training`, 30, 'tom');
  const status = async () => (await ownerSql<{ status: string }>('SELECT status FROM commitment WHERE occurrence_id = $1 AND member_id = $2', [occ, mia]))[0]?.status;
  const tom = await openApp(browser, 'tom');
  await openOccurrence(tom.page, occ);
  await unfold(tom.page, 'occ-people');
  await tom.page.getByTestId('answer-for').click();
  await tom.page.getByTestId('answer-for-search').fill('Mia');
  await tom.page.getByTestId(`answer-for-${mia}`).click();
  await expect(tom.page.getByTestId('answer-for-status')).toHaveText('Noch keine Antwort');
  await expectLayout(tom.page, 'Für andere antworten');
  await tom.page.getByTestId('answer-for-going').click();
  await expect(tom.page.getByTestId('answer-for-status')).toHaveText('Dabei');
  await expect.poll(status, { timeout: 30_000 }).toBe('going');
  await tom.page.getByTestId('answer-for-sheet-close').click();
  await expect(tom.page.getByTestId('participants')).toContainText('eingetragen von Tom');

  // Mia darf das nicht für andere und sieht, von wem es kommt
  const m = await openApp(browser, 'mia');
  await openOccurrence(m.page, occ);
  await expect(m.page.getByTestId('my-status')).toHaveText('Dabei', { timeout: 60_000 });
  await unfold(m.page, 'occ-people');
  await expect(m.page.getByTestId('participants')).toContainText('eingetragen von Tom');
  await expect(m.page.getByTestId('answer-for')).toHaveCount(0);
  await tom.ctx.close();
  await m.ctx.close();
});

test('Thema: ein Formular mit „Nur Admins schreiben“, danach umbenennen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await openChannel(page, 'Schwimmen Frühgruppe');
  await page.getByTestId('tab-themen').click();
  await page.getByTestId('topic-new').click();
  await expect(page.locator('[data-testid^="dm-chosen-rudel-"]')).toContainText('Schwimmen Frühgruppe');
  await page.getByTestId('dm-topic-subject').fill(`${RUN} Thema`);
  await page.getByTestId('dm-topic-admins-only').click();
  await expect(page.getByTestId('dm-note')).toContainText('antworten können nur Gruppen-Admins');
  await expectLayout(page, 'Neues Thema');
  await page.getByTestId('dm-start').click();
  await expect(page.getByTestId('conversation-page')).toContainText(`${RUN} Thema`, { timeout: 30_000 });
  const topic = async (subject: string) => ownerSql<{ admins_only_post: boolean }>("SELECT admins_only_post FROM conversation WHERE kind = 'topic' AND subject = $1", [subject]);
  await expect.poll(() => topic(`${RUN} Thema`), { timeout: 30_000 }).toEqual([{ admins_only_post: true }]);

  await page.getByTestId('chat-menu').click();
  await page.getByTestId('chat-rename').click();
  await expect(page.getByTestId('chat-name')).toHaveValue(`${RUN} Thema`);
  await page.getByTestId('chat-name').fill(`${RUN} neuer Betreff`);
  await page.getByTestId('chat-name-save').click();
  await expect.poll(() => topic(`${RUN} neuer Betreff`), { timeout: 30_000 }).toEqual([{ admins_only_post: true }]);
  await ctx.close();
});

test('Wartung ändern statt absagen und neu ankündigen', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  await viaClub(page, 'club-admin');
  await page.getByTestId('admin-wartung').click();
  await page.getByTestId('maint-open').click();
  await page.getByTestId('maint-message').fill(`${RUN} Wartung`);
  await page.getByTestId('maint-create').click();
  await expect(page.getByTestId('admin-done')).toHaveText('Wartungsfenster angelegt.');
  const row = page.locator('[data-testid^="maint-row-"]', { hasText: `${RUN} Wartung` });
  await row.locator('[data-testid^="maint-edit-"]').click();
  await expect(page.getByTestId('maint-edit-message')).toHaveValue(`${RUN} Wartung`);
  const day = await page.getByTestId('maint-edit-date').inputValue();
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  // Ende vor dem Beginn: nicht speicherbar
  await page.getByTestId('maint-edit-start').fill('23:30');
  await page.getByTestId('maint-edit-end').fill('00:15');
  await expect(page.getByTestId('maint-save')).toBeDisabled();
  await page.getByTestId('maint-edit-end-date').fill(next);
  await page.getByTestId('maint-edit-message').fill(`${RUN} Wartung länger`);
  await expectLayout(page, 'Wartung ändern');
  await page.getByTestId('maint-save').click();
  await expect(page.getByTestId('admin-done')).toHaveText('Wartungsfenster geändert.');
  const [w] = await ownerSql<{ message: string; s: string; e: string; n: string }>(
    `SELECT message, to_char(starts_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD HH24:MI') AS s, to_char(ends_at AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD HH24:MI') AS e,
            count(*) OVER () AS n FROM maintenance_window WHERE message LIKE $1`,
    [`${RUN} Wartung%`],
  );
  expect(w).toEqual({ message: `${RUN} Wartung länger`, s: `${day} 23:30`, e: `${next} 00:15`, n: '1' });
  await row.locator('[data-testid^="maint-cancel-"]').click();
  await row.locator('[data-testid^="maint-cancel-"][data-testid$="-confirm"]').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  await ctx.close();
});

test('Vereins-Admin löscht eine fremde Neuigkeit, andere sehen den Knopf nicht', async ({ browser }) => {
  const [post] = await ownerSql<{ id: string }>(
    `INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
     SELECT gen_random_uuid(), $1, 'Text', 'club', true, now(), id FROM member WHERE email = $2 RETURNING id`,
    [`${RUN} Neuigkeit`, PERSONAS.tom],
  );
  const mia = await openApp(browser, 'mia');
  await mia.page.goto(`/news/${post.id}`);
  await expect(mia.page.getByTestId('news-report')).toBeVisible({ timeout: 60_000 });
  await expect(mia.page.getByTestId('news-delete')).toHaveCount(0);
  await mia.ctx.close();
  const { ctx, page } = await openApp(browser, 'ada');
  await page.goto(`/news/${post.id}`);
  await expect(page.getByTestId('news-detail')).toContainText('Als Vereins-Admin kannst du diesen Beitrag von Tom löschen', { timeout: 60_000 });
  await expect(page.getByTestId('news-edit')).toHaveCount(0);
  await page.getByTestId('news-delete').click();
  await page.getByTestId('news-delete-confirm').click();
  await expect.poll(async () => (await ownerSql('SELECT 1 FROM news_post WHERE id = $1', [post.id])).length, { timeout: 30_000 }).toBe(0);
  expect(await ownerSql("SELECT action FROM audit_log WHERE target_id = $1", [post.id])).toEqual([{ action: 'news.delete' }]);
  await ctx.close();
});

test('Push aus auf diesem Gerät: Hinweis bei den Benachrichtigungen und an der Erinnerung', async ({ browser }) => {
  const { occ } = await tempEvent(`${RUN} Erinnerung`, 40, 'tom');
  const { ctx, page } = await openApp(browser, 'mia');
  await page.goto('/profile/notifications');
  await expect(page.getByTestId('push-here')).toContainText('auf diesem Gerät');
  await expectLayout(page, 'Benachrichtigungen ohne Push');
  await page.getByTestId('push-here-open').click();
  await expect(page.getByTestId('devices-page')).toBeVisible();
  await openOccurrence(page, occ);
  await expect(page.getByTestId('event-reminder-silent')).toContainText('Push ist auf diesem Gerät aus');
  await page.getByTestId('event-reminder').click();
  await page.getByTestId('event-reminder-0').click();
  await expect(page.getByTestId('event-reminder-silent')).toHaveCount(0);
  await ctx.close();
});
