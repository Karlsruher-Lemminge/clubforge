/**
 * App-Konto selbst löschen (Migration 0050): eine eigens angelegte Person löscht ihr Konto, sieht nach der Anmeldung nur
 * „Konto wiederherstellen?“ und kommt erst mit der Bestätigung zurück. Anonymisiert wird dabei nichts.
 */
import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page, test } from '@playwright/test';

import { keepStandardDisplay, openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const MAILPIT = process.env.CF_MAILPIT_URL ?? '';
const ID = randomUUID();
const MAIL = `konto.${ID.slice(0, 8)}@example.org`;

async function signIn(page: Page) {
  await ownerSql('DELETE FROM login_attempt');
  const since = Date.now();
  await page.goto('/');
  await page.getByTestId('login-email').click();
  await page.getByTestId('login-email-input').fill(MAIL);
  await page.getByTestId('login-email-send').click();
  await expect(page.getByTestId('login-email-sent')).toBeVisible();
  let code = '';
  await expect
    .poll(
      async () => {
        const q = encodeURIComponent(`subject:"Dein Anmelde-Link" to:${MAIL}`);
        const { messages } = (await (await fetch(`${MAILPIT}/api/v1/search?query=${q}`)).json()) as { messages: { ID: string; Created: string }[] };
        const fresh = messages.find((m) => Date.parse(m.Created) >= since - 1000);
        if (!fresh) return '';
        const { Text } = (await (await fetch(`${MAILPIT}/api/v1/message/${fresh.ID}`)).json()) as { Text: string };
        return (code = /\b(\d{6})\b/.exec(Text)?.[1] ?? '');
      },
      { timeout: 60_000 },
    )
    .not.toBe('');
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
}

async function expectCalendar(page: Page) {
  await expect
    .poll(async () => (await keepStandardDisplay(page), page.getByTestId('calendar').isVisible()), { timeout: 60_000 })
    .toBe(true);
}

async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: process.env.CF_BASE_URL });
  return ctx.newPage();
}

test.beforeAll(async () => {
  await ownerSql(`INSERT INTO member (id, display_name, first_name, last_name, email, status, first_login_at)
                  VALUES ('${ID}', 'Paula Konto', 'Paula', 'Konto', '${MAIL}', 'active', now())`);
  await ownerSql(`INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                  VALUES (gen_random_uuid(), '${ID}', '${MAIL}', 'primary', 1)`);
  await ownerSql(`INSERT INTO member_setting (id, member_id, onboarded_at) VALUES ('${ID}', '${ID}', now())
                  ON CONFLICT DO NOTHING`);
});
// Zeile bleibt inaktiv zurück (wie bei anderen Tests mit eigenen Personen), damit sie niemanden stört
test.afterAll(async () => {
  await ownerSql(`UPDATE member SET status = 'inactive', app_deletion_at = NULL WHERE id = '${ID}'`);
  await ownerSql(`DELETE FROM member_email WHERE member_id = '${ID}'`);
});

test('App-Konto löschen, nur die Rückfrage sehen, wiederherstellen', async ({ browser }) => {
  const page = await freshPage(browser);
  await signIn(page);
  await expectCalendar(page);
  await page.goto('/profil/konto-loeschen');
  await page.getByTestId('app-account-start').click();
  await expect(page.getByTestId('app-account-erase')).toBeChecked(); // Nachrichten löschen ist vorausgewählt
  await page.getByTestId('app-account-confirm').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await expect(page.getByText(/Dein App-Konto ist gelöscht\. Bis /)).toBeVisible();

  await signIn(page);
  await expect(page.getByTestId('restore-account')).toBeVisible();
  // auch nach dem Neuladen und über einen direkten Link nichts von der App
  await page.goto('/chats');
  await expect(page.getByTestId('restore-account')).toBeVisible();
  await expect(page.getByTestId('nav-profil')).toHaveCount(0);
  const denied = await page.request.get('/api/v1/me/deletion-request');
  expect(denied.status()).toBe(403);

  await page.getByTestId('restore-leave').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await signIn(page);
  await page.getByTestId('restore-confirm').click();
  await expect(page.getByTestId('restore-account')).toHaveCount(0); // erst dann ist der Aufruf durch
  await page.goto('/');
  await expectCalendar(page);
  await page.context().close();
});

test('Mit App-Sperre nur der Hinweis, das App-Konto lässt sich trotzdem löschen', async ({ browser }) => {
  await ownerSql(`UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Test' WHERE id = '${ID}'`);
  const page = await freshPage(browser);
  await signIn(page);
  await expect(page.getByTestId('blocked-account')).toBeVisible();
  await page.goto('/chats');
  await expect(page.getByTestId('blocked-account')).toBeVisible();
  expect((await page.request.get('/api/v1/me/deletion-request')).status()).toBe(403);

  await page.getByTestId('blocked-delete').click();
  await page.getByTestId('blocked-confirm').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await signIn(page);
  await page.getByTestId('restore-confirm').click(); // die Sperre gilt danach weiter
  await expect(page.getByTestId('blocked-account')).toBeVisible();
  await page.getByTestId('blocked-logout').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await page.context().close();
});

test('Verwaltung zeigt die Zahl gelöschter App-Konten', async ({ browser }) => {
  const ada = await openApp(browser, 'ada', { width: 1280, height: 900 });
  await ada.page.goto('/admin/loeschanfragen');
  await expect(ada.page.getByTestId('app-accounts-count')).toContainText('gesperrt für den Abgleich');
  await ada.ctx.close();
});
