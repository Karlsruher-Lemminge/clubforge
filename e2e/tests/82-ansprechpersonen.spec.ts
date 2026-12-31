/** Ansprechpersonen und „Rollen und Admins“ (F-MEM-06, F-ADM-02, F-ADM-11, Migration 0103). */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS, viaClub } from './helpers';

test.describe.configure({ timeout: 180_000 });

const idOf = async (email: string) => (await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [email]))[0].id;
const roleId = async (name: string) => (await ownerSql<{ id: string }>('SELECT id FROM club_role WHERE name = $1', [name]))[0].id;
/** Reihenfolge der Rollen auf der Seite */
const order = (p: Page) => p.locator('[data-testid^="contact-role-"]').evaluateAll((l) => l.map((x) => x.getAttribute('data-testid')!.slice('contact-role-'.length)));

test('Mitglieder: Ansprechpersonen, Zeichen, Rollenblatt und Filter', async ({ browser }) => {
  const [ada, tom, vorstand] = [await idOf(PERSONAS.ada), await idOf(PERSONAS.tom), await roleId('Vorstand')];
  const mia = await openApp(browser, 'mia');
  const p = mia.page;
  await viaClub(p, 'open-contacts');
  await expect(p.getByTestId(`contact-role-${vorstand}`)).toContainText('Ada Admin', { timeout: 60_000 });
  await expect(p.getByTestId(`contact-help-${ada}`)).toContainText('Vereins-Admin');
  await expectLayout(p, 'Ansprechpersonen');
  await p.getByTestId(`contact-help-${ada}`).click();
  await expect(p.getByTestId('profile-club-admin')).toHaveText('Vereins-Admin');
  await expectLayout(p, 'Profil mit Rollen');

  await p.getByTestId('profile-role').filter({ hasText: 'Vorstand' }).click();
  const sheet = p.getByTestId('role-sheet');
  await expect(sheet.getByTestId(`role-sheet-${ada}`)).toBeVisible();
  await expect(sheet).not.toContainText('Recht');
  await expectLayout(p, 'Rollenblatt');
  await p.getByTestId('role-sheet-close').click();
  await expect(sheet).toHaveCount(0);

  await p.goto('/members');
  await p.getByTestId('dir-filter-rolle').click();
  await p.getByTestId('dir-filter-rolle-club_admin').click();
  await expect(p.getByTestId(`dir-member-${ada}`).getByTestId('dir-club-admin')).toBeVisible({ timeout: 30_000 });
  await expect(p.getByTestId(`dir-member-${tom}`)).toHaveCount(0);
  // Rollen stehen unter dem Namen und lassen ihm die ganze Breite
  const row = p.getByTestId(`dir-member-${ada}`);
  const [name, roles] = [await row.getByTestId('dir-name').boundingBox(), await row.getByTestId('dir-roles').boundingBox()];
  expect(roles!.y).toBeGreaterThanOrEqual(name!.y + name!.height);
  await expectLayout(p, 'Verzeichnis nach Vereins-Admins');
  await mia.ctx.close();
});

test('Ich: eigene Rollen und Vereins-Admin auf der Karte', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const p = ada.page;
  await p.goto('/profile');
  const card = p.getByTestId('profile-card');
  await expect(card.getByTestId('my-club-admin')).toHaveText('Vereins-Admin', { timeout: 60_000 });
  await expectLayout(p, 'Ich mit Rollen');
  await card.getByTestId('my-role').filter({ hasText: 'Vorstand' }).click();
  await expect(p.getByTestId('role-sheet')).toBeVisible();
  await p.getByTestId('role-sheet-close').click();
  await expect(p.getByTestId('role-sheet')).toHaveCount(0);
  await ada.ctx.close();

  // ohne Rolle und Recht steht nichts da
  const [none] = await ownerSql<{ n: string }>(
    `SELECT count(*) AS n FROM member m WHERE m.email = $1 AND (m.is_club_admin OR EXISTS (SELECT 1 FROM member_role r WHERE r.member_id = m.id))`, [PERSONAS.mia]);
  expect(Number(none.n)).toBe(0);
  const mia = await openApp(browser, 'mia');
  await mia.page.goto('/profile');
  await expect(mia.page.getByTestId('profile-me-name')).not.toHaveText('', { timeout: 60_000 });
  await expect(mia.page.getByTestId('my-role')).toHaveCount(0);
  await expect(mia.page.getByTestId('my-club-admin')).toHaveCount(0);
  await mia.ctx.close();
});

test('Verwaltung: Rolle anlegen, ordnen, zuweisen, verbergen, löschen', async ({ browser }) => {
  const [ole, vorstand] = [await idOf(PERSONAS.ole), await roleId('Vorstand')];
  const before = await ownerSql<{ id: string; sort: number }>('SELECT id, sort FROM club_role');
  const name = `Zeugwart ${Date.now()}`;
  const ada = await openApp(browser, 'ada');
  const mia = await openApp(browser, 'mia');
  const p = ada.page;
  try {
    await p.goto('/admin/structure');
    await expect(p.getByTestId('departments')).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('roles')).toHaveCount(0);

    await p.goto('/admin/roles');
    await expect(p.getByTestId(`role-${vorstand}-sub`)).toContainText('Person', { timeout: 60_000 });
    await expectLayout(p, 'Rollen und Admins');
    await p.getByTestId('role-add-open').click();
    await p.getByTestId('role-new').fill(name);
    await p.getByTestId('role-add').click();
    const row = p.locator('[data-testid^="role-open-"]').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 60_000 });
    const id = (await row.getAttribute('data-testid'))!.slice('role-open-'.length);

    await row.click();
    await expect(p.getByTestId('role-no-rights')).toBeVisible({ timeout: 30_000 });
    await p.getByTestId('role-rename').click();
    await p.getByTestId('role-edit-description').fill('Kümmert sich um das Material');
    await p.getByTestId('role-edit-save').click();
    await expect(p.getByTestId('role-description')).toHaveText('Kümmert sich um das Material', { timeout: 60_000 });
    await p.getByTestId('role-assign').click();
    await p.getByTestId('role-assign-search').fill('Ole');
    await p.getByTestId(`role-assign-search-${ole}`).click();
    await expect(p.getByTestId(`role-person-${ole}`)).toBeVisible({ timeout: 30_000 });
    await expectLayout(p, 'Rolle mit Person');

    const m = mia.page;
    await m.goto('/contacts');
    await expect(m.getByTestId(`contact-role-${id}`)).toContainText('Kümmert sich um das Material', { timeout: 60_000 });
    expect((await order(m)).at(-1)).toBe(id);

    // eins nach oben, sofort hier, nach dem Abgleich bei Mia
    await p.goto('/admin/roles');
    await p.getByTestId('roles-sort').click();
    await p.getByTestId(`role-up-${id}`).click();
    await expect(p.getByTestId('admin-done')).toBeVisible();
    await expect.poll(async () => (await ownerSql<{ id: string }>('SELECT id FROM club_role ORDER BY sort DESC LIMIT 1'))[0].id).not.toBe(id);

    await p.getByTestId(`role-open-${id}`).click();
    await p.getByTestId('role-as-contact').click();
    await expect(m.getByTestId(`contact-role-${id}`)).toHaveCount(0, { timeout: 60_000 });
    await m.goto(`/members/${ole}`);
    await expect(m.getByTestId('profile-role').filter({ hasText: name })).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('role-in-profile')).toBeEnabled();
    await p.getByTestId('role-in-profile').click();
    await expect(m.getByTestId('profile-role').filter({ hasText: name })).toHaveCount(0, { timeout: 60_000 });

    await p.getByTestId(`role-remove-${ole}`).click();
    await expect(p.getByTestId('role-no-people')).toBeVisible({ timeout: 30_000 });
    await p.getByTestId('role-delete').click();
    await p.getByTestId('role-delete-confirm').click();
    await expect(p.getByTestId('admin-roles')).toBeVisible({ timeout: 30_000 });
    await expect(p.getByTestId(`role-${id}`)).toHaveCount(0, { timeout: 60_000 });
  } finally {
    await ownerSql('DELETE FROM member_role WHERE club_role_id IN (SELECT id FROM club_role WHERE name = $1)', [name]);
    await ownerSql('DELETE FROM club_role WHERE name = $1', [name]);
    for (const r of before) await ownerSql('UPDATE club_role SET sort = $2 WHERE id = $1', [r.id, r.sort]);
    await ada.ctx.close();
    await mia.ctx.close();
  }
});

test('Vereins-Admins: ernennen, „Hilfe zur App“ behält eine Person', async ({ browser }) => {
  const [adaId, tomId] = [await idOf(PERSONAS.ada), await idOf(PERSONAS.tom)];
  const ada = await openApp(browser, 'ada');
  const mia = await openApp(browser, 'mia');
  const p = ada.page;
  try {
    await p.goto('/admin/roles/club-admin');
    await expect(p.getByTestId(`app-help-${adaId}`)).toBeDisabled({ timeout: 60_000 });
    await p.getByTestId('admin-appoint').click();
    await p.getByTestId('admin-appoint-search').fill('Tom');
    await p.getByTestId(`admin-appoint-search-${tomId}`).click();
    await expect(p.getByTestId('admin-appoint-ask')).toContainText('Tom');
    await expectLayout(p, 'Admin ernennen');
    await p.getByTestId('admin-appoint-yes').click();
    await expect(p.getByTestId(`club-admin-${tomId}`)).toBeVisible({ timeout: 30_000 });
    await expect(p.getByTestId(`app-help-${adaId}`)).toBeEnabled();
    await p.getByTestId(`app-help-${adaId}`).click();
    await expect(p.getByTestId(`app-help-${tomId}`)).toBeDisabled({ timeout: 30_000 });

    const m = mia.page;
    await m.goto('/contacts');
    await expect(m.getByTestId(`contact-help-${tomId}`)).toBeVisible({ timeout: 60_000 });
    await expect(m.getByTestId(`contact-help-${adaId}`)).toHaveCount(0, { timeout: 60_000 });
    // fällt Tom weg, steht wieder Ada da
    await ownerSql('UPDATE member SET is_club_admin = false WHERE id = $1', [tomId]);
    await expect(m.getByTestId(`contact-help-${adaId}`)).toBeVisible({ timeout: 60_000 });
  } finally {
    await ownerSql('UPDATE member SET is_club_admin = false WHERE id = $1', [tomId]);
    await ownerSql('UPDATE member SET app_help = true WHERE id = ANY($1::uuid[])', [[adaId, tomId]]);
    await ada.ctx.close();
    await mia.ctx.close();
  }
});
