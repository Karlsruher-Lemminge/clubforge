import { expect, test } from '@playwright/test';

import { gotoCalendar, occMenu, openApp, openFormRow, openOccurrence, ownerSql } from './helpers';

test.describe.configure({ timeout: 240_000 });
test.use({ actionTimeout: 30_000 });

/** Runde nach Norden (gut 4 km) ohne Zeitstempel, im Kartenausschnitt der lokalen Entwicklung; Koordinaten fiktiv. */
function gpx(): Buffer {
  const pts = Array.from({ length: 400 }, (_, i) => {
    const ele = 120 + 40 * Math.sin(i / 40);
    return `<trkpt lat="${(49 + i * 0.0001).toFixed(6)}" lon="${(8.4 + 0.004 * Math.sin(i / 60)).toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`;
  });
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="E2E" xmlns="http://www.topografix.com/GPX/1/1">` +
      `<trk><name>E2E Kartenrunde</name><trkseg>${pts.join('')}</trkseg></trk></gpx>`,
  );
}

/** Einseitiges PDF (obere Hälfte blau) mit korrekter xref-Tabelle; der Worker rendert die Vorschau mit pdftoppm. */
function pdf(): Buffer {
  const content = '0 0.4 0.8 rg 0 130 200 130 re f';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 260] /Contents 4 0 R /Resources << >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test('Karte am Termin: Strecke mit Grundkarte, Höhenprofil koppelt, Ort mit „Route planen“, PDF mit Vorschau', async ({ browser }) => {
  const run = String(Date.now());
  const [{ id: schwimmen }] = await ownerSql<{ id: string }>(`SELECT id FROM rudel WHERE slug = 'schwimmen'`);
  const [{ id: tomId }] = await ownerSql<{ id: string }>(`SELECT id FROM member WHERE email = 'tom.trainer@example.org'`);
  const places = await ownerSql<{ id: string }>(`SELECT id FROM place WHERE lat IS NOT NULL AND archived_at IS NULL ORDER BY name LIMIT 1`);
  expect(places, 'Seed: Vereinsort mit Koordinaten fehlt').toHaveLength(1);
  // eigener Termin im Rudel Schwimmen am Vereinsort, Tom verantwortlich (der Seed räumt „E2E …“ beim nächsten Lauf ab)
  const [{ occ }] = await ownerSql<{ occ: string }>(
    `WITH e AS (INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, place_id)
                VALUES (gen_random_uuid(), $1, (now() + interval '2 days')::timestamp, 90, 'rudel', $2, $4) RETURNING id, local_start),
          r AS (INSERT INTO event_rudel (id, event_id, rudel_id) SELECT gen_random_uuid(), id, $3 FROM e),
          p AS (INSERT INTO event_responsible (id, event_id, member_id) SELECT gen_random_uuid(), id, $2 FROM e),
          o AS (INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                SELECT gen_random_uuid(), id, local_start::date, local_start AT TIME ZONE 'Europe/Berlin',
                       (local_start + interval '90 minutes') AT TIME ZONE 'Europe/Berlin' FROM e RETURNING id),
          s AS (INSERT INTO occurrence_stats (id) SELECT id FROM o)
     SELECT id AS occ FROM o`,
    [`E2E Karte ${run}`, tomId, schwimmen, places[0].id],
  );

  const tom = await openApp(browser, 'tom');
  const manifest = await (await tom.page.request.get('/.well-known/clubforge.json')).json();
  const maps = !!manifest.maps;
  await expect(tom.page.getByTestId(`occ-${occ}`)).toBeVisible({ timeout: 60_000 });
  await openOccurrence(tom.page, occ);

  // Ort: kleine Karte (falls Kacheln da) und „Route planen“ (F-EVT-09)
  const place = tom.page.getByTestId('occurrence-place');
  await expect(place).toBeVisible();
  await expect(place.getByTestId('place-route')).toBeVisible();
  const placeMap = tom.page.getByTestId('occurrence-map');
  if (maps) await placeMap.scrollIntoViewIfNeeded(); // die Karte lädt erst in Sichtweite
  await expect(placeMap.locator('canvas')).toHaveCount(maps ? 1 : 0, { timeout: 30_000 });

  // Strecke hochladen (ohne Zeitstempel: kein Hinweis)
  // Pfad aus dem Manifest: maps.sh legt basemap-<Build>.pmtiles ab, ältere Installationen haben basemap.pmtiles
  const tilesPath = maps ? new URL(manifest.maps.pmtiles).pathname : '';
  const tiles = maps ? tom.page.waitForResponse((r) => new URL(r.url()).pathname === tilesPath && r.status() === 206, { timeout: 60_000 }) : null;
  const gpxChooser = tom.page.waitForEvent('filechooser');
  await occMenu(tom.page, 'occurrence-attach');
  await (await gpxChooser).setFiles({ name: 'Kartenrunde.gpx', mimeType: 'application/gpx+xml', buffer: gpx() });
  const route = tom.page.getByTestId('route-view');
  await expect(route.getByTestId('route-name-text')).toHaveText('E2E Kartenrunde', { timeout: 60_000 });

  // Treffpunkt und Strecke stehen in einer Karte
  await expect(placeMap).toHaveCount(0);

  if (maps) {
    // Grundkarte vom eigenen Server (Range-Requests), Namensnennung sichtbar (ODbL)
    const map = route.getByTestId('route-map');
    await map.scrollIntoViewIfNeeded(); // die Karte lädt erst in Sichtweite
    await expect(map.locator('canvas')).toBeVisible({ timeout: 30_000 });
    await expect(map.getByTestId('map-attribution')).toHaveText('© OpenStreetMap-Mitwirkende');
    await expect(map.getByTestId('map-attribution')).toBeVisible();
    await tiles;
    await expect(route.getByTestId('route-line')).toHaveCount(0);
    // Vollbild und zurück
    await map.getByTestId('route-map-fullscreen').click();
    const full = tom.page.getByTestId('route-map-full');
    await expect(full.locator('canvas')).toBeVisible({ timeout: 30_000 });
    await expect(full.getByTestId('map-attribution')).toBeVisible();
    await full.getByTestId('route-map-close').click();
    await expect(full).toHaveCount(0);
  } else {
    // Ohne Kacheln (CI): Linie ohne Hintergrund wie bisher
    await expect(route.getByTestId('route-line')).toBeVisible();
    await expect(route.getByTestId('route-map')).toHaveCount(0);
  }

  // Höhenprofil: Tippen zeigt Distanz und Höhe an dieser Stelle
  const profile = route.getByTestId('route-profile');
  await profile.locator('svg').click({ position: { x: 100, y: 40 } });
  await expect(profile.getByTestId('profile-cursor')).toHaveText(/^[\d,]+ (k?m) · \d+ m$/);

  // PDF anhängen: der Worker rendert die erste Seite, die App zeigt die Vorschau statt des Symbols
  const pdfChooser = tom.page.waitForEvent('filechooser');
  await occMenu(tom.page, 'occurrence-attach');
  await (await pdfChooser).setFiles({ name: `Ausschreibung-${run}.pdf`, mimeType: 'application/pdf', buffer: pdf() });
  const preview = tom.page.getByTestId('file-preview').locator('img');
  await expect(preview).toHaveAttribute('src', /\/api\/v1\/files\/|X-Amz-Signature/, { timeout: 90_000 });
  await expect.poll(() => preview.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth > 0), { timeout: 30_000 }).toBe(true);
  await tom.ctx.close();
});

test('Vereinsort im Termin-Formular: Tom wählt ihn aus, der Termin zeigt Ort und „Route planen“', async ({ browser }) => {
  const [place] = await ownerSql<{ id: string; name: string }>(`SELECT id, name FROM place WHERE lat IS NOT NULL AND archived_at IS NULL ORDER BY name LIMIT 1`);
  const title = `E2E Ort ${Date.now()}`;
  const date = new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10);
  const tom = await openApp(browser, 'tom');
  const t = tom.page;
  await gotoCalendar(t);
  await t.getByTestId('event-new-btn').click();
  await t.getByTestId('ev-title').fill(title);
  // Tag genau eingeben: das Feld steht hinter „Anderer Tag“
  await t.getByTestId('ev-daychip-other').click();
  await t.getByTestId('ev-date').fill(date);
  await t.getByTestId('ev-time').fill('18:00');
  // Vereinsort wählen: füllt den leeren Freitext „Ort“ mit dem Namen (F-EVT-09)
  await openFormRow(t, 'where');
  await t.getByTestId(`ev-place-${place.id}`).click();
  await expect(t.getByTestId('ev-location')).toHaveValue(place.name);
  await t.locator('[data-testid^="ev-rudel-"]', { hasText: 'Schwimmen' }).first().click();
  await t.getByTestId('ev-submit').click();
  await expect(t.getByTestId('calendar')).toBeVisible();
  await t.locator('[data-testid^="occ-"]', { hasText: title }).first().click();
  await expect(t.getByTestId('occurrence')).toBeVisible();
  await expect(t.getByTestId('occurrence-place').getByTestId('place-route')).toBeVisible();
  const [ev] = await ownerSql<{ place_id: string }>(`SELECT place_id FROM event WHERE title = $1`, [title]);
  expect(ev.place_id).toBe(place.id);
  await tom.ctx.close();
});
