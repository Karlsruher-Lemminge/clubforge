import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS, viaClub } from './helpers';

/** Meldet auf der gerade offenen Seite erneut an; Zitadel fragt je nach eigener Sitzung nach Name und Passwort. */
async function signInAgain(page: Page, panel = 'key-sign-in', next = 'key-new') {
  await page.getByTestId(panel).getByTestId('login-zitadel').click();
  const form = page.getByTestId(next);
  for (let i = 0; i < 120 && !(await form.isVisible().catch(() => false)); i++) {
    const name = page.getByRole('textbox', { name: 'Loginname' });
    const pw = page.locator('input[type="password"]');
    if (await name.isVisible().catch(() => false)) await name.fill(PERSONAS.ada, { timeout: 5000 }).catch(() => undefined);
    else if (await pw.isVisible().catch(() => false)) await pw.fill(process.env.CF_TEST_PASSWORD!, { timeout: 5000 }).catch(() => undefined);
    await page.getByRole('button', { name: 'Weiter', exact: true }).click({ timeout: 1000 }).catch(() => undefined);
    await page.waitForTimeout(500);
  }
  await expect(form).toBeVisible();
}

test('Zugriff für Programme: Modul an, neu anmelden, Key anlegen, benutzen und widerrufen', async ({ browser }) => {
  const before = await ownerSql<{ value: Record<string, unknown> }>("SELECT value FROM club_setting WHERE key = 'modules'");
  const a = await openApp(browser, 'ada');
  const name = `E2E Skript ${Date.now()}`;
  try {
    await viaClub(a.page, 'club-admin');
    await expect(a.page.getByTestId('admin-module')).toBeVisible();
    await expect(a.page.getByTestId('admin-programs')).toHaveCount(0);
    await ownerSql(
      `INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', '{"personal_api": true}')
       ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value, updated_at = now()`,
    );
    await a.page.getByTestId('admin-programs').click({ timeout: 60_000 });
    // Verwaltung: am Anfang lesen nur Vereins-Admins
    await expect(a.page.getByTestId('grant-read-picker-summary')).toHaveText('Nutzen dürfen es: Vereins-Admins');
    await expect(a.page.getByTestId('grant-write-save')).toHaveCount(0);
    await a.page.getByTestId('grant-people-edit').click();
    await a.page.getByTestId('grant-people-picker-everyone').click();
    await a.page.getByTestId('grant-people-save').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Freigabe gespeichert');
    await expectLayout(a.page, 'Verwaltung › Zugriff für Programme');

    // Eine alte Anmeldung genügt nicht; nach der neuen geht es auf derselben Seite weiter
    await ownerSql("UPDATE session SET created_at = now() - interval '1 hour' WHERE member_id = (SELECT id FROM member WHERE email = $1)", [PERSONAS.ada]);
    await a.page.goto('/profil/programme');
    await signInAgain(a.page);
    await expect(a.page).toHaveURL(/\/profil\/programme/);

    await a.page.getByTestId('key-name').fill(name);
    await expect(a.page.getByTestId('key-create')).toBeDisabled(); // noch kein Recht gewählt
    await a.page.getByTestId('key-right-read').click();
    await expect(a.page.getByTestId('key-right-write')).toHaveCount(0); // nicht freigegeben
    await expectLayout(a.page, 'Ich › Zugriff für Programme');
    await a.page.getByTestId('key-create').click();
    const key = (await a.page.getByTestId('token-value').innerText()).trim();
    expect(key).toMatch(/^cfk_/);

    const call = (path: string) => a.page.request.get(path, { headers: { Authorization: `Bearer ${key}` } });
    const agenda = await call('/api/v1/personal/my_agenda');
    expect(agenda.status(), await agenda.text()).toBe(200);
    expect((await call('/api/v1/personal/search_members?query=an')).status()).toBe(403);
    expect((await a.page.request.post('/api/v1/personal/create_news_draft', { headers: { Authorization: `Bearer ${key}` }, data: { title: name } })).status()).toBe(403);

    // Mit „Schreiben“: Entwurf anlegen, im Audit-Log steht der Name des Keys
    await ownerSql("UPDATE personal_key SET rights = '{read,write}' WHERE name = $1", [name]);
    await ownerSql(`INSERT INTO access_grant (id, target, subject_type) VALUES (gen_random_uuid(), 'personal:write', 'club_admins')`);
    const draft = await a.page.request.post('/api/v1/personal/create_news_draft', { headers: { Authorization: `Bearer ${key}` }, data: { title: name } });
    expect(draft.status(), await draft.text()).toBe(200);
    await a.page.goto('/admin/protokoll');
    await expect(a.page.getByText('Änderung über ein Programm').first()).toBeVisible();
    await a.page.goto('/profil/programme');

    // Assistent über MCP, durch Caddy: nur eigene Rechte, und nur solange der Verein ihn zulässt
    const mcp = (headers: Record<string, string> = {}) =>
      a.page.request.post('/mcp', {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', ...headers },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
    const listed = await mcp();
    expect(listed.status(), await listed.text()).toBe(200);
    const tools = (await listed.json()).result.tools.map((x: { name: string }) => x.name);
    expect(tools).toContain('my_agenda');
    expect(tools).not.toContain('search_members');
    expect((await mcp({ Origin: 'https://boese.example.org' })).status()).toBe(403);
    // Der Service Worker gibt die Adresse nicht als Seite der App aus
    expect((await a.page.goto('/mcp'))?.status()).toBe(405);
    await a.page.goto('/admin/programme');
    await a.page.getByTestId('programs-mcp').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Assistenten können sich nicht mehr verbinden');
    await expectLayout(a.page, 'Verwaltung › Zugriff für Programme, Assistenten aus');
    expect((await mcp()).status()).toBe(403);
    expect((await call('/api/v1/personal/my_agenda')).status()).toBe(200);
    await a.page.goto('/profil/programme');

    // Nach dem Neuladen ist der Key nirgends mehr zu sehen
    await a.page.reload();
    const row = a.page.getByTestId('programs-keys').locator('[data-testid^="key-"]', { hasText: name }).first();
    await expect(row).toBeVisible();
    await expect(a.page.getByText(key)).toHaveCount(0);
    await row.locator('[data-testid$="-revoke"]').click();
    await row.locator('[data-testid$="-revoke-confirm"]').click();
    await expect(a.page.getByText(name)).toHaveCount(0);
    expect((await call('/api/v1/personal/my_agenda')).status()).toBe(401);
  } finally {
    if (before.length) await ownerSql("UPDATE club_setting SET value = $1, updated_at = now() WHERE key = 'modules'", [before[0].value]);
    else await ownerSql("DELETE FROM club_setting WHERE key = 'modules'");
    await ownerSql("DELETE FROM access_grant WHERE target IN ('personal:people', 'personal:write')");
    await ownerSql("DELETE FROM audit_log WHERE action = 'personal.change' AND after->'via'->>'name' = $1", [name]);
    await ownerSql('DELETE FROM personal_change WHERE credential_id IN (SELECT id FROM personal_key WHERE name = $1)', [name]);
    await ownerSql('DELETE FROM news_post WHERE title = $1', [name]);
    await ownerSql("DELETE FROM club_setting WHERE key = 'personal_api'");
    await ownerSql('DELETE FROM personal_key WHERE name = $1', [name]);
    await ownerSql("DELETE FROM notification_delivery WHERE rule_key = 'personal_key_created' AND created_at > now() - interval '5 minutes'");
    await ownerSql("DELETE FROM notification WHERE type = 'personal_key_created' AND created_at > now() - interval '5 minutes'");
    await a.ctx.close();
  }
});

test('Anmeldewege: Ein Konto verknüpfen geht erst nach einer neuen Anmeldung', async ({ browser }) => {
  const id = 'e2e-konto';
  await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
  await ownerSql(
    `INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
     VALUES ($1, 'oidc', 'generic', 'E2E-Konto', 'https://idp.example.org', 'cid', true)`,
    [id],
  );
  const a = await openApp(browser, 'ada');
  const p = a.page;
  try {
    await ownerSql("UPDATE session SET created_at = now() - interval '1 hour' WHERE member_id = (SELECT id FROM member WHERE email = $1)", [PERSONAS.ada]);
    // so kommt ein gescheitertes Verknüpfen im Web zurück
    await expect(async () => {
      await p.goto('/profil/anmeldewege?fehler=login_required');
      await expect(p.getByTestId('identities-sign-in')).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });
    await expect(p.getByTestId('identities-error')).toContainText('Deine Anmeldung ist dafür zu alt.');
    await expect(p.getByTestId(`identity-link-${id}`)).toHaveCount(0);
    await expectLayout(p, 'Ich › Anmeldewege');

    await signInAgain(p, 'identities-sign-in', 'identities-linkable');
    await expect(p).toHaveURL(/\/profil\/anmeldewege/);
    await expect(p.getByTestId(`identity-link-${id}`)).toBeVisible();
    await expect(p.getByTestId('identities-sign-in')).toHaveCount(0);
    await expect(p.getByTestId('identities-error')).toHaveCount(0); // die alte Meldung ist erledigt
  } finally {
    await ownerSql('DELETE FROM auth_provider WHERE id = $1', [id]);
    await a.ctx.close();
  }
});
