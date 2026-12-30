import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS, signInAgain, viaClub } from './helpers';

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
    await a.page.goto('/profile/programs');
    await signInAgain(a.page, 'key-sign-in', 'key-new');
    await expect(a.page).toHaveURL(/\/profile\/programs/);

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
    await a.page.goto('/admin/audit-log');
    await expect(a.page.getByText('Änderung über ein Programm').first()).toBeVisible();
    await a.page.goto('/profile/programs');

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
    await a.page.goto('/admin/programs');
    await a.page.getByTestId('programs-mcp').click();
    await expect(a.page.getByTestId('admin-done')).toHaveText('Assistenten können sich nicht mehr verbinden');
    await expectLayout(a.page, 'Verwaltung › Zugriff für Programme, Assistenten aus');
    expect((await mcp()).status()).toBe(403);
    expect((await call('/api/v1/personal/my_agenda')).status()).toBe(200);

    // Modul aus: Der Key ruht, anlegen geht nicht, aber wer noch einen hat, findet und beendet ihn weiter
    const module = (on: boolean) => ownerSql("UPDATE club_setting SET value = value || $1::jsonb, updated_at = now() WHERE key = 'modules'", [{ personal_api: on }]);
    await module(false);
    expect((await call('/api/v1/personal/my_agenda')).status()).toBe(403);
    await a.page.goto('/profile');
    await a.page.getByTestId('profile-programs-open').click();
    await expect(a.page.getByTestId('programs-unavailable')).toBeVisible();
    await expect(a.page.getByTestId('key-new')).toHaveCount(0);
    await expectLayout(a.page, 'Ich › Zugriff für Programme, Modul aus');

    // Nach dem Neuladen ist der Key nirgends mehr zu sehen
    await a.page.reload();
    const row = a.page.getByTestId('programs-keys').locator('[data-testid^="key-"]', { hasText: name }).first();
    await expect(row).toBeVisible();
    await expect(a.page.getByText(key)).toHaveCount(0);
    await row.locator('[data-testid$="-revoke"]').click();
    await row.locator('[data-testid$="-revoke-confirm"]').click();
    await expect(a.page.getByText(name)).toHaveCount(0);
    // Ohne Key und Verbindung bleibt der Menüpunkt weg
    await a.page.goto('/profile');
    await expect(a.page.getByTestId('profile-identities-open')).toBeVisible();
    await expect(a.page.getByTestId('profile-programs-open')).toHaveCount(0);
    await module(true);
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
