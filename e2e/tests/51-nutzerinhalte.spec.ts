import { expect, type Page, test } from '@playwright/test';

import { openApp, openChannel, ownerSql, PERSONAS, resetReportLimit, say } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** Nutzerinhalte (Entwurf 2026-12-22 § 4.3): ausgeblendete Bilder, Freigabe, Wortfilter, Blockieren im Profil. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const CHANNEL = 'Schwimmen Frühgruppe';

async function sendImage(page: Page, name: string, text: string) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('chat-attach').click();
  await (await chooser).setFiles({ name: `${name}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('chat-staged')).toContainText(name, { timeout: 30_000 });
  await page.getByTestId('composer').fill(text);
  await page.getByTestId('send').click();
}

const row = (page: Page, text: string) => page.getByTestId('message').filter({ hasText: text });

test('Gemeldetes Bild: für alle anderen sofort ein Platzhalter, nach „kein Verstoß“ wieder da', async ({ browser }) => {
  const [ole, mia, tom] = [await openApp(browser, 'ole'), await openApp(browser, 'mia'), await openApp(browser, 'tom')];
  const text = `E2E Bild ${Date.now()}`;
  for (const s of [ole, mia, tom]) await openChannel(s.page, CHANNEL);
  await sendImage(ole.page, text.replace(/ /g, '-'), text);
  await expect(row(tom.page, text).getByTestId('msg-image')).toBeVisible({ timeout: 60_000 });
  await resetReportLimit('mia');
  await row(mia.page, text).getByTestId('msg-image').click({ timeout: 60_000 });
  await mia.page.getByTestId('image-viewer-report').click();
  await mia.page.getByTestId('report-reason-other').click();
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });

  await expect(row(tom.page, text).getByTestId('att-image-held')).toBeVisible({ timeout: 60_000 });
  await expect(row(tom.page, text).getByTestId('msg-image')).toHaveCount(0);
  // Ole erfährt nichts von der Meldung: Der Stand ist auf dem Gerät, sein Bild sieht aus wie vorher
  await expect(row(ole.page, text).getByTestId('msg-image').locator('img')).toBeVisible({ timeout: 60_000 });
  await ole.page.reload();
  await expect(row(ole.page, text).getByTestId('msg-image').locator('img')).toBeVisible({ timeout: 60_000 });
  await expect(row(ole.page, text).getByTestId('att-image-held-mine')).toHaveCount(0);
  await expect(row(ole.page, text)).not.toContainText('geprüft');

  const [{ id }] = await ownerSql<{ id: string }>(
    `SELECT r.id FROM report r JOIN attachment a ON a.id = r.target_id JOIN message m ON m.id = a.owner_id WHERE m.body = $1`, [text]);
  await tom.page.goto(`/meldungen/${id}`);
  await expect(tom.page.getByTestId('review-image')).toBeVisible({ timeout: 30_000 });
  await tom.page.getByTestId('review-submit').click(); // vorausgewählt: kein Verstoß
  await expect(tom.page.getByTestId('review-result')).toBeVisible({ timeout: 30_000 });
  await openChannel(tom.page, CHANNEL);
  await expect(row(tom.page, text).getByTestId('msg-image')).toBeVisible({ timeout: 60_000 });
  for (const s of [ole, mia, tom]) await s.ctx.close();
});

test('Linkvorschau einer gemeldeten Nachricht: für andere weg, für die Autorin unverändert', async ({ browser }) => {
  const [ole, mia, tom] = [await openApp(browser, 'ole'), await openApp(browser, 'mia'), await openApp(browser, 'tom')];
  for (const s of [ole, mia, tom]) await openChannel(s.page, CHANNEL);
  const url = `https://lauf.example.org/${Date.now()}`;
  await say(ole.page, `Vorschau ${url}`);
  await expect(row(tom.page, url)).toBeVisible({ timeout: 60_000 });
  // Die Seite gibt es nicht: Ein Abruf des Workers endet ohne Karte und überschreibt diese nicht
  const card = { url, title: 'Herbstlauf', domain: 'lauf.example.org' };
  await expect.poll(async () => (await ownerSql('UPDATE message SET link_preview = $1, updated_at = now() WHERE body = $2 AND NOT EXISTS (SELECT 1 FROM link_preview_job j WHERE j.message_id = message.id) RETURNING id', [JSON.stringify(card), `Vorschau ${url}`])).length, { timeout: 30_000 }).toBe(1);
  for (const s of [ole, mia, tom]) await expect(row(s.page, url).getByTestId('link-card')).toBeVisible({ timeout: 60_000 });

  await resetReportLimit('mia');
  await row(mia.page, url).click({ position: { x: 12, y: 12 } });
  await mia.page.getByTestId('msg-report').click();
  await mia.page.getByTestId('report-reason-spam').click();
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });
  await expect(row(tom.page, url).getByTestId('link-card')).toHaveCount(0, { timeout: 60_000 });
  await expect(row(tom.page, url)).toBeVisible();
  await ole.page.reload();
  await expect(row(ole.page, url).getByTestId('link-card')).toBeVisible({ timeout: 60_000 });
  for (const s of [ole, mia, tom]) await s.ctx.close();
});

test('Bilder erst nach Freigabe: Text sofort, Bild nach „Freigeben“', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const [ole, mia] = [await openApp(browser, 'ole'), await openApp(browser, 'mia')];
  const text = `E2E Freigabe ${Date.now()}`;
  try {
    await ada.page.goto('/admin/meldungen');
    await ada.page.getByTestId('image-approval').click();
    await expect(ada.page.getByText('Neue Bilder warten jetzt auf Freigabe.')).toBeVisible({ timeout: 30_000 });
    for (const s of [ole, mia]) await openChannel(s.page, CHANNEL);
    await sendImage(ole.page, text.replace(/ /g, '-'), text);
    await expect(row(mia.page, text).getByTestId('att-image-held')).toBeVisible({ timeout: 60_000 });
    await expect(row(ole.page, text).getByTestId('att-image-held-mine')).toContainText('Wartet auf Freigabe', { timeout: 60_000 });
    const [{ id }] = await ownerSql<{ id: string }>('SELECT a.id FROM attachment a JOIN message m ON m.id = a.owner_id WHERE m.body = $1', [text]);
    await ada.page.reload();
    await ada.page.getByTestId(`approval-${id}`).getByTestId('approval-approve').click();
    await expect(row(mia.page, text).getByTestId('msg-image')).toBeVisible({ timeout: 60_000 });
  } finally {
    await ownerSql(`DELETE FROM club_setting WHERE key = 'moderation'`);
    for (const s of [ada, ole, mia]) await s.ctx.close();
  }
});

test('Wortfilter: offline geschrieben, danach Hinweis und Text zurück im Eingabefeld', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const ole = await openApp(browser, 'ole', undefined, true);
  try {
    await ada.page.goto('/admin/meldungen');
    await ada.page.getByTestId('filter-extra').fill('Quaxel');
    await ada.page.getByTestId('filter-save').click();
    await expect(ada.page.getByTestId('filter-saved')).toBeVisible({ timeout: 30_000 });
    await openChannel(ole.page, CHANNEL);
    const text = `So ein Quaxel ${Date.now()}`;
    ole.setOffline!(true);
    await ole.page.getByTestId('composer').fill(text);
    await ole.page.getByTestId('send').click();
    await expect(ole.page.getByTestId('composer')).toHaveValue('');
    ole.setOffline!(false);
    await expect(ole.page.getByTestId('toast')).toContainText('„Quaxel“ ist hier nicht erlaubt', { timeout: 90_000 });
    await expect(ole.page.getByTestId('composer')).toHaveValue(text);
    await expect(row(ole.page, text)).toHaveCount(0, { timeout: 60_000 });
    await ole.page.getByTestId('toast').click(); // liegt über dem Senden-Knopf
    await ole.page.getByTestId('composer').fill('');
    await say(ole.page, `Quaxelhausen ${Date.now()}`); // Teilwort: kein Treffer
  } finally {
    ole.setOffline!(false);
    await ownerSql('DELETE FROM word_filter');
    for (const s of [ada, ole]) await s.ctx.close();
  }
});

test('Blockieren im Profil mit Meldung; Neuigkeiten der Person sind zugeklappt', async ({ browser }) => {
  const [{ tom }] = await ownerSql<{ tom: string }>('SELECT id AS tom FROM member WHERE email = $1', [PERSONAS.tom]);
  const [{ news }] = await ownerSql<{ news: string }>(
    `INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
     VALUES (gen_random_uuid(), 'E2E Blockiert', 'Text', 'club', true, now(), $1) RETURNING id AS news`, [tom]);
  const mia = await openApp(browser, 'mia');
  try {
    await resetReportLimit('mia');
    await mia.page.goto(`/verzeichnis/${tom}`);
    await mia.page.getByTestId('profile-block').click();
    await mia.page.getByTestId('block-report').click(); // Melden ist eine eigene Wahl, nicht voreingestellt
    await mia.page.getByTestId('block-submit').click();
    await mia.page.getByTestId('report-reason-other').click();
    await mia.page.getByTestId('report-submit').click();
    await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });
    await mia.page.getByTestId('report-done').click();
    await expect(mia.page.getByTestId('profile-block')).toContainText('Blockade aufheben');
    await mia.page.goto(`/neuigkeiten/${news}`);
    await expect(mia.page.getByTestId('news-blocked-show')).toBeVisible({ timeout: 60_000 });
    await expect(mia.page.getByTestId('news-body-view')).toHaveCount(0);
    await mia.page.getByTestId('news-blocked-show').click();
    await expect(mia.page.getByTestId('news-body-view')).toBeVisible();
  } finally {
    await ownerSql(`DELETE FROM member_block WHERE blocked_member_id = $1 AND member_id = (SELECT id FROM member WHERE email = $2)`, [tom, PERSONAS.mia]);
    await ownerSql(`DELETE FROM report WHERE target_type = 'member_profile' AND target_id = $1`, [tom]);
    await ownerSql('DELETE FROM news_post WHERE id = $1', [news]);
    await mia.ctx.close();
  }
});

test('Meldung gegen die einzige Vereins-Admin: ehrliche Auskunft mit Kontakt, auch unter „Meine Meldungen“', async ({ browser }) => {
  const [{ ada }] = await ownerSql<{ ada: string }>('SELECT id AS ada FROM member WHERE email = $1', [PERSONAS.ada]);
  const [{ contact }] = await ownerSql<{ contact: string | null }>('SELECT contact FROM club_rules');
  const mia = await openApp(browser, 'mia');
  try {
    await resetReportLimit('mia');
    await mia.page.goto(`/verzeichnis/${ada}`);
    await mia.page.getByTestId('profile-report').click();
    await mia.page.getByTestId('report-reason-other').click();
    await mia.page.getByTestId('report-submit').click();
    await expect(mia.page.getByTestId('report-no-reviewer')).toContainText('niemand außer der gemeldeten Person', { timeout: 30_000 });
    await expect(mia.page.getByTestId('report-contact')).toContainText(contact ?? 'keinen Kontakt hinterlegt');
    await mia.page.getByTestId('report-done').click();
    await mia.page.goto('/profil/meldungen');
    await expect(mia.page.getByTestId(`my-report-${ada}`)).toContainText('Noch niemand zuständig', { timeout: 60_000 });
  } finally {
    await ownerSql(`DELETE FROM report WHERE target_type = 'member_profile' AND target_id = $1`, [ada]);
    await mia.ctx.close();
  }
});
