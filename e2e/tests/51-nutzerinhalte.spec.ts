import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, fromHeader, occMenu, openApp, openChannel, openChats, ownerSql, PERSONAS, resetReportLimit, say } from './helpers';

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
  await tom.page.goto(`/reports/${id}`);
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

test('Gemeldetes Bild am Termin: Tom merkt nichts, eine andere verantwortliche Person bekommt den Verweis auf die Prüfansicht', async ({ browser }) => {
  const run = String(Date.now());
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const [{ id: tomId }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.tom]);
  const [{ occ }] = await ownerSql<{ occ: string }>(
    `WITH e AS (INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                VALUES (gen_random_uuid(), $1, (now() + interval '2 days')::timestamp, 90, 'rudel', $2) RETURNING id, local_start),
          r AS (INSERT INTO event_rudel (id, event_id, rudel_id) SELECT gen_random_uuid(), id, $3 FROM e),
          p AS (INSERT INTO event_responsible (id, event_id, member_id) SELECT gen_random_uuid(), e.id, m.id FROM e, member m WHERE m.email IN ($4, $5)),
          o AS (INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                SELECT gen_random_uuid(), id, local_start::date, local_start AT TIME ZONE 'Europe/Berlin',
                       (local_start + interval '90 minutes') AT TIME ZONE 'Europe/Berlin' FROM e RETURNING id),
          s AS (INSERT INTO occurrence_stats (id) SELECT id FROM o)
     SELECT id AS occ FROM o`,
    [`E2E Bild ${run}`, tomId, schwimmen, PERSONAS.tom, PERSONAS.ole]);
  const [tom, mia, ole] = [await openApp(browser, 'tom'), await openApp(browser, 'mia'), await openApp(browser, 'ole')];
  for (const s of [tom, mia, ole]) await s.page.goto(`/events/${occ}`);
  const chooser = tom.page.waitForEvent('filechooser');
  await occMenu(tom.page, 'occurrence-attach');
  await (await chooser).setFiles({ name: `Geheim-${run}.png`, mimeType: 'image/png', buffer: PNG });
  await tom.page.getByTestId('attach-images').click({ timeout: 60_000 });
  const mine = tom.page.getByTestId('attachment-image-row');
  await expect(mine).toHaveText(/^Bild/, { timeout: 60_000 });
  const before = await mine.innerText();

  await resetReportLimit('mia');
  await mia.page.getByTestId('att-image').click({ timeout: 60_000 });
  await mia.page.getByTestId('image-viewer-report').click();
  await mia.page.getByTestId('report-reason-other').click();
  await mia.page.getByTestId('report-submit').click();
  await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });

  const row = ole.page.getByTestId('attachment-image-row');
  await expect(row).toContainText('Bild wird geprüft', { timeout: 60_000 });
  await row.getByTestId('attachment-remove-image').click();
  await row.getByTestId('attachment-remove-image').click();
  await expect(ole.page.getByTestId('attachment-image-error')).toContainText('Prüfansicht', { timeout: 30_000 });

  await tom.page.reload();
  await expect(mine.locator('img')).toBeVisible({ timeout: 60_000 });
  expect(await mine.innerText()).toBe(before);
  await tom.page.getByTestId('att-image').click();
  await expect(tom.page.getByTestId('image-viewer')).toContainText(/^Bild$/);
  await ownerSql(`DELETE FROM report WHERE target_id IN (SELECT id FROM attachment WHERE owner_id = $1)`, [occ]);
  for (const s of [tom, mia, ole]) await s.ctx.close();
});

test('Blockierte Person: Suche, Zitat und Chat-Liste zeigen ihren Text nicht', async ({ browser }) => {
  const word = `Blockwort${Date.now().toString(36)}`;
  const [mia, tom, ole] = [await openApp(browser, 'mia'), await openApp(browser, 'tom'), await openApp(browser, 'ole')];
  const [{ id: tomId }] = await ownerSql<{ id: string }>('SELECT id FROM member WHERE email = $1', [PERSONAS.tom]);
  try {
    for (const s of [mia, tom, ole]) await openChannel(s.page, CHANNEL);
    await say(tom.page, `Text ${word}`);
    await row(ole.page, word).click({ timeout: 60_000 });
    await ole.page.getByTestId('msg-reply').click();
    await say(ole.page, `Antwort ${Date.now()}`);
    const quote = mia.page.getByTestId('reply-quote').filter({ hasText: word });
    await expect(quote).toBeVisible({ timeout: 60_000 });
    await ownerSql(`INSERT INTO member_block (id, member_id, blocked_member_id) SELECT gen_random_uuid(), id, $1 FROM member WHERE email = $2`, [tomId, PERSONAS.mia]);
    await expect(quote).toHaveCount(0, { timeout: 60_000 });
    await expect(mia.page.getByTestId('reply-quote').filter({ hasText: 'Nachricht einer blockierten Person' }).first()).toBeVisible();

    const last = `${word} zuletzt`;
    await say(tom.page, last);
    await openChats(mia.page);
    await expect(chatByTitle(mia.page, CHANNEL).getByTestId('chat-preview')).toHaveText('Nachricht einer blockierten Person', { timeout: 60_000 });

    await fromHeader(mia.page, 'nav-suche');
    await mia.page.getByTestId('search-input').fill(word);
    await expect(mia.page.getByTestId('search-hit-blocked').first()).toBeVisible({ timeout: 60_000 });
    await expect(mia.page.getByTestId('search-hit')).toHaveCount(0);
    await expect(mia.page.getByText(last)).toHaveCount(0);
  } finally {
    await ownerSql('DELETE FROM member_block WHERE blocked_member_id = $1 AND member_id = (SELECT id FROM member WHERE email = $2)', [tomId, PERSONAS.mia]);
    for (const s of [mia, tom, ole]) await s.ctx.close();
  }
});

test('Bilder erst nach Freigabe: Text sofort, Bild nach „Freigeben“', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const [ole, mia] = [await openApp(browser, 'ole'), await openApp(browser, 'mia')];
  const text = `E2E Freigabe ${Date.now()}`;
  try {
    await ada.page.goto('/admin/reports');
    await ada.page.getByTestId('reports-tab-rules').click();
    await ada.page.getByTestId('image-approval').click();
    await expect(ada.page.getByText('Neue Bilder und Videos warten jetzt auf Freigabe.')).toBeVisible({ timeout: 30_000 });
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
    await ada.page.goto('/admin/reports');
    await ada.page.getByTestId('reports-tab-rules').click();
    await ada.page.getByTestId('word-filter-toggle').click();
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
    await mia.page.goto(`/members/${tom}`);
    await mia.page.getByTestId('profile-menu').click();
    await mia.page.getByTestId('profile-block').click();
    await mia.page.getByTestId('block-report').click(); // Melden ist eine eigene Wahl, nicht voreingestellt
    await mia.page.getByTestId('block-submit').click();
    await mia.page.getByTestId('report-reason-other').click();
    await mia.page.getByTestId('report-submit').click();
    await expect(mia.page.getByTestId('report-thanks')).toBeVisible({ timeout: 30_000 });
    await mia.page.getByTestId('report-done').click();
    await mia.page.getByTestId('profile-menu').click();
    await expect(mia.page.getByTestId('profile-block')).toContainText('Blockade aufheben');
    await mia.page.goto(`/news/${news}`);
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
    await mia.page.goto(`/members/${ada}`);
    await mia.page.getByTestId('profile-menu').click();
    await mia.page.getByTestId('profile-report').click();
    await mia.page.getByTestId('report-reason-other').click();
    await mia.page.getByTestId('report-submit').click();
    await expect(mia.page.getByTestId('report-no-reviewer')).toContainText('niemand außer der gemeldeten Person', { timeout: 30_000 });
    await expect(mia.page.getByTestId('report-contact')).toContainText(contact ?? 'keinen Kontakt hinterlegt');
    await mia.page.getByTestId('report-done').click();
    await mia.page.goto('/profile/reports');
    await expect(mia.page.getByTestId(`my-report-${ada}`)).toContainText('Noch niemand zuständig', { timeout: 60_000 });
  } finally {
    await ownerSql(`DELETE FROM report WHERE target_type = 'member_profile' AND target_id = $1`, [ada]);
    await mia.ctx.close();
  }
});
