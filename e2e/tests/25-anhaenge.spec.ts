import { expect, type Page, test } from '@playwright/test';

import { chatByTitle, openApp, openChannel, openChats, openOccurrence, ownerSql, resetReportLimit } from './helpers';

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
  await page.getByTestId(trigger).click();
  await (await chooser).setFiles(file);
}

test.beforeAll(async () => {
  const [{ on }] = await ownerSql<{ on: boolean }>(`SELECT to_regclass('attachment') IS NOT NULL AS on`);
  expect(on, 'Migration 0022 fehlt').toBe(true);
});

test('Bild ohne Text: Tom schickt es im Kanal, Mia sieht Vorschau in der Chat-Liste und das Bild', async ({ browser }) => {
  const stamp = String(Date.now());
  const label = `E2E-${stamp}.webp`; // der Server kodiert als WebP neu und behält den Namen
  const tom = await openApp(browser, 'tom');
  await openChannel(tom.page, 'Schwimmen Frühgruppe');
  await choose(tom.page, 'chat-attach', { name: `E2E-${stamp}.png`, mimeType: 'image/png', buffer: PNG });
  await expect(tom.page.getByTestId('chat-staged')).toContainText(label, { timeout: 30_000 });
  // ohne Text: Senden geht, sobald das Bild hochgeladen ist (F-CHAT-03 AK7)
  await tom.page.getByTestId('send').click();
  const mine = tom.page.getByTestId('msg-image').and(tom.page.getByLabel(label));
  await expect(mine).toBeVisible({ timeout: 30_000 });
  await expect(tom.page.getByTestId('chat-staged')).toHaveCount(0);

  // Mia: Chat-Liste zeigt „📷 Foto“, im Kanal lädt die Vorschau über die kurzlebige URL
  const mia = await openApp(browser, 'mia');
  await openChats(mia.page);
  await expect(chatByTitle(mia.page, 'Schwimmen Frühgruppe').getByTestId('chat-preview')).toContainText('Tom: 📷 Foto', { timeout: 60_000 });
  await openChannel(mia.page, 'Schwimmen Frühgruppe');
  const image = mia.page.getByTestId('msg-image').and(mia.page.getByLabel(label));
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
  await expect(mia.page.getByTestId('image-viewer')).toHaveCount(0);
  const reports = () =>
    ownerSql<{ n: number }>(`SELECT count(*)::int AS n FROM report r JOIN attachment a ON a.id = r.target_id WHERE r.target_type = 'attachment' AND a.name = $1`, [label]);
  await expect.poll(async () => (await reports())[0].n, { timeout: 30_000 }).toBe(1);
  for (const s of [tom, mia]) await s.ctx.close();
});

test('Strecke am Termin: Tom lädt eine GPX-Datei hoch, Mia sieht Kennzahlen und Höhenprofil', async ({ browser }) => {
  const run = String(Date.now());
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const [{ id: tomId }] = await ownerSql<{ id: string }>(`SELECT id FROM member WHERE email = 'tom.trainer@example.org'`);
  // eigener Termin im Rudel Schwimmen, Tom verantwortlich (der Seed räumt „E2E …“ beim nächsten Lauf ab)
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
    [`E2E Strecke ${run}`, tomId, schwimmen],
  );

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
  await expect(mia.page.getByTestId('occurrence-attach')).toHaveCount(0);
  for (const s of [tom, mia]) await s.ctx.close();
});
