/** Eigene Profilfelder (Migration 0080): Ada legt sie an, Mia füllt sie aus und gibt eins frei, Tom sieht genau das. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, openField, ownerSql, PERSONAS } from './helpers';

test('Eigene Profilfelder: anlegen, ausfüllen, freigeben, streichen', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin/profil');
  const own = ada.page.getByTestId('own-fields');
  const add = async (label: string, kind: string) => {
    await own.getByTestId('own-new').fill(label);
    await own.getByTestId('own-add').click();
    await own.getByRole('radio', { name: kind }).last().click();
  };
  await own.getByTestId('own-open').click();
  await add('Schwimmabzeichen', 'Auswahl');
  await expect(ada.page.getByTestId('profile-config-save')).toBeDisabled(); // noch ohne Möglichkeiten
  await own.getByTestId('own-options-schwimmabzeichen').fill('Bronze, Silber');
  await add('Lieblingsstrecke', 'Text');
  await expectLayout(ada.page, 'Eigene Profilfelder');
  await ada.page.getByTestId('profile-config-save').click();
  await expect(own.getByText('Art: Auswahl')).toBeVisible();

  const mia = await openApp(browser, 'mia');
  await mia.page.goto('/profil/bearbeiten');
  const badge = mia.page.getByTestId('pf-own.schwimmabzeichen');
  await openField(mia.page, 'own.schwimmabzeichen');
  await badge.getByText('Silber', { exact: true }).click({ timeout: 60_000 });
  await badge.getByTestId('pf-own.schwimmabzeichen-vis-members').click();
  await badge.getByTestId('pf-own.schwimmabzeichen-save').click();
  await expect(badge.getByTestId('pf-own.schwimmabzeichen-saved')).toBeVisible();
  const track = mia.page.getByTestId('pf-own.lieblingsstrecke');
  await openField(mia.page, 'own.lieblingsstrecke');
  await track.getByTestId('pf-own.lieblingsstrecke-input').fill('Am See entlang');
  await track.getByTestId('pf-own.lieblingsstrecke-save').click();
  await expect(track.getByTestId('pf-own.lieblingsstrecke-vis-tag')).toHaveText('nur für dich');
  await expectLayout(mia.page, 'Eigene Profilfelder ausfüllen');

  const [{ id }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.mia]);
  const tom = await openApp(browser, 'tom');
  await tom.page.goto(`/verzeichnis/${id}`);
  await expect(tom.page.getByTestId('profile-field-own.schwimmabzeichen-value')).toHaveText('Silber', { timeout: 60_000 });
  await expect(tom.page.getByText('Am See entlang')).toHaveCount(0);

  // aufräumen, wie eine Person es täte
  await badge.getByTestId('pf-own.schwimmabzeichen-clear').click();
  await track.getByTestId('pf-own.lieblingsstrecke-clear').click();
  await expect(tom.page.getByTestId('profile-field-own.schwimmabzeichen-value')).toHaveCount(0);
  for (const id of ['schwimmabzeichen', 'lieblingsstrecke']) await own.getByTestId(`own-remove-${id}`).click();
  await expect(own.getByTestId('own-removed')).toBeVisible();
  await ada.page.getByTestId('profile-config-save').click();
  await expect(own.getByTestId('own-removed')).toHaveCount(0);
  for (const s of [ada, mia, tom]) await s.page.context().close();
});
