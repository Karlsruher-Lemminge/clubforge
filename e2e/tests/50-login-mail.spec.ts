/**
 * Anmeldung per Mail (SPEC-anmeldung § 4): Code aus der Mail in der App eingeben, Link aus der Mail im Browser bestätigen,
 * unbekannte Adresse bekommt dieselbe Antwort und keine Mail. Die Mails fängt Mailpit ab (deploy/compose.yaml).
 */
import { type Browser, expect, type Page, test } from '@playwright/test';

import { keepStandardDisplay, ownerSql, PERSONAS } from './helpers';

test.describe.configure({ timeout: 180_000 });

// Grenzen je Adresse (3 in 15 min, 10 am Tag) gelten auch für die Testpersonen: wiederholte Läufe fangen neu an
test.beforeAll(async () => {
  await ownerSql('DELETE FROM login_attempt');
});

const MAILPIT = process.env.CF_MAILPIT_URL ?? '';

interface MailSummary {
  ID: string;
  Created: string;
}

/** Text der neuesten Anmelde-Mail an `to`, die nach `since` eingegangen ist. */
async function loginMail(to: string, since: number, timeout = 60_000): Promise<string> {
  expect(MAILPIT, 'CF_MAILPIT_URL fehlt (Mailpit gehört zum Testsystem, deploy/compose.yaml)').not.toBe('');
  const query = encodeURIComponent(`subject:"Dein Anmelde-Link" to:${to}`);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${query}`);
    const { messages } = (await res.json()) as { messages: MailSummary[] };
    const fresh = messages.find((m) => Date.parse(m.Created) >= since - 1000);
    if (fresh) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${fresh.ID}`)).json()) as { Text: string };
      return msg.Text;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Keine Anmelde-Mail an ${to} in Mailpit`);
}

async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: process.env.CF_BASE_URL });
  return ctx.newPage();
}

async function requestMail(page: Page, email: string) {
  await page.goto('/');
  await page.getByTestId('login-email').click();
  await page.getByTestId('login-email-input').fill(email);
  await page.getByTestId('login-email-send').click();
  await expect(page.getByTestId('login-email-sent')).toBeVisible({ timeout: 30_000 });
}

async function expectCalendar(page: Page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await page.getByTestId('calendar').isVisible().catch(() => false)) return;
    await keepStandardDisplay(page);
    await page.waitForTimeout(500);
  }
  await expect(page.getByTestId('calendar')).toBeVisible();
}

test('Code aus der Mail: Anmeldung ohne Passwort', async ({ browser }) => {
  const page = await freshPage(browser);
  const since = Date.now();
  await requestMail(page, PERSONAS.mia);
  const code = /\b(\d{6})\b/.exec(await loginMail(PERSONAS.mia, since))![1];
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
  await expectCalendar(page);
  const me = (await (await page.request.get('/api/v1/auth/token')).json()) as { member_id: string };
  expect(me.member_id).toBeTruthy();
  await page.context().close();
});

test('Link aus der Mail: Bestätigungsseite, erst der Knopf meldet an', async ({ browser }) => {
  const page = await freshPage(browser);
  const since = Date.now();
  await requestMail(page, PERSONAS.pia);
  const link = /https?:\/\/\S+\/api\/v1\/auth\/email\/link\?t=[A-Za-z0-9_-]+/.exec(await loginMail(PERSONAS.pia, since))![0];
  // Mailprogramme rufen Links vorab ab: GET zeigt nur die Bestätigung und verbraucht den Link nicht
  const path = new URL(link).pathname + new URL(link).search;
  expect((await page.request.get(path)).status()).toBe(200);
  await page.goto(path);
  await page.locator('#login-confirm').click();
  await expectCalendar(page);
  await page.context().close();
});

test('Unbekannte Adresse: dieselbe Antwort, keine Mail', async ({ browser }) => {
  const page = await freshPage(browser);
  const unknown = `niemand-${Date.now()}@example.org`;
  await requestMail(page, unknown);
  await expect(page.getByTestId('login-code-input')).toBeVisible();
  await page.waitForTimeout(2000);
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${unknown}`)}`);
  expect(((await res.json()) as { messages: unknown[] }).messages).toHaveLength(0);
  await page.context().close();
});

test('Abmelden und wieder anmelden: keine zweite Begrüßung', async ({ browser }) => {
  // Befund vom Testsystem: Erst per Code angemeldet und abgemeldet, dann per Link aus der Mail in einem neuen Tab wieder
  // angemeldet (der abgemeldete Tab bleibt offen): Die erledigte Einführung kam noch einmal
  const page = await freshPage(browser);
  let since = Date.now();
  await requestMail(page, PERSONAS.tom);
  const code = /\b(\d{6})\b/.exec(await loginMail(PERSONAS.tom, since))![1];
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
  await expectCalendar(page);
  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-logout').click();
  await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });

  since = Date.now();
  await requestMail(page, PERSONAS.tom);
  const link = /https?:\/\/\S+\/api\/v1\/auth\/email\/link\?t=[A-Za-z0-9_-]+/.exec(await loginMail(PERSONAS.tom, since))![0];
  const tab = await page.context().newPage();
  await tab.goto(new URL(link).pathname + new URL(link).search);
  await tab.locator('#login-confirm').click();
  await expectCalendar(tab);
  await tab.waitForTimeout(3000);
  await expect(tab).not.toHaveURL(/willkommen/);
  await page.context().close();
});

test('Sitzungs-Cookie: neuer Name, altes wird umgeschrieben, Abmelden löscht beide', async ({ browser }) => {
  // Im echten Browser, weil er Zeilen für `__Host-` ohne Secure, Path=/ oder mit Domain still verwirft (auch beim Löschen)
  const page = await freshPage(browser);
  const ctx = page.context();
  const session = async () => (await ctx.cookies()).filter((c) => c.name.endsWith('cf_session')).map((c) => ({ name: c.name, value: c.value }));
  const since = Date.now();
  await requestMail(page, PERSONAS.ole);
  const code = /\b(\d{6})\b/.exec(await loginMail(PERSONAS.ole, since))![1];
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
  await expectCalendar(page);
  const [first, ...rest] = await session();
  expect(first.name).toBe('__Host-cf_session');
  expect(rest).toEqual([]);

  // Browser mit der Sitzung aus 0.7: bleibt angemeldet und bekommt den neuen Namen
  await ctx.clearCookies({ name: '__Host-cf_session' });
  await ctx.addCookies([{ name: 'cf_session', value: first.value, url: process.env.CF_BASE_URL!, httpOnly: true, secure: true, sameSite: 'Lax' }]);
  await page.reload();
  await expectCalendar(page);
  await expect.poll(session).toEqual([first]);

  await page.getByTestId('nav-profil').click();
  await page.getByTestId('profile-logout').click();
  await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
  expect(await session()).toEqual([]);
  await ctx.close();
});
