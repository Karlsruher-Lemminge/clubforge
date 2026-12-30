/** Google Drive in der Verwaltung: verbinden, Ordner Ebene für Ebene wählen, Stand der Dokumente. Google und die API dazu sind im Browser nachgebaut. */
import { expect, test } from '@playwright/test';

import { expectLayout, openApp, openChannel } from './helpers';

const kind = { plugin: 'jahresplan', plugin_name: { de: 'Jahresplan' }, kind: 'plan', title: { de: 'Plan der Veranstaltungen' }, folder_id: null as string | null, folder_name: null as string | null, subfolder: '', access: null as object | null, documents: [] as object[] };
const account = { connected: true, email: 'ablage@example.org', last_error: null, login_client: true, redirect_uri: 'https://dev.clubforge.example.org/api/v1/drive/callback' };
const team = { anyone: false, domains: ['example.org'], groups: ['Vorstand'], people: 2 };

test('Ordner wählen, Zugriff vorher sehen, wieder beenden', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  let state = { ...kind };
  const sent: unknown[] = [];
  const linked: unknown[] = [];
  const groups = [{ id: 'gruppe-1', name: 'Schwimmen', folder_id: null as string | null, folder_name: null as string | null, access: null as object | null }];
  await page.route('**/api/v1/admin/drive', (r) => r.fulfill({ json: { ...account, kinds: [state] } }));
  await page.route('**/api/v1/admin/drive/groups', (r) => r.fulfill({ json: { groups } }));
  await page.route('**/api/v1/admin/drive/groups/*', (r) => {
    groups[0].folder_id = 'ablage';
    Object.assign(groups[0], { folder_name: 'Hauptablage', access: team });
    linked.push(r.request().postDataJSON());
    return r.fulfill({ json: { folder_name: 'Hauptablage', access: team } });
  });
  await page.route('**/api/v1/admin/drive/folders*', (r) => {
    const parent = new URL(r.request().url()).searchParams.get('parent');
    if (!parent) return r.fulfill({ json: { folders: [{ id: 'ablage', name: 'Hauptablage', drive: true }, { id: 'root', name: null, drive: true }] } });
    const names: Record<string, string> = { ablage: 'Hauptablage', plaene: 'Pläne' };
    return r.fulfill({ json: { id: parent, name: names[parent], access: team, writable: parent === 'plaene', folders: parent === 'ablage' ? [{ id: 'plaene', name: 'Pläne', drive: false }] : [] } });
  });
  await page.route('**/api/v1/admin/drive/targets/**', (r) => {
    if (r.request().method() === 'DELETE') {
      state = { ...kind };
      return r.fulfill({ status: 204 });
    }
    sent.push(r.request().postDataJSON());
    state = { ...kind, folder_id: 'plaene', folder_name: 'Pläne', subfolder: 'Plan {Jahr}', access: team, documents: [
      { title: 'Jahresplan 2027', changed_at: '2026-12-30T10:00:00Z', stored_at: '2026-12-30T10:10:00Z', url: 'https://drive.google.com/file/d/abc/view', error: null, waiting: false },
      { title: 'Jahresplan 2028', changed_at: '2026-12-30T10:00:00Z', stored_at: null, url: null, error: 'storageQuotaExceeded', waiting: true },
    ] };
    return r.fulfill({ json: { folder_name: 'Pläne', access: team } });
  });

  await page.goto('/admin/drive');
  const card = page.getByTestId('drive-kind-jahresplan-plan');
  await expect(page.getByTestId('drive-email')).toContainText('ablage@example.org');
  await expect(card).toContainText('Wird nicht abgelegt');
  await expectLayout(page, 'Google Drive');

  await page.getByTestId('drive-kind-jahresplan-plan-pick').click();
  await expect(page.getByTestId('drive-take')).toHaveCount(0);
  await page.getByTestId('drive-folder-ablage').click();
  await expect(page.getByTestId('drive-here-access')).toContainText('alle bei example.org, Vorstand, 2 einzelne Personen');
  await expect(page.getByTestId('drive-take')).toBeDisabled(); // hier darf das Konto nichts ablegen
  await page.getByTestId('drive-folder-plaene').click();
  await expect(page.getByTestId('drive-here')).toHaveText('Hauptablage / Pläne');
  await page.getByTestId('drive-subfolder').fill('Plan {Jahr}');
  await expectLayout(page, 'Ordner wählen');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/blatt.png` });
  await page.getByTestId('drive-take').click();
  await expect(page.getByTestId('drive-sheet')).toHaveCount(0);
  expect(sent).toEqual([{ folder_id: 'plaene', subfolder: 'Plan {Jahr}' }]);

  await expect(page.getByTestId('drive-kind-jahresplan-plan-folder')).toHaveText('Pläne / Plan {Jahr}');
  await expect(card.getByRole('link', { name: 'Jahresplan 2027' })).toBeVisible();
  await expect(card).toContainText('storageQuotaExceeded');
  await expectLayout(page, 'Google Drive mit Ordner');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/seite.png`, fullPage: true });
  if (process.env.SHOT) { await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT}/karte.png` }); }

  await page.getByTestId('drive-kind-jahresplan-plan-clear').click();
  await page.getByRole('button', { name: 'Nicht mehr ablegen' }).last().click();
  await expect(card).toContainText('Wird nicht abgelegt');

  // Ordner einer Gruppe: nur lesen, deshalb reicht auch eine Ablage ohne Schreibrecht
  await page.getByTestId('drive-group-add').click();
  await page.getByTestId('drive-group-choose-gruppe-1').click();
  await expect(page.getByTestId('drive-sheet')).toContainText('sehen in der App alles');
  await page.getByTestId('drive-folder-ablage').click();
  await expect(page.getByTestId('drive-subfolder')).toHaveCount(0);
  await page.getByTestId('drive-take').click();
  await expect(page.getByTestId('drive-group-gruppe-1')).toContainText('Hauptablage');
  expect(linked).toEqual([{ folder_id: 'ablage' }]);
  await expectLayout(page, 'Ordner der Gruppe');
  if (process.env.SHOT) { await page.getByTestId('drive-group-gruppe-1').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT}/gruppe.png` }); }
  await ctx.close();
});

test('Ohne Konto: Client eintragen, Fehler von Google in Worten', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'ada');
  await page.route('**/api/v1/admin/drive', (r) => r.fulfill({ json: { ...account, connected: false, email: null, login_client: false, kinds: [] } }));
  await page.route('**/api/v1/admin/drive/groups', (r) => r.fulfill({ json: { groups: [] } }));
  await page.goto('/admin/drive?error=drive_scope_missing');
  await expect(page.getByTestId('drive-error')).toContainText('Häkchen');
  await expect(page.getByTestId('drive-connect')).toBeDisabled();
  await page.getByTestId('drive-client-id').fill('test');
  await page.getByTestId('drive-client-secret').fill('test');
  await expect(page.getByTestId('drive-connect')).toBeEnabled();
  await expect(page.getByTestId('drive-none')).toBeVisible();
  await ctx.close();
});

test('Link auf ein Google-Dokument steht im Chat als Karte', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'mia');
  await openChannel(page, 'Schwimmen Frühgruppe');
  const key = Date.now();
  const url = `https://docs.google.com/spreadsheets/d/e2e${key}/edit`;
  await page.getByTestId('composer').fill(`Liste ${key}: ${url}`);
  await page.getByTestId('send').click();
  const card = page.getByTestId('msg-row').filter({ hasText: `Liste ${key}` }).getByTestId('service-link-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Google');
  await expect(card).toHaveAttribute('href', url);
  await expectLayout(page, 'Link-Karte');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/chat.png` });
  await ctx.close();
});

test('Dateien einer Gruppe: blättern, suchen, im Chat auswählen', async ({ browser }) => {
  const { page, ctx } = await openApp(browser, 'mia');
  await openChannel(page, 'Schwimmen Frühgruppe');
  const manifest = await page.evaluate(async () => (await fetch('/.well-known/clubforge.json')).json());
  await page.route('**/.well-known/clubforge.json*', (r) => r.fulfill({ json: { ...manifest, modules: [...manifest.modules, 'drive'] } }));
  const group = await page.evaluate(() => location.pathname.split('/').pop());
  const file = (id: string, name: string, extra = {}) => ({ id, name, mime: 'application/pdf', folder: false, size: 48_000, modified_at: '2026-12-20T10:00:00Z', url: `https://drive.google.com/file/d/${id}/view`, openable: true, ...extra });
  const list = file('datei-liste-0001', 'Bahnplan.pdf');
  await page.route('**/api/v1/drive/groups', (r) => r.fulfill({ json: { groups: [group] } }));
  await page.route('**/api/v1/drive/groups/*/files*', (r) => {
    const u = new URL(r.request().url()).searchParams;
    if (u.get('q')) return r.fulfill({ json: { name: 'Schwimmen', path: [], more: false, files: u.get('q') === 'Bahn' ? [list] : [] } });
    if (u.get('folder')) return r.fulfill({ json: { name: 'Schwimmen', path: [{ id: 'ordner-2027', name: '2027' }], more: false, files: [] } });
    return r.fulfill({ json: { name: 'Schwimmen', path: [], more: false, files: [{ ...file('ordner-2027', '2027'), mime: 'application/vnd.google-apps.folder', folder: true, openable: false, size: null }, list, file('formular-0001', 'Anmeldung', { mime: 'application/vnd.google-apps.form', openable: false, size: null })] } });
  });
  await page.goto(`/groups/${group}`);
  await page.getByTestId('tab-dateien').click();
  await expect(page.getByTestId('file-datei-liste-0001')).toContainText('Bahnplan.pdf');
  await expect(page.getByTestId('file-formular-0001')).toContainText('öffnet in Google');
  await expectLayout(page, 'Dateien der Gruppe');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/dateien.png` });
  await page.getByTestId('file-ordner-2027').click();
  await expect(page.getByTestId('files-path')).toHaveText('2027');
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await page.getByTestId('files-up').click();
  await page.getByTestId('files-search').fill('Bahn');
  await expect(page.getByTestId('file-ordner-2027')).toHaveCount(0);
  await expect(page.getByTestId('file-datei-liste-0001')).toBeVisible();

  await page.getByTestId('tab-kanal').click();
  await expect(page.getByText('docs.google.com').last()).toBeVisible(); // erst mit geladener Unterhaltung kennt der Chat die Gruppe
  await page.getByTestId('chat-attach').click();
  await page.getByTestId(`pick-drive-${group}`).click();
  await expect(page.getByTestId('file-pick').getByTestId('file-datei-liste-0001')).toBeVisible();
  await expectLayout(page, 'Datei wählen');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/auswahl.png` });
  await page.getByTestId('file-pick').getByTestId('file-datei-liste-0001').click();
  await expect(page.getByTestId('composer')).toHaveValue('Bahnplan.pdf\nhttps://drive.google.com/file/d/datei-liste-0001/view');
  await page.getByTestId('composer').fill('');
  await ctx.close();
});
