import { expect, test } from '@playwright/test';

import { answer, fixtureId, occMenu, openApp, openFormRow, openOccurrence, unfold, viaClub } from './helpers';

test('Wartung: Admin kündigt an, Mitglied sieht den Hinweis; Fenster jetzt → „Wartungsarbeiten im Gange“', async ({ browser }) => {
  const a = await openApp(browser, 'ada');
  const b = await openApp(browser, 'mia');
  const tag = `E2E Wartung ${Date.now()}`;

  // Ada: Verein › Wartung und Hinweise; Standard ist ein Fenster in rund zwei Stunden
  await viaClub(a.page, 'club-admin');
  await a.page.getByTestId('admin-wartung').click();
  await expect(a.page.getByTestId('maintenance-admin')).toBeVisible();
  await a.page.getByTestId('maint-open').click();
  await a.page.getByTestId('maint-message').fill(tag);
  await a.page.getByTestId('maint-create').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Wartungsfenster angelegt.');

  // Mia bekommt es per Sync: Hinweis mit Tag und Uhrzeit, wegklickbar
  const banner = b.page.getByTestId('maintenance-banner');
  await expect(banner).toContainText('Wartung am', { timeout: 60_000 });
  await expect(banner).toContainText(tag);
  await b.page.getByTestId('maintenance-dismiss').click();
  await expect(banner).toHaveCount(0);

  // Fenster ab jetzt: deutlicher Zustand, nicht wegklickbar
  await a.page.getByTestId('maint-open').click();
  await a.page.getByTestId('maint-message').fill(`${tag} jetzt`);
  await a.page.getByTestId('maint-now').click();
  await expect(a.page.getByTestId('admin-done')).toHaveText('Wartungsfenster angelegt.');
  await expect(b.page.getByTestId('maintenance-title')).toContainText('Wartungsarbeiten im Gange, voraussichtlich bis', { timeout: 60_000 });
  await expect(banner).toContainText(`${tag} jetzt`);
  await expect(b.page.getByTestId('maintenance-dismiss')).toHaveCount(0);

  // Aufräumen: beide Fenster absagen, das Banner verschwindet
  const rows = a.page.locator('[data-testid^="maint-row-"]', { hasText: tag });
  while ((await rows.count()) > 0) {
    const n = await rows.count();
    await rows.first().locator('[data-testid^="maint-cancel-"]').click();
    await rows.first().locator('[data-testid^="maint-cancel-"][data-testid$="-confirm"]').click(); // Rückfrage bestätigen
    await expect(rows).toHaveCount(n - 1, { timeout: 30_000 });
  }
  await expect(banner).toHaveCount(0, { timeout: 60_000 });
  await a.ctx.close();
  await b.ctx.close();
});

test('Gäste: Mia bringt einen Gast mit, er zählt zum Limit und steht bei Ole in der Liste; Absage nimmt ihn mit', async ({ browser }) => {
  const a = await openApp(browser, 'mia');
  const b = await openApp(browser, 'ole');
  const id = await fixtureId(a.page, 'E2E Gäste');

  await openOccurrence(a.page, id);
  await answer(a.page, 'going');
  await a.page.getByTestId('guest-open').click();
  await a.page.getByTestId('guest-name').fill('Robin');
  await a.page.getByTestId('guest-note').fill('Probetraining');
  await a.page.getByTestId('guest-add').click();
  await expect(a.page.getByTestId('my-guest-0')).toContainText('Robin');
  await expect(a.page.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  await expect(a.page.getByTestId('capacity')).toContainText('2 von 3 dabei', { timeout: 30_000 });
  await expect(a.page.getByTestId('capacity-guests')).toHaveText('davon 1 Gast');

  // Ole sieht den Gast als „Gast von Mia“ (F-RSVP-04 AK2) und die Belegung mit Gast
  await openOccurrence(b.page, id);
  await unfold(b.page, 'occ-people');
  await expect(b.page.getByTestId('guests')).toContainText('Gast von Mia', { timeout: 60_000 });
  await expect(b.page.getByTestId('capacity')).toContainText('2 von 3 dabei');

  // Absage: der Gast entfällt (AK3)
  await answer(a.page, 'declined');
  await expect(b.page.getByTestId('guests')).toHaveCount(0, { timeout: 30_000 });
  await expect(b.page.getByTestId('capacity')).toContainText('3 Plätze frei');
  await a.ctx.close();
  await b.ctx.close();
});

test('Gäste beim Bearbeiten: Tom stellt den Zähler auf 0 und wieder hoch', async ({ browser }) => {
  const tom = await openApp(browser, 'tom');
  const mia = await openApp(browser, 'mia');
  const id = await fixtureId(tom.page, 'E2E Gäste');
  const setGuests = async (count: string) => {
    await openOccurrence(tom.page, id);
    await occMenu(tom.page, 'occ-edit');
    await expect(tom.page.getByTestId('edit-single')).toBeVisible();
    await openFormRow(tom.page, 'guests');
    await tom.page.getByTestId('ev-guests').fill(count);
    await tom.page.getByTestId('ev-submit').click();
    await expect(tom.page.getByTestId('occurrence')).toBeVisible();
  };

  await setGuests('0');
  await openOccurrence(mia.page, id);
  await answer(mia.page, 'going');
  await expect(mia.page.getByTestId('guest-open')).toHaveCount(0, { timeout: 30_000 });

  await setGuests('2');
  await expect(mia.page.getByTestId('guest-open')).toBeVisible({ timeout: 30_000 });
  await answer(mia.page, 'declined');
  await tom.ctx.close();
  await mia.ctx.close();
});
