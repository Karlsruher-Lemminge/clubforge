// node test/bedienung.mjs <repo mit scripts/plugin.py> <port> [plugin-ordner]   TEST_BROWSER=chrome|webkit, PLAYWRIGHT=<ordner von playwright-core, passend zum installierten Chrome>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [repo, port, ordner = join(here, '../plugin')] = process.argv.slice(2);
const mitPdf = existsSync(join(ordner, 'pdfjs'));
const original = readFileSync(join(here, 'beispiele/termine.json'), 'utf8');
// Excel unter Windows schreibt CSV oft in Windows-1252; für diese Zeichen ist es dasselbe wie Latin-1
const bilder = process.env.BILDER ?? mkdtempSync(join(tmpdir(), 'bilder-'));
const rechnung = { name: 'rechnung.csv', mimeType: 'text/csv', buffer: Buffer.from(readFileSync(join(here, 'beispiele/rechnung.csv'), 'utf8'), 'latin1') };
const termine = join(mkdtempSync(join(tmpdir(), 'termine-')), 'termine.json');
writeFileSync(termine, original);
const { default: pw } = await import(process.env.PLAYWRIGHT ? pathToFileURL(join(process.env.PLAYWRIGHT, 'index.js')) : 'playwright-core');
const kind = process.env.TEST_BROWSER ?? 'chrome';
const server = spawn('python3', [join(repo, 'scripts/plugin.py'), 'serve', ordner, '--port', port, '--termine', termine], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error('serve startet nicht'))); });
const base = `http://127.0.0.1:${port}`;
const browser = kind === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ channel: 'chrome' });
const pdf = join(here, 'beispiele/rechnung.pdf');
if (mitPdf && !existsSync(pdf)) { const p = await browser.newPage(); await p.setContent(readFileSync(join(here, 'beispiele/rechnung.html'), 'utf8')); await p.pdf({ path: pdf, format: 'A4' }); await p.close(); }

const change = (body) => fetch(`${base}/_nachbau/stand`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const call = (method, params, person = 'mia') => fetch(`${base}/_nachbau/aufruf`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ person, method, params }) }).then((r) => r.json());
const records = async (collection) => (await call('records.list', { collection, limit: 200 })).result.records;
const problems = [];
const foreign = [];
const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'de-DE', timezoneId: 'America/New_York', acceptDownloads: true });
ctx.setDefaultTimeout(10000);
async function open(person = 'mia') {
  const p = await ctx.newPage();
  await p.clock.setFixedTime(new Date('2026-11-05T10:00:00Z'));
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (/Content.Security|SecurityError|Refused|sandbox|violat/i.test(m.text())) problems.push(m.text()); });
  p.on('request', (r) => { if (!r.url().startsWith(base) && !/^(blob|data|about):/.test(r.url())) foreign.push(r.url()); });
  await p.goto(`${base}/erweiterung/rechnungspruefung/start`);
  // Auch dieselbe Person noch einmal zu wählen lädt den Rahmen neu, mitten in die nächsten Schritte hinein
  if ((await p.locator('#person').inputValue()) !== person) await p.locator('#person').selectOption(person);
  const f = p.frameLocator('#frame iframe');
  return { p, f, b: (name) => f.getByRole('button', { name, exact: true }), l: (n) => f.getByLabel(n), shot: (n) => p.screenshot({ path: join(bilder, `${kind}-${n}.png`), fullPage: true }) };
}
const until = async (what, test) => { for (let i = 0; i < 80; i++) { if (await test().catch(() => false)) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };
const has = async (loc, text) => { await until(`„${text}“ fehlt; da steht: ${(await loc.textContent({ timeout: 500 }).catch((e) => e.message))?.slice(0, 600)}`, async () => (await loc.isVisible()) && (await loc.textContent()).includes(text)); };
// Chrome verwirft Klicks, solange ein neuer Rahmen noch nichts gezeichnet hat. So schnell klickt kein Mensch, der Test schon.
const bereit = async () => {
  await s.f.locator('#pruefung h1').waitFor();
  await s.f.locator('body').evaluate(() => new Promise((r) => { if (!PerformanceObserver.supportedEntryTypes.includes('paint')) return requestAnimationFrame(() => requestAnimationFrame(r)); new PerformanceObserver((_, o) => { o.disconnect(); requestAnimationFrame(() => requestAnimationFrame(r)); }).observe({ type: 'paint', buffered: true }); }));
};
let n = 0;
const step = async (name, fn) => { try { await fn(); console.log(`ok ${++n} ${name}`); } catch (e) { console.log(`FEHLER ${++n} ${name}\n   ${e.message}`); process.exitCode = 1; await s?.shot(`fehler-${n}`).catch(() => {}); } };
const arten = () => s.f.locator('#ergebnis li strong').allTextContents();
const vergleiche = async () => { await s.b('Mit den Terminen vergleichen').click(); await s.f.locator('#ergebnis h1').waitFor(); };
const ERWARTET = ['Berechnet, aber abgesagt', 'Doppelt berechnet', 'Keine Zuordnung', 'Preis je Einheit weicht ab', 'Rechnungssumme stimmt nicht', 'Termin, aber nicht berechnet', 'Uhrzeit weicht ab'];

let s;
await step('Nur die Kasse sieht die Seite', async () => {
  const { people } = await change({}); assert.deepEqual(['ada', 'mia'].map((x) => people.find((y) => y.id === x).pages.map((y) => y.id)), [[], ['start']]);
  s = await open('mia'); await bereit();
  await s.p.locator('#person').selectOption('ada'); await until('Seite für ada nicht gesperrt', async () => (await s.p.locator('#frame iframe').count()) === 0);
  await s.p.locator('#person').selectOption('mia'); await has(s.f.locator('#ohne-slots'), 'Leg zuerst');
});
await step('Slot mit Reihe anlegen, Fehler im Preis wird erklärt', async () => {
  await s.b('Zuordnung').click(); await s.b('Slot anlegen').click();
  await s.f.locator('#slot-formular [name=bad]').fill('Musterbad'); await s.f.locator('#slot-formular [name=becken]').fill('Sportbecken');
  await s.f.locator('#slot-formular [name=von]').fill('18:00'); await s.f.locator('#slot-formular [name=bis]').fill('19:30'); await s.f.locator('#slot-formular [name=bahnen]').fill('2'); await s.l('Preis in €').fill('zwölf');
  await s.b('Entfernen').last().click(); await s.b('Terminreihe hinzufügen').click();
  const erste = await s.l('Terminreihe').first().locator('option').nth(1).textContent(); assert.match(erste, /Schwimmen Erwachsene.*Mo 18:00.*früher Schwimmen Montag/);
  await s.l('Terminreihe').first().selectOption({ label: erste });
  await s.b('Slot speichern').click(); await has(s.f.locator('#fehler'), 'Ein Preis ist keine Zahl');
  await s.l('Preis in €').fill('12,00'); await s.b('Slot speichern').click(); await has(s.f.locator('#slots'), 'Musterbad, Sportbecken · Montag 18:00–19:30');
});
await step('Slot mit Ersatzreihe ab einem Datum; Zeitüberschreitung legt nichts doppelt an', async () => {
  await s.b('Slot anlegen').click(); await s.f.locator('#slot-formular [name=bad]').fill('Musterbad'); await s.f.locator('#slot-formular [name=becken]').fill('Lehrbecken');
  await s.l('Wochentag').selectOption('4'); await s.f.locator('#slot-formular [name=von]').fill('17:00'); await s.f.locator('#slot-formular [name=bis]').fill('18:00'); await s.l('Preis in €').fill('10');
  await s.b('Terminreihe hinzufügen').click();
  const wahl = async (i, titel) => { const sel = s.f.locator('[name=reihe]').nth(i); await sel.selectOption(await sel.locator('option', { hasText: titel }).first().getAttribute('value')); };
  await wahl(0, 'Anfängerkurs · '); await s.f.locator('[name=reihe_bis]').nth(0).fill('2026-10-14');
  await wahl(1, 'Anfängerkurs Herbst'); await s.f.locator('[name=reihe_ab]').nth(1).fill('2026-10-15');
  await change({ fail: { code: 'timeout', method: 'records.put', saved: true } });
  await s.b('Slot speichern').click(); await has(s.f.locator('#fehler'), 'zu lange gedauert');
  await change({ fail: null }); await s.b('Slot speichern').click(); await has(s.f.locator('#slots'), 'Lehrbecken');
  assert.equal((await records('slots')).length, 2); await s.shot('zuordnung');
});
await step('CSV in Windows-1252 einlesen, Spalten erkannt, Hinweiszeile gemeldet', async () => {
  await s.b('Prüfen').click(); await s.f.locator('#datei').setInputFiles(rechnung); await s.b('Einlesen').click();
  await has(s.f.locator('#gezaehlt'), '10 Positionen gelesen, zusammen 243,00 €'); await has(s.f.locator('#offen-zeilen'), '(1)'); await has(s.f.locator('#spalten'), 'Übung');
  assert.equal(await s.l('Rechnungssumme').inputValue(), '253,00'); assert.equal(await s.f.locator('#gelesen [name=von]').inputValue(), '2026-10-01'); assert.equal(await s.f.locator('#gelesen [name=bis]').inputValue(), '2026-10-31');
  await s.shot('gelesen');
});
await step('Umgestellte Spalte wirkt sofort', async () => {
  const sel = s.f.locator('#spalten select').last(); await sel.selectOption(''); await has(s.f.locator('#gezaehlt'), '10 ohne Betrag'); await sel.selectOption('betrag'); await has(s.f.locator('#gezaehlt'), '243,00 €');
});
await step('Vergleich: jede Auffälligkeit genau einmal, Zu klären zuerst, fremder Text als Text', async () => {
  await vergleiche(); assert.deepEqual((await arten()).sort(), ERWARTET); assert.equal((await arten()).at(-1), 'Uhrzeit weicht ab');
  await has(s.f.locator('#klaeren'), 'Technik <b>defekt</b>'); await has(s.f.locator('#kurz'), '4 Tage ohne Auffälligkeit'); await s.shot('ergebnis');
});
await step('Abhaken, Notiz, ablegen, ungespeichert warnen', async () => {
  await s.b('Zuordnung').click(); await has(s.f.locator('#fehler'), 'noch nicht abgelegt');
  const erste = s.f.locator('#klaeren li').first(); await erste.getByLabel('Erledigt').check(); await erste.getByLabel('Notiz').fill('=Gutschrift angefragt');
  await s.f.locator('#nur-offen').check(); assert.equal((await arten()).length, 6); await s.f.locator('#nur-offen').uncheck();
  await s.b('Ablegen').click(); await has(s.f.locator('#stand'), 'Abgelegt.'); const [r] = await records('pruefungen'); assert.equal(r.data.befunde[0].notiz, '=Gutschrift angefragt'); assert.equal(r.data.befunde.length, 7); assert.equal(r.data.erstellt, '2026-11-05'); // belegt, dass die feste Uhr im Rahmen gilt
  for (const collection of ['slots', 'pruefungen']) assert.deepEqual((await call('records.list', { collection }, 'ada')).result?.records ?? [], []);
  assert.equal((await call('records.get', { collection: 'pruefungen', id: r.id }, 'ada')).ok, false);
});
await step('Zwei Kassen haken gleichzeitig ab: beide Änderungen bleiben', async () => {
  const [r] = await records('pruefungen'); r.data.befunde[1].erledigt = true; await call('records.put', { collection: 'pruefungen', id: r.id, owner: r.owner, version: r.version, data: r.data });
  await s.f.locator('#klaeren li').nth(2).getByLabel('Erledigt').check(); await s.b('Änderungen speichern').click(); await has(s.f.locator('#stand'), 'Abgelegt.');
  assert.deepEqual((await records('pruefungen'))[0].data.befunde.slice(0, 4).map((b) => Boolean(b.erledigt)), [true, true, true, false]);
});
await step('Bericht und CSV kommen als Download an', async () => {
  const lade = async (name) => { const [d] = await Promise.all([s.p.waitForEvent('download'), s.b(name).click()]); return [d.suggestedFilename(), readFileSync(await d.path(), 'utf8')]; };
  const [n1, h] = await lade('Bericht herunterladen'); assert.equal(n1, 'Rechnung-Oktober-2026.html'); assert.match(h, /Doppelt berechnet/); assert.doesNotMatch(h, /<b>defekt/);
  const [n2, c] = await lade('Als CSV herunterladen'); assert.equal(n2, 'Rechnung-Oktober-2026.csv'); assert.match(c, /"'=Gutschrift angefragt"/);
});
await step('Slot aus einer unbekannten Position anlegen; die Rechnung bleibt eingelesen', async () => {
  await s.b('Slot dafür anlegen').click(); await has(s.f.locator('#slot-formular'), 'Neuer Slot'); assert.equal(await s.f.locator('#slot-formular [name=bad]').inputValue(), 'Waldbad'); assert.equal(await s.f.locator('#slot-formular [name=von]').inputValue(), '18:00');
  await s.b('Abbrechen').click(); await s.b('Prüfen').click(); await has(s.f.locator('#gezaehlt'), '10 Positionen');
});
if (mitPdf) await step('PDF im Rahmen lesen, zwei Seiten, gleiches Ergebnis wie die CSV', async () => {
  await s.f.locator('#datei').setInputFiles(pdf); await s.b('Einlesen').click(); await has(s.f.locator('#gezaehlt'), '10 Positionen gelesen, zusammen 243,00 €');
  assert.equal(await s.l('Rechnungssumme').inputValue(), '253,00'); await vergleiche(); assert.deepEqual((await arten()).sort(), ERWARTET);
});
await step('Einfügen aus Excel ersetzt die Datei; kaputte PDF und Excel-Datei werden erklärt', async () => {
  await s.b('Prüfen').click(); await s.b('Prüfen').click(); await s.f.locator('#text').fill('Datum\tUhrzeit\tBecken\tBetrag\n05.10.2026\t18:00-19:30\tMusterbad Sportbecken\t36,00'); await s.b('Einlesen').click(); await has(s.f.locator('#gezaehlt'), '1 Position gelesen');
  await s.f.locator('#datei').setInputFiles({ name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 kaputt') }); await s.b('Einlesen').click(); await has(s.f.locator('#fehler'), mitPdf ? 'lässt sich hier nicht lesen' : 'liest diese Fassung nicht');
  await s.f.locator('#datei').setInputFiles({ name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('PK\x03\x04xxxx') }); await s.b('Einlesen').click(); await has(s.f.locator('#fehler'), 'Excel-Datei');
});
await step('Frühere Prüfung öffnen und löschen', async () => {
  await s.b('Frühere Prüfungen').click(); await has(s.f.locator('#liste'), 'Rechnung Oktober 2026'); await s.b('Rechnung Oktober 2026 öffnen').click(); await has(s.f.locator('#stand'), 'Abgelegt.'); assert.equal((await arten()).length, 7);
  await s.b('Frühere Prüfungen').click(); await s.b('Löschen').click(); assert.equal((await records('pruefungen')).length, 1); await s.b('Wirklich löschen?').click(); await has(s.f.locator('#keine-ablage'), 'Noch nichts'); assert.equal((await records('pruefungen')).length, 0);
});
await step('Offline beim Laden der Termine: Meldung, Eingaben bleiben, zweiter Versuch klappt', async () => {
  await s.b('Prüfen').click(); await s.f.locator('#datei').setInputFiles(rechnung); await s.b('Einlesen').click(); await change({ fail: { code: 'offline', method: 'events.list' } });
  await s.b('Mit den Terminen vergleichen').click(); await has(s.f.locator('#fehler'), 'Keine Verbindung'); await change({ fail: null }); await vergleiche(); assert.equal((await arten()).length, 7);
});
await step('Einstellung Toleranz wirkt nach dem Neuladen', async () => {
  await change({ settings: { toleranz: 30, bundesland: 'BW' } }); await s.p.close(); s = await open('mia'); await bereit();
  await s.f.locator('#datei').setInputFiles(rechnung); await s.b('Einlesen').click(); await vergleiche(); assert.equal((await arten()).includes('Uhrzeit weicht ab'), false);
});
await step('Rund 50 KB lassen sich ablegen, ein zu großes Ergebnis wird erklärt', async () => {
  const rechnung = (tage, mehr = '') => ['Datum;Uhrzeit;Objekt;Betrag', ...Array.from({ length: tage }, (_, i) => `${new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)};10:00-11:00;Fremdbad ${i} ${mehr};10,00`)].join('\n');
  const pruefe = async (text) => { await s.b('Prüfen').click(); if (await s.f.locator('#pruefung').isHidden()) await s.b('Prüfen').click(); await s.f.locator('#text').fill(text); await s.b('Einlesen').click(); await vergleiche(); await s.b('Ablegen').click(); };
  await pruefe(rechnung(240)); await has(s.f.locator('#stand'), 'Abgelegt.'); const [r] = await records('pruefungen'); const bytes = Buffer.byteLength(JSON.stringify(r.data)); assert.ok(bytes > 40000 && bytes < 60000, String(bytes));
  await pruefe(rechnung(400)); await has(s.f.locator('#fehler'), 'zu groß zum Ablegen'); assert.equal((await records('pruefungen')).length, 1);
});
await step('Freigabe nur für eine Gruppe: verständliche Meldung statt leerer Seite', async () => {
  await change({ bound: true }); await s.b('Zuordnung').click(); await s.b('Zuordnung').click(); await s.b('Slot anlegen').click(); await s.f.locator('#slot-formular [name=bad]').fill('X'); await s.f.locator('#slot-formular [name=von]').fill('10:00'); await s.f.locator('#slot-formular [name=bis]').fill('11:00'); await s.b('Slot speichern').click();
  await has(s.f.locator('#fehler'), 'im ganzen Verein freigeben'); await change({ bound: false });
});
await step('Serie geteilt: Hinweis statt „kein Termin“, mit einem Tipp dazugenommen', async () => {
  const neu = JSON.parse(original).map((t) => (t.start_at.startsWith('2026-10-26') ? { ...t, event_id: '00000000-0000-4000-8000-000000000009' } : t));
  writeFileSync(termine, JSON.stringify(neu)); await s.p.close(); s = await open('mia'); await bereit();
  const lies = async () => { await s.f.locator('#datei').setInputFiles(rechnung); await s.b('Einlesen').click(); await vergleiche(); return arten(); };
  const a = await lies(); assert.ok(a.includes('Neue Reihe mit gleichem Namen') && a.includes('Nicht prüfbar') && !a.includes('Berechnet, aber kein Termin'), a.join());
  await s.b('Zuordnung').click(); await s.b('Zuordnung').click(); await has(s.f.locator('#slots'), 'ab hier alle'); await s.b('Schwimmen Erwachsene dazunehmen').click(); await until('Hinweis bleibt', async () => !(await s.f.locator('#slots').textContent()).includes('ab hier alle'));
  await s.b('Prüfen').click(); const b = await lies(); assert.ok(b.includes('Preis je Einheit weicht ab') && !b.includes('Nicht prüfbar') && !b.includes('Neue Reihe mit gleichem Namen'), b.join());
});
await step('Kasse ohne Gruppe: Termine fremder Gruppen zählen, eine fehlende Reihe ist „nicht prüfbar“', async () => {
  writeFileSync(termine, JSON.stringify(JSON.parse(original).map((t) => (t.event_id.endsWith('1') ? { ...t, rudel_ids: ['Schwimmen'] } : t)))); await s.p.close(); s = await open('mia'); await bereit();
  const lies = async () => { await s.f.locator('#datei').setInputFiles(rechnung); await s.b('Einlesen').click(); await vergleiche(); return arten(); };
  assert.ok(!(await lies()).includes('Nicht prüfbar'));
  writeFileSync(termine, JSON.stringify(JSON.parse(original).filter((t) => !t.event_id.endsWith('1')))); await s.p.close(); s = await open('mia'); await bereit();
  const a = await lies();
  assert.ok(a.includes('Nicht prüfbar') && a.includes('Terminreihe nicht zu sehen') && !a.includes('Berechnet, aber kein Termin'), a.join()); await has(s.f.locator('#hinweise'), 'privaten Gruppe');
  writeFileSync(termine, original);
});
await step('Schmal und dunkel: nichts läuft quer, Bedienelemente mindestens 44 px', async () => {
  await s.p.locator('#narrow').check(); await s.p.locator('#dark').check(); await new Promise((r) => setTimeout(r, 500));
  for (const ansicht of [null, 'Prüfen', 'Zuordnung']) {
    if (ansicht) { await s.b(ansicht).click(); if (await s.f.locator('#fehler').textContent()) await s.b(ansicht).click(); await has(s.f.locator(ansicht === 'Prüfen' ? '#pruefung' : '#zuordnung'), ''); }
    if (ansicht === 'Zuordnung') await s.f.getByRole('button', { name: /Montag.*ändern/ }).click();
    const { quer, klein } = await s.f.locator('body').evaluate((b) => ({ quer: b.scrollWidth - document.documentElement.clientWidth, klein: [...document.querySelectorAll('button, select, input:not([type=checkbox]), .haken, summary')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80)) }));
    assert.ok(quer <= 0, `${ansicht}: ${quer} px zu breit`); assert.deepEqual(klein, []); await s.shot(`schmal-${ansicht ?? 'Ergebnis'}`);
  }
});
await step('Keine Verstöße gegen die Policy, keine Anfrage nach außen', async () => { assert.deepEqual(problems, []); assert.deepEqual(foreign, []); });
await browser.close(); server.kill(); process.exit();
