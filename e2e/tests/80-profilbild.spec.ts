import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp, ownerSql, PERSONAS } from './helpers';

/**
 * Profilbild zuschneiden mit Gesichtsprüfung (F-MEM-04 AK3 bis AK5). Das Gesicht ist gezeichnet und wird vom echten Modell
 * des Stacks gefunden; nur Ausfall und Verzögerung stellt der Test nach.
 */
const CHECK = '**/api/v1/files/face-check';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

const clean = async () => {
  await ownerSql(`DELETE FROM attachment WHERE owner_type = 'member' AND owner_id = (SELECT id FROM member WHERE email = $1)`, [PERSONAS.ole]);
  await ownerSql(`UPDATE member_setting SET dismissed_hints = '[]'::jsonb WHERE member_id = (SELECT id FROM member WHERE email = $1)`, [PERSONAS.ole]);
};
const hints = async () =>
  (await ownerSql<{ h: string[] }>('SELECT dismissed_hints AS h FROM member_setting WHERE member_id = (SELECT id FROM member WHERE email = $1)', [PERSONAS.ole]))[0]?.h ?? [];

test.beforeEach(async ({ request }) => {
  const m = (await (await request.get('/.well-known/clubforge.json')).json()) as { face_check: boolean };
  test.skip(!m.face_check, 'Der Stack hat kein S3');
  await clean();
});
test.afterEach(clean);

/** Bild mit gezeichnetem Kopf der Höhe `h` um (cx, cy); ohne `h` nur Flächen. */
async function drawing(page: Page, w: number, height: number, cx = 0, cy = 0, h = 0): Promise<Buffer> {
  const url = await page.evaluate(
    ([w, height, cx, cy, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = height;
      const x = c.getContext('2d')!;
      x.fillStyle = 'rgb(150,170,185)';
      x.fillRect(0, 0, w, height);
      if (!h) {
        x.fillStyle = '#d02020';
        x.fillRect(w / 4, height / 4, w / 2, height / 2);
        return c.toDataURL('image/png');
      }
      const u = h / 100;
      x.filter = `blur(${h / 90}px)`;
      const blob = (px: number, py: number, a: number, b: number, f: string) => {
        x.fillStyle = f;
        x.beginPath();
        x.ellipse(cx + px * u, cy + py * u, a * u, b * u, 0, 0, 7);
        x.fill();
      };
      const line = (points: number[][], f: string, width: number) => {
        x.strokeStyle = f;
        x.lineWidth = width * u;
        x.beginPath();
        points.forEach(([px, py]) => x.lineTo(cx + px * u, cy + py * u));
        x.stroke();
      };
      const [skin, shade, hair] = ['rgb(226,182,155)', 'rgb(205,160,135)', 'rgb(60,42,32)'];
      blob(0, 95, 75, 40, 'rgb(60,80,130)');
      x.fillStyle = shade;
      x.fillRect(cx - 16 * u, cy + 30 * u, 32 * u, 40 * u);
      blob(0, -14, 46, 54, hair);
      blob(0, 2, 39, 50, skin);
      blob(0, -46, 34, 14, hair);
      for (const s of [-1, 1]) {
        blob(s * 41, 2, 5, 11, shade);
        blob(s * 16, -7, 9, 6, 'rgb(190,145,120)');
        blob(s * 16, -6, 8, 4.2, 'rgb(245,245,245)');
        blob(s * 16, -6, 3.8, 4, 'rgb(50,35,25)');
        line([[s * 7, -17], [s * 17, -20], [s * 26, -16]], 'rgb(70,48,36)', 3);
        blob(s * 4, 14, 2, 1.5, 'rgb(140,90,75)');
      }
      x.fillStyle = 'rgb(214,166,138)';
      x.beginPath();
      [[-3, -5], [3, -5], [7, 13], [-7, 13]].forEach(([px, py]) => x.lineTo(cx + px * u, cy + py * u));
      x.fill();
      blob(0, 28, 14, 5, 'rgb(175,85,80)');
      line([[-13, 28], [13, 28]], 'rgb(110,45,45)', 1.4);
      return c.toDataURL('image/png');
    },
    [w, height, cx, cy, h] as const,
  );
  return Buffer.from(url.split(',')[1]!, 'base64');
}

async function choose(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('profile-photo-upload').click();
  await (await chooser).setFiles({ name: 'ich.png', mimeType: 'image/png', buffer });
  await expect(page.getByTestId('image-crop-done')).toBeEnabled({ timeout: 30_000 });
}

const zoom = async (page: Page) => Number(await page.getByTestId('image-crop-frame').getAttribute('aria-valuenow'));

/** Eigenes Bild in der Datenbank */
const photo = async () => (await ownerSql<{ id: string; width: number }>(`SELECT id, width FROM attachment WHERE owner_type = 'member' AND owner_id = (SELECT id FROM member WHERE email = $1)`, [PERSONAS.ole]))[0];

test('Zuschneiden beginnt auf dem Gesicht; klein und ohne Gesicht gibt es einen Hinweis, übernehmen geht immer', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ole');
  await page.goto('/profil/bearbeiten');
  await expect(page.getByTestId('profile-photo')).toBeVisible({ timeout: 60_000 });

  // Gesicht abseits der Mitte: Der Ausschnitt springt darauf, kein Hinweis
  const small = page.getByTestId('image-crop-face-small');
  const none = page.getByTestId('image-crop-face-none');
  await choose(page, await drawing(page, 1600, 1000, 1150, 400, 180));
  await expect.poll(() => zoom(page), { timeout: 10_000 }).toBeGreaterThan(180);
  await expect(small).toHaveCount(0);
  await expect(none).toHaveCount(0);
  await expect(page.getByTestId('image-crop-preview')).toContainText('So sehen dich die anderen');
  await expectLayout(page, 'Profilbild zuschneiden');
  await page.screenshot({ path: 'reports/profilbild-gut.png' });

  // Ganz herausgezoomt ist es klein, „Näher heran“ holt es zurück
  const best = await zoom(page);
  for (let i = 0; i < 12 && (await zoom(page)) > 100; i++) await page.getByTestId('image-crop-frame').press('-');
  await expect(small).toContainText('Dein Gesicht ist sehr klein');
  await page.screenshot({ path: 'reports/profilbild-klein.png' });
  await page.getByTestId('image-crop-closer').click();
  await expect(small).toHaveCount(0);
  expect(await zoom(page)).toBe(best);

  // Aus dem Kreis geschoben: kein Gesicht zu sehen
  for (let i = 0; i < 25; i++) await page.getByTestId('image-crop-frame').press('ArrowLeft');
  await expect(none).toContainText('Hier ist kein Gesicht zu sehen');
  await page.getByTestId('image-crop-closer').click();
  await expect(none).toHaveCount(0);

  // Der Regler vergrößert
  const bar = (await page.getByTestId('image-crop-zoom').boundingBox())!;
  await page.mouse.click(bar.x + bar.width - 1, bar.y + bar.height / 2);
  await expect.poll(() => zoom(page)).toBeGreaterThan(480);
  await page.getByTestId('image-crop-close').click();
  await expect(page.getByTestId('image-crop')).toHaveCount(0);
  expect(await photo()).toBeUndefined();

  // Gar kein Gesicht: „Anderes Foto“ öffnet die Auswahl wieder, übernehmen geht trotzdem
  await choose(page, await drawing(page, 900, 700));
  await expect(none).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: 'reports/profilbild-ohne.png' });
  const again = page.waitForEvent('filechooser');
  await page.getByTestId('image-crop-other').click();
  await (await again).setFiles({ name: 'ich.png', mimeType: 'image/png', buffer: await drawing(page, 800, 800) });
  await expect(none).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('image-crop-done').click();
  await expect(page.getByTestId('profile-photo-remove')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await photo())?.width, { timeout: 30_000 }).toBe(512);

  // Trotz Hinweis genommen: unter „Ich“ kommt er für dieses Bild nicht noch einmal
  await expect.poll(hints, { timeout: 30_000 }).toEqual([`hint:photo:${(await photo())!.id}`]);
  await page.goto('/profil');
  await expect(page.getByTestId('profile-card')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(4000);
  await expect(page.getByTestId('photo-hint')).toHaveCount(0);
  await ctx.close();
});

test('Ausfall und Verzögerung halten nicht auf: Mitte, kein Hinweis, eigenes Schieben bleibt', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ole');
  await page.goto('/profil/bearbeiten');
  await expect(page.getByTestId('profile-photo')).toBeVisible({ timeout: 60_000 });
  const face = await drawing(page, 1600, 1000, 1150, 400, 180);
  const advice = page.locator('[data-testid^="image-crop-face-"]');

  for (const answer of [{ status: 500, body: '{}' }, { status: 200, contentType: 'application/json', body: '{"available":false,"face":null}' }]) {
    await page.route(CHECK, (r) => r.fulfill(answer));
    await choose(page, face);
    await page.waitForTimeout(1500);
    expect(await zoom(page)).toBe(100);
    await expect(advice).toHaveCount(0);
    await page.getByTestId('image-crop-close').click();
    await page.unroute(CHECK);
  }

  // Zu langsam (über 3 s): Der Vorschlag kommt nicht mehr
  await page.route(CHECK, async (r) => {
    await new Promise((done) => setTimeout(done, 5000));
    await r.continue().catch(() => undefined);
  });
  await choose(page, face);
  await page.waitForTimeout(6500);
  expect(await zoom(page)).toBe(100);
  await expect(advice).toHaveCount(0);
  await page.getByTestId('image-crop-close').click();
  await page.unroute(CHECK);

  // Wer schon selbst vergrößert hat, dem springt der Ausschnitt nicht weg
  await page.route(CHECK, async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.continue();
  });
  const answered = page.waitForResponse('**/api/v1/files/face-check');
  await choose(page, face);
  await page.getByTestId('image-crop-in').click();
  await answered;
  await page.waitForTimeout(500);
  expect(await zoom(page)).toBe(125);
  await ctx.close();
});

test('Vorhandenes Bild: Hinweis unter „Ich“ mit besserem Ausschnitt, weggetippt bleibt er weg', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ole');
  /** Bild wie aus einer älteren App: ohne Prüfung hochgeladen */
  const old = async (buffer: Buffer) => {
    await page.route(CHECK, (r) => r.abort());
    await page.goto('/profil/bearbeiten');
    await expect(page.getByTestId('profile-photo')).toBeVisible({ timeout: 60_000 });
    const before = (await photo())?.id;
    await choose(page, buffer);
    await page.getByTestId('image-crop-done').click();
    await expect.poll(async () => (await photo())?.id ?? before, { timeout: 30_000 }).not.toBe(before);
    await page.unroute(CHECK);
    await page.goto('/profil');
  };
  const hint = page.getByTestId('photo-hint');

  await old(await drawing(page, 1000, 1000, 620, 380, 170));
  await expect(hint).toContainText('Man erkennt dich kaum', { timeout: 60_000 });
  await expect(hint).toContainText('Vorschlag');
  await expectLayout(page, 'Hinweis zum Profilbild');
  await page.screenshot({ path: 'reports/profilbild-hinweis.png' });

  // Nach dem Neuladen steht er noch da, geprüft wird aber nicht noch einmal
  let checks = 0;
  page.on('request', (r) => void (r.url().endsWith('/face-check') && checks++));
  await page.reload();
  await expect(hint).toBeVisible({ timeout: 60_000 });
  expect(checks).toBe(0);

  // Übernehmen: neues Bild, Hinweis weg, das neue ist gut
  const first = (await photo())!.id;
  await page.getByTestId('photo-hint-use').click();
  await expect.poll(async () => (await photo())?.id ?? first, { timeout: 30_000 }).not.toBe(first);
  await expect(hint).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(4000);
  await expect(hint).toHaveCount(0);

  // Ohne Gesicht: nur „Anderes Foto“; „So lassen“ gilt dauerhaft, auch auf einem anderen Gerät
  await old(await drawing(page, 800, 800));
  await expect(page.getByTestId('photo-hint-other')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('photo-hint-use')).toHaveCount(0);
  await page.getByTestId('photo-hint-dismiss').click();
  await expect(hint).toHaveCount(0);
  await expect.poll(hints, { timeout: 30_000 }).toEqual([`hint:photo:${(await photo())!.id}`]);
  await ctx.close();
  const other = await openApp(browser, 'ole');
  await other.page.goto('/profil');
  await expect(other.page.getByTestId('profile-card')).toBeVisible({ timeout: 60_000 });
  await other.page.waitForTimeout(6000);
  await expect(other.page.getByTestId('photo-hint')).toHaveCount(0);
  await other.ctx.close();
});
