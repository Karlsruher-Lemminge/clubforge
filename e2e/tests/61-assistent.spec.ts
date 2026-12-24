/**
 * Assistent über die Anmeldeseite verbinden (Entwurf 0.9 § 6): anmelden, zustimmen, zurück zum Assistenten, benutzen,
 * trennen. Was nur ein echter Browser zeigt: Die CSP lässt die Weiterleitung nach dem Formular zu, und nach der Anmeldung
 * geht es zur Zustimmung zurück. Den Assistenten spielt der Dienst `assistent` (.github/ci/compose.ci.yaml).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { expect, type Page, test } from '@playwright/test';

import { expectLayout, loginMail, openApp, ownerSql, PERSONAS } from './helpers';

const CLIENT = process.env.CF_ASSISTANT_URL ?? '';
const CALLBACK = 'https://assistent.example.org/callback';
const ORIGIN = process.env.CF_BASE_URL!;
const verifier = randomBytes(32).toString('base64url');

const authorizeUrl = (redirect: string) =>
  `/api/v1/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: redirect,
    state: 'e2e state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${ORIGIN}/mcp`,
    scope: 'read write people publish',
  })}`;

/** Stimmt zu und liefert die Felder der Rückleitung. */
async function allow(page: Page, redirect: string): Promise<URLSearchParams> {
  const back = page.waitForRequest((r) => r.url().startsWith(`${redirect}?`));
  await page.locator('#oauth-allow').click();
  return new URL((await back).url()).searchParams;
}

async function connect(page: Page, got: URLSearchParams, redirect: string) {
  expect([got.get('state'), got.get('iss')]).toEqual(['e2e state', ORIGIN]);
  const res = await page.request.post('/api/v1/oauth/token', {
    form: { grant_type: 'authorization_code', code: got.get('code')!, client_id: CLIENT, redirect_uri: redirect, code_verifier: verifier, resource: `${ORIGIN}/mcp` },
  });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as { access_token: string; refresh_token: string; scope: string };
}

const list = (page: Page, token: string) =>
  page.request.post('/mcp', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });

test.describe.configure({ timeout: 240_000 });
test.skip(!CLIENT, 'braucht den Dienst assistent aus compose.ci.yaml');

test('Assistent: anmelden, zustimmen, benutzen und trennen', async ({ browser }) => {
  const before = await ownerSql<{ value: Record<string, unknown> }>("SELECT value FROM club_setting WHERE key = 'modules'");
  await ownerSql('DELETE FROM login_attempt');
  await ownerSql(
    `INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', '{"personal_api": true}')
     ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value, updated_at = now()`,
  );
  await ownerSql(`INSERT INTO access_grant (id, target, subject_type) VALUES (gen_random_uuid(), 'personal:write', 'club_admins')`);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', baseURL: ORIGIN });
  const page = await ctx.newPage();
  const a = await openApp(browser, 'ada');
  try {
    // Nicht zugelassen: Seite statt Anmeldung. Danach trägt eine Vereins-Admin den Server ein
    await page.goto(authorizeUrl(CALLBACK));
    await expect(page.getByRole('heading', { name: 'Assistent nicht zugelassen' })).toBeVisible();
    await a.page.goto('/admin/programme');
    await expect(a.page.getByTestId('host-claude.ai')).toBeVisible();
    await a.page.getByTestId('host-new').fill('https://assistent.example.org');
    await expect(a.page.getByTestId('host-add')).toBeDisabled();
    await a.page.getByTestId('host-new').fill('Assistent.example.org');
    await a.page.getByTestId('host-add').click();
    await expect(a.page.getByTestId('host-assistent.example.org')).toBeVisible();
    await expect(a.page.getByTestId('host-claude.ai')).toBeVisible();
    await a.page.getByTestId('programs-local').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Programme auf dem eigenen Gerät sind zugelassen');
    await expectLayout(a.page, 'Verwaltung › Zugriff für Programme, Assistenten');

    // Abgemeldet: erst die Anmeldung (Code aus der Mail), dann von selbst zurück zur Zustimmung
    await page.goto(authorizeUrl(CALLBACK));
    await expect(page).toHaveURL(/\/anmelden\?next=/);
    const since = Date.now();
    await page.getByTestId('login-email').click();
    await page.getByTestId('login-email-input').fill(PERSONAS.ada);
    await page.getByTestId('login-email-send').click();
    const code = /\b(\d{6})\b/.exec(await loginMail(PERSONAS.ada, since))![1];
    await page.getByTestId('login-code-input').fill(code);
    await page.getByTestId('login-code-submit').click();
    await expect(page.locator('#oauth-facts')).toContainText('assistent.example.org', { timeout: 60_000 });
    await expect(page.locator('#oauth-right-read')).toBeChecked();
    await expect(page.locator('#oauth-right-write')).not.toBeChecked();
    await expect(page.locator('#oauth-right-people')).toHaveCount(0); // nicht freigegeben
    await expect(page.locator('#oauth-local')).toHaveCount(0);
    await expect(page.locator('#oauth-allow')).toBeVisible();
    await expectLayout(page, 'Zustimmung für einen Assistenten');
    await page.screenshot({ path: 'reports/oauth-zustimmung.png', fullPage: true });

    const t = await connect(page, await allow(page, CALLBACK), CALLBACK);
    expect(t.scope).toBe('read');
    const tools = (await (await list(page, t.access_token)).json()).result.tools.map((x: { name: string }) => x.name);
    expect(tools).toContain('my_agenda');
    expect(tools).not.toContain('create_event');

    // Programm auf dem eigenen Gerät: Warnung, und die Weiterleitung kommt an einem beliebigen Port an
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(req.url ?? '');
      res.end('ok');
    });
    await new Promise<void>((done) => server.listen(0, 'localhost', done));
    const local = `http://localhost:${(server.address() as AddressInfo).port}/callback`;
    try {
      await page.goto(authorizeUrl(local));
      await expect(page.locator('#oauth-local')).toBeVisible();
      await connect(page, await allow(page, local), local);
      await expect.poll(() => seen.some((u) => u.startsWith('/callback?code='))).toBe(true);
    } finally {
      server.close();
    }

    // Ablehnen geht sofort und nennt keinen Code
    await page.goto(authorizeUrl(CALLBACK));
    const denied = page.waitForRequest((r) => r.url().startsWith(`${CALLBACK}?`));
    await page.locator('#oauth-deny').click();
    expect(new URL((await denied).url()).searchParams.get('error')).toBe('access_denied');

    // Sitzung weg, die Person ist auf dem Gerät aber noch bekannt: Anmeldung statt Kreislauf mit der Zustimmungsseite
    await ctx.clearCookies();
    let asked = 0;
    page.on('request', (r) => {
      if (r.isNavigationRequest() && new URL(r.url()).pathname === '/api/v1/oauth/authorize') asked += 1;
    });
    await page.goto(authorizeUrl(CALLBACK));
    await expect(page.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
    expect(asked).toBe(1);

    // Ich: beide Verbindungen stehen da, getrennt gilt sofort
    await a.page.goto('/profil/programme');
    const rows = a.page.getByTestId('programs-connections').locator('[data-testid^="connection-"]', { hasText: 'Testassistent' });
    await expect(rows).toHaveCount(2);
    await expect(a.page.getByTestId('programs-mcp-url')).toContainText(`${ORIGIN}/mcp`);
    await expectLayout(a.page, 'Ich › Zugriff für Programme, Assistenten');
    await rows.last().locator('[data-testid$="-disconnect"]').click();
    await rows.last().locator('[data-testid$="-disconnect-confirm"]').click();
    await expect(rows).toHaveCount(1);
    expect((await list(page, t.access_token)).status()).toBe(401);
    // Verwaltung: die übrige beendet ein Admin
    await a.page.goto('/admin/programme');
    const row = a.page.getByTestId('programs-admin-connections').locator('[data-testid^="admin-connection-"]', { hasText: 'Testassistent' }).first();
    await row.locator('[data-testid$="-disconnect"]').click();
    await row.locator('[data-testid$="-disconnect-confirm"]').click();
    await expect(row).toHaveCount(0);
  } finally {
    if (before.length) await ownerSql("UPDATE club_setting SET value = $1, updated_at = now() WHERE key = 'modules'", [before[0].value]);
    else await ownerSql("DELETE FROM club_setting WHERE key = 'modules'");
    await ownerSql("DELETE FROM access_grant WHERE target = 'personal:write'");
    await ownerSql("DELETE FROM club_setting WHERE key = 'personal_api'");
    await ownerSql("DELETE FROM oauth_code WHERE client_name = 'Testassistent'");
    await ownerSql("DELETE FROM oauth_connection WHERE client_name = 'Testassistent'");
    await ownerSql("DELETE FROM audit_log WHERE action LIKE 'assistant.%' AND at > now() - interval '10 minutes'");
    await ownerSql("DELETE FROM notification_delivery WHERE rule_key = 'assistant_connected' AND created_at > now() - interval '10 minutes'");
    await ownerSql("DELETE FROM notification WHERE type = 'assistant_connected' AND created_at > now() - interval '10 minutes'");
    await ctx.close();
    await a.ctx.close();
  }
});
