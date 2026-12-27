import { expect, type Locator, type Page, test } from '@playwright/test';

import { chatRow, openApp, openChannel, openChats, ownerSql, resetReportLimit, say, type Session } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** 1 × 1 Pixel PNG */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

/** Eigenes Thema, damit nur die Bilder dieses Tests zur Unterhaltung gehören. */
async function newTopic(page: Page, subject: string) {
  await openChannel(page, 'Schwimmen Frühgruppe');
  await page.getByTestId('tab-themen').click();
  await page.getByTestId('topic-new').click();
  await page.getByTestId('topic-subject').fill(subject);
  await page.getByTestId('topic-create').click();
  await expect(page.getByTestId('conversation-page')).toBeVisible({ timeout: 30_000 });
  // bis der Server das Thema hat: Anhängen braucht ihn
  await expect.poll(async () => (await ownerSql(`SELECT 1 FROM conversation WHERE subject = $1`, [subject])).length, { timeout: 30_000 }).toBe(1);
}

async function sendImages(page: Page, names: string[], text = '') {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('chat-attach').click();
  await (await chooser).setFiles(names.map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: PNG })));
  if (text) await page.getByTestId('composer').fill(text);
  await expect(page.getByTestId('send')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('send').click();
  await expect(page.getByTestId('chat-staged')).toHaveCount(0);
  for (const n of names) await expect(thumb(page, n)).toBeVisible({ timeout: 30_000 });
}

const viewer = (page: Page) => page.getByTestId('image-viewer');
/** Das gezeigte Bild; die Nachbarn sind auch schon da, aber nicht hier. Der Dateiname steht nur in der Abruf-URL. */
const shows = (page: Page, name: string): Promise<void> => expect(page.getByTestId('image-viewer-current').locator('img')).toHaveAttribute('src', new RegExp(`${name}\\.webp`), { timeout: 30_000 });
const thumb = (page: Page, name: string): Locator => page.getByTestId('msg-image').filter({ has: page.locator(`img[src*="${name}.webp"]`) });

async function swipe(page: Page, dx: number) {
  const box = (await page.getByTestId('image-viewer-stage').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const at = (d: number) => [{ x: x + d, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at((dx * i) / 8) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

const close = async (...sessions: Session[]) => {
  for (const s of sessions) await s.ctx.close();
};

test('Chat: durch alle Bilder der Unterhaltung blättern, mit Pfeilen, Tasten und Wischen', async ({ browser }) => {
  const stamp = String(Date.now()).slice(-8);
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((x) => `${x}-${stamp}`);
  const subject = `E2E Bilder ${stamp}`;
  const tom = await openApp(browser, 'tom');
  await newTopic(tom.page, subject);
  await sendImages(tom.page, [a, b], 'Zwei vom Start');
  await say(tom.page, 'Dazwischen Text');
  await sendImages(tom.page, [c]);

  const mia = await openApp(browser, 'mia');
  const page = mia.page;
  await openChats(page);
  await chatRow(page, subject).click();
  await expect(thumb(page, c)).toBeVisible({ timeout: 60_000 });

  // Vom letzten zurück bis zum ersten: kein Sprung herum, am Ende fehlt der Pfeil
  await thumb(page, c).click();
  await shows(page, c);
  await expect(page.getByTestId('image-viewer-title')).toContainText('Tom');
  await expect(page.getByTestId('image-viewer-detail')).toHaveText(/, \d{2}:\d{2}$/);
  await expect(page.getByTestId('image-viewer-next')).toHaveCount(0);
  const arrow = (await page.getByTestId('image-viewer-prev').boundingBox())!;
  expect(Math.min(arrow.width, arrow.height)).toBeGreaterThanOrEqual(44);
  await page.getByTestId('image-viewer-prev').click();
  await shows(page, b);
  await page.keyboard.press('ArrowLeft');
  await shows(page, a);
  await expect(page.getByTestId('image-viewer-prev')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await shows(page, a);

  // Wischen blättert und schließt nicht; am Ende federt es zurück
  await swipe(page, -200);
  await shows(page, b);
  await swipe(page, 200);
  await shows(page, a);
  await swipe(page, 200);
  await shows(page, a);
  await expect(viewer(page)).toBeVisible();

  // Neues Bild kommt dazu, während die Ansicht offen ist
  await sendImages(tom.page, [d]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await shows(page, c);
  await expect(page.getByTestId('image-viewer-next')).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press('ArrowRight');
  await shows(page, d);
  // Das gezeigte verschwindet: das nächste rückt nach, hier das davor
  await ownerSql(`UPDATE message SET deleted_at = now() WHERE id = (SELECT owner_id FROM attachment WHERE name = $1)`, [`${d}.webp`]);
  await shows(page, c);

  // Melden gilt für das gezeigte Bild; „Danke“ bleibt stehen, danach geht es mit dem nächsten weiter
  await page.keyboard.press('ArrowLeft');
  await shows(page, b);
  await resetReportLimit('mia');
  await page.getByTestId('image-viewer-report').click();
  await page.getByTestId('report-reason-personal_data').click();
  await page.getByTestId('report-submit').click();
  await expect(page.getByTestId('report-thanks')).toBeVisible();
  await page.getByTestId('report-done').click();
  await shows(page, c);
  await page.getByTestId('image-viewer-prev').click();
  await shows(page, a);

  // Das gemeldete Bild ist für alle anderen ausgeblendet und fehlt beim Blättern; Tom merkt davon nichts
  const ole = await openApp(browser, 'ole');
  await openChats(ole.page);
  await chatRow(ole.page, subject).click();
  await expect(ole.page.getByTestId('att-image-held')).toHaveCount(1, { timeout: 60_000 });
  await thumb(ole.page, c).click();
  await shows(ole.page, c);
  await ole.page.getByTestId('image-viewer-prev').click();
  await shows(ole.page, a);
  await expect(ole.page.getByTestId('image-viewer-prev')).toHaveCount(0);
  await thumb(tom.page, c).click();
  await shows(tom.page, c);
  await tom.page.getByTestId('image-viewer-prev').click();
  await expect(tom.page.getByTestId('image-viewer-current').locator('img')).toBeVisible({ timeout: 30_000 });
  await tom.page.getByTestId('image-viewer-prev').click();
  await shows(tom.page, a);

  // Zur Nachricht
  await page.getByTestId('image-viewer-goto').click();
  await expect(viewer(page)).toHaveCount(0);
  await expect(page.getByTestId('msg-focused')).toContainText('Zwei vom Start');
  // Tipp auf das Bild und Esc schließen
  await thumb(page, a).click();
  await shows(page, a);
  await page.getByTestId('image-viewer-current').click();
  await expect(viewer(page)).toHaveCount(0);
  await thumb(page, a).click();
  await shows(page, a);
  await expect(page.getByRole('dialog')).toBeVisible(); // Esc gilt erst, wenn die Ansicht eingeblendet ist
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  await close(tom, mia, ole);
});

test('Chat: am ältesten Bild lädt die Ansicht weiter zurück, der Verlauf zeigt alte Anhänge', async ({ browser }) => {
  const stamp = String(Date.now()).slice(-8);
  const subject = `E2E Altes ${stamp}`;
  const [neu, alt] = [`Neu-${stamp}`, `Alt-${stamp}`];
  const tom = await openApp(browser, 'tom');
  await newTopic(tom.page, subject);
  await sendImages(tom.page, [alt], 'Von damals');
  // Vor 200 Tagen geschrieben: außerhalb der 90 Tage, die auf dem Gerät liegen (`in_window` pflegt sonst der Worker)
  await expect.poll(async () => (await ownerSql(`SELECT 1 FROM attachment WHERE name = $1`, [`${alt}.webp`])).length, { timeout: 30_000 }).toBe(1);
  await ownerSql(`UPDATE message SET created_at = now() - interval '200 days', in_window = false WHERE id = (SELECT owner_id FROM attachment WHERE name = $1)`, [`${alt}.webp`]);
  await sendImages(tom.page, [neu]);

  const mia = await openApp(browser, 'mia', undefined, true);
  const page = mia.page;
  await openChats(page);
  await chatRow(page, subject).click();
  await expect(thumb(page, neu)).toBeVisible({ timeout: 60_000 });
  await expect(thumb(page, alt)).toHaveCount(0); // nicht auf dem Gerät

  // Ohne Verbindung: Hinweis statt Bild, später noch einmal. Die Vorschau muss vorher geladen sein, sonst fehlt sie offline
  await expect.poll(() => thumb(page, neu).locator('img').first().evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
  mia.setOffline!(true);
  await thumb(page, neu).click();
  await expect(page.getByTestId('image-viewer-offline')).toContainText('Ältere Bilder brauchen eine Verbindung', { timeout: 60_000 });
  mia.setOffline!(false);
  await page.getByTestId('image-viewer-retry').click();
  await page.getByTestId('image-viewer-prev').click({ timeout: 60_000 });
  await shows(page, alt);
  await expect.poll(() => page.getByTestId('image-viewer-current').locator('img').evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
  await expect(page.getByTestId('image-viewer-prev')).toHaveCount(0);

  // Zur Nachricht: Der Chat lädt den Verlauf bis dorthin nach, samt Bild
  await page.getByTestId('image-viewer-goto').click();
  await expect(page.getByTestId('msg-focused')).toContainText('Von damals', { timeout: 30_000 });
  await expect(thumb(page, alt)).toBeVisible();
  await close(tom, mia);
});

test('Neuigkeit: Zähler „1 von 3“, blättern am Computer mit den Pfeiltasten', async ({ browser }) => {
  const stamp = String(Date.now()).slice(-8);
  const names = ['N1', 'N2', 'N3'].map((x) => `${x}-${stamp}`);
  const tom = await openApp(browser, 'tom', { width: 1280, height: 800 });
  const page = tom.page;
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  await page.goto(`/groups/${schwimmen}`);
  await page.getByTestId('tab-info').click();
  await page.getByTestId('rudel-news-write').click();
  await page.getByTestId('news-title').fill(`E2E Blättern ${stamp}`);
  await page.getByTestId('news-body').fill('Fotos');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('news-attach-image').click();
  await (await chooser).setFiles(names.map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: PNG })));
  await expect(page.getByTestId('staged-file')).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId('news-submit')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('news-submit').click();
  await expect(page.getByTestId('news-image')).toHaveCount(3, { timeout: 60_000 });
  await page.getByTestId('news-image').first().click();
  await expect(page.getByTestId('image-viewer-detail')).toHaveText('1 von 3');
  await expect(page.getByTestId('image-viewer-goto')).toHaveCount(0);
  await shows(page, names[0]);
  await page.keyboard.press('ArrowRight');
  await page.getByTestId('image-viewer-next').click();
  await expect(page.getByTestId('image-viewer-detail')).toHaveText('3 von 3');
  await shows(page, names[2]);
  await expect(page.getByTestId('image-viewer-next')).toHaveCount(0);
  await page.getByTestId('image-viewer-close').click();
  await expect(viewer(page)).toHaveCount(0);
  await close(tom);
});
