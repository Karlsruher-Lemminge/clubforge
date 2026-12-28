// node test/bedienung.mjs <repo mit scripts/plugin.py> <port>   PLAYWRIGHT=<ordner von playwright-core>, BILDER=<ordner>, TEST_BROWSER=chrome|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [repo, port] = process.argv.slice(2);
const pictures = process.env.BILDER ?? mkdtempSync(join(tmpdir(), 'helferplan-'));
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
const call = async (person, method, params) => (await post('/_nachbau/aufruf', { person, method, params, page: 'start' }));
const all = async (collection) => (await call('ada', 'records.list', { collection, limit: 200 })).result.records;
const problems = [];

// Der Nachbau rechnet mit der echten Uhr; die Tage liegen deshalb von heute aus
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const NEXT = new Date().getFullYear() + 1;

async function open(person, { width = 390, height = 720, dark = false, en = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: Math.max(width, 900), height: Math.max(height, 900) }, deviceScaleFactor: 2, locale: 'de-DE' });
  ctx.setDefaultTimeout(8000);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (/Content.Security|Refused|violat/i.test(m.text())) problems.push(m.text()); });
  p.on('request', (r) => { if (!r.url().startsWith(base) && !/^(blob|data|about):/.test(r.url())) problems.push(r.url()); });
  await p.addInitScript((who) => { if (window.top === window) sessionStorage.person = who; }, person);
  await p.goto(`${base}/plugin/helferplan/start`);
  if (dark) await p.locator('#dark').check();
  if (en) await p.locator('#en').check();
  await p.addStyleTag({ content: `#frame iframe { position: fixed !important; inset: 0 auto auto 0 !important; width: ${width}px !important; height: ${height}px !important; max-width: none !important; border: 0 !important; z-index: 5 }` });
  const f = p.frameLocator('#frame iframe');
  await f.locator('body[class~="da"]').waitFor();
  return {
    p, f, ctx,
    b: (name, exact = false) => f.getByRole('button', { name, exact }),
    card: (name) => f.locator('.karte', { hasText: name }),
    yes: () => p.locator('#ask button[value=yes]').click(),
    shot: (name) => p.screenshot({ path: join(pictures, `${name}.png`), clip: { x: 0, y: 0, width, height } }),
  };
}
const until = async (what, test) => { for (let i = 0; i < 60; i++) { if (await test().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
const shows = (loc, text) => until(`„${text}“ fehlt`, async () => (await loc.isVisible()) && (await loc.innerText()).includes(text));
let n = 0;
const step = async (name, fn) => { try { await fn(); console.log(`ok ${++n} ${name}`); } catch (e) { console.log(`FEHLER ${++n} ${name}\n   ${e.message}`); process.exitCode = 1; } };

await step('Leer: Mitglied sieht einen Hinweis, Admin legt eine Veranstaltung ohne Tag an', async () => {
  let s = await open('otto');
  await shows(s.f.locator('#leer'), 'noch keinen Plan');
  assert.equal(await s.b('Neue Veranstaltung').count(), 0);
  assert.equal(await s.b('Verwaltung').count(), 0);
  await s.ctx.close();
  s = await open('ada');
  await s.b(String(NEXT)).click();
  await s.b('Neue Veranstaltung').click();
  await s.f.getByLabel('Name').fill('Sommerlauf');
  await s.f.getByText('Öffentlich', { exact: true }).click();
  assert.equal(await s.f.locator('#helfer').inputValue(), '4');
  assert.equal(await s.f.locator('#haupt').inputValue(), '2');
  await s.f.getByLabel('Ungefähr wann?').fill('Juni');
  await s.shot('verwaltung-dialog');
  await s.b('Speichern').click();
  await shows(s.card('Sommerlauf'), 'Juni, Tag offen, Uhrzeit offen');
  await shows(s.card('Sommerlauf'), 'Es fehlen 4');
  await s.ctx.close();
});

await step('Bearbeiten: Tag und Zeiten; ein Ende vor dem Beginn sagt, was nicht passt', async () => {
  const s = await open('ada');
  await s.b(String(NEXT)).click();
  await s.b('Verwaltung').click();
  await s.b('Sommerlauf bearbeiten').click();
  await s.f.getByLabel('Tag', { exact: true }).fill(`${NEXT}-06-13`);
  await s.f.getByLabel('Beginn').fill('09:00');
  await s.f.getByLabel('Ende').fill('08:00');
  await s.b('Speichern').click();
  await shows(s.f.locator('#bearbeiten .fehler'), 'passen nicht zusammen');
  await s.f.getByLabel('Ende').fill('14:30');
  await s.b('Speichern').click();
  await shows(s.f.locator('.reihen'), '13. Juni, 09:00 bis 14:30 Uhr');
  const [e] = await all('veranstaltungen');
  assert.equal(e.data.zeitraum, undefined);
  await s.ctx.close();
});

await step('Eintragen fragt nach der Zustimmung, Aufgabe lässt sich ändern, Austragen geht', async () => {
  const s = await open('otto');
  await s.b(String(NEXT)).click();
  await s.card('Sommerlauf').getByRole('button', { name: 'Ich übernehme das' }).click();
  await s.yes();
  await s.f.getByLabel('Ich starte auch selbst').check();
  await s.shot('eintragen');
  await s.b('Eintragen', true).click();
  await shows(s.card('Sommerlauf'), 'Otto Beispiel (du) startet selbst');
  await shows(s.card('Sommerlauf'), 'Es fehlen 3');
  await s.card('Sommerlauf').getByRole('button', { name: 'Aufgabe ändern' }).click();
  await s.f.getByRole('radio', { name: /^Hauptverantwortlich/ }).check();
  await s.b('Speichern').click();
  await until('Aufgabe geändert', async () => (await all('eintragungen'))[0].data.aufgabe === 'haupt');
  await s.card('Sommerlauf').getByRole('button', { name: 'Aufgabe ändern' }).click();
  await s.b('Austragen').click();
  await until('ausgetragen', async () => (await all('eintragungen')).length === 0);
  await shows(s.card('Sommerlauf'), 'Es fehlen 4');
  await s.ctx.close();
});

await step('Besetzte Hauptverantwortung und Frist: nur der Admin trägt noch aus', async () => {
  await change({ person: 'ada', consent: true });
  const group = (await fetch(`${base}/_nachbau/stand`).then((r) => r.json())).people.find((x) => x.id === 'ada').group.id;
  const put = (who, collection, data) => call(who, 'records.put', { collection, owner: { type: 'rudel', id: group }, data }).then((r) => r.result);
  const soon = await put('ada', 'veranstaltungen', { titel: 'Zeitfahren', jahr: Number(day(5).slice(0, 4)), art: 'intern', helfer: 2, haupt: 1, tag: day(5), beginn: '17:00', ort: 'Waldparkplatz' });
  await put('ada', 'eintragungen', { veranstaltung: soon.id, aufgabe: 'haupt' });
  let s = await open('otto');
  await s.b(day(5).slice(0, 4)).click();
  await s.card('Zeitfahren').getByRole('button', { name: 'Ich übernehme das' }).click();
  await shows(s.f.locator('#aufgaben .aus'), 'Schon besetzt');
  await s.b('Eintragen', true).click();
  await shows(s.card('Zeitfahren'), 'Genug da');
  await s.card('Zeitfahren').getByRole('button', { name: 'Aufgabe ändern' }).click();
  await shows(s.f.locator('#zuspaet'), '14 Tage');
  assert.equal(await s.f.locator('#austragen').isVisible(), false);
  await s.ctx.close();
  s = await open('ada');
  await s.b(day(5).slice(0, 4)).click();
  await s.b('Verwaltung').click();
  await s.b('Zeitfahren bearbeiten').click();
  await s.b(/Otto Beispiel.* austragen/).click();
  await until('Admin trägt aus', async () => (await all('eintragungen')).length === 1);
  await s.ctx.close();
});

await step('Aus dem Vorjahr übernehmen: Tag offen, Monat bleibt, niemand eingetragen', async () => {
  await change({ clear: true });
  const group = (await fetch(`${base}/_nachbau/stand`).then((r) => r.json())).people.find((x) => x.id === 'ada').group.id;
  for (const [titel, tag] of [['Frühlingslauf', `${NEXT - 1}-04-25`], ['Bergzeitfahren', `${NEXT - 1}-07-07`]]) {
    await call('ada', 'records.put', { collection: 'veranstaltungen', owner: { type: 'rudel', id: group }, data: { titel, jahr: NEXT - 1, art: 'intern', helfer: 2, haupt: 1, tag, beginn: '17:00' } });
  }
  const s = await open('ada');
  await s.b(String(NEXT)).click();
  await s.b(`Aus ${NEXT - 1} übernehmen`).click();
  await shows(s.card('Bergzeitfahren'), 'Juli, Tag offen, 17:00 Uhr');
  await shows(s.f.locator('.zeile'), '2 von 2');
  await s.ctx.close();
});

await step('Löschen fragt nach und nimmt Eintragungen mit', async () => {
  const s = await open('ada');
  await s.b(String(NEXT)).click();
  await s.b('Verwaltung').click();
  await s.b('Bergzeitfahren bearbeiten').click();
  await s.b('Veranstaltung löschen').click();
  assert.equal((await all('veranstaltungen')).length, 4);
  await s.b('Wirklich löschen').click();
  await until('gelöscht', async () => (await all('veranstaltungen')).length === 3);
  await s.ctx.close();
});

await step('Text einer Veranstaltung bleibt Text, Fehler lassen sich wiederholen', async () => {
  await change({ clear: true });
  const group = (await fetch(`${base}/_nachbau/stand`).then((r) => r.json())).people.find((x) => x.id === 'ada').group.id;
  const year = new Date().getFullYear() + 1;
  await call('ada', 'records.put', { collection: 'veranstaltungen', owner: { type: 'rudel', id: group }, data: { titel: '<img src=x onerror=alert(1)>', jahr: year, art: 'intern', helfer: 2, haupt: 1 } });
  const s = await open('otto');
  await s.b(String(year)).click();
  await shows(s.f.locator('.karte h2'), '<img src=x');
  assert.equal(await s.f.locator('.karte img').count(), 0);
  await s.ctx.close();
});

await step('Bilder und Breiten: nichts ragt hinaus, alle Knöpfe groß genug', async () => {
  await change({ clear: true });
  const group = (await fetch(`${base}/_nachbau/stand`).then((r) => r.json())).people.find((x) => x.id === 'ada').group.id;
  const put = (who, collection, data) => call(who, 'records.put', { collection, owner: { type: 'rudel', id: group }, data }).then((r) => r.result);
  const V = (titel, art, helfer, haupt, more) => put('ada', 'veranstaltungen', { titel, jahr: NEXT, art, helfer, haupt, ...more });
  const a = await V('Swim & Run intern', 'intern', 2, 1, { tag: `${NEXT}-03-13` });
  const b = await V('Sommerlauf am See', 'oeffentlich', 4, 2, { tag: `${NEXT}-04-25`, beginn: '09:00', ende: '14:00', ort: 'Sonnenbad' });
  await V('Zeltlager mit Staffelwettkampf und Siegerehrung', 'oeffentlich', 12, 2, { tag: `${NEXT}-06-04`, bis_tag: `${NEXT}-06-06`, beginn: '15:00', ende: '12:00', ort: 'Jugendzeltplatz Beispielhausen, Am Waldrand 12' });
  await V('Vereinspokal', 'intern', 2, 1, { zeitraum: 'Juni' });
  await put('otto', 'eintragungen', { veranstaltung: a.id, aufgabe: 'haupt' });
  await put('ada', 'eintragungen', { veranstaltung: a.id, aufgabe: 'lehrling' });
  await put('otto', 'eintragungen', { veranstaltung: b.id, aufgabe: 'helfer', startet: true });
  await Promise.all([['handy', {}], ['klein', { width: 320 }], ['dunkel', { dark: true }], ['englisch', { en: true }], ['breit', { width: 1100, height: 800 }]].map(async ([name, o]) => {
    const s = await open('ada', { height: 1500, ...o });
    await s.b(String(NEXT)).click();
    for (const v of o['en'] ? ['Plan', 'Table', 'Manage'] : ['Plan', 'Tabelle', 'Verwaltung']) {
      await s.b(v, true).click();
      const wide = await s.f.locator('html').evaluate((e) => e.scrollWidth - e.clientWidth);
      assert.ok(wide <= 0, `${name}, ${v}: ${wide} px zu breit`);
      const small = await s.f.locator('button:visible').evaluateAll((l) => l.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent));
      assert.deepEqual(small, [], `${name}, ${v}`);
      await s.shot(`${name}-${v}`);
    }
    await s.ctx.close();
  }));
});

await step('Keine Fehler, keine fremden Adressen, keine Verstöße gegen die Regeln für Inhalte', async () => assert.deepEqual(problems, []));
await browser.close();
server.kill();
