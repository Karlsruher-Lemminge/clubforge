import { expect, test } from '@playwright/test';

import { gotoCalendar, openApp, viaClub } from './helpers';

test('Termine eines Dienstkontos: erscheinen mit Namen, eine Änderung von Hand bleibt, bis man den Termin wieder überlässt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  const stamp = Date.now();
  const name = `E2E Wettkampfkalender ${stamp}`;
  const title = `E2E Seelauf ${stamp}`;
  const byHand = `E2E Seelauf mit Vereinsbus ${stamp}`;

  await viaClub(page, 'club-admin');
  await page.getByTestId('admin-integrations').click();
  await page.getByTestId('integration-add').click();
  await page.getByTestId('integration-name').fill(name);
  await page.getByTestId('integration-scope-events:write').click();
  await page.getByTestId('integration-rudel-one').click();
  const chip = page.locator('[data-testid^="integration-rudel-"]', { hasText: 'Triathlon Wettkampf' }).first();
  const group = (await chip.getAttribute('data-testid'))!.replace('integration-rudel-', '');
  await chip.click();
  await page.getByTestId('integration-create').click();
  const account = page.locator('[data-testid^="account-"]', { hasText: name }).first();
  await account.locator('[data-testid^="token-create-"]').click();
  const token = (await page.getByTestId('token-value').innerText()).trim();

  const day = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
  const put = async (location: string) => {
    const r = await page.request.put(`/api/v1/integration/events/lauf-${stamp}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { title, location, local_start: `${day}T09:00:00`, duration_min: 120, visibility: 'rudel', rudel_ids: [group] },
    });
    expect(r.status(), await r.text()).toBe(200);
    return r.json();
  };
  expect((await put('Seepark')).result).toBe('created');
  expect((await put('Seepark')).result).toBe('unchanged');

  await gotoCalendar(page);
  await page.locator('[data-testid^="occ-"]', { hasText: title }).first().click();
  await expect(page.getByTestId('occ-source')).toHaveText(`über ${name}`);
  await page.getByTestId('occ-edit').click();
  await expect(page.getByTestId('event-source')).toContainText(name);
  await expect(page.getByTestId('event-source-hand')).toHaveCount(0);
  await page.getByTestId('occ-title').fill(byHand);
  await page.getByTestId('occ-save').click();
  await expect(page.getByText(byHand).first()).toBeVisible({ timeout: 30_000 });

  const kept = await put('Marktplatz');
  expect([kept.result, kept.skipped_fields]).toEqual(['updated', ['title']]);
  await expect(page.getByText('Marktplatz').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(byHand).first()).toBeVisible();

  await page.getByTestId('occ-edit').click();
  await expect(page.getByTestId('event-source-hand')).toContainText('Titel');
  await page.getByTestId('event-source-follow').click();
  await page.getByTestId('event-source-follow-confirm').click();
  await expect(page.getByTestId('event-source-hand')).toHaveCount(0);
  expect((await put('Marktplatz')).skipped_fields).toEqual([]);

  // Konto löschen und die künftigen Termine mitnehmen
  await viaClub(page, 'club-admin');
  await page.getByTestId('admin-integrations').click();
  const again = page.locator('[data-testid^="account-"]', { hasText: name }).first();
  await again.locator('[data-testid^="events-cancel-"]').click();
  await again.locator('[data-testid^="account-delete-"]').first().click();
  await again.locator('[data-testid$="-confirm"]').click();
  await expect(page.locator('[data-testid^="account-"]', { hasText: name })).toHaveCount(0);
  await gotoCalendar(page);
  await expect(page.locator('[data-testid^="occ-"]', { hasText: title })).toHaveCount(0, { timeout: 30_000 });
  await ctx.close();
});
