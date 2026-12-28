/**
 * Zweiter Schritt beim Anmelden (Migration 0113) mit einer eigens angelegten Vereins-Admin-Person: Bitte mit „Später“,
 * Pflicht nach der Frist, Einrichten mit Authenticator-App und Passkey (virtuelles Gerät), Bestätigen beim nächsten
 * Anmelden, Ersatzcode, Zurücksetzen durch die Verwaltung.
 */
import { createHmac, randomUUID } from 'node:crypto';

import { type Browser, expect, type Page, test } from '@playwright/test';

import { expectLayout, keepStandardDisplay, loginMail, openApp, ownerSql } from './helpers';

test.describe.configure({ timeout: 240_000, mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const ID = randomUUID();
const NAME = 'Zora Zweifach';
const MAIL = `zora.${ID.slice(0, 8)}@example.org`;
let backup: string[] = [];

/** Code der Authenticator-App (RFC 6238) */
function totp(secret: string): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/\s/g, '')].map((c) => abc.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac('sha1', key).update(step).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: process.env.CF_BASE_URL });
  return ctx.newPage();
}

async function signIn(page: Page) {
  await ownerSql('DELETE FROM login_attempt');
  const since = Date.now();
  await page.goto('/');
  await page.getByTestId('login-email').click();
  await page.getByTestId('login-email-input').fill(MAIL);
  await page.getByTestId('login-email-send').click();
  const code = /\b(\d{6})\b/.exec(await loginMail(MAIL, since))![1];
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
}

async function expectHome(page: Page) {
  await expect
    .poll(async () => (await keepStandardDisplay(page), page.locator('[data-testid="nav-heute"]:visible').first().isVisible()), { timeout: 60_000 })
    .toBe(true);
}

test.beforeAll(async () => {
  await ownerSql(`INSERT INTO member (id, display_name, first_name, last_name, email, status, first_login_at, is_club_admin)
                  VALUES ('${ID}', '${NAME}', 'Zora', 'Zweifach', '${MAIL}', 'active', now(), true)`);
  await ownerSql(`INSERT INTO member_email (id, member_id, email_normalized, source, priority) VALUES (gen_random_uuid(), '${ID}', '${MAIL}', 'primary', 1)`);
  await ownerSql(`INSERT INTO member_setting (id, member_id, onboarded_at) VALUES ('${ID}', '${ID}', now()) ON CONFLICT DO NOTHING`);
});
test.afterAll(async () => {
  await ownerSql(`UPDATE member SET status = 'inactive', is_club_admin = false WHERE id = '${ID}'`);
  await ownerSql(`DELETE FROM member_email WHERE member_id = '${ID}'`);
  await ownerSql(`DELETE FROM second_factor WHERE member_id = '${ID}'`);
});

test('Vereins-Admin: erst „Später“, nach der Frist Pflicht, eingerichtet mit der App', async ({ browser }) => {
  const page = await freshPage(browser);
  await signIn(page);
  await expect(page.getByTestId('second-setup')).toBeVisible();
  await expect(page.getByTestId('second-later')).toHaveText('Später, noch 7 Tage');
  await expectLayout(page, 'zweiter Schritt, Bitte');
  await page.getByTestId('second-later').click();
  await expectHome(page);
  await page.reload(); // bis morgen Ruhe
  await expectHome(page);

  await ownerSql(`UPDATE second_factor_grace SET due_at = now() - interval '1 minute' WHERE member_id = '${ID}'`);
  await page.goto('/chats');
  await expect(page.getByTestId('second-setup')).toBeVisible();
  await expect(page.getByTestId('second-later')).toHaveCount(0);
  await page.getByTestId('second-add-totp').click();
  await expect(page.getByTestId('second-qr')).toBeVisible();
  await expectLayout(page, 'zweiter Schritt, QR-Code');
  await page.getByTestId('second-code').fill('000000');
  await page.getByTestId('second-confirm').click();
  await expect(page.getByTestId('second-error')).toContainText('Der Code stimmt nicht');
  await page.getByTestId('second-code').fill(totp((await page.getByTestId('second-secret').textContent())!));
  await page.getByTestId('second-confirm').click();
  await expect(page.getByTestId('second-code-line')).toHaveCount(10);
  backup = (await page.getByTestId('second-code-line').allTextContents()).map((c) => c.trim());
  await expect(page.getByTestId('second-logout')).toHaveCount(0);
  await expectLayout(page, 'Ersatzcodes');
  await page.getByTestId('second-codes-done').click();
  await expectHome(page);
  await expect(page).toHaveURL(/\/chats/); // weiter, wo es hinging
});

test('Nächstes Gerät: bestätigen mit Ersatzcode, Passkey einrichten, damit anmelden', async ({ browser }) => {
  const page = await freshPage(browser);
  await signIn(page);
  await expect(page.getByTestId('second-verify')).toBeVisible();
  await expect(page.getByTestId('second-passkey')).toHaveCount(0); // es gibt noch keinen
  await expectLayout(page, 'zweiter Schritt, bestätigen');
  await page.goto('/admin/members'); // kein Weg daran vorbei
  await expect(page.getByTestId('second-verify')).toBeVisible();
  expect((await page.request.get('/api/v1/admin/members')).status()).toBe(403);
  await page.getByTestId('second-backup').click();
  await page.getByTestId('second-code').fill(backup[0]);
  await page.getByTestId('second-confirm').click();
  await expect(page.getByTestId('second-verify')).toHaveCount(0);
  await page.goto('/');
  await expectHome(page); // neues Gerät: erst die Darstellung wählen

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto('/profile/sign-in');
  await expect(page.getByTestId('second-backup-codes')).toContainText('Noch 9 von 10');
  await expect(page.getByTestId('second-remove-totp')).toHaveCount(0); // der letzte bleibt, es ist Pflicht
  await page.getByTestId('second-add').click();
  await page.getByTestId('second-add-passkey').click();
  await expect(page.getByTestId('second-method-passkey')).toBeVisible();
  await expect(page.getByTestId('second-remove-totp')).toBeVisible();
  await expectLayout(page, 'Anmeldewege mit zweitem Schritt');

  // im selben Browser ab- und wieder anmelden: jetzt mit dem Passkey
  await page.request.post('/api/v1/auth/logout', { headers: { 'X-CF-CSRF': '1' } });
  await page.context().clearCookies();
  await signIn(page);
  await page.getByTestId('second-passkey').click();
  await expectHome(page);
});

test('Ungesendetes geht beim Abmelden vor dem zweiten Schritt nicht still verloren', async ({ browser }) => {
  const page = await freshPage(browser);
  await page.addInitScript(() => ((window as unknown as { __CF_DEBUG: boolean }).__CF_DEBUG = true));
  await signIn(page);
  await page.getByTestId('second-backup').click();
  await page.getByTestId('second-code').fill(backup[1]);
  await page.getByTestId('second-confirm').click();
  await expectHome(page);
  await page.evaluate(async () => {
    const db = (window as unknown as { __cfdb: { execute(sql: string, p: unknown[]): Promise<unknown> } }).__cfdb;
    await db.execute('INSERT INTO pending_command (id, name, created_at) VALUES (?, ?, ?)', [crypto.randomUUID(), 'commitment.set', new Date().toISOString()]);
  });
  await ownerSql(`UPDATE session SET second_factor_at = NULL WHERE member_id = '${ID}'`); // wie auf einem anderen Gerät eingerichtet
  await page.reload();
  await expect(page.getByTestId('second-verify')).toBeVisible();
  await page.getByTestId('second-logout').click();
  await expect(page.getByTestId('logout-unsent')).toBeVisible();
  await page.getByTestId('logout-stay').click();
  await expect(page.getByTestId('second-verify')).toBeVisible();
  await page.getByTestId('second-logout').click();
  await page.getByTestId('logout-discard').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
});

test('Die Verwaltung zeigt den Stand und setzt zurück', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin/sign-in');
  await expect(ada.page.getByTestId('second-rules')).toContainText('Immer Pflicht.');
  await expect(ada.page.getByTestId('second-rules')).toContainText(/\d+ von \d+ eingerichtet/);
  await expectLayout(ada.page, 'Verwaltung Anmeldung');
  await ada.page.goto('/admin/members');
  await ada.page.getByRole('textbox').first().fill(NAME);
  await ada.page.getByRole('button', { name: new RegExp(NAME) }).first().click();
  await expect(ada.page.getByTestId('member-second')).toContainText('Authenticator-App');
  await ownerSql(`UPDATE session SET created_at = now(), idp_auth_at = NULL WHERE revoked_at IS NULL
                  AND member_id = (SELECT id FROM member WHERE email = 'ada.admin@example.org')`);
  await ada.page.getByTestId('member-second-reset').click();
  await expect(ada.page.getByTestId('member-second-confirm')).toContainText(NAME);
  await ada.page.getByTestId('member-second-yes').click();
  await expect(ada.page.getByTestId('member-second')).toContainText('Pflicht, noch nicht eingerichtet');
  await ada.page.context().close();

  const page = await freshPage(browser);
  await signIn(page); // wieder ohne, mit neuer Frist
  await expect(page.getByTestId('second-later')).toHaveText('Später, noch 7 Tage');
});
