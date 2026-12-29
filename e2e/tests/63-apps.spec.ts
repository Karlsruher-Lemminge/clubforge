/**
 * Apps, die sich über clubforge anmelden (docs/apps): eintragen, freigeben, öffnen, Hinweis, Rolle, Austritt aus der
 * Freigabe, abmelden. Die App ist das Beispiel aus docs/apps/beispiele (Dienst `beispiel-app`, .github/ci/compose.ci.yaml):
 * So ist auch die Anleitung geprüft. Nur hier zu sehen: Die CSP lässt die Weiterleitung nach dem Hinweis zu, und nach der
 * Anmeldung geht es zur App weiter.
 */
import { createHash } from 'node:crypto';

import { expect, type Page, test } from '@playwright/test';

import { expectLayout, loginMail, openApp, ownerSql, PERSONAS } from './helpers';

const APP = process.env.CF_EXAMPLE_APP_URL ?? '';
const ORIGIN = process.env.CF_BASE_URL!;

test.describe.configure({ timeout: 240_000 });
test.skip(!APP, 'braucht den Dienst beispiel-app aus compose.ci.yaml');

async function mailCode(page: Page, email: string) {
  const since = Date.now();
  await page.getByTestId('login-email').click();
  await page.getByTestId('login-email-input').fill(email);
  await page.getByTestId('login-email-send').click();
  const code = /\b(\d{6})\b/.exec(await loginMail(email, since))![1];
  await page.getByTestId('login-code-input').fill(code);
  await page.getByTestId('login-code-submit').click();
}

test('App: eintragen, freigeben, anmelden, Rolle geben, Zugang verlieren', async ({ browser }) => {
  const before = await ownerSql<{ value: Record<string, unknown> }>("SELECT value FROM club_setting WHERE key = 'modules'");
  await ownerSql('DELETE FROM login_attempt');
  await ownerSql("DELETE FROM oidc_app WHERE name = 'Vereinskasse'");
  await ownerSql(
    `INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', '{"apps": true, "personal_api": true}')
     ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value, updated_at = now()`,
  );
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: ORIGIN });
  const page = await ctx.newPage();
  const a = await openApp(browser, 'ada');
  const m = await openApp(browser, 'mia');
  const admin = a.page;
  try {
    // Eintragen: Der Server prüft die Adressen und zeigt das Geheimnis einmal
    await admin.goto('/admin/apps');
    await expect(admin.getByTestId('app-add')).toBeVisible();
    await admin.getByTestId('app-add').click();
    await admin.getByTestId('app-name').fill('Vereinskasse');
    await admin.getByTestId('app-description').fill('Auslagen einreichen');
    await admin.getByTestId('app-icon-wallet').click();
    await admin.getByTestId('app-start').fill('http://kasse.example.net/');
    await admin.getByTestId('app-redirects').fill(`${APP}/login/zurueck`);
    await admin.getByTestId('app-logouts').fill(`${APP}/`);
    await admin.getByTestId('app-backchannel').fill(`${APP}/abgemeldet`);
    await admin.getByTestId('app-claim-name').click();
    await admin.getByTestId('app-claim-roles').click();
    await expectLayout(admin, 'Verwaltung › Apps, neue App');
    await admin.getByTestId('app-save').click();
    await expect(admin.getByTestId('admin-error')).toContainText('https://');
    await admin.getByTestId('app-start').fill(`${APP}/login`);
    await admin.getByTestId('app-save').click();
    await expect(admin.getByTestId('secret-value')).toContainText(/^cfs_/);
    await admin.getByTestId('secret-done').click();
    const [{ id }] = await ownerSql<{ id: string }>("SELECT id FROM oidc_app WHERE name = 'Vereinskasse'");
    const panel = admin.getByTestId(`admin-app-${id}`);
    await expect(panel).toContainText('für niemanden freigegeben');
    await expect(admin.getByTestId(`admin-app-${id}-issuer`)).toHaveText(`${ORIGIN}/api/v1/oidc`);
    // Die Beispiel-App läuft schon, mit festen Zugangsdaten
    await ownerSql('UPDATE oidc_app SET client_id = $1, secret_hash = $2 WHERE id = $3', ['app-e2e', createHash('sha256').update('cfs_e2e').digest('hex'), id]);

    // Noch ohne Freigabe: nicht im Menü
    await Promise.all([m.page.waitForResponse((r) => r.url().endsWith('/api/v1/me/apps') && r.ok()), m.page.goto('/profile/apps')]);
    await expect(m.page.getByTestId('apps')).toBeVisible();
    await expect(m.page.getByTestId(`app-${id}`)).toHaveCount(0);
    await admin.getByTestId(`admin-app-${id}-access-edit`).click();
    await admin.getByTestId(`admin-app-${id}-access-picker-everyone`).click();
    await admin.getByTestId('app-save').click();
    await expect(admin.getByTestId('admin-done')).toHaveText('App gespeichert');
    await expect(panel).not.toContainText('für niemanden freigegeben');
    await admin.screenshot({ path: 'reports/apps-verwaltung.png', fullPage: true });

    // Menü: Ich › Apps, öffnet in einem neuen Tab
    await m.page.goto('/profile');
    await m.page.getByTestId('profile-apps-open').click();
    await expect(m.page.getByTestId(`app-${id}`)).toContainText('Auslagen einreichen');
    await expect(m.page.getByTestId(`app-${id}-learns`)).toHaveText('Erfährt über dich: Name, Rollen in dieser App');
    await expectLayout(m.page, 'Ich › Apps');
    await m.page.screenshot({ path: 'reports/apps-menue.png', fullPage: true });
    const opened = m.page.context().waitForEvent('page');
    await m.page.getByTestId(`app-${id}-open`).click();
    const tab = await opened;
    // schon bei clubforge angemeldet: gleich der Hinweis, abbrechen gibt nichts heraus
    await expect(tab.locator('#oidc-facts')).toContainText('Mia');
    await tab.locator('#oidc-cancel').click();
    await expect(tab.locator('#error')).toContainText('access_denied');
    await tab.close();

    // Von der App aus, abgemeldet: erst die Anmeldung, dann der Hinweis, dann zurück zur App
    await page.goto(APP);
    await page.locator('#login').click();
    await expect(page).toHaveURL(/\/login\?next=/);
    await expect(page.getByTestId('login-error')).toHaveCount(0);
    // Die App verlangt keine neue Anmeldung: Der Anbieter soll nicht neu fragen
    const start = page.waitForRequest((r) => r.url().includes('/api/v1/auth/oidc/'));
    await page.route('**/api/v1/auth/oidc/**', (r) => r.abort());
    await page.getByTestId('login-zitadel').click();
    const sent = new URL((await start).url()).searchParams;
    expect([sent.get('fresh'), sent.get('next')]).toEqual([null, '/api/v1/oidc/authorize']);
    await page.unroute('**/api/v1/auth/oidc/**');
    await page.goto(`${APP}/login`);
    await mailCode(page, PERSONAS.mia);
    await expect(page.locator('#oidc-facts')).toContainText('Mia', { timeout: 60_000 });
    await expect(page.locator('#oidc-facts')).not.toContainText('@');
    await expectLayout(page, 'Hinweis vor der ersten Anmeldung bei einer App');
    await page.screenshot({ path: 'reports/apps-hinweis.png', fullPage: true });
    await page.locator('#oidc-continue').click();
    await expect(page.locator('#me')).toContainText('darf nur einreichen');

    // Eine Rolle gilt ab der nächsten Anmeldung, und die geht ohne Halt
    await admin.getByTestId('app-role-key').fill('kasse');
    await admin.getByTestId('app-role-label').fill('Kassenwart');
    await admin.getByTestId('app-role-add').click();
    await admin.getByTestId('app-role-kasse-access-edit').click();
    await admin.getByTestId('app-role-kasse-access-picker-everyone').click();
    // Ein „Speichern“ für alles: Angaben und Freigabe zusammen
    await admin.getByTestId('app-description').fill('Auslagen einreichen und auszahlen');
    await expect(admin.getByTestId('app-unsaved')).toBeVisible();
    await admin.getByTestId('app-save').click();
    await expect(admin.getByTestId('app-unsaved')).toHaveCount(0);
    expect(await ownerSql('SELECT description FROM oidc_app WHERE id = $1', [id])).toEqual([{ description: 'Auslagen einreichen und auszahlen' }]);
    await expectLayout(admin, 'Verwaltung › Apps, Rollen');
    await page.goto(`${APP}/login`);
    await expect(page.locator('#me')).toContainText('darf auszahlen');

    // Im Namen der Person: Die Verwaltung legt fest, was höchstens geht, die Person erlaubt es und beendet es wieder
    await admin.getByTestId('app-right-read').click();
    await expectLayout(admin, 'Verwaltung › Apps, Rechte im Namen der Person');
    await admin.getByTestId('app-save').click();
    await expect(admin.getByTestId('admin-done')).toHaveText('App gespeichert');
    const ask = new URLSearchParams({
      client_id: 'app-e2e', redirect_uri: `${APP}/login/zurueck`, response_type: 'code', scope: 'openid api:read api:write', state: 'e2e',
      nonce: 'e2e', code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256',
    });
    await page.goto(`${ORIGIN}/api/v1/oidc/authorize?${ask}`);
    await expect(page.locator('#oidc-rights')).toContainText('Lesen');
    await expect(page.locator('#oidc-rights')).not.toContainText('Schreiben');
    await expectLayout(page, 'Zustimmung: App handelt im Namen der Person');
    await page.screenshot({ path: 'reports/apps-zustimmung.png', fullPage: true });
    await page.waitForTimeout(1500); // zu schnelle Klicks zählen nicht
    // Den Rücksprung zeigt nur die Anfrage: Die Beispiel-App kennt diesen `state` nicht
    const returned = page.waitForRequest((r) => r.url().startsWith(`${APP}/login/zurueck`));
    await page.locator('#oidc-allow').click();
    expect(new URL((await returned).url()).searchParams.get('code')).toBeTruthy();
    await m.page.goto('/profile/apps');
    await expect(m.page.getByTestId(`app-${id}-may`)).toHaveText('Darf in deinem Namen: Lesen');
    await expectLayout(m.page, 'Ich › Apps mit Zugriff');
    await m.page.screenshot({ path: 'reports/apps-zugriff.png', fullPage: true });
    await m.page.getByTestId(`app-${id}-end`).click();
    await m.page.getByTestId(`app-${id}-end-confirm`).click();
    await expect(m.page.getByTestId(`app-${id}-may`)).toHaveCount(0);

    // Freigabe weg: Der Worker meldet die Person bei der App ab, ohne dass sie etwas tut
    await admin.getByTestId(`admin-app-${id}-access-edit`).click();
    await admin.getByTestId(`admin-app-${id}-access-picker-selection`).click();
    await admin.getByTestId('app-save').click();
    await expect(panel).toContainText('für niemanden freigegeben');
    await expect(async () => {
      await page.goto(APP);
      await expect(page.locator('#out')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.locator('#login').click();
    await expect(page.locator('body')).toContainText('nicht für dich freigegeben');
    await expectLayout(page, 'App nicht freigegeben');

    // Wieder frei, anmelden und aus der App heraus überall abmelden
    await admin.getByTestId(`admin-app-${id}-access-edit`).click();
    await admin.getByTestId(`admin-app-${id}-access-picker-everyone`).click();
    await admin.getByTestId('app-save').click();
    await expect(panel).not.toContainText('für niemanden freigegeben');
    await page.goto(`${APP}/login`);
    await expect(page.locator('#me')).toBeVisible();
    await page.locator('#logout').click();
    await expect(page.locator('#oidc-back')).toBeVisible();
    await expectLayout(page, 'Abmelden aus einer App');
    await page.locator('#oidc-logout').click();
    await expect(page.locator('#out')).toBeVisible();
    await page.locator('#login').click();
    await expect(page).toHaveURL(/\/login\?next=/);

    // Löschen
    await admin.getByTestId(`admin-app-${id}-delete`).click();
    await admin.getByTestId(`admin-app-${id}-delete-confirm`).click();
    await expect(panel).toHaveCount(0);
  } finally {
    if (before.length) await ownerSql("UPDATE club_setting SET value = $1, updated_at = now() WHERE key = 'modules'", [before[0].value]);
    else await ownerSql("DELETE FROM club_setting WHERE key = 'modules'");
    await ownerSql("DELETE FROM oidc_app WHERE client_id = 'app-e2e' OR name = 'Vereinskasse'");
    await ctx.close();
    await a.ctx.close();
    await m.ctx.close();
  }
});
