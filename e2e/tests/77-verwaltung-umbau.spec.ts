/** Verwaltung: mehrere Personen auf einmal einer Gruppe hinzufügen, mehrere Gruppen einer Abteilung zuordnen, Modul-Schalter auf der Seite, Google Schritt für Schritt. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql } from './helpers';

test('Mitglieder: „Ohne Gruppe“, zwei Personen in einem Schritt hinzufügen', async ({ browser }) => {
  const tag = `Sammel${Date.now()}`;
  const names = [`${tag} Eins`, `${tag} Zwei`];
  for (const n of names)
    await ownerSql(`INSERT INTO member (id, display_name, first_name, last_name, status, first_login_at)
                    VALUES (gen_random_uuid(), $1, $2, $3, 'active', now())`, [n, ...n.split(' ')]);
  await ownerSql(`DELETE FROM rudel_membership WHERE member_id IN (SELECT id FROM member WHERE display_name LIKE $1)
                  AND rudel_id IN (SELECT id FROM rudel WHERE kind <> 'all_members')`, [`${tag}%`]);
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/members');
    await expect(page.getByTestId('member-ungrouped')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
    await expect(page.locator('[data-testid^="pick-"]')).toHaveCount(0); // am Handy erst nach „Auswählen“
    await page.getByTestId('members-choose').click();
    for (const n of names) await page.locator('[data-testid^="pick-"]').and(page.getByRole('checkbox', { name: new RegExp(n) })).click();
    await page.getByTestId('members-group').click();
    await page.getByTestId('members-group-picker').getByRole('radio', { name: /Schwimmen Frühgruppe/ }).click();
    await expect(page.getByTestId('members-group')).toContainText('Schwimmen Frühgruppe');
    await expectLayout(page, 'Mitglieder mit Auswahl');
    await page.getByTestId('members-add').click();
    await expect(page.getByTestId('admin-done')).toBeVisible();
    await expect
      .poll(async () => (await ownerSql<{ n: number }>(`SELECT count(*)::int AS n FROM rudel_membership x JOIN member m ON m.id = x.member_id JOIN rudel r ON r.id = x.rudel_id
                                                       WHERE m.display_name LIKE $1 AND r.name = 'Schwimmen Frühgruppe'`, [`${tag}%`]))[0].n)
      .toBe(2);
    await expect(page.getByText(names[0])).toHaveCount(0);
    // Die Suche geht über alle Mitglieder, auch wenn der Reiter sie nicht zeigt
    await page.getByTestId('member-search').fill(names[0]);
    await page.locator('[data-testid^="member-"]').getByRole('button', { name: new RegExp(names[0]) }).click();
    await expect(page.locator('[data-testid^="groups-"]').first()).toContainText('Schwimmen Frühgruppe');
  } finally {
    await ownerSql(`DELETE FROM rudel_membership WHERE member_id IN (SELECT id FROM member WHERE display_name LIKE $1)`, [`${tag}%`]);
    await ownerSql(`UPDATE member SET status = 'inactive' WHERE display_name LIKE $1`, [`${tag}%`]);
    await ctx.close();
  }
});

test('Struktur: zwei Gruppen auf einmal zuordnen und wieder lösen', async ({ browser }) => {
  const rows = await ownerSql<{ id: string; department_id: string | null }>(
    `SELECT id, department_id FROM rudel WHERE kind = 'normal' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name LIMIT 2`);
  const [{ id: dept }] = await ownerSql<{ id: string }>('SELECT id FROM department ORDER BY name LIMIT 1');
  const ids = rows.map((r) => r.id);
  const now = async () => (await ownerSql<{ department_id: string | null }>('SELECT department_id FROM rudel WHERE id = ANY($1::uuid[])', [ids])).map((r) => r.department_id);
  await ownerSql('UPDATE rudel SET department_id = NULL WHERE id = ANY($1::uuid[])', [ids]);
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/structure');
    await page.getByTestId('dept-tab-none').click({ timeout: 60_000 });
    for (const id of ids) await page.getByTestId(`dept-group-${id}`).click();
    await expectLayout(page, 'Struktur mit Auswahl');
    await page.getByTestId(`dept-assign-${dept}`).click();
    await expect.poll(now).toEqual([dept, dept]);
    await page.getByTestId(`dept-tab-${dept}`).click();
    for (const id of ids) await page.getByTestId(`dept-group-${id}`).click();
    await page.getByTestId('dept-assign-none').click();
    await expect.poll(now).toEqual([null, null]);
  } finally {
    for (const r of rows) await ownerSql('UPDATE rudel SET department_id = $2 WHERE id = $1', [r.id, r.department_id]);
    await ctx.close();
  }
});

test('Ausgeschaltetes Modul lässt sich auf seiner Seite einschalten; Dienstkonto braucht eine Auswahl', async ({ browser }) => {
  const [before] = await ownerSql<{ value: object }>("SELECT value FROM club_setting WHERE key = 'modules'");
  await ownerSql(`INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'modules', '{"integrations": false}'::jsonb)
                  ON CONFLICT (key) DO UPDATE SET value = club_setting.value || excluded.value, updated_at = now()`);
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/integrations');
    await page.getByTestId('module-on-integrations').click({ timeout: 60_000 });
    await page.getByTestId('integration-add').click({ timeout: 30_000 });
    await page.getByTestId('integration-name').fill('E2E Auswahl');
    await expect(page.getByTestId('integration-create')).toBeEnabled();
    await page.getByTestId('integration-rudel-one').click();
    await expect(page.getByTestId('integration-create')).toBeDisabled();
    await expectLayout(page, 'Dienstkonto anlegen');
  } finally {
    if (before) await ownerSql("UPDATE club_setting SET value = $1::jsonb, updated_at = now() WHERE key = 'modules'", [JSON.stringify(before.value)]);
    else await ownerSql("DELETE FROM club_setting WHERE key = 'modules'");
    await ctx.close();
  }
});

test('Anmeldung: Google steht in der Liste, ein Tipp auf die Zeile führt Schritt für Schritt', async ({ browser }) => {
  await ownerSql("DELETE FROM auth_provider WHERE id = 'google'");
  const { ctx, page } = await openApp(browser, 'ada');
  try {
    await page.goto('/admin/sign-in');
    await expect(page.getByTestId('auth-suggest-google')).toContainText('Noch nicht eingerichtet', { timeout: 60_000 });
    await page.getByTestId('auth-suggest-google-toggle').click();
    await expect(page.getByTestId('auth-google-redirect')).toContainText('/api/v1/auth/oidc/google/callback');
    await expect(page.getByTestId('auth-google-enabled')).toBeDisabled();
    await page.getByTestId('auth-google-client').fill('e2e.apps.example.org');
    await page.getByTestId('auth-google-secret').fill('nicht-echt');
    await page.getByTestId('auth-google-save').click();
    await expect(page.getByTestId('auth-google-enabled')).toBeEnabled();
    await expectLayout(page, 'Anmeldung mit Google');
  } finally {
    await ownerSql("DELETE FROM auth_provider WHERE id = 'google'");
    await ctx.close();
  }
});

test('Info-Seiten: Knopf „Fett“ zeichnet die Auswahl aus, Verlassen fragt nach, Verwerfen nimmt sie zurück', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  await page.goto('/admin/content');
  const body = page.getByTestId('info-body-0');
  const before = await body.inputValue({ timeout: 60_000 });
  await body.fill('Halle offen');
  await body.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 5));
  await page.waitForTimeout(200);
  await page.getByTestId('info-body-0-bold').click();
  await expect(body).toHaveValue('**Halle** offen');
  await expect(page.getByTestId('info-save-state')).toHaveText('Noch nicht gespeichert');
  // Zurück-Pfeil und Menü der Verwaltung (nur breit) fragen nach, statt die Eingabe zu verlieren
  for (const [width, away] of [[390, page.getByRole('button', { name: 'Zurück', exact: true })], [1280, page.getByTestId('admin-nav-home')]] as const) {
    await page.setViewportSize({ width, height: 850 });
    await away.click();
    await page.getByTestId('leave-stay').click();
    await expect(body).toHaveValue('**Halle** offen');
  }
  await page.getByTestId('info-save-discard').click();
  await expect(body).toHaveValue(before);
  await ctx.close();
});
