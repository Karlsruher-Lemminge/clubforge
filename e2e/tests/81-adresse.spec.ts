/** Adresse im Profil (Migration 0102): Der Verein schaltet sie ein, Mia gibt sie frei, übernommene ist nur lesbar. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, openField, ownerSql, PERSONAS } from './helpers';

test.describe.configure({ timeout: 180_000 });

test('Adresse: einschalten, eintragen, freigeben, übernommen nur lesbar, abschalten', async ({ browser }) => {
  const [{ id }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.mia]);
  const [before] = await ownerSql<{ value: string }>(`SELECT value::text AS value FROM club_setting WHERE key = 'profile'`);
  const clear = () => ownerSql(`DELETE FROM member_profile_field WHERE member_id = $1 AND field = 'address'`, [id]);
  await clear();
  const stored = async () => (await ownerSql(`SELECT 1 FROM member_profile_field WHERE member_id = $1 AND field = 'address'`, [id])).length;
  const ada = await openApp(browser, 'ada');
  const mia = await openApp(browser, 'mia');
  const tom = await openApp(browser, 'tom');
  try {
    await mia.page.goto('/profil/bearbeiten');
    await expect(mia.page.getByTestId('pf-city')).toBeVisible({ timeout: 60_000 });
    await expect(mia.page.getByTestId('pf-address-open')).toHaveCount(0);

    await ada.page.goto('/admin/profil');
    const toggle = ada.page.getByTestId('field-address');
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expectLayout(ada.page, 'Adresse anbieten');
    await ada.page.getByTestId('profile-config-save').click();
    // gespeichert: Der Fuß bleibt stehen, nur gesperrt
    await expect(ada.page.getByTestId('profile-config-save')).toBeDisabled();
    await expect(ada.page.getByTestId('field-address')).toBeChecked();

    await openField(mia.page, 'address');
    const card = mia.page.getByTestId('pf-address');
    await card.getByTestId('pf-address-street').fill('Musterweg 1');
    await card.getByTestId('pf-address-zip').fill('12345');
    await card.getByTestId('pf-address-save').click();
    await expect(card.getByTestId('pf-address-error')).toContainText('Ort');
    await card.getByTestId('pf-address-city').fill('Musterstadt');
    await card.getByTestId('pf-address-save').click();
    await expect(card.getByTestId('pf-address-vis-tag')).toHaveText('nur für dich');
    await expect(card.getByTestId('pf-address-value')).toHaveText('Musterweg 1, 12345 Musterstadt');
    await expectLayout(mia.page, 'Adresse eintragen');

    await tom.page.goto(`/verzeichnis/${id}`);
    await expect(tom.page.getByTestId('profile-field-about')).toBeVisible({ timeout: 60_000 });
    await expect(tom.page.getByTestId('profile-field-address')).toHaveCount(0);
    await card.getByTestId('pf-address-vis-members').click();
    await expect(tom.page.getByTestId('profile-field-address-value')).toHaveText('Musterweg 1\n12345 Musterstadt', { timeout: 60_000 });

    // aus der Mitgliederverwaltung: ansehen und freigeben ja, ändern nein
    await ownerSql(`UPDATE member_profile_field SET origin = 'source' WHERE member_id = $1 AND field = 'address'`, [id]);
    await expect(card.getByTestId('pf-address-fixed')).toBeVisible({ timeout: 60_000 });
    await expect(card.getByTestId('pf-address-save')).toHaveCount(0);
    await card.getByTestId('pf-address-vis-nobody').click();
    await expect(tom.page.getByTestId('profile-field-address')).toHaveCount(0, { timeout: 60_000 });

    await toggle.click();
    await expect(ada.page.getByTestId('field-address-off')).toBeVisible();
    await ada.page.getByTestId('profile-config-save').click();
    await expect(mia.page.getByTestId('pf-address')).toHaveCount(0, { timeout: 60_000 });
    expect(await stored()).toBe(1); // verborgen, nicht gelöscht
  } finally {
    await ownerSql(`UPDATE club_setting SET value = $1::jsonb WHERE key = 'profile'`, [before.value]);
    await clear();
    for (const s of [ada, mia, tom]) await s.ctx.close();
  }
});
