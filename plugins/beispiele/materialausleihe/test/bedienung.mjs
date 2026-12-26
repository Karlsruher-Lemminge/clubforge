// node test/bedienung.mjs <repo mit scripts/plugin.py> <port>   PLAYWRIGHT=<ordner von playwright-core>, BILDER=<ordner>, TEST_BROWSER=chrome|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [repo, port] = process.argv.slice(2);
const pictures = process.env.BILDER ?? mkdtempSync(join(tmpdir(), 'material-'));
const { default: pw } = await import(process.env.PLAYWRIGHT ? pathToFileURL(join(process.env.PLAYWRIGHT, 'index.js')) : 'playwright-core');
const server = spawn('python3', [join(repo, 'scripts/plugin.py'), 'serve', join(here, '../plugin'), '--port', port], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error('serve startet nicht'))); });
const base = `http://127.0.0.1:${port}`;
const browser = process.env.TEST_BROWSER === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({
  channel: 'chrome',
  args: ['--disable-features=IsolateSandboxedIframes'], // sonst rechnet Chrome den Rahmen bei doppelter Auflösung nur halb so breit
});
const post = (path, body) => fetch(base + path, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const change = (body) => post('/_nachbau/stand', body);
const call = async (person, method, params, page = 'start') => {
  const r = await post('/_nachbau/aufruf', { person, method, params, page });
  if (!r.result) throw new Error(JSON.stringify(r));
  return r.result;
};
const all = async (collection) => (await call('mia', 'records.list', { collection, limit: 200 })).records;
const problems = [];

/** Die Seite im Rahmen, so groß wie in der App: ohne die Leiste des Nachbaus */
async function open(person, page = 'start', { width = 390, height = 640, dark = false, en = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: Math.max(width, 900), height: Math.max(height, 900) }, deviceScaleFactor: 2, locale: 'de-DE' });
  ctx.setDefaultTimeout(8000);
  const p = await ctx.newPage();
  await p.clock.setFixedTime(new Date('2027-05-06T10:00:00Z')); // ein Donnerstag
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (/Content.Security|Refused|violat/i.test(m.text())) problems.push(m.text()); });
  p.on('request', (r) => { if (!r.url().startsWith(base) && !/^(blob|data|about):/.test(r.url())) problems.push(r.url()); });
  await p.addInitScript((who) => { if (window.top === window) sessionStorage.person = who; }, person);
  await p.goto(`${base}/erweiterung/materialausleihe/${page}`);
  if (dark) await p.locator('#dark').check();
  if (en) await p.locator('#en').check();
  await p.addStyleTag({ content: `#frame iframe { position: fixed !important; inset: 0 auto auto 0 !important; width: ${width}px !important; height: ${height}px !important; max-width: none !important; border: 0 !important; z-index: 5 }` });
  const f = p.frameLocator('#frame iframe');
  await f.locator('#kacheln .wartet').first().waitFor({ state: 'detached' });
  return {
    p, f, ctx,
    b: (name) => f.getByRole('button', { name }),
    tile: (name) => f.locator('.kachel', { hasText: name }),
    yes: () => p.locator('#ask button[value=yes]').click(),
    shot: (name) => p.screenshot({ path: join(pictures, `${name}.png`), clip: { x: 0, y: 0, width, height } }),
  };
}
const until = async (what, test) => { for (let i = 0; i < 60; i++) { if (await test().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
const shows = (loc, text) => until(`„${text}“ fehlt`, async () => (await loc.isVisible()) && (await loc.innerText()).includes(text));
let n = 0;
const step = async (name, fn) => { try { await fn(); console.log(`ok ${++n} ${name}`); } catch (e) { console.log(`FEHLER ${++n} ${name}\n   ${e.message}`); process.exitCode = 1; } };

await step('Leer: Mitglied sieht einen Hinweis, der Zeugwart legt Beispiele an', async () => {
  let s = await open('otto');
  await shows(s.f.locator('#leer'), 'Hier steht bald euer Material');
  assert.equal(await s.b('Beispielmaterial anlegen').count(), 0);
  await s.shot('01-leer-mitglied');
  await s.ctx.close();
  s = await open('mia', 'verwaltung');
  await s.shot('02-leer-zeugwart');
  await s.b('Beispielmaterial anlegen').click();
  await until('acht Stücke', async () => (await s.f.locator('.kachel').count()) === 8);
  await s.ctx.close();
  assert.equal((await all('material')).length, 8);
});

const id = async (name) => (await all('material')).find((m) => m.data.name === name).id;
/** Fremde Ausleihen, wie die Seite sie schreibt */
async function lend(person, name, stueck, von, bis) {
  await change({ person, consent: true });
  const loan = await call(person, 'records.put', { collection: 'ausleihen', owner: { type: 'club' }, data: { stueck: await id(stueck), von, bis } });
  await call(person, 'records.put', { collection: 'namen', owner: { type: 'member' }, data: { ausleihe: loan.id, name } });
}

await step('Ausleihen mit Zustimmung, Belegung und Zurückgeben', async () => {
  await lend('ada', 'Ada Beispiel', 'Einer-Kajak', '2027-05-07', '2027-05-09');
  await lend('ada', 'Ada Beispiel', 'Einer-Kajak', '2027-05-08', '2027-05-08');
  await lend('ada', 'Ada Beispiel', 'Fahrradträger', '2027-05-07', '2027-05-10');
  await lend('ada', 'Ada Beispiel', 'Neoprenanzug M', '2027-05-04', '2027-05-05');
  const s = await open('otto');
  await s.f.locator('#tage button[value="2027-05-08"]').click();
  await s.f.locator('#tage button[value="2027-05-09"]').click();
  await shows(s.f.locator('#dauer'), '2 Tage');
  await shows(s.tile('Einer-Kajak'), 'noch 1 von 3');
  await shows(s.tile('Fahrradträger'), 'vergeben');
  await shows(s.tile('Fahrradträger'), 'ab Di');
  await shows(s.tile('Neoprenanzug M'), 'frei'); // überfällig: zählt bis heute
  await s.b('Zelt, 4 Personen leihen').click();
  await s.yes();
  await shows(s.tile('Zelt, 4 Personen'), 'gebucht');
  await shows(s.tile('Zelt, 4 Personen'), 'noch 3 von 4');
  await s.shot('03-material');
  await s.b(/^Meine Ausleihen/).click();
  await shows(s.f.locator('#liste'), 'in 2 Tagen');
  await s.shot('04-meine-ausleihen');
  await s.b('Stornieren: Zelt').click();
  await shows(s.f.locator('#hinweis'), 'nichts ausgeliehen');
  await s.ctx.close();
  assert.equal((await all('ausleihen')).length, 4);
  assert.equal((await all('namen')).length, 4, 'Name zur Ausleihe ist mit weg');
});

await step('Zu spät: Der Server lehnt ab, die Seite zeigt den neuen Stand', async () => {
  const s = await open('otto');
  await shows(s.tile('Zeitmessung'), 'frei');
  await lend('ada', 'Ada Beispiel', 'Zeitmessung', '2027-05-06', '2027-05-06');
  await s.b('Zeitmessung leihen').click();
  await shows(s.f.locator('#meldung'), 'Da war jemand schneller');
  await shows(s.tile('Zeitmessung'), 'vergeben');
  await s.shot('05-jemand-schneller');
  await s.b('Zeitmessung: Zeitraum').click();
  await shows(s.f.locator('#zeitraum'), '7. Mai');
  await shows(s.tile('Zeitmessung'), 'frei');
  await s.ctx.close();
});

await step('Ohne Zustimmung: lesen geht, leihen nicht, nichts bleibt halb liegen', async () => {
  await change({ person: 'otto', consent: false });
  const before = (await all('ausleihen')).length;
  const s = await open('otto');
  await s.b(/^Meine Ausleihen/).click();
  await shows(s.f.locator('#hinweis'), 'wer du bist');
  await s.b(/^Material/).click();
  await s.b('Pavillon 3 × 3 m leihen').click();
  await s.p.locator('#ask button:not([value=yes])').first().click();
  await shows(s.f.locator('#meldung'), 'Ohne deine Zustimmung');
  assert.equal((await all('ausleihen')).length, before);
  await s.ctx.close();
});

await step('Offline: Meldung statt leerer Seite, danach geht es weiter', async () => {
  await change({ person: 'otto', consent: true });
  const s = await open('otto');
  await change({ fail: { code: 'offline', method: 'records.put' } });
  await s.b('Pavillon 3 × 3 m leihen').click();
  await shows(s.f.locator('#meldung'), 'Keine Verbindung');
  await s.shot('06-offline');
  await change({ fail: null });
  await s.b('Noch einmal').click();
  await shows(s.tile('Pavillon'), 'bei dir');
  await s.ctx.close();
  await change({ fail: { code: 'offline', method: 'records.list' } });
  const cold = await open('otto');
  await shows(cold.f.locator('#meldung'), 'Keine Verbindung');
  await cold.shot('18-offline-beim-oeffnen');
  await change({ fail: null });
  await cold.b('Noch einmal').click();
  await shows(cold.tile('Einer-Kajak'), 'frei');
  await cold.ctx.close();
});

await step('Tastatur: Tab führt in die Tagesleiste, Pfeile wechseln den Tag', async () => {
  const s = await open('otto');
  await s.f.locator('#ansichten [data-view=ausleihen]').focus();
  await s.p.keyboard.press('Tab');
  await s.p.keyboard.press('Enter');
  await s.p.keyboard.press('ArrowRight');
  await s.p.keyboard.press('ArrowRight');
  await s.p.keyboard.press('Enter');
  await shows(s.f.locator('#zeitraum'), '6. Mai – ');
  await s.shot('07-tastatur');
  await s.ctx.close();
});

await step('Zeugwart: Stückzahl ändern, anlegen, entfernen, sehen wer was hat, zurücknehmen', async () => {
  const s = await open('mia', 'verwaltung');
  await s.shot('08-verwalten');
  await s.b('Einer-Kajak bearbeiten').click();
  await shows(s.f.locator('#nochweg'), 'alles zurück');
  await s.b('Eins mehr').click();
  await s.shot('09-bearbeiten');
  await s.b('Speichern').click();
  await s.f.locator('dialog').waitFor({ state: 'hidden' });
  assert.equal((await all('material')).find((m) => m.data.name === 'Einer-Kajak').data.anzahl, 4);
  await s.b('Neues Material').click();
  await s.f.getByLabel('Name').fill('Zielbanner');
  await s.b('Speichern').click();
  await s.b('Zielbanner bearbeiten').click();
  await s.b('Entfernen').click();
  await s.b('Wirklich entfernen?').click();
  await until('Banner weg', async () => (await s.tile('Zielbanner').count()) === 0);
  await s.b(/^Ausgeliehen/).click();
  await shows(s.f.locator('#liste'), 'Ada Beispiel');
  await shows(s.f.locator('#liste'), 'seit gestern überfällig');
  await s.shot('10-wer-hat-was');
  await s.b(/Ist zurück: Neoprenanzug M/).click();
  await until('Neopren zurück', async () => !(await s.f.locator('#liste').innerText()).includes('Neoprenanzug'));
  await s.ctx.close();
});

await step('Bilder: hell, dunkel, englisch, breit', async () => {
  await change({ person: 'otto', consent: true });
  await lend('otto', 'Otto Beispiel', 'Einer-Kajak', '2027-05-08', '2027-05-09');
  await lend('otto', 'Otto Beispiel', 'Zelt, 4 Personen', '2027-05-06', '2027-05-09');
  for (const [name, o] of [['11-hell', {}], ['12-dunkel', { dark: true }], ['13-englisch', { en: true }], ['14-breit', { width: 1100, height: 760 }], ['15-breit-dunkel', { width: 1100, height: 760, dark: true }], ['16-sehr-schmal', { width: 320, height: 640 }], ['19-grosse-schrift', { zoom: 2 }]]) {
    const s = await open('otto', 'start', o);
    if (o.zoom) await s.f.locator('html').evaluate((e, z) => { e.style.fontSize = `${z * 100}%`; }, o.zoom);
    await s.f.locator('#tage button[value="2027-05-08"]').click();
    await s.f.locator('#tage button[value="2027-05-09"]').click();
    await s.f.locator('body').evaluate(() => document.activeElement.blur());
    const wide = await s.f.locator('html').evaluate((e) => e.scrollWidth - e.clientWidth);
    assert.equal(wide, 0, `${name}: läuft ${wide}px über`);
    await s.shot(name);
    await s.ctx.close();
  }
  const s = await open('mia', 'verwaltung', { width: 1100, height: 760 });
  await s.shot('17-verwalten-breit');
  await s.ctx.close();
});

await step('Keine Verstöße gegen die Abschottung, keine fremden Adressen', async () => assert.deepEqual(problems, []));
await browser.close();
server.kill();
console.log(`Bilder: ${pictures}`);
