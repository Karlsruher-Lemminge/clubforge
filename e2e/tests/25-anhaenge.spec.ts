import { readFileSync } from 'node:fs';

import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, occMenu, openApp, openChannel, openChats, openOccurrence, ownerSql, resetReportLimit } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** 1 × 1 Pixel PNG: der Server prüft den Inhalt, kodiert als WebP neu und legt eine Vorschau an. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

/** Aufgezeichnete Runde (gut 4 km nach Norden) mit Zeitstempeln und welligem Höhenprofil; Koordinaten fiktiv. */
function gpx(): Buffer {
  const pts = Array.from({ length: 400 }, (_, i) => {
    const ele = 120 + 40 * Math.sin(i / 40);
    const time = new Date(Date.UTC(2026, 4, 1, 8, 0, i * 3)).toISOString();
    return `<trkpt lat="${(49 + i * 0.0001).toFixed(6)}" lon="8.400000"><ele>${ele.toFixed(1)}</ele><time>${time}</time></trkpt>`;
  });
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="E2E" xmlns="http://www.topografix.com/GPX/1/1">` +
      `<trk><name>E2E Abendrunde</name><trkseg>${pts.join('')}</trkseg></trk></gpx>`,
  );
}

/** Wählt Dateien über den Dateidialog, den `trigger` öffnet. */
async function choose(page: Page, trigger: string, file: { name: string; mimeType: string; buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser');
  // Auf der Terminseite liegt „Anhängen“ im Menü „…“
  if (trigger === 'occurrence-attach') await occMenu(page, trigger);
  else await page.getByTestId(trigger).click();
  await (await chooser).setFiles(file);
}

test.beforeAll(async () => {
  const [{ on }] = await ownerSql<{ on: boolean }>(`SELECT to_regclass('attachment') IS NOT NULL AS on`);
  expect(on, 'Migration 0022 fehlt').toBe(true);
});

/** Bild im Chat: Die App nennt den Dateinamen nicht, er steht nur in der Abruf-URL. */
const chatImage = (page: Page, name: string) => page.getByTestId('msg-image').filter({ has: page.locator(`img[src*="${name}"]`) });

test('Bild ohne Text: Tom schickt es im Kanal, Mia sieht Vorschau in der Chat-Liste und das Bild', async ({ browser }) => {
  const stamp = String(Date.now());
  const label = `E2E-${stamp}.webp`; // der Server kodiert als WebP neu und behält den Namen
  const tom = await openApp(browser, 'tom');
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await choose(tom.page, 'chat-attach', { name: `E2E-${stamp}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(tom.page.getByTestId('chat-staged')).toContainText(label, { timeout: 30_000 });
  // ohne Text: Senden geht, sobald das Bild hochgeladen ist (F-CHAT-03 AK7)
  await tom.page.getByTestId('send').click();
  const mine = chatImage(tom.page, label);
  await expect(mine).toBeVisible({ timeout: 30_000 });
  await expect(tom.page.getByTestId('chat-staged')).toHaveCount(0);

  // Mia: Chat-Liste zeigt „📷 Foto“, im Kanal lädt die Vorschau über die kurzlebige URL
  const mia = await openApp(browser, 'mia');
  await openChats(mia.page);
  await expect(chatByTitle(mia.page, 'Schwimmen Frühgruppe').getByTestId('chat-preview')).toContainText('Tom: 📷 Foto', { timeout: 60_000 });
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  const image = chatImage(mia.page, label);
  await expect(image).toBeVisible({ timeout: 60_000 });
  const img = image.locator('img');
  await expect(img).toHaveAttribute('src', /\/api\/v1\/files\/|X-Amz-Signature/, { timeout: 30_000 });
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
  // Tippen öffnet das Bild groß
  await image.click();
  await expect(mia.page.getByTestId('image-viewer')).toBeVisible();
  // Melden aus der Großansicht (F-CHAT-08): kommt als Meldung zum Anhang beim Server an
  await resetReportLimit('mia');
  await mia.page.getByTestId('image-viewer-report').click();
  await mia.page.getByTestId('report-reason-personal_data').click();
  await mia.page.getByTestId('report-submit').click();
  // Dialog und Großansicht bleiben bis „Fertig“, obwohl das Bild für Mia schon ausgeblendet ist (hängen am Layout)
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible();
  await expect(image).toHaveCount(0);
  await mia.page.getByTestId('report-done').click();
  // Danach zeigt die Großansicht das nächste Bild des Kanals; war es das einzige, schließt sie
  await expect(mia.page.getByTestId('image-viewer-current').locator(`img[src*="${label}"]`)).toHaveCount(0);
  const reports = () =>
    ownerSql<{ n: number }>(`SELECT count(*)::int AS n FROM report r JOIN attachment a ON a.id = r.target_id WHERE r.target_type = 'attachment' AND a.name = $1`, [label]);
  await expect.poll(async () => (await reports())[0].n, { timeout: 30_000 }).toBe(1);
  for (const s of [tom, mia]) await s.ctx.close();
});

/** Eigener Termin im Rudel Schwimmen, Tom verantwortlich (der Seed räumt „E2E …“ beim nächsten Lauf ab). */
async function tomsOccurrence(title: string): Promise<string> {
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const [{ id: tomId }] = await ownerSql<{ id: string }>(`SELECT id FROM member WHERE email = 'tom.trainer@example.org'`);
  const [{ occ }] = await ownerSql<{ occ: string }>(
    `WITH e AS (INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                VALUES (gen_random_uuid(), $1, (now() + interval '2 days')::timestamp, 90, 'rudel', $2) RETURNING id, local_start),
          r AS (INSERT INTO event_rudel (id, event_id, rudel_id) SELECT gen_random_uuid(), id, $3 FROM e),
          p AS (INSERT INTO event_responsible (id, event_id, member_id) SELECT gen_random_uuid(), id, $2 FROM e),
          o AS (INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                SELECT gen_random_uuid(), id, local_start::date, local_start AT TIME ZONE 'Europe/Berlin',
                       (local_start + interval '90 minutes') AT TIME ZONE 'Europe/Berlin' FROM e RETURNING id),
          s AS (INSERT INTO occurrence_stats (id) SELECT id FROM o)
     SELECT id AS occ FROM o`,
    [title, tomId, schwimmen],
  );
  return occ;
}

test('Strecke am Termin: Tom lädt eine GPX-Datei hoch, Mia sieht Kennzahlen und Höhenprofil', async ({ browser }) => {
  const occ = await tomsOccurrence(`E2E Strecke ${Date.now()}`);
  const tom = await openApp(browser, 'tom');
  await expect(tom.page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 });
  await openOccurrence(tom.page, occ);
  await choose(tom.page, 'occurrence-attach', { name: 'Abendrunde.gpx', mimeType: 'application/gpx+xml', buffer: gpx() });
  // Zeitstempel: Hinweis und Bestätigung vor dem Anhängen (F-EVT-11 AK5)
  await expect(tom.page.getByTestId('attach-timestamps')).toBeVisible({ timeout: 30_000 });
  await tom.page.getByTestId('attach-confirm').click();
  const route = tom.page.getByTestId('route-view');
  await expect(route).toBeVisible({ timeout: 60_000 });
  await expect(route.getByTestId('route-name-text')).toHaveText('E2E Abendrunde');
  await expect(route.getByTestId('route-stats')).toContainText('4,4 km');

  // Mia ist im Rudel: dieselbe Strecke mit Höhenprofil, ohne Bearbeiten
  const mia = await openApp(browser, 'mia');
  await expect(mia.page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 });
  await openOccurrence(mia.page, occ);
  const seen = mia.page.getByTestId('route-view');
  await expect(seen).toBeVisible({ timeout: 60_000 });
  await expect(seen.getByTestId('route-stats')).toContainText('4,4 km');
  await expect(seen.getByTestId('route-profile')).toContainText(/\d+–\d+ m/);
  // mit Kacheln (Manifest maps) die Karte, sonst die Linie ohne Hintergrund (28-karten prüft beides genauer)
  await expect(seen.getByTestId('route-line').or(seen.getByTestId('route-map'))).toBeVisible();
  await expect(seen.getByTestId('route-trim')).toHaveCount(0);
  // „Anhängen“ liegt im Menü „…“, das nur sieht, wer den Termin bearbeiten darf
  await expect(mia.page.getByTestId('occ-menu')).toHaveCount(0);
  for (const s of [tom, mia]) await s.ctx.close();
});

/** Testbild im Browser malen: Verlauf mit Rauschen, als PNG so schlecht komprimierbar wie ein Foto. */
async function drawImage(page: Page, width: number, height: number, noise: boolean) {
  await page.evaluate(
    async ([w, h, n]) => {
      const c = document.createElement('canvas');
      c.width = w as number;
      c.height = h as number;
      const x = c.getContext('2d')!;
      const d = x.createImageData(c.width, c.height);
      const px = new Uint32Array(d.data.buffer);
      for (let i = 0; i < px.length; i++) px[i] = 0xff000000 | (n ? (Math.random() * 0x3f3f3f) & 0x3f3f3f : 0) | ((i >> 14) & 0x7f) << 8;
      x.putImageData(d, 0, 0);
      (window as unknown as { testImage: Blob }).testImage = (await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png')))!;
    },
    [width, height, noise] as const,
  );
  return page.evaluate(() => (window as unknown as { testImage: Blob }).testImage.size);
}

type Fake = { name: string; type?: string; text?: string; image?: boolean };

/** Einfügen oder Ablegen auslösen, wie es der Browser mit Dateien tut; `image` nimmt das gemalte Testbild. */
const transfer = (page: Page, kind: 'paste' | 'dragover' | 'drop', files: Fake[], text = '') =>
  page.evaluate(
    ([kind, files, text]) => {
      const data = new DataTransfer();
      for (const f of files) data.items.add(new File([f.image ? (window as unknown as { testImage: Blob }).testImage : (f.text ?? 'x')], f.name, { type: f.type ?? '' }));
      if (text) data.setData('text/plain', text);
      const target = document.activeElement ?? document.body;
      const e =
        kind === 'paste'
          ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent(kind, { dataTransfer: data, bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    },
    [kind, files, text] as const,
  );

test('Bild einfügen: großes Bildschirmfoto aus der Zwischenablage wird verkleinert, gezeigt und gesendet', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const sent: number[] = [];
  await page.route('**/api/v1/files?*', async (r) => {
    sent.push(r.request().postDataBuffer()?.length ?? 0);
    await r.continue();
  });
  await openChannel(page, 'Schwimmen Frühgruppe');
  const bytes = await drawImage(page, 4032, 3024, true);
  expect(bytes, 'über der Grenze des Servers').toBeGreaterThan(10 * 1024 * 1024);
  // Echte Zwischenablage und Tastatur, nicht nur ein nachgebautes Ereignis
  await page.getByTestId('composer').fill('Schaut mal');
  await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'image/png': (window as unknown as { testImage: Blob }).testImage })]));
  await page.getByTestId('composer').press('ControlOrMeta+v');
  const row = page.getByTestId('staged-file');
  await expect(row).toContainText(/Bild-\d{4}-\d\d-\d\d-\d{6}/, { timeout: 60_000 });
  await expect(row.getByTestId('staged-preview')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByTestId('composer')).toHaveValue('Schaut mal');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toBeLessThan(5 * 1024 * 1024);
  const name = (await row.innerText()).match(/Bild-[\d-]+\.webp/)![0];
  await page.getByTestId('send').click();
  await expect(chatImage(page, name)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-staged')).toHaveCount(0);
  await expect.poll(async () => (await ownerSql<{ width: number; height: number }>(`SELECT width, height FROM attachment WHERE name = $1`, [name]))[0], { timeout: 30_000 }).toEqual({ width: 2048, height: 1536 });
  await ctx.close();
});

test('Originalgröße: aus, bis man sie einschaltet; der Chat zeigt das kleine Bild, Herunterladen liefert das Original', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  const sent: { original: boolean; bytes: number }[] = [];
  await page.route('**/api/v1/files?*', async (r) => {
    sent.push({ original: new URL(r.request().url()).searchParams.get('original') === '1', bytes: r.request().postDataBuffer()?.length ?? 0 });
    await r.continue();
  });
  await openChannel(page, 'Schwimmen Frühgruppe');
  const name = `Strecke-${Date.now()}`;
  const bytes = await drawImage(page, 4032, 3024, false);
  await page.getByTestId('composer').focus();
  await transfer(page, 'paste', [{ name: `${name}.png`, type: 'image/png', image: true }, { name: 'lauf.gif', type: 'image/gif' }, { name: 'Plan.pdf', type: 'application/pdf', text: '%PDF-1.4\n%1' }]);
  const row = page.getByTestId('staged-file').filter({ hasText: name });
  const original = page.getByTestId('staged-original');
  await expect(original).toHaveCount(1); // nur am PNG, nicht an GIF und PDF
  await expect(original).toHaveAttribute('aria-checked', 'false');
  for (const i of [2, 1]) await page.getByTestId('staged-remove').nth(i).click();
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 60_000 });
  await expect(row).toContainText(`${name}.webp`);
  sent.length = 0;

  await original.click();
  await expect(row).toContainText('Original zum Herunterladen', { timeout: 60_000 });
  await expect(row).toContainText(`${name}.png`);
  await expect(original).toHaveAttribute('aria-checked', 'true');
  expect(sent).toEqual([{ original: true, bytes }]);
  // hin und zurück lädt nicht noch einmal hoch
  await original.click();
  await expect(row).toContainText(`${name}.webp`);
  await original.click();
  await expect(row).toContainText(`${name}.png`);
  expect(sent).toHaveLength(1);
  await page.getByTestId('send').click();
  await expect(chatImage(page, `${name}.png`)).toBeVisible({ timeout: 30_000 });
  // die nicht gesendete Fassung ist verworfen und zählt nicht mehr im Kontingent
  const open = () => ownerSql<{ name: string }>(`SELECT name FROM file f WHERE name LIKE $1 AND purge_after IS NULL AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.file_id = f.id)`, [`${name}%`]);
  await expect.poll(open, { timeout: 30_000 }).toEqual([]);
  await ctx.close();

  const mia = await openApp(browser, 'mia');
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  await chatImage(mia.page, `${name}.png`).click({ timeout: 60_000 });
  const viewer = mia.page.getByTestId('image-viewer');
  await expect.poll(() => viewer.getByTestId('image-viewer-current').locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth), { timeout: 30_000 }).toBe(2048);
  const download = mia.page.waitForEvent('download');
  await viewer.getByTestId('image-viewer-download').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${name}.png`);
  const png = readFileSync(await file.path());
  expect([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(['PNG', 4032, 3024]);
  await mia.ctx.close();
});

test('Originalgröße: zu große Bilder bleiben verkleinert, ein Hinweis sagt warum', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  let uploads = 0;
  await page.route('**/api/v1/files?*', async (r) => {
    uploads++;
    await r.continue();
  });
  await openChannel(page, 'Schwimmen Frühgruppe');
  expect(await drawImage(page, 4032, 3024, true)).toBeGreaterThan(10 * 1024 * 1024);
  await page.getByTestId('composer').focus();
  await transfer(page, 'paste', [{ name: 'Riesig.png', type: 'image/png', image: true }]);
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('staged-original').click();
  await expect(page.getByTestId('staged-note')).toContainText('höchstens 10 MB und 25 Megapixel');
  await expect(page.getByTestId('staged-original')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('send')).toBeEnabled();
  expect(uploads).toBe(1);
  await ctx.close();
});

/** Testbild (3000 × 2000, PNG) als Datei für den Dateidialog. */
async function pngFile(page: Page, name: string) {
  await drawImage(page, 3000, 2000, false);
  const b64 = await page.evaluate(async () => {
    const b = new Uint8Array(await (window as unknown as { testImage: Blob }).testImage.arrayBuffer());
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  });
  return { name, mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') };
}

/** Großansicht zeigt das kleine Bild, „Herunterladen“ liefert das Original. */
async function expectOriginal(page: Page, name: string) {
  const viewer = page.getByTestId('image-viewer');
  await expect.poll(() => viewer.getByTestId('image-viewer-current').locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth), { timeout: 30_000 }).toBe(2048);
  const download = page.waitForEvent('download');
  await viewer.getByTestId('image-viewer-download').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(name);
  const png = readFileSync(await file.path());
  expect([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual(['PNG', 3000, 2000]);
}

test('Originalgröße am Termin: Bilder warten auf „Anhängen“, andere Dateien hängen sofort an', async ({ browser }) => {
  const run = Date.now();
  const occ = await tomsOccurrence(`E2E Original ${run}`);
  const { ctx, page } = await openApp(browser, 'tom');
  await expect(page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 });
  await openOccurrence(page, occ);
  const attached = () => ownerSql<{ name: string }>(`SELECT name FROM attachment WHERE owner_id = $1 ORDER BY name`, [occ]).then((r) => r.map((x) => x.name));

  // zwei Bilder warten; ein PDF dazwischen hängt gleich an und nimmt sie nicht mit
  await choose(page, 'occurrence-attach', await pngFile(page, `Gross-${run}.png`));
  await expect(page.getByTestId('attach-images')).toBeEnabled({ timeout: 60_000 });
  await choose(page, 'occurrence-attach', { name: `Klein-${run}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('staged-original')).toHaveCount(2);
  await expect(page.getByTestId('attach-images')).toBeEnabled({ timeout: 60_000 });
  await choose(page, 'occurrence-attach', { name: `Plan-${run}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%1') });
  await expect.poll(attached, { timeout: 60_000 }).toEqual([`Plan-${run}.pdf`]);
  await expect(page.getByTestId('staged-file')).toHaveCount(2);
  await expect(page.getByTestId('attach-waiting')).toContainText('Noch nicht angehängt');

  await page.getByTestId('staged-original').first().click();
  await expect(page.getByTestId('staged-file').first()).toContainText('Original zum Herunterladen', { timeout: 60_000 });
  await page.getByTestId('attach-images').click();
  await expect(page.getByTestId('staged-file')).toHaveCount(0);
  await expect(page.getByTestId('attach-waiting')).toHaveCount(0);
  await expect.poll(attached, { timeout: 60_000 }).toEqual([`Gross-${run}.png`, `Klein-${run}.webp`, `Plan-${run}.pdf`]);
  await page.getByTestId('att-image').filter({ has: page.locator(`img[src*="Gross-${run}.png"]`) }).click();
  await expectOriginal(page, `Gross-${run}.png`);
  await ctx.close();
});

test('Originalgröße an der Neuigkeit: Schalter im Formular, Herunterladen liefert das Original', async ({ browser }) => {
  const run = Date.now();
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const { ctx, page } = await openApp(browser, 'tom');
  await page.goto(`/groups/${schwimmen}`);
  await page.getByTestId('tab-info').click();
  await page.getByTestId('rudel-news-write').click();
  await page.getByTestId('news-title').fill(`E2E Original ${run}`);
  await page.getByTestId('news-body').fill('Fotos vom Wochenende');
  await choose(page, 'news-attach-image', await pngFile(page, `Foto-${run}.png`));
  await expect(page.getByTestId('news-submit')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('staged-original').click();
  await expect(page.getByTestId('staged-file')).toContainText('Original zum Herunterladen', { timeout: 60_000 });
  await page.getByTestId('news-submit').click();
  await page.getByTestId('news-image').click({ timeout: 60_000 });
  await expectOriginal(page, `Foto-${run}.png`);
  await ctx.close();
});

test('Einfügen: Text aus Word hat Vorrang, Videos und Bearbeiten geben einen Hinweis, Entfernen bricht ab', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  let uploads = 0;
  await page.route('**/api/v1/files?*', async (r) => {
    uploads++;
    await new Promise((go) => setTimeout(go, 1500));
    await r.continue().catch(() => undefined); // abgebrochen
  });
  await openChannel(page, 'Schwimmen Frühgruppe');
  const composer = page.getByTestId('composer');
  await drawImage(page, 60, 40, false);
  await composer.focus();
  // Word legt zum Text ein Bild davon dazu: Der Browser fügt den Text ein
  expect(await transfer(page, 'paste', [{ name: 'image.png', type: 'image/png', image: true }], 'Zeile aus Word')).toBe(false);
  await expect(page.getByTestId('chat-staged')).toHaveCount(0);
  // Video: Hinweis ohne Hochladen
  expect(await transfer(page, 'paste', [{ name: 'lauf.mp4', type: 'video/mp4' }])).toBe(true);
  await expect(page.getByTestId('staged-file')).toContainText('Videos lassen sich nicht anhängen');
  await page.getByTestId('staged-remove').click();
  expect(uploads).toBe(0);

  // Drei auf einmal: höchstens zwei laufen, die dritte wartet und lädt nach dem Entfernen gar nicht erst hoch
  await transfer(page, 'paste', [1, 2, 3].map((i) => ({ name: `Plan ${i}.pdf`, type: 'application/pdf', text: `%PDF-1.4\n%${i}` })));
  await expect(page.getByTestId('staged-file')).toHaveCount(3);
  await expect.poll(() => uploads).toBe(2);
  await expect(page.getByTestId('send')).toBeDisabled();
  await page.getByTestId('staged-remove').nth(2).click();
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 30_000 });
  expect(uploads).toBe(2);
  await expect(page.getByTestId('staged-file')).toHaveCount(2);
  // Mehr als zehn
  await transfer(page, 'paste', Array.from({ length: 9 }, (_, i) => ({ name: `Mehr ${i}.mp4`, type: 'video/mp4' })));
  await expect(page.getByTestId('upload-notice')).toHaveText('Es passen nur noch 8 weitere Anhänge dazu.');
  await expect(page.getByTestId('staged-file')).toHaveCount(10);
  const text = `Mit Plänen ${Date.now()}`;
  await composer.fill(text);
  await page.getByTestId('send').click();
  const mine = page.getByTestId('message').filter({ hasText: text });
  await expect(mine).not.toContainText('wird gesendet', { timeout: 30_000 });
  await expect(page.getByTestId('chat-staged')).toHaveCount(0);

  await mine.getByText(text).click();
  await page.getByTestId('msg-edit').click();
  await composer.focus();
  await transfer(page, 'paste', [{ name: 'image.png', type: 'image/png', image: true }]);
  await expect(page.getByTestId('upload-notice')).toHaveText('Beim Bearbeiten lassen sich keine Dateien anhängen.');
  await page.getByTestId('composer-cancel').click();
  await expect(page.getByTestId('upload-notice')).toHaveCount(0);
  await ctx.close();
});

test('Hineinziehen: Hinweisfläche, Ablegen hängt an; ohne Unterhaltung passiert nichts', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom', { width: 1280, height: 800 }, false, { isMobile: false, hasTouch: false });
  const pdf = [{ name: 'Trainingsplan.pdf', type: 'application/pdf', text: '%PDF-1.4\n%x' }];
  expect(await transfer(page, 'dragover', pdf)).toBe(false); // Kalender
  await openChannel(page, 'Schwimmen Frühgruppe');
  expect(await transfer(page, 'dragover', pdf)).toBe(true);
  await expect(page.getByTestId('drop-hint')).toBeVisible();
  await page.screenshot({ path: 'reports/hineinziehen.png' });
  expect(await transfer(page, 'drop', pdf)).toBe(true);
  await expect(page.getByTestId('drop-hint')).toHaveCount(0);
  await expect(page.getByTestId('staged-file')).toContainText('Trainingsplan.pdf');
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 30_000 });
  await drawImage(page, 1200, 800, false);
  await transfer(page, 'drop', [{ name: 'Strecke.png', type: 'image/png', image: true }]);
  await expect(page.getByTestId('staged-preview')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: 'reports/angehaengt.png' });
  await ctx.close();
});
