import { expect, test } from '@playwright/test';

import { chatRow, openApp, openChats, ownerSql, say } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

const stamp = () => String(Date.now());
const bubble = (page: import('@playwright/test').Page, text: string) => page.getByTestId('message').filter({ hasText: text });

test('Selbstlöschende Nachrichten: Ada stellt 1 Tag ein, beide sehen die Systemnachricht, Abgelaufenes verschwindet ohne Neuladen', async ({ browser }) => {
  // Zustand der Ada-Pia-Unterhaltung aus früheren Läufen zurücksetzen
  await ownerSql(
    `UPDATE conversation SET message_ttl = NULL WHERE kind = 'dm' AND participant_ids ? $1 AND participant_ids ? $2`,
    [await memberId('ada.admin@example.org'), await memberId('pia.privat@example.org')],
  );
  const ada = await openApp(browser, 'ada');
  const pia = await openApp(browser, 'pia');
  await openChats(ada.page);
  await ada.page.getByTestId('chat-new').click();
  await ada.page.getByTestId('dm-search').fill('Pia');
  await ada.page.locator('[data-testid^="dm-person-"]').filter({ has: ada.page.getByText('Pia', { exact: true }) }).click();
  await ada.page.getByTestId('dm-start').click();
  await expect(ada.page.getByTestId('conversation-page')).toBeVisible();
  await say(ada.page, `Hallo Pia ${stamp()}`);

  // Einstellen (F-CHAT-09 AK1/AK3/AK7): erst der Hinweis, dann die Bestätigung
  await ada.page.getByTestId('chat-menu').click();
  await ada.page.getByTestId('chat-ttl').click();
  await ada.page.getByTestId('ttl-1').click();
  await expect(ada.page.getByTestId('ttl-hint')).toContainText('Screenshot');
  await ada.page.getByTestId('ttl-confirm').click();
  await expect(ada.page.getByTestId('system-message').filter({ hasText: 'auf 1 Tag gestellt' }).last()).toBeVisible({ timeout: 30_000 });
  await expect(ada.page.getByTestId('ttl-badge')).toContainText('1 Tag');
  await ada.page.getByTestId('chat-details-close').click();

  // Pia sieht Systemnachricht und Uhr-Symbol, hat aber dieselbe Einstellung (in einer DM darf jede beteiligte Person)
  await openChats(pia.page);
  await chatRow(pia.page, 'Ada').first().click();
  await expect(pia.page.getByTestId('system-message').filter({ hasText: 'auf 1 Tag gestellt' }).last()).toBeVisible({ timeout: 60_000 });
  await expect(pia.page.getByTestId('ttl-badge')).toContainText('1 Tag');

  // Neue Nachricht, danach per Datenbank auf „abgelaufen“ gesetzt: verschwindet beim Gegenüber ohne Neuladen
  const text = `Flüchtig ${stamp()}`;
  await say(ada.page, text);
  await expect(bubble(pia.page, text)).toBeVisible({ timeout: 60_000 });
  const rows = await ownerSql(`UPDATE message SET expires_at = now() - interval '1 minute' WHERE body = $1 RETURNING id`, [text]);
  expect(rows).toHaveLength(1);
  await expect(bubble(pia.page, text)).toHaveCount(0, { timeout: 60_000 });
  await expect(bubble(ada.page, text)).toHaveCount(0, { timeout: 60_000 });

  // Wieder ausschalten (Wiederholbarkeit): gilt sofort, ohne Hinweis
  await ada.page.getByTestId('chat-menu').click();
  await expect(ada.page.getByTestId('chat-ttl')).toContainText('1 Tag');
  await ada.page.getByTestId('chat-ttl').click();
  await ada.page.getByTestId('ttl-off').click();
  await expect(ada.page.getByTestId('system-message').filter({ hasText: 'ausgeschaltet' }).last()).toBeVisible({ timeout: 30_000 });
  await expect(ada.page.getByTestId('ttl-badge')).toHaveCount(0);
  for (const s of [ada, pia]) await s.ctx.close();
});

async function memberId(email: string): Promise<string> {
  const rows = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]);
  return rows[0].id;
}
