import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, openChats, ownerSql, resetReportLimit, viaClub } from './helpers';

/**
 * Eigenes Bild je Gruppe (F-RUD-05 AK5): beim Anlegen hochladen und zuschneiden, beim Bearbeiten ersetzen und entfernen,
 * eine private Gruppe bleibt Fremden verborgen, Mitglieder melden das Bild, die Moderation entfernt es.
 */
const MANIFEST = '/.well-known/clubforge.json';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

test.beforeEach(async ({ request }) => {
  const m = (await (await request.get(MANIFEST)).json()) as { group_images: boolean };
  test.skip(!m.group_images, 'Der Stack hat kein S3');
});

/** Testbild 1200 × 600: links rot, in der Mitte grün, rechts blau, je ein Drittel. */
async function stripes(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 600;
    const x = c.getContext('2d')!;
    ['#d02020', '#20a040', '#2040d0'].forEach((f, i) => {
      x.fillStyle = f;
      x.fillRect(i * 400, 0, 400, 600);
    });
    return c.toDataURL('image/png');
  });
  return Buffer.from(url.split(',')[1], 'base64');
}

async function choose(page: Page, buffer: Buffer, name = 'Vereinsfarben.png') {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('rudel-image-choose').click();
  await (await chooser).setFiles({ name, mimeType: 'image/png', buffer });
  await expect(page.getByTestId('image-crop-done')).toBeEnabled({ timeout: 30_000 });
}

/** Farbe in der Mitte und am linken Rand des Bildes in einer Kachel (das geladene Bild, nicht der Bildschirm). */
async function colours(page: Page, within: string): Promise<{ left: string; centre: string; size: number }> {
  const img = page.getByTestId(within).getByTestId('avatar-photo').locator('img').first();
  await expect(img).toBeAttached({ timeout: 60_000 });
  return img.evaluate(async (el) => {
    const bmp = await createImageBitmap(await (await fetch((el as HTMLImageElement).src)).blob());
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const x = c.getContext('2d')!;
    x.drawImage(bmp, 0, 0);
    const at = (px: number) => {
      const [r, g, b] = x.getImageData(px, bmp.height / 2, 1, 1).data;
      return r > g && r > b ? 'rot' : g > b ? 'grün' : 'blau';
    };
    return { left: at(2), centre: at(bmp.width / 2), size: bmp.width === bmp.height ? bmp.width : 0 };
  });
}

const images = (rudel: string) => ownerSql<{ id: string; file_id: string }>(`SELECT id, file_id FROM attachment WHERE owner_type = 'rudel' AND owner_id = $1`, [rudel]);

test('Gruppenbild: hochladen, zuschneiden, ersetzen, entfernen', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { page } = ada;
  const png = await stripes(page);
  await viaClub(page, 'nav-rudel');
  await page.getByTestId('rudel-create').click();
  const name = `E2E Bild ${Date.now()}`;
  await page.getByTestId('rudel-name').fill(name);

  // Abbrechen im Zuschneiden lässt alles, wie es war
  await choose(page, png);
  await page.getByTestId('image-crop-cancel').click();
  await expect(page.getByTestId('image-crop')).toHaveCount(0);
  await expect(page.getByTestId('rudel-image-remove')).toHaveCount(0);

  // Ohne Zutun gilt die Mitte
  await choose(page, png);
  await expectLayout(page, 'Bild zuschneiden');
  await page.getByTestId('image-crop-done').click();
  await expect(page.getByTestId('rudel-image-remove')).toBeVisible({ timeout: 30_000 });
  expect(await colours(page, 'rudel-form-preview')).toMatchObject({ centre: 'grün' });
  await page.getByTestId('rudel-save').click();

  await expect(page.getByTestId('rudel-list').getByText(name, { exact: true })).toBeVisible({ timeout: 60_000 });
  const [{ id }] = await ownerSql<{ id: string }>('SELECT id FROM rudel WHERE name = $1', [name]);
  await expect.poll(async () => (await images(id)).length, { timeout: 30_000 }).toBe(1);
  const first = (await images(id))[0];
  expect(await colours(page, `rudel-${id}`)).toEqual({ left: 'rot', centre: 'grün', size: 128 });

  // Ersetzen: ganz nach rechts gezogen zeigt der Ausschnitt den linken Rand des Bildes
  await page.getByTestId(`rudel-${id}`).click();
  await page.getByTestId('tab-info').click();
  await page.getByTestId('rudel-edit').click();
  await choose(page, png);
  const box = (await page.getByTestId('image-crop-frame').boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByTestId('image-crop-in').click(); // vergrößern: nur noch das erste Drittel um die Mitte
  await page.getByTestId('image-crop-frame').press('ArrowLeft');
  await page.getByTestId('image-crop-done').click();
  await expect.poll(async () => (await colours(page, 'rudel-form-preview')).left, { timeout: 30_000 }).toBe('rot');
  await page.getByTestId('rudel-save').click();
  await expect.poll(async () => (await images(id)).map((i) => i.id !== first.id), { timeout: 30_000 }).toEqual([true]);
  const [old] = await ownerSql<{ gone: boolean }>('SELECT purge_after IS NOT NULL AS gone FROM file WHERE id = $1', [first.file_id]);
  expect(old?.gone ?? true).toBe(true);

  // Chatliste zeigt dieselbe Kachel
  await openChats(page);
  await expect(page.getByTestId('chats-list').getByTestId('avatar-photo').first()).toBeVisible({ timeout: 60_000 });

  // Entfernen wirkt mit dem Speichern
  await viaClub(page, 'nav-rudel');
  await page.getByTestId(`rudel-${id}`).click();
  await page.getByTestId('tab-info').click();
  await page.getByTestId('rudel-edit').click();
  await page.getByTestId('rudel-image-remove').click();
  await expect(page.getByTestId('rudel-form-preview').getByTestId('avatar-photo')).toHaveCount(0);
  expect((await images(id)).length).toBe(1);
  await page.getByTestId('rudel-save').click();
  await expect.poll(async () => (await images(id)).length, { timeout: 30_000 }).toBe(0);
  await ada.ctx.close();
});

test('Gruppenbild: das einer privaten Gruppe geht nur an ihre Mitglieder', async ({ browser }) => {
  const [{ id }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'kasse'`);
  const [image] = await images(id); // aus dem Seed
  expect(image, 'Seed „attachments“ fehlt').toBeTruthy();
  const url = (page: Page) => page.evaluate(async (a) => (await fetch(`/api/v1/files/${a}/url?variant=128`, { credentials: 'same-origin' })).status, image.id);

  const pia = await openApp(browser, 'pia');
  await viaClub(pia.page, 'nav-rudel');
  await expect(pia.page.getByTestId(`rudel-${id}`).getByTestId('avatar-photo')).toBeVisible({ timeout: 60_000 });
  expect(await url(pia.page)).toBe(200);
  await pia.ctx.close();

  const eva = await openApp(browser, 'eva');
  expect(await url(eva.page)).toBe(404);
  await eva.ctx.close();
});

test('Gruppenbild: Mia meldet es, der Verein entfernt es', async ({ browser }) => {
  await resetReportLimit('mia');
  const [{ id }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  await ownerSql(`DELETE FROM attachment WHERE owner_type = 'rudel' AND owner_id = $1`, [id]); // Rest eines abgebrochenen Laufs
  const tom = await openApp(browser, 'tom');
  const png = await stripes(tom.page);
  await viaClub(tom.page, 'nav-rudel');
  await tom.page.getByTestId(`rudel-${id}`).click();
  await tom.page.getByTestId('tab-info').click();
  await tom.page.getByTestId('rudel-edit').click();
  await choose(tom.page, png);
  await tom.page.getByTestId('image-crop-done').click();
  await expect(tom.page.getByTestId('rudel-image-remove')).toBeVisible({ timeout: 30_000 });
  await tom.page.getByTestId('rudel-save').click();
  await expect.poll(async () => (await images(id)).length, { timeout: 30_000 }).toBe(1);
  const [image] = await images(id);
  await expect(tom.page.getByTestId('rudel-page').getByTestId('avatar-photo')).toBeVisible({ timeout: 60_000 });
  await expect(tom.page.getByTestId('rudel-image-report')).toHaveCount(0); // das eigene meldet man nicht

  const mia = await openApp(browser, 'mia');
  await viaClub(mia.page, 'nav-rudel');
  await expect(mia.page.getByTestId(`rudel-${id}`).getByTestId('avatar-photo')).toBeVisible({ timeout: 60_000 });
  await mia.page.getByTestId(`rudel-${id}`).click();
  await mia.page.getByTestId('tab-info').click();
  await expect(mia.page.getByTestId('rudel-edit')).toHaveCount(0);
  await mia.page.getByTestId('rudel-image-report').click();
  await mia.page.getByTestId('report-reason-personal_data').click();
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });
  await mia.page.getByTestId('report-done').click();
  // gemeldet: für alle anderen wieder das Symbol
  await expect(mia.page.getByTestId('rudel-page').getByTestId('avatar-photo')).toHaveCount(0, { timeout: 60_000 });

  // Tom ist Admin der Gruppe und hat es selbst hochgeladen: Der Verein entscheidet
  const [report] = await ownerSql<{ id: string; scope: string }>('SELECT id, scope FROM report WHERE target_id = $1', [image.id]);
  expect(report.scope).toBe('club');
  const ada = await openApp(browser, 'ada');
  await ada.page.goto(`/meldungen/${report.id}`);
  await expect(ada.page.getByTestId('review-image')).toBeVisible({ timeout: 60_000 });
  await ada.page.getByTestId('review-measures').click();
  await ada.page.getByTestId('review-remove').click();
  await ada.page.getByTestId('review-remove-reason').fill('Foto ohne Einwilligung');
  await ada.page.getByTestId('review-submit').click();
  await expect.poll(async () => (await images(id)).length, { timeout: 30_000 }).toBe(0);
  await expect(tom.page.getByTestId('rudel-page').getByTestId('avatar-photo')).toHaveCount(0, { timeout: 60_000 });
  for (const s of [tom, mia, ada]) await s.ctx.close();
});
