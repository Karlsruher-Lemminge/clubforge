import { expect, type Page, test } from '@playwright/test';

import { answer, authFile, fixtureId, openChannel, openOccurrence, type Persona, stats, writeMeasurement } from './helpers';

/**
 * Chat- und Zusage-Latenz je Glied der Kette (SPEC AK10, ADR 0001 Befund 5). Alle Zeiten sind Date.now() im selben
 * Rechner: A Klick → A sendet den Command → Antwort des Servers → B hat die Zeile in der lokalen Datenbank → B zeigt sie.
 * Postgres → PowerSync misst die Sonde im Server-Test (siehe Bericht); hier zählt alles ab dem Klick.
 */
const RUNS = 10;
test.describe.configure({ timeout: 300_000 });

declare global {
  interface Window {
    __CF_DEBUG?: boolean;
    __cfdb?: {
      watch: (sql: string, params: unknown[], cb: { onResult: (r: { rows?: { _array?: unknown[] } }) => void }) => void;
      registerListener: (l: { statusChanged: (s: { dataFlowStatus: { downloading?: boolean; uploading?: boolean }; lastSyncedAt?: Date }) => void }) => void;
    };
    __t: Record<string, number>;
  }
}

/** Auf der Seite: Zeitpunkte aus dem Synchronisationsstatus (Hochladen beginnt, Daten kommen an, Prüfpunkt angewendet). */
async function statusProbe(page: Page) {
  await page.evaluate(() => {
    window.__t = {};
    let last = 0;
    window.__cfdb!.registerListener({
      statusChanged: (s) => {
        const now = Date.now();
        if (s.dataFlowStatus.uploading && window.__t.click && !window.__t.upload) window.__t.upload = now;
        if (s.dataFlowStatus.downloading && !window.__t.download) window.__t.download = now;
        const synced = s.lastSyncedAt?.getTime() ?? 0;
        if (synced !== last) {
          last = synced;
          if (window.__t.download && !window.__t.applied) window.__t.applied = now;
        }
      },
    });
  });
}

async function instrumentA(page: Page, commandName: string) {
  await page.addInitScript((name) => {
    window.__CF_DEBUG = true;
    window.__t = {};
    const orig = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const url = String(args[0] instanceof Request ? args[0].url : args[0]);
      const mine = url.includes(`/commands/${name}`);
      if (mine) window.__t.fetchStart = Date.now();
      const res = await orig(...args);
      if (mine) window.__t.fetchEnd = Date.now();
      return res;
    };
  }, commandName);
}

/** Auf B: Zeitpunkt, an dem die Zeile lokal vorliegt (db.watch) und an dem sie im DOM steht. */
async function watchB(page: Page, sql: string, param: string, testId: string, needle: string) {
  return page.evaluate(
    ([q, p, id, n]) =>
      new Promise<{ db: number; dom: number }>((resolve) => {
        const t: { db?: number; dom?: number } = {};
        const done = () => t.db && t.dom && resolve({ db: t.db, dom: t.dom });
        window.__cfdb!.watch(q, [p], {
          onResult: (r) => {
            const rows = (r as { rows?: { _array?: unknown[] } }).rows?._array ?? [];
            if (rows.length && !t.db) (t.db = Date.now(), done());
          },
        });
        const check = () => {
          if (!t.dom && (document.querySelector(`[data-testid="${id}"]`)?.textContent ?? '').includes(n)) (t.dom = Date.now(), done());
        };
        new MutationObserver(check).observe(document.body, { subtree: true, childList: true, characterData: true });
        check();
      }),
    [sql, param, testId, needle] as const,
  );
}

const context = (browser: import('@playwright/test').Browser, who: Persona) =>
  browser.newContext({ storageState: authFile(who), baseURL: process.env.CF_BASE_URL, ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 390, height: 844 } });

const avg = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

test('Latenz je Glied: Chat A → B', async ({ browser }) => {
  const ctxA = await context(browser, 'mia');
  const ctxB = await context(browser, 'ole');
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  await instrumentA(pa, 'message.send');
  await pb.addInitScript(() => (window.__CF_DEBUG = true));
  for (const p of [pa, pb]) {
    await p.goto('/kalender');
    await expect(p.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await openChannel(p, 'Schwimmen Frühgruppe');
    await statusProbe(p);
  }
  const rows: Record<string, number>[] = [];
  for (let i = 0; i < RUNS; i++) {
    const text = `Kette ${Date.now()}-${i}`;
    await pa.waitForTimeout(1500); // vorige Nachricht (und Folge-Commands wie „gelesen“) sind durch
    await pa.evaluate(() => (window.__t = {}));
    await pb.evaluate(() => (window.__t = {}));
    await pa.getByTestId('composer').fill(text);
    const seen = watchB(pb, 'SELECT id FROM message WHERE body = ?', text, 'messages', text);
    await pa.evaluate(() => document.querySelector('[data-testid="send"]')!.addEventListener('click', () => (window.__t.click = Date.now()), { capture: true, once: true }));
    await pa.getByTestId('send').click();
    const b = await seen;
    const t = await pa.evaluate(() => window.__t);
    const tb = await pb.evaluate(() => window.__t);
    rows.push({
      a_klick_bis_upload: (t.upload ?? NaN) - t.click,
      a_upload_bis_command_start: t.fetchStart - (t.upload ?? NaN),
      command_beim_server: t.fetchEnd - t.fetchStart,
      b_daten_ab_command_ende: (tb.download ?? NaN) - t.fetchEnd,
      b_daten_bis_pruefpunkt: (tb.applied ?? NaN) - (tb.download ?? NaN),
      b_pruefpunkt_bis_dom: b.dom - (tb.applied ?? NaN),
      gesamt: b.dom - t.click,
    });
    await expect(pa.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  }
  const out = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, { avg: avg(rows.map((r) => r[k])), ...stats(rows.map((r) => r[k])) }]));
  writeMeasurement('latenz_chat_kette_ms', out);
  console.log('Latenz Chat je Glied', JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { avg: v.avg, p50: v.p50, p95: v.p95 }]))));
  await ctxA.close();
  await ctxB.close();
});

test('Latenz je Glied: Zusage A → B (Vergleich)', async ({ browser }) => {
  const ctxA = await context(browser, 'mia');
  const ctxB = await context(browser, 'ole');
  const pa = await ctxA.newPage();
  const pb = await ctxB.newPage();
  await instrumentA(pa, 'commitment.set');
  await pb.addInitScript(() => (window.__CF_DEBUG = true));
  for (const p of [pa, pb]) {
    await p.goto('/kalender');
    await expect(p.getByTestId('calendar')).toBeVisible({ timeout: 60_000 });
    await expect(p.getByTestId('sync-status')).toContainText('aktuell', { timeout: 90_000 });
    await statusProbe(p);
  }
  const id = await fixtureId(pa, 'E2E Latenz');
  for (const p of [pa, pb]) await openOccurrence(p, id);
  await answer(pa, 'declined');
  await expect(pb.getByTestId('capacity')).toContainText('Noch keine Zusagen');
  const rows: Record<string, number>[] = [];
  for (let i = 0; i < RUNS; i++) {
    const status = i % 2 === 0 ? 'going' : 'declined';
    const want = status === 'going' ? '1 dabei' : 'Noch keine Zusagen';
    await pa.waitForTimeout(1000);
    await pa.evaluate(() => (window.__t = {}));
    await pb.evaluate(() => (window.__t = {}));
    const dom = pb.evaluate(
      (w) =>
        new Promise<number>((res) => {
          const check = () => (document.querySelector('[data-testid="capacity"]')?.textContent ?? '').includes(w) && (obs.disconnect(), res(Date.now()));
          const obs = new MutationObserver(check);
          obs.observe(document.body, { subtree: true, childList: true, characterData: true });
          check();
        }),
      want,
    );
    await pa.evaluate((st) => document.querySelector(`[data-testid="rsvp-${st}"]`)!.addEventListener('click', () => (window.__t.click = Date.now()), { capture: true, once: true }), status);
    await pa.getByTestId(`rsvp-${status}`).click();
    const t1 = await dom;
    const t = await pa.evaluate(() => window.__t);
    const tb = await pb.evaluate(() => window.__t);
    rows.push({
      a_klick_bis_upload: (t.upload ?? NaN) - t.click,
      a_upload_bis_command_start: t.fetchStart - (t.upload ?? NaN),
      command_beim_server: t.fetchEnd - t.fetchStart,
      b_daten_ab_command_ende: (tb.download ?? NaN) - t.fetchEnd,
      b_daten_bis_pruefpunkt: (tb.applied ?? NaN) - (tb.download ?? NaN),
      b_pruefpunkt_bis_dom: t1 - (tb.applied ?? NaN),
      gesamt: t1 - t.click,
    });
    await expect(pa.getByTestId('pending')).toHaveCount(0, { timeout: 30_000 });
  }
  const out = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, { avg: avg(rows.map((r) => r[k])), ...stats(rows.map((r) => r[k])) }]));
  writeMeasurement('latenz_zusage_kette_ms', out);
  console.log('Latenz Zusage je Glied', JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { avg: v.avg, p50: v.p50, p95: v.p95 }]))));
  await ctxA.close();
  await ctxB.close();
});
