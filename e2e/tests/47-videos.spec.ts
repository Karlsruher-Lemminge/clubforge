import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, openApp, openChannel, openChats, ownerSql, resetReportLimit } from './helpers';

test.describe.configure({ timeout: 240_000, mode: 'serial' });
test.use({ actionTimeout: 30_000 });

const RUDEL = 'Schwimmen Frühgruppe';
/** Drei Sekunden Testbild mit Ton, 320 × 180 */
const CLIP = readFileSync(path.join(__dirname, 'clips', 'clip.mp4'));

/** Nur der Kopf einer MP4-Datei mit dieser Dauer: Die App liest nicht mehr, bevor sie ein zu langes Video ablehnt. */
function header(seconds: number): Buffer {
  const box = (type: string, body: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length + 8);
    return Buffer.concat([size, Buffer.from(type), body]);
  };
  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(1000, 12);
  mvhd.writeUInt32BE(seconds * 1000, 16);
  return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('mvhd', mvhd))]);
}

async function choose(page: Page, name: string, buffer: Buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('chat-attach').click();
  await (await chooser).setFiles({ name, mimeType: 'video/mp4', buffer });
}

const setting = (key: string) => ownerSql<{ value: Record<string, unknown> }>(`SELECT value FROM club_setting WHERE key = $1`, [key]).then((r) => r[0]?.value);
let modulesBefore: Record<string, unknown> | undefined;

test.beforeAll(async () => {
  modulesBefore = await setting('modules');
  await ownerSql(`DELETE FROM club_setting WHERE key = 'videos'`);
  await ownerSql(`UPDATE club_setting SET value = value - 'videos' WHERE key = 'modules'`);
});

test.afterAll(async () => {
  await ownerSql(`DELETE FROM club_setting WHERE key = 'videos'`);
  if (modulesBefore) await ownerSql(`UPDATE club_setting SET value = $1::jsonb WHERE key = 'modules'`, [JSON.stringify(modulesBefore)]);
  else await ownerSql(`DELETE FROM club_setting WHERE key = 'modules'`);
});

test('Verwaltung: Videos sind aus, Ada schaltet sie ein und stellt die Höchstdauer ein', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'ada');
  await page.goto('/admin/standards');
  await page.getByTestId('def-topic-files-toggle').click({ timeout: 60_000 });
  await expect(page.getByTestId('def-person-gb')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('def-topic-videos')).toHaveCount(0);
  await page.goto('/admin/module');
  const toggle = page.getByTestId('module-videos');
  await expect(page.getByTestId('module-row-videos')).toContainText('Neue Videos sind nicht möglich', { timeout: 60_000 });
  await toggle.click();
  await expect.poll(async () => (await setting('modules'))?.videos).toBe(true);

  await page.goto('/admin/standards');
  await page.getByTestId('def-topic-videos-toggle').click({ timeout: 60_000 });
  const seconds = page.getByTestId('def-video-seconds');
  await expect(seconds).toHaveValue('30', { timeout: 60_000 });
  await expect(page.getByTestId('def-video-parallel')).toHaveValue('1');
  for (const bad of ['', '9', '301']) {
    await seconds.fill(bad);
    await expect(page.getByTestId('def-video-seconds-error')).toContainText('von 10 bis 300');
    await expect(page.getByTestId('def-video-save')).toBeDisabled();
  }
  await seconds.fill('10');
  await page.getByTestId('def-video-parallel').fill('2');
  await page.getByTestId('def-video-save').click();
  await expect(page.getByTestId('admin-done')).toHaveText('Gespeichert: Videos bis 10 Sekunden');
  await expect.poll(() => setting('videos')).toEqual({ max_seconds: 10, parallel: 2 });
  await ctx.close();
});

/** Der Server liefert das Video aus. Ob es läuft, lässt sich hier nicht prüfen: Der Testbrowser kann kein H.264. */
const videoPart = (page: Page) => page.waitForResponse((r) => r.request().resourceType() === 'media' && r.status() === 206, { timeout: 60_000 });

test('Chat: Tom schickt ein Video, Mia spielt es ab und meldet es; ausgeblendet für andere, nicht für Tom', async ({ browser }) => {
  const stamp = Date.now();
  await ownerSql(`DELETE FROM attachment WHERE kind = 'video'`); // Reste eines abgebrochenen Laufs
  const tom = await openApp(browser, 'tom');
  await openChannel(tom.page, RUDEL);
  await expect(tom.page.getByTestId('chat-attach')).toBeVisible({ timeout: 60_000 });

  // Zu lang: abgelehnt, bevor etwas hochgeladen wird
  let uploads = 0;
  tom.page.on('request', (r) => r.url().includes('/files/videos') && uploads++);
  await choose(tom.page, 'lang.mp4', header(95));
  await expect(tom.page.getByTestId('staged-file')).toContainText('Das Video ist zu lang (1:35, erlaubt sind 0:10)', { timeout: 30_000 });
  await tom.page.getByTestId('staged-remove').click();
  expect(uploads).toBe(0);

  await choose(tom.page, `E2E-${stamp}.mp4`, CLIP);
  await expect(tom.page.getByTestId('staged-file')).toContainText('wird nach dem Senden umgewandelt', { timeout: 30_000 });
  await tom.page.getByTestId('send').click();
  const row = () => ownerSql<{ id: string; video_status: string; duration_ms: number; width: number }>(`SELECT id, video_status, duration_ms, width FROM attachment WHERE name = $1`, [`E2E-${stamp}.mp4`]).then((r) => r[0]);
  await expect(tom.page.getByTestId('msg-video').last()).toBeVisible();
  await expect.poll(async () => (await row())?.video_status, { timeout: 90_000 }).toBe('ok');
  const done = await row();
  expect([Math.round(done.duration_ms / 1000), done.width]).toEqual([3, 320]); // Tonspur etwas länger als das Bild

  // Die Suche findet es über den Dateinamen, nennt ihn aber nicht
  const hit = async () => {
    await tom.page.goto('/suche');
    await tom.page.getByTestId('search-input').fill(`E2E-${stamp}`);
    const row = tom.page.getByTestId('search-hit-file').first();
    await expect(row).toContainText('0:03', { timeout: 60_000 });
    return row.innerText();
  };
  const hitBefore = await hit();
  expect(hitBefore).toContain('Video');
  expect(hitBefore).not.toContain(String(stamp));
  await openChannel(tom.page, RUDEL);

  const mia = await openApp(browser, 'mia');
  await openChats(mia.page);
  await expect(chatByTitle(mia.page, RUDEL).getByTestId('chat-preview')).toContainText('Tom: 🎬 Video', { timeout: 60_000 });
  await openChannel(mia.page, RUDEL);
  const tile = mia.page.getByRole('button', { name: 'Video abspielen, 0:03' }).last();
  await expect(tile).toBeVisible({ timeout: 60_000 });
  await expect(tile.getByTestId('video-duration')).toHaveText('0:03');
  await expect.poll(() => tile.locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);

  const part = videoPart(mia.page);
  await tile.click();
  const viewer = mia.page.getByTestId('video-viewer');
  await expect(viewer.getByTestId('video-player')).toHaveAttribute('controls', '');
  expect((await part).headers()['content-type']).toBe('video/mp4');

  const ole = await openApp(browser, 'ole');
  await openChannel(ole.page, RUDEL);
  const oles = ole.page.getByTestId('msg-video').last();
  await expect(oles).toHaveAttribute('aria-label', 'Video abspielen, 0:03', { timeout: 60_000 });
  const toms = tom.page.getByTestId('msg-video').last();
  await expect(toms).toHaveAttribute('aria-label', 'Video abspielen, 0:03', { timeout: 60_000 });
  const before = await toms.evaluate((e) => [e.outerHTML.replace(/https?:[^"&]*(&[^"]*)?/g, ''), e.clientWidth, e.clientHeight]);

  await resetReportLimit('mia');
  await viewer.getByTestId('image-viewer-report').click();
  await mia.page.getByTestId('report-reason-personal_data').click();
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible();
  await mia.page.getByTestId('report-done').click();
  await expect(viewer).toHaveCount(0);
  await expect(mia.page.getByTestId('msg-video')).toHaveCount(0); // selbst gemeldet: ganz weg

  // Für andere ausgeblendet; Tom merkt nichts, auch nach dem Neuladen nicht
  await expect(ole.page.getByTestId('att-video-held')).toHaveText('Video wird geprüft', { timeout: 60_000 });
  await expect(ole.page.getByTestId('msg-video')).toHaveCount(0);
  await tom.page.reload();
  await expect.poll(() => toms.locator('img').evaluate((e: HTMLImageElement) => e.naturalWidth), { timeout: 60_000 }).toBeGreaterThan(0);
  expect(await toms.evaluate((e) => [e.outerHTML.replace(/https?:[^"&]*(&[^"]*)?/g, ''), e.clientWidth, e.clientHeight])).toEqual(before);
  const own = videoPart(tom.page);
  await toms.click();
  await expect(tom.page.getByTestId('video-viewer').getByTestId('video-player')).toBeVisible();
  expect((await own).headers()['content-type']).toBe('video/mp4');
  await expect(tom.page.getByTestId('video-viewer')).not.toContainText(`E2E-${stamp}`);
  const download = tom.page.waitForEvent('download');
  await tom.page.getByTestId('image-viewer-download').click();
  expect((await download).suggestedFilename()).toBe(`E2E-${stamp}.mp4`);
  expect(await hit()).toBe(hitBefore);
  await ownerSql(`DELETE FROM report WHERE target_id = $1`, [done.id]);
  await expect(oles).toBeVisible({ timeout: 60_000 });
  for (const s of [tom, mia, ole]) await s.ctx.close();
});

test('Erst nach Freigabe: Oles Video wartet, Ada sieht es an und gibt es frei', async ({ browser }) => {
  const [ada, ole, mia] = [await openApp(browser, 'ada'), await openApp(browser, 'ole'), await openApp(browser, 'mia')];
  const name = `E2E-Freigabe-${Date.now()}.mp4`;
  try {
    await ownerSql(`DELETE FROM attachment WHERE kind = 'video'`);
    await ownerSql(`INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'moderation', '{"image_approval": true}') ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
    for (const s of [ole, mia]) await openChannel(s.page, RUDEL);
    await choose(ole.page, name, CLIP);
    await expect(ole.page.getByTestId('staged-file')).toContainText('wird nach dem Senden umgewandelt', { timeout: 30_000 });
    await ole.page.getByTestId('send').click();
    await expect(mia.page.getByTestId('att-video-held')).toBeVisible({ timeout: 60_000 });
    await expect(ole.page.getByTestId('att-video-held-mine')).toContainText('Wartet auf Freigabe', { timeout: 60_000 });
    await expect.poll(() => ownerSql<{ id: string }>(`SELECT id FROM attachment WHERE name = $1 AND video_status = 'ok' AND review_state = 'pending'`, [name]).then((r) => r.length), { timeout: 90_000 }).toBe(1);
    const [{ id }] = await ownerSql<{ id: string }>(`SELECT id FROM attachment WHERE name = $1`, [name]);
    const shown = videoPart(ada.page);
    await ada.page.goto('/admin/meldungen');
    const card = ada.page.getByTestId(`approval-${id}`);
    await expect(card.getByTestId('approval-video')).toBeVisible({ timeout: 60_000 });
    expect((await shown).headers()['content-type']).toBe('video/mp4');
    await card.getByTestId('approval-approve').click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    await expect(mia.page.getByTestId('msg-video')).toBeVisible({ timeout: 60_000 });
    await expect(ole.page.getByTestId('att-video-held-mine')).toHaveCount(0);
  } finally {
    await ownerSql(`DELETE FROM club_setting WHERE key = 'moderation'`);
    for (const s of [ada, ole, mia]) await s.ctx.close();
  }
});

test('Chat: kein Video, sondern Müll mit der Endung: Grund am Anhang', async ({ browser }) => {
  const { ctx, page } = await openApp(browser, 'tom');
  await openChannel(page, RUDEL);
  await choose(page, 'kaputt.mp4', Buffer.alloc(4000, 'x'));
  await expect(page.getByTestId('staged-file')).toContainText('Dieses Videoformat geht nicht', { timeout: 30_000 });
  await ctx.close();
});
