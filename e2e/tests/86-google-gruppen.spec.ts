/** Google-Gruppen in der Verwaltung: Zeilen mit Zielen, Auswahl im Blatt. Google ist im Browser nachgebaut, der Abgleich bleibt aus. */
import { randomUUID } from 'node:crypto';

import { expect, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql } from './helpers';

const HELFER = 'helfer@example.org';
const WART = 'wart@example.org';
const roles = [randomUUID(), randomUUID()];
/** `google_groups.CONFIG_ID` */
const CONFIG = '7b91a2f4-660f-50d0-acdf-e4a5de37626c';
const run = Date.now();
const role = (i: number) => `E2E Rolle ${'ab'[i]}${run}`;

const reset = async () => {
  await ownerSql('DELETE FROM google_group_map', []);
  await ownerSql('DELETE FROM google_groups_config', []);
};

test.beforeAll(async () => {
  await reset();
  // Schlüssel ohne Inhalt: Die Seite zeigt sich eingerichtet, fragen könnte damit niemand
  await ownerSql(`INSERT INTO google_groups_config (id, enabled, service_account_enc, client_email, domain) VALUES ($1, false, 'x', 'test@example.org', 'example.org')`, [CONFIG]);
  for (const [i, id] of roles.entries()) await ownerSql('INSERT INTO club_role (id, name, may_send_important) VALUES ($1, $2, $3)', [id, role(i), i === 1]);
});
test.afterAll(async () => {
  await reset();
  await ownerSql('DELETE FROM club_role WHERE id = ANY($1)', [roles]);
});

test('Google-Gruppe antippen, Gruppe und Rolle wählen, wieder wegnehmen', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  await page.route('**/api/v1/admin/google-groups/directory', (r) =>
    r.fulfill({ json: { groups: [{ email: HELFER, name: 'Helferteam', members: 7 }, { email: WART, name: 'Sportwarte', members: 5 }], error_code: null, error: null } }));
  await page.route('**/api/v1/admin/google-groups/preview', (r) => r.fulfill({ json: { total: 7, matched: 6, error_code: null, error: null } }));
  await page.goto('/admin/google-groups');
  await page.getByTestId('ggroups-tab-free').click();
  const row = page.getByTestId(`ggroups-row-${HELFER}`);
  await row.click();
  await expect(page.getByTestId('ggroups-preview')).toContainText('6 von 7');
  await expect(page.getByTestId('ggroups-save')).toBeDisabled();
  await page.locator('[data-testid^="ggroups-pick-"]').first().click();
  await page.getByTestId(`ggroups-role-${roles[0]}`).click();
  await expect(page.getByTestId('ggroups-important')).toHaveCount(0);
  await page.getByTestId(`ggroups-role-${roles[1]}`).click();
  await expect(page.getByTestId('ggroups-important')).toBeVisible();
  await expectLayout(page, 'Google-Gruppe zuordnen');
  await page.getByTestId('ggroups-save').click();
  await expect(page.getByTestId('ggroups-sheet')).toHaveCount(0);

  await page.getByTestId('ggroups-tab-mapped').click();
  await expect(row).toContainText(role(0));
  await expect(row).toContainText(role(1));
  await expectLayout(page, 'Google-Gruppen');
  expect((await ownerSql('SELECT 1 FROM google_group_map WHERE google_email = $1', [HELFER])).length).toBe(3);

  await row.click();
  await expect(page.getByTestId(`ggroups-role-${roles[0]}`)).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId(`ggroups-role-${roles[0]}`).click();
  await expect(page.getByTestId('ggroups-ask')).toContainText(role(0));
  await page.getByTestId('ggroups-unmap-remove').click();
  await page.getByTestId('ggroups-save').click();
  await expect(row).not.toContainText(role(0));
  await expect(row).toContainText(role(1));

  // Ausblenden und zurück
  await page.getByTestId('ggroups-tab-free').click();
  await page.getByTestId(`ggroups-row-${WART}`).click();
  await page.getByTestId('ggroups-hide').click();
  await expect(page.getByTestId(`ggroups-row-${WART}`)).toHaveCount(0);
  await page.getByTestId('ggroups-tab-hidden').click();
  await expect(page.getByTestId(`ggroups-row-${WART}`)).toBeVisible();
  await ctx.close();
});
