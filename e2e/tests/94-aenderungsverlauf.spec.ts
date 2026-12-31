/**
 * Änderungsverlauf der Einstellungen: Ein neuer Ort erscheint nach „Jetzt festhalten“, Zurücknehmen braucht zwei Schritte.
 * Die Kopie außerhalb des Servers läuft mit nachgebauten Antworten, damit kein Test Google oder einen Speicher anspricht.
 */
import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp } from './helpers';

const API = '/api/v1/admin/config-history';

/** Stand festhalten und warten, bis der Worker fertig ist */
async function record(page: Page) {
  await page.getByTestId('history-now').click();
  await expect(page.getByTestId('history-checked')).toContainText('wird gerade festgehalten');
  await expect(page.getByTestId('history-checked')).toContainText('Zuletzt geprüft', { timeout: 40_000 });
}

test('Neuen Ort zurücknehmen, erst nach Rückfrage', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  const name = `Probehalle ${Date.now()}`;
  await page.goto('/admin/config-history');
  await record(page);

  await page.goto('/admin/places');
  await page.getByTestId('place-add').click();
  await page.getByTestId('place-name').fill(name);
  await page.getByTestId('place-save').click();
  await expect(page.getByText(name).first()).toBeVisible();

  await page.goto('/admin/config-history');
  await record(page);
  const row = page.locator('[data-testid^="history-"][data-testid$="-open"]').first();
  await expect(row).toContainText('1 Änderung');
  await row.click();
  const card = page.locator('[data-testid^="change-places-"]').first();
  await expect(card).toContainText(`Ort: ${name}`);
  await expect(card).not.toContainText('ohne Eintrag');
  await expectLayout(page, 'Änderungsverlauf');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/verlauf.png`, fullPage: true });

  const calls: string[] = [];
  page.on('request', (r) => r.url().endsWith('/undo') && calls.push(r.url()));
  const undo = card.getByRole('button', { name: /^Zurücknehmen/ });
  await undo.click();
  await expect(page.getByTestId('undo-then')).toHaveText('Danach: nicht vorhanden');
  await expect(page.getByTestId('undo-consequence')).toContainText('wird gelöscht');
  await expectLayout(page, 'Rückfrage');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/rueckfrage.png` });
  await page.getByTestId('undo-stay').click();
  await expect(page.getByTestId('undo-dialog')).toHaveCount(0);
  expect(calls).toEqual([]); // ein Klick allein ändert nichts

  await undo.click();
  await page.getByTestId('undo-go').click();
  await expect(page.getByText('Zurückgenommen').first()).toBeVisible();
  expect(calls).toHaveLength(1);
  await page.goto('/admin/places');
  await expect(page.getByTestId('place-add')).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
  await ctx.close();
});

test('Stand ändert sich während der Rückfrage: noch einmal ansehen', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  const change = { section: 'roles', key: 'r1', kind: 'changed', name: ['Kasse'], revert: null, unlogged: true, at: null, actor: null, fields: [{ field: 'name', before: 'Finanzen', after: 'Kasse', revert: 'yes' }] };
  const backup = { target: 'none', recipients: [], folder_id: null, folder_name: null, access: null, can_delete: null, error: null, failing_since: null, checked_at: '2026-12-30T02:00:00Z', pending: false, stored_at: null, stored_name: null, s3: false, drive: false };
  await page.route(`**${API}`, (r) => r.fulfill({ json: { snapshots: [{ id: 's1', at: '2026-12-30T02:00:00Z', changes: 1, unlogged: 1, stored_at: null, first: false }], latest: 's1', backup } }));
  await page.route(`**${API}/s1`, (r) => r.fulfill({ json: { id: 's1', changes: [change] } }));
  let now = 'Kasse';
  const sent: { confirm: string }[] = [];
  await page.route(`**${API}/s1/preview`, (r) => r.fulfill({ json: { now, target: 'Finanzen', done: false, changed_since: now !== 'Kasse', confirm: `wert-${now}` } }));
  await page.route(`**${API}/s1/undo`, (r) => {
    sent.push(r.request().postDataJSON());
    if (sent.length > 1) return r.fulfill({ json: { undone: true } });
    now = 'Schatzamt';
    return r.fulfill({ status: 409, contentType: 'application/problem+json', body: JSON.stringify({ code: 'stale', status: 409, detail: 'Der Stand hat sich geändert.' }) });
  });
  await page.goto('/admin/config-history');
  await page.getByTestId('history-s1-open').click();
  await expect(page.getByTestId('change-roles-r1-unlogged')).toBeVisible();
  await page.getByTestId('change-roles-r1-name-undo').click();
  await page.getByTestId('undo-go').click();
  await expect(page.getByTestId('undo-since')).toContainText('Gerade hat jemand etwas geändert');
  await expect(page.getByTestId('undo-now')).toHaveText('Jetzt: Schatzamt');
  await page.getByTestId('undo-go').click();
  await expect(page.getByTestId('undo-dialog')).toHaveCount(0);
  expect(sent.map((x) => x.confirm)).toEqual(['wert-Kasse', 'wert-Schatzamt']);
  await ctx.close();
});

test('Kopie einrichten: Ordner, Schlüssel und Warnungen', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  const open = { anyone: true, domains: [], groups: [], people: 1 };
  const key = `age1${'q'.repeat(58)}`;
  let backup: Record<string, unknown> = { target: 'none', recipients: [], folder_id: null, folder_name: null, access: null, can_delete: null, error: null, failing_since: null, checked_at: '2026-12-30T02:00:00Z', pending: false, stored_at: null, stored_name: null, s3: true, drive: true };
  const sent: unknown[] = [];
  await page.route(`**${API}`, (r) => r.fulfill({ json: { snapshots: [], latest: null, backup } }));
  await page.route('**/api/v1/admin/drive/folders*', (r) => {
    const parent = new URL(r.request().url()).searchParams.get('parent');
    return r.fulfill({ json: parent ? { id: parent, name: 'Sicherung', access: open, writable: true, folders: [] } : { folders: [{ id: 'sicherung', name: 'Sicherung', drive: true }] } });
  });
  await page.route(`**${API}/backup`, (r) => {
    const body = r.request().postDataJSON();
    sent.push(body);
    if (body.recipients[0].startsWith('AGE-SECRET')) return r.fulfill({ status: 422, contentType: 'application/problem+json', body: JSON.stringify({ code: 'secret_key_given', status: 422, detail: 'Das ist der geheime Schlüssel.' }) });
    backup = { ...backup, ...body, folder_name: 'Sicherung', access: open, can_delete: true };
    return r.fulfill({ json: backup });
  });
  await page.goto('/admin/config-history');
  await expect(page.getByTestId('copy-off')).toBeVisible();
  await page.getByTestId('copy-edit').click();
  await page.getByTestId('copy-target').click();
  await page.getByTestId('copy-target-drive').click();
  await page.getByTestId('copy-keys').fill('AGE-SECRET-KEY-1TEST');
  await expect(page.getByTestId('copy-save')).toBeDisabled(); // noch kein Ordner
  await page.getByTestId('copy-pick').click();
  await page.getByTestId('drive-folder-sicherung').click();
  await expect(page.getByTestId('drive-subfolder')).toHaveCount(0);
  await page.getByTestId('drive-take').click();
  await expect(page.getByTestId('copy-folder')).toHaveText('Sicherung');
  await page.getByTestId('copy-save').click();
  await expect(page.getByTestId('copy-sheet-error')).toContainText('geheime Schlüssel');
  await page.getByTestId('copy-keys').fill(key);
  await expectLayout(page, 'Kopie einrichten');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kopie.png` });
  await page.getByTestId('copy-save').click();
  await expect(page.getByTestId('copy-sheet')).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ target: 'drive', recipients: [key], folder_id: 'sicherung' });
  await expect(page.getByTestId('copy-anyone')).toBeVisible();
  await expect(page.getByTestId('copy-can-delete')).toBeVisible();
  await expectLayout(page, 'Kopie eingerichtet');
  await ctx.close();
});

test('Mitglieder kommen nicht an den Verlauf', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'mia');
  const status = await page.evaluate((p) => fetch(p).then((r) => r.status), API);
  expect(status).toBe(403);
  await ctx.close();
});
