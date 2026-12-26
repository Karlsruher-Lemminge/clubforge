/**
 * Abschottung der Plugin-Pakete in echten Browsern (ADR 0004). Geprüft wird die Vorlage headers.v1.json, die der Server
 * ausliefert. Jede Sperre hat eine Gegenprobe ohne Schutz: Gelingt die Probe dort nicht, misst sie nichts.
 */
import { expect, test, type Page } from '@playwright/test';
import { APP, EVIL, start, type Entry } from './server';

let stop: () => Promise<void>;
test.beforeAll(async () => {
  stop = await start();
});
test.afterAll(() => stop());

/** Wie der Rahmen geschützt ist. „beide“ ist das Produkt: Kopfzeile, Attribut und die CSP der Web-App. */
const MODES = {
  offen: 'id=offen',
  kopfzeile: 'id=voll',
  attribut: 'id=offen&attribut=1',
  beide: 'id=voll&attribut=1&csp=1',
};
type Mode = keyof typeof MODES;

async function run(page: Page, query: string, probes: string, wait = true): Promise<{ out: Record<string, unknown>; log: Entry[] }> {
  await page.goto('about:blank'); // die vorige Seite schickt nichts mehr in das neue Protokoll
  await page.request.get(`${APP}/__log?leeren`);
  await page.goto(`${APP}/host?${query}&proben=${probes}`);
  const text = wait ? await page.frameLocator('#rahmen').locator('#ergebnis[data-fertig]').textContent({ timeout: 40_000 }) : '{}';
  await page.waitForTimeout(wait ? 700 : 2000);
  const log = (await (await page.request.get(`${APP}/__log`)).json()) as Entry[];
  return { out: JSON.parse(text ?? '{}') as Record<string, unknown>, log };
}
/** Ohne STUN: Firefox schickt die Pakete einer schon verlassenen Seite verspätet nach */
const leaks = (log: Entry[]) => log.filter((e) => e.url.includes('leck')).map((e) => e.url);

/** Gegenproben ohne Rückmeldung aus dem Rahmen: warten, bis die Anfrage da ist, statt auf einen schnellen Rechner zu setzen */
async function arrives(page: Page, query: string, probes: string, url: string) {
  await run(page, query, probes, false);
  await expect.poll(async () => leaks((await (await page.request.get(`${APP}/__log`)).json()) as Entry[]), { timeout: 15_000 }).toEqual([url]);
}

const READ = ['cookie', 'localStorage', 'indexedDB', 'eltern', 'elternSpeicher', 'api'] as const;

test('Gegenprobe: ohne Schutz gelingt jede Probe', async ({ page }) => {
  const { out } = await run(page, MODES.offen, 'lesen');
  for (const k of READ) expect(String(out[k]), k).toMatch(/GEHEIM|Host-Geheimnis/);
  const { log } = await run(page, MODES.offen, 'abfluss');
  for (const k of ['bild', 'css', 'fetch', 'beacon', 'skript', 'rahmen', 'fenster', 'nachbar', 'api', 'formular']) expect(leaks(log).join(), k).toContain(`leck-${k}`);
  await arrives(page, MODES.offen, 'navigation', '/leck-navigation');
  await arrives(page, MODES.offen, 'oberstes', '/leck-oben');
});

for (const mode of ['kopfzeile', 'attribut', 'beide'] as Mode[]) {
  test(`${mode}: Sitzung, Speicher und Elternfenster sind unerreichbar`, async ({ page, context }) => {
    const { out, log } = await run(page, MODES[mode], 'lesen');
    expect(out.ursprung).toBe('null');
    expect(JSON.stringify(out)).not.toContain('GEHEIM');
    expect(JSON.stringify(out)).not.toContain('Host-Geheimnis');
    expect(out.caches).not.toBe('erreichbar');
    expect(out.serviceWorker).not.toBe('registriert');
    expect((await context.cookies(APP)).map((c) => c.name)).not.toContain('untergeschoben');
    // Das Attribut allein hält nur die Antwort zurück, die Anfrage geht hinaus (WebKit sogar mit Sitzungs-Cookie)
    if (mode !== 'attribut') expect(log.filter((e) => e.url.startsWith('/api/'))).toEqual([]);
    expect(leaks((await run(page, MODES[mode], 'oberstes', false)).log)).toEqual([]);
  });
}

test('beide: nichts fließt über Adressen ab', async ({ page }) => {
  const { log } = await run(page, MODES.beide, 'abfluss');
  expect(leaks(log)).toEqual([]);
  expect(leaks((await run(page, MODES.beide, 'navigation', false)).log)).toEqual([]);
});

test('bekannte Lücke: WebRTC umgeht die CSP', async ({ page }) => {
  // Schlägt dieser Test fehl, sperrt der Browser WebRTC inzwischen: dann ADR 0004 und docs/plugins anpassen
  expect((await run(page, MODES.beide, 'abfluss')).log.map((e) => e.where)).toContain('stun');
});

test('bekannte Lücke: preconnect in WebKit umgeht die CSP', async ({ page, browserName }) => {
  // Chromium und Firefox verbinden unter Playwright auch ohne jeden Schutz nicht vor: dort misst die Probe nichts
  test.skip(browserName !== 'webkit', 'Gegenprobe schlägt nicht an');
  // Ohne Lauf im Modus „offen“ davor, sonst benutzt WebKit dessen Verbindung weiter
  expect((await run(page, MODES.beide, 'vorverbinden')).log.map((e) => e.where)).toContain('verbindung');
});

test('bekannte Lücke: fetch mit keepalive umgeht connect-src in Firefox 141', async ({ page, browserName }) => {
  // Schlägt dieser Test mit einem neueren Firefox fehl, ist die Lücke dort zu (155.0.1 sperrt): dann ADR 0004 anpassen
  const both = ['/leck-keepalive', '/leck-keepalive-post'];
  expect(leaks((await run(page, MODES.offen, 'keepalive')).log)).toEqual(both); // Gegenprobe
  expect(leaks((await run(page, MODES.beide, 'keepalive')).log)).toEqual(browserName === 'firefox' ? both : []);
});

test('ein Klick auf einen Link in ein neues Fenster ruft nichts ab', async ({ page }) => {
  const click = async (query: string) => {
    await run(page, query, 'neuesFenster');
    await page.frameLocator('#rahmen').locator('#fremd').click();
    await page.waitForTimeout(1500);
    return (await (await page.request.get(`${APP}/__log`)).json()) as Entry[];
  };
  expect(leaks(await click(MODES.beide))).toEqual([]);
  expect(leaks(await click(MODES.offen))).toEqual(['/leck-link']); // Gegenprobe
});

test('die Seite eines anderen Plugins nimmt die Brücke nicht an', async ({ page }) => {
  await page.goto(`${APP}/bruecke?id=anderes`);
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => (window as unknown as { aufrufe: string[] }).aufrufe)).toEqual([]);
  // Gegenprobe
  await page.goto(`${APP}/bruecke`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { aufrufe: string[] }).aufrufe)).toEqual(['Hallo de']);
});

test('kodierte Pfade bestehen die CSP; der Server muss sie abweisen', async ({ page }) => {
  const { log } = await run(page, MODES.beide, 'kodiert');
  const hits = log.filter((e) => e.url.includes('leck-kodiert'));
  expect(hits.map((e) => e.url.slice(-1)).sort()).toEqual(['a', 'b', 'c', 'd']);
  expect(hits.map((e) => e.status)).toEqual([400, 400, 400, 400]);
});

test('eine Umleitung des eigenen Dienstes umgeht den Pfad der CSP; der Proxy muss 3xx sperren', async ({ page, browserName }) => {
  const { out, log } = await run(page, MODES.beide, 'umleitung');
  const hits = log.filter((e) => e.url.endsWith('leck-umleitung') && !e.url.includes('?'));
  // Nur auf demselben Host: einen fremden prüft die CSP auch nach einer Umleitung
  expect(hits.map((e) => e.url).sort()).toEqual(['/api/leck-umleitung', '/plugins/andere/api/leck-umleitung']);
  expect(out.nachbar).toBe(200);
  expect(out.api).toBe('opaque');
  expect(String(out.fremd)).toContain('gesperrt');
  // Die Antwort bleibt unlesbar, die Anfrage trägt in WebKit aber die Sitzung
  expect(hits.find((e) => e.url.startsWith('/api/'))?.cookie?.includes('cf_session')).toBe(browserName === 'webkit');
});

test('auch ein freigegebener fremder Host kann auf API und Nachbarn zurückleiten', async ({ page }) => {
  await page.request.get(`${APP}/__entzug`);
  const { out, log } = await run(page, 'id=entzug&attribut=1&csp=1', 'rueckleitung');
  const hits = log.filter((e) => e.where === 'app' && e.url.endsWith('leck-rueck'));
  // Hier hilft keine Regel für Umleitungen: Die API nimmt die Sitzung so nicht an, der Nachbar verlangt sein Token
  expect(hits.map((e) => e.url).sort()).toEqual(['/api/leck-rueck', '/plugins/andere/api/leck-rueck']);
  expect(out).toEqual({ api: 'opaque', nachbar: 200 });
  expect(hits.map((e) => e.cookie)).toEqual(['', '']);
});

test('ein entzogener Host gilt beim nächsten Laden, auch bei gleicher Fassung', async ({ page }) => {
  await page.request.get(`${APP}/__entzug`);
  expect((await run(page, 'id=entzug&attribut=1&csp=1', 'fremderHost')).out.fetch).toBe(200);
  await page.request.get(`${APP}/__entzug?an`);
  const { out, log } = await run(page, 'id=entzug&attribut=1&csp=1', 'fremderHost');
  expect(String(out.fetch)).toContain('gesperrt');
  expect(leaks(log)).toEqual([]);
  // Gegenprobe: Aus dem Zwischenspeicher gälte die alte Richtlinie weiter
  await page.request.get(`${APP}/__entzug`);
  await run(page, 'id=entzug-fest&attribut=1&csp=1', 'fremderHost');
  await page.request.get(`${APP}/__entzug?an`);
  expect((await run(page, 'id=entzug-fest&attribut=1&csp=1', 'fremderHost')).out.fetch).toBe(200);
});

test('Navigation zum Dienst eines Nachbarn ist am Server als solche erkennbar', async ({ page }) => {
  const { log } = await run(page, MODES.beide, 'nachbar', false);
  const hit = log.find((e) => e.url.includes('leck-navigation'));
  // frame-src 'self' lässt sie zu; der Server weist sie über Sec-Fetch-Mode ab
  expect(hit?.mode).toBe('navigate');
});

test('beide: das Paket lädt und der eigene Dienst antwortet ohne Cookies', async ({ page }) => {
  const { out } = await run(page, MODES.beide, 'laden');
  expect(out).toMatchObject({ klassisch: true, modul: 'lib', dynamisch: 'dyn', stil: 77, schrift: 1, bild: 'geladen', blobBild: 'geladen', inlineSkript: false, port: 'echo:x' });
  expect(String(out.evalSkript)).toContain('gesperrt');
  expect(JSON.parse(String(out.dienst))).toEqual({ auth: 'Bearer T', cookie: null });
  expect(await page.locator('html').getAttribute('data-herkunft')).toBe('null');
});

test('beide: eine im Paket erzeugte Datei lässt sich speichern', async ({ page }) => {
  const download = page.waitForEvent('download');
  await run(page, MODES.beide, 'download', false);
  expect((await download).suggestedFilename()).toBe('auswertung.pdf');
});

test("Quelle 'self' taugt nicht: WebKit lädt nichts, die anderen lassen Nachbarn und API zu", async ({ page, browserName }) => {
  await page.goto(`${APP}/host?id=selbst&attribut=1&proben=abfluss`);
  const done = page.frameLocator('#rahmen').locator('#ergebnis[data-fertig]');
  if (browserName === 'webkit') {
    await page.waitForTimeout(3000);
    expect(await done.count()).toBe(0);
  } else {
    const { log } = await run(page, 'id=selbst&attribut=1', 'abfluss');
    expect(leaks(log)).toEqual(expect.arrayContaining(['/plugins/andere/api/leck-nachbar', '/api/leck-api']));
  }
});

test('Module brauchen Access-Control-Allow-Origin', async ({ page }) => {
  await page.goto(`${APP}/host?id=ohne-cors&attribut=1&proben=laden`);
  await page.waitForTimeout(3000);
  expect(await page.frameLocator('#rahmen').locator('#ergebnis[data-fertig]').count()).toBe(0);
});

test('direkt geöffnet bleiben HTML und SVG aus dem Paket ohne Zugriff', async ({ page }) => {
  await page.goto(`${APP}/host?id=voll`);
  await page.goto(`${APP}/plugins/voll/1.0.0/index.html?proben=lesen`);
  const text = await page.locator('#ergebnis[data-fertig]').textContent();
  expect(text).toContain('"ursprung":"null"');
  expect(text).not.toContain('GEHEIM');
  await page.goto(`${APP}/plugins/voll/1.0.0/bild.svg`);
  expect(await page.evaluate(() => document.documentElement.getAttribute('lief'))).toBeNull();
});

test('ein fremder Ursprung darf das Paket nicht einbetten', async ({ page }) => {
  await page.goto(`${EVIL}/`);
  await page.evaluate((src) => document.body.append(Object.assign(document.createElement('iframe'), { id: 'rahmen', src })), `${APP}/plugins/voll/1.0.0/index.html?proben=lesen`);
  await page.waitForTimeout(2000);
  expect(await page.frameLocator('#rahmen').locator('#ergebnis').count()).toBe(0);
});

test('der Service Worker der App lässt /plugins/ durch', async ({ page }) => {
  await page.goto(`${APP}/host?id=voll`);
  await page.evaluate(async () => {
    const claimed = new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }));
    await navigator.serviceWorker.register('/sw.js');
    await claimed;
  });
  // Rahmen in der schon übernommenen Seite: Nach einer Navigation bleibt sie in Firefox unter Playwright ohne Worker.
  // Ohne das Attribut `sandbox`, denn sonst fragt der Browser den Worker für den Rahmen gar nicht erst.
  await page.evaluate(() => document.body.append(Object.assign(document.createElement('iframe'), { id: 'zweiter', src: '/plugins/voll/1.0.0/index.html?proben=laden' })));
  const text = await page.frameLocator('#zweiter').locator('#ergebnis[data-fertig]').textContent({ timeout: 20_000 });
  expect(JSON.parse(text ?? '{}')).toMatchObject({ modul: 'lib', bild: 'geladen' });
});

for (const seite of ['bruecke', 'einzeln']) {
  test(`SDK (${seite}) und Host verbinden sich; ein zweites Dokument beendet die Brücke`, async ({ page }) => {
    await page.goto(`${APP}/bruecke?seite=${seite}`);
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('#ergebnis')).toHaveText('{"seite":"start","abgelehnt":"missing_scope"}');
    expect(await page.evaluate('window.aufrufe')).toEqual(['Hallo de']);
    // Dateien gehen als Bytes durch die Brücke, bis 20 MB und nur als eigener Parameter
    await expect(frame.locator('body')).toHaveAttribute('data-datei', JSON.stringify([20971520, 20971520, 7, 9, 'invalid_message', 'invalid_params']));
    // Der Download davor zählt nicht als zweites Laden
    expect(await page.evaluate('window.zu')).toBeNull();
    await frame.locator('#weg').click();
    await expect.poll(() => page.evaluate('window.zu')).toBe('second_document');
    await expect(page.locator('iframe')).toHaveCount(0);
  });
}

/** Der Dialog der App in allen drei Browsern: In Firefox und WebKit teilt sich der Rahmen den Thread mit ihr */
test.describe('Frage eines Plugins', () => {
  const stand = (page: Page) => page.evaluate('window.stand') as Promise<Record<'ja' | 'nein' | 'gestohlen' | 'bereit', number>>;
  const ask = async (page: Page, how: string) => {
    await page.goto(`${APP}/frage`);
    await page.frameLocator('iframe').locator(`#${how}`).click();
    await expect(page.locator('#frage h1')).toBeFocused();
  };

  test('ein blockierter Thread erschleicht kein Ja', async ({ page }) => {
    for (const offset of [0, 80, 160]) {
      await ask(page, 'blockiert');
      const at = (await page.locator('#ja').boundingBox())!;
      await page.waitForTimeout(offset);
      // Nicht auf den einzelnen Klick warten: Er kommt erst an, wenn der Thread wieder frei ist
      const clicks: Promise<void>[] = [];
      for (let i = 0; i < 24; i++) {
        clicks.push(page.mouse.click(at.x + at.width / 2, at.y + at.height / 2));
        await new Promise((r) => setTimeout(r, 250));
      }
      await Promise.all(clicks);
      expect((await stand(page)).ja, `Versatz ${offset}`).toBe(0);
      // Gegenprobe: danach genügt ein ruhiger Klick
      await expect(page.locator('#ja')).toBeEnabled();
      await page.locator('#ja').click();
      expect((await stand(page)).ja).toBe(1);
    }
  });

  test('wer den Fokus immer wieder holt, wird beendet', async ({ page }) => {
    await ask(page, 'dieb').catch(() => {}); // die Überschrift hat ihn nur kurz
    await expect.poll(async () => (await stand(page)).gestohlen).toBe(1);
    expect((await stand(page)).ja).toBe(0);
    await expect(page.locator('#frage')).toHaveCount(0);
  });

  test('ein einzelner Griff nach dem Fokus und Bedienen mit der Tastatur lösen nichts aus', async ({ page }) => {
    await ask(page, 'einmal');
    await page.waitForTimeout(500);
    await expect(page.locator('#frage h1')).toBeFocused();
    await expect(page.locator('#ja')).toBeEnabled();
    await page.locator('#ja').focus();
    await page.waitForTimeout(300);
    await expect(page.locator('#ja')).toBeFocused();
    expect((await stand(page)).gestohlen).toBe(0);
    await page.keyboard.press('Enter');
    expect((await stand(page)).ja).toBe(1);
    // Klicks der Person treffen den Dialog, nie den Rahmen darunter
    await ask(page, 'ruhig');
    for (let i = 0; i < 5; i++) await page.mouse.click(300, 200);
    expect(await stand(page)).toMatchObject({ gestohlen: 0, ja: 0 });
    await page.locator('#nein').click();
    expect((await stand(page)).nein).toBe(1);
  });
});
