/**
 * App-Konto selbst löschen (Migration 0050): eine eigens angelegte Person löscht ihr Konto, sieht nach der Anmeldung nur
 * „Konto wiederherstellen?“ und kommt erst mit der Bestätigung zurück. Anonymisiert wird dabei nichts.
 */
import { randomUUID } from 'node:crypto';

import { type Browser, expect, type Page, test } from '@playwright/test';

import { answer, fixtureId, gotoCalendar, holdToken, keepStandardDisplay, letCommandsPass, openApp, openOccurrence, ownerSql, PERSONAS, swapSession } from './helpers';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 30_000 });

const MAILPIT = process.env.CF_MAILPIT_URL ?? '';
const ID = randomUUID();
const LOST = 'Noch nicht gesendete Änderungen auf diesem Gerät wurden verworfen.';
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

async function expectHome(page: Page) {
  await expect
    .poll(async () => (await keepStandardDisplay(page), page.locator('[data-testid="nav-heute"]:visible').first().isVisible()), { timeout: 60_000 })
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
  await expectHome(page);
  await page.goto('/profil/konto-loeschen');
  await page.getByTestId('app-account-start').click();
  await expect(page.getByTestId('app-account-erase')).toBeChecked(); // Nachrichten löschen ist vorausgewählt
  await page.getByTestId('app-account-confirm').click();
  await expect(page.getByTestId('login-email')).toBeVisible();
  await expect(page.getByText(/Dein App-Konto ist gelöscht\. Bis /)).toBeVisible();

  await signIn(page);
  await expect(page.getByTestId('restore-account')).toBeVisible();
  await expect(page.getByTestId('restore-account')).not.toContainText(LOST);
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
  await expectHome(page);
  await page.context().close();
});

const COMMANDS = '**/api/v1/commands/commitment.set';
const given = async (occ: string, email: string) =>
  (await ownerSql<{ status: string }>('SELECT c.status FROM commitment c JOIN member m ON m.id = c.member_id WHERE c.occurrence_id = $1 AND m.email = $2', [occ, email]))[0]?.status;

test('Auf einem anderen Gerät gelöscht: Der offene Tab zeigt die Rückfrage, nach dem Wiederherstellen läuft er ohne Neuladen weiter', async ({ browser }) => {
  const page = await freshPage(browser);
  await signIn(page);
  await expectHome(page);
  await gotoCalendar(page);
  const occ = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, occ);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(COMMANDS, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByTestId('rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
  await ownerSql(`UPDATE member SET app_deletion_at = now() WHERE id = '${ID}'`);
  release();
  await expect(page.getByTestId('restore-account')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('restore-account')).toContainText(LOST);
  await letCommandsPass(page);

  await page.getByTestId('restore-confirm').click();
  await expectHome(page);
  await gotoCalendar(page);
  await expect(page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 }); // Daten waren gelöscht, der Sync holt sie neu
  await openOccurrence(page, occ);
  await page.getByTestId('rsvp-maybe').click();
  await expect.poll(() => given(occ, MAIL), { timeout: 30_000 }).toBe('maybe');
  await page.context().close();
});

test('Anmeldung in der Bedenkzeit im selben Browser: Ungesendetes der vorigen Person bleibt und geht mit ihr raus', async ({ browser }) => {
  const paula = await freshPage(browser);
  await signIn(paula);
  await expectHome(paula);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    const occ = await fixtureId(page, 'Vereinsabend');
    await openOccurrence(page, occ);
    await answer(page, 'declined');
    await expect.poll(() => given(occ, PERSONAS.mia), { timeout: 30_000 }).toBe('declined');
    await page.route(COMMANDS, (route) => route.abort());
    await page.getByTestId('rsvp-going').click();
    await expect(page.getByTestId('pending')).toBeVisible();

    await ownerSql(`UPDATE member SET app_deletion_at = now() WHERE id = '${ID}'`);
    await ctx.clearCookies();
    await ctx.addCookies(await paula.context().cookies());
    await letCommandsPass(page);
    await expect(page.getByTestId('restore-account')).toBeVisible({ timeout: 60_000 });
    expect(await given(occ, PERSONAS.mia)).toBe('declined');

    // Das Cookie gehört wieder Mia: „Wiederherstellen“ trifft Paula nicht, der Tab geht zurück zu Mia
    await swapSession(ctx, 'mia');
    await page.getByTestId('restore-confirm').click();
    await expect(page.getByTestId('restore-account')).toHaveCount(0, { timeout: 60_000 });
    expect(await deletedAt(ID)).not.toBeNull();
    await expect.poll(() => given(occ, PERSONAS.mia), { timeout: 60_000 }).toBe('going');
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await ctx.close();
    await paula.context().close();
  }
});

test('Ohne Netz aus der Bedenkzeit abgemeldet: Die Rückfrage kommt beim nächsten Start nicht wieder', async ({ browser }) => {
  await ownerSql(`UPDATE member SET app_deletion_at = now() WHERE id = '${ID}'`);
  const page = await freshPage(browser);
  try {
    await signIn(page);
    await expect(page.getByTestId('restore-account')).toBeVisible();
    await page.route('**/api/v1/auth/logout', (route) => route.abort());
    await page.getByTestId('restore-leave').click();
    await expect(page.getByTestId('login-email')).toBeVisible();
    await page.unroute('**/api/v1/auth/logout');
    await page.goto('/');
    await expect(page.getByTestId('login-email')).toBeVisible();
    await expect(page.getByTestId('restore-account')).toHaveCount(0);
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await page.context().close();
  }
});

test('App-Konto löschen mit Ungesendetem: Die Antwort kommt noch an, erst danach wird gelöscht', async ({ browser }) => {
  const page = await freshPage(browser);
  try {
    await signIn(page);
    await expectHome(page);
    await gotoCalendar(page);
    await openOccurrence(page, await fixtureId(page, 'Vereinsabend'));
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(COMMANDS, async (route) => {
      await held;
      await route.continue();
    });
    const order: string[] = [];
    page.on('response', (r) => void (r.url().includes('/commands/commitment.set') && order.push(`Antwort ${r.status()}`)));
    page.on('request', (r) => void (r.method() === 'POST' && r.url().endsWith('/me/app-deletion') && order.push('Löschen')));
    await page.getByTestId('rsvp-declined').click();
    await expect(page.getByTestId('pending')).toBeVisible();
    await page.getByTestId('nav-profil').click(); // ohne Neuladen, sonst ginge die Antwort beim Start raus
    await page.getByTestId('profile-delete-open').click();
    await page.getByTestId('app-account-start').click();
    await page.getByTestId('app-account-confirm').click();
    await page.waitForTimeout(1000);
    expect(order).toEqual([]);
    release();
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
    expect(order).toEqual(['Antwort 202', 'Löschen']);
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await page.context().close();
  }
});

const deletedAt = async (id: string) =>
  (await ownerSql<{ at: string | null }>('SELECT app_deletion_at AS at FROM member WHERE id = $1', [id]))[0]?.at ?? null;

test('Kommt Ungesendetes nicht an, fragt „App-Konto löschen“ vorher nach', async ({ browser }) => {
  const page = await freshPage(browser);
  try {
    await signIn(page);
    await expectHome(page);
    await gotoCalendar(page);
    const occ = await fixtureId(page, 'Vereinsabend');
    await openOccurrence(page, occ);
    await page.route(COMMANDS, (r) => r.abort());
    await page.getByTestId((await given(occ, MAIL)) === 'going' ? 'rsvp-maybe' : 'rsvp-going').click();
    await expect(page.getByTestId('pending')).toBeVisible();
    await page.getByTestId('nav-profil').click();
    await page.getByTestId('profile-delete-open').click();
    await page.getByTestId('app-account-start').click();
    await page.getByTestId('app-account-confirm').click();
    await expect(page.getByTestId('app-account-unsent')).toContainText('1 Änderung ', { timeout: 15_000 });
    expect(await deletedAt(ID)).toBeNull();
    await page.getByTestId('app-account-unsent-cancel').click();
    await expect(page.getByTestId('app-account-start')).toBeVisible();
    expect(await deletedAt(ID)).toBeNull();

    await page.getByTestId('app-account-start').click();
    await page.getByTestId('app-account-confirm').click();
    await page.getByTestId('app-account-unsent-delete').click({ timeout: 15_000 });
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
    expect(await deletedAt(ID)).not.toBeNull();
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await page.context().close();
  }
});

test('Der Tab zeigt noch Mia, das Cookie gehört Paula: „App-Konto löschen“ löscht niemanden', async ({ browser }) => {
  const paula = await freshPage(browser);
  await signIn(paula);
  await expectHome(paula);
  const { ctx, page } = await openApp(browser, 'mia');
  const [mia] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.mia]);
  try {
    await page.goto('/profil/konto-loeschen');
    await page.getByTestId('app-account-start').click();
    await expect(page.getByTestId('app-account-confirm')).toBeVisible();
    const release = await holdToken(page);
    await ctx.clearCookies();
    await ctx.addCookies(await paula.context().cookies());
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/me/app-deletion'));
    const reloaded = page.waitForEvent('load', { timeout: 60_000 });
    await page.getByTestId('app-account-confirm').click();
    const status = (await answered).status();
    release();
    expect(status).toBe(409);
    await reloaded; // der Tab wechselt zu Paula
    await expect(page.getByTestId('app-account-start')).toBeVisible({ timeout: 60_000 });
    expect([await deletedAt(ID), await deletedAt(mia.id)]).toEqual([null, null]);
  } finally {
    await ownerSql('UPDATE member SET app_deletion_at = NULL WHERE id = ANY($1)', [[ID, mia.id]]);
    await ctx.close();
    await paula.context().close();
  }
});

test('Paula löscht ihr App-Konto auf einem anderen Gerät, ihr Cookie steckt in Mias Browser: Mias Antwort bleibt', async ({ browser }) => {
  const paula = await freshPage(browser);
  await signIn(paula);
  await expectHome(paula);
  const phone = await freshPage(browser);
  await signIn(phone);
  await expectHome(phone);
  const { ctx, page } = await openApp(browser, 'mia');
  try {
    const occ = await fixtureId(page, 'Vereinsabend');
    await openOccurrence(page, occ);
    await answer(page, 'declined');
    await expect.poll(() => given(occ, PERSONAS.mia), { timeout: 30_000 }).toBe('declined');
    await page.route(COMMANDS, (route) => route.abort());
    await page.getByTestId('rsvp-going').click();
    await expect(page.getByTestId('pending')).toBeVisible();
    await ctx.clearCookies();
    await ctx.addCookies(await paula.context().cookies());
    const tab = await ctx.newPage(); // hier sieht der Browser, wem das Cookie gehört
    await tab.goto('/');
    await expectHome(tab);
    await tab.close();

    await phone.goto('/profil/konto-loeschen');
    await phone.getByTestId('app-account-start').click();
    await phone.getByTestId('app-account-confirm').click();
    await expect(phone.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
    await letCommandsPass(page);
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 60_000 });
    expect(await given(occ, PERSONAS.mia)).toBe('declined');

    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expect.poll(() => given(occ, PERSONAS.mia), { timeout: 60_000 }).toBe('going');
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await ctx.close();
    await phone.context().close();
    await paula.context().close();
  }
});

test('Jeder angemeldete Aufruf im Web nennt die Person, die der Tab zeigt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada', { width: 1280, height: 900 });
  const [ada] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.ada]);
  const named = new Set<string>();
  const missing = new Set<string>();
  // Ohne Anmeldung erreichbar, signierte Bild-Adressen oder (Token) die Frage, wem die Sitzung gehört
  const open = /\/api\/v1\/(auth\/(token|config|jwks)|manifest|branding\/|status|maintenance|files\/[^/]+\/raw)/;
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (!path.startsWith('/api/v1/') || open.test(path)) return;
    (r.headers()['x-cf-member'] === ada.id ? named : missing).add(`${r.method()} ${path}`);
  });
  const refuse = (url: string) =>
    page.route(url, (r) => r.fulfill({ status: 415, contentType: 'application/problem+json', body: JSON.stringify({ code: 'unsupported_type' }) }));
  await refuse('**/api/v1/files?**');
  await refuse('**/api/v1/admin/assets');
  const png = { name: 'bild.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };
  try {
    for (const path of ['/admin/mitglieder', '/admin/protokoll', '/admin/anmeldung', '/profil/geraete', '/profil/daten', '/profil/anmeldewege', '/profil/konto-loeschen']) {
      await page.goto(path);
      await expect(page.locator('[data-testid="nav-heute"]:visible')).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(1500); // Aufrufe der Seite; „networkidle“ gibt es wegen des Syncs nicht
    }
    await page.goto('/admin/verein');
    await page.getByTestId('club-tab-look').click({ timeout: 60_000 });
    await expect(page.getByTestId('brand-logos')).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('brand-logos').locator('input[type=file]').first().setInputFiles(png);
    await expect.poll(() => named.has('POST /api/v1/admin/assets')).toBe(true);
    await page.goto('/profil/bearbeiten');
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('profile-photo-upload').click();
    await (await chooser).setFiles(png);
    await page.getByTestId('image-crop-done').click({ timeout: 30_000 });
    await expect.poll(() => named.has('POST /api/v1/files'), { timeout: 30_000 }).toBe(true);
    expect([...missing]).toEqual([]);
    expect(named.size).toBeGreaterThan(6);
  } finally {
    await ctx.close();
  }
});

/** Antwort, die nicht rausgeht */
async function unsentAnswer(page: Page) {
  await gotoCalendar(page);
  const occ = await fixtureId(page, 'Vereinsabend');
  await openOccurrence(page, occ);
  await page.route(COMMANDS, (r) => r.abort());
  await page.getByTestId((await given(occ, MAIL)) === 'going' ? 'rsvp-maybe' : 'rsvp-going').click();
  await expect(page.getByTestId('pending')).toBeVisible();
}

test('Gesperrt mit Ungesendetem: Der Hinweis sagt einmal, dass es verworfen wurde', async ({ browser }) => {
  const page = await freshPage(browser);
  try {
    await signIn(page);
    await expectHome(page);
    await unsentAnswer(page);
    await ownerSql(`UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Test' WHERE id = '${ID}'`);
    await letCommandsPass(page);
    await expect(page.getByText(LOST)).toBeVisible({ timeout: 60_000 }); // die Sperre beendet die Sitzung: Login
    await signIn(page);
    await expect(page.getByTestId('blocked-account')).toContainText(LOST, { timeout: 60_000 });
    await page.reload();
    await expect(page.getByTestId('blocked-account')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('blocked-account')).not.toContainText(LOST);
  } finally {
    await ownerSql(`UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = '${ID}'`);
    await page.context().close();
  }
});

test('Sitzung beendet mit Ungesendetem: Der Login sagt es; Mia sieht danach nichts davon, Paula in der Bedenkzeit schon', async ({ browser }) => {
  const page = await freshPage(browser);
  const ctx = page.context();
  try {
    await signIn(page);
    await expectHome(page);
    await unsentAnswer(page);
    await ownerSql(`UPDATE session SET revoked_at = now(), revoked_reason = 'test' WHERE member_id = '${ID}' AND revoked_at IS NULL`);
    await letCommandsPass(page);
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(LOST)).toBeVisible();

    await swapSession(ctx, 'mia');
    await page.goto('/');
    await expectHome(page);
    await expect(page.getByText(LOST)).toHaveCount(0);

    await ctx.clearCookies();
    await page.goto('/');
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(LOST)).toHaveCount(0); // Mia hat nichts verloren
    await ownerSql(`UPDATE member SET app_deletion_at = now() WHERE id = '${ID}'`);
    await signIn(page);
    await expect(page.getByTestId('restore-account')).toContainText(LOST, { timeout: 60_000 });
    expect(await page.evaluate(() => sessionStorage.getItem('cf-unsent-lost'))).toBeNull();
  } finally {
    await ownerSql(`UPDATE member SET app_deletion_at = NULL WHERE id = '${ID}'`);
    await ctx.close();
  }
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
