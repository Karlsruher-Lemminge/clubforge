/**
 * Vorlagen (`plugins/vorlagen`) und Rezepte (`docs/plugins/rezepte`) im Browser: so installiert und bedient, wie es die
 * Anleitungen beschreiben, mit den Beschriftungen aus der App statt mit Test-Kennungen. Ändert sich hier eine
 * Beschriftung, ändert sie sich auch in `docs/plugins`. Die Dienste prüft `server/tests/test_plugin_docs.py`.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

import { type Browser, expect, type FrameLocator, type Locator, type Page, test, webkit } from '@playwright/test';

import { expectLayout, fixtureId, openApp, openOccurrence, type Persona, unfoldCard, viaClub } from './helpers';

type Files = Record<string, string>;
const MANIFEST = 'clubforge-plugin.json';
const SERVICE = 'https://dienst.example.org';

const folder = (path: string): Files =>
  Object.fromEntries(readdirSync(path, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(`${path}/${f.name}`, 'utf8')]));
const template = (name: string): Files => folder(`plugins/vorlagen/${name}`);

/** Vorlage, in der die Dateien aus dem Rezept die gleichnamigen ersetzen */
function recipe(name: string, base?: string): Files {
  const source = readFileSync(`docs/plugins/rezepte/${name}.md`, 'utf8');
  const blocks = [...source.matchAll(/^```\w+ (\S+)\n(.*?)^```$/gms)].map((m) => [m[1], m[2]]);
  expect(blocks.length).toBeGreaterThan(base ? 1 : 0);
  return { ...(base ? template(base) : {}), ...Object.fromEntries(blocks) };
}

/** ZIP ohne Kompression, wie `scripts/plugin.py pack` */
function zip(files: Files): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [n, d] = [Buffer.from(name), Buffer.from(text)];
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0);
    meta.writeUInt16LE(0x21, 8);
    meta.writeUInt32LE(crc32(d), 10);
    meta.writeUInt32LE(d.length, 14);
    meta.writeUInt32LE(d.length, 18);
    meta.writeUInt16LE(n.length, 22);
    const offset = Buffer.alloc(14);
    offset.writeUInt32LE(at, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), meta, offset, n);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), meta, n, d);
    at += 4 + meta.length + n.length + d.length;
  }
  const dir = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(parts.length / 4, 8);
  end.writeUInt16LE(parts.length / 4, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

let count = 0;
const installed: string[] = [];

interface Options {
  /** „Im ganzen Verein“ fragt die Freigabe nur bei Datensätzen oder einem Dienst */
  wide?: boolean;
  /** Gruppe eines Plugins mit `private_group` */
  group?: string;
  /** Rolle des Plugins → Name der Person, die sie bekommt */
  role?: [string, string];
  /** Freiwillige Rechte, die der Verein erteilt, mit ihrer Beschriftung */
  rights?: string[];
}

/** Hochladen und freigeben, Schritt für Schritt wie im Schnellstart */
async function install(page: Page, files: Files, { group, wide = !group, role, rights = [] }: Options = {}): Promise<{ slug: string; card: Locator }> {
  const doc = JSON.parse(files[MANIFEST]);
  const slug = `${doc.id.slice(0, 18)}-${Date.now().toString(36)}${count++}`;
  await page.goto('/admin/plugins');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Plugin hochladen' }).click({ timeout: 60_000 });
  const manifest = JSON.stringify({ ...doc, id: slug });
  await (await chooser).setFiles(
    Object.keys(files).length > 1
      ? { name: 'plugin.zip', mimeType: 'application/zip', buffer: zip({ ...files, [MANIFEST]: manifest }) }
      : { name: MANIFEST, mimeType: 'application/json', buffer: Buffer.from(manifest) },
  );
  await expect(page.getByText(`${doc.name.de} ${doc.version} hochgeladen. Es wartet auf deine Freigabe.`)).toBeVisible();
  installed.push(slug);
  const card = page.getByTestId(`plugin-${slug}`);
  await expect(card.getByText('Vor der Installation prüfen')).toBeVisible();
  if (role) {
    await card.getByLabel(`Person für „${role[0]}“ suchen`).fill(role[1]);
    await card.getByRole('button', { name: new RegExp(role[1]) }).first().click();
  }
  for (const r of rights) await card.getByRole('switch', { name: new RegExp(`^${r}`) }).click();
  if (doc.service) await card.getByLabel('Adresse des Dienstes').fill(SERVICE);
  const approve = card.getByRole('button', { name: 'Freigeben und aktivieren' });
  if (wide) {
    await expect(approve).toBeDisabled();
    await card.getByRole('radio', { name: 'Im ganzen Verein' }).click();
  }
  if (group) {
    await expect(approve).toBeDisabled();
    await card.getByRole('radio', { name: group }).click();
    await page.screenshot({ path: 'reports/plugin-gruppe-waehlen.png', fullPage: true });
  }
  await approve.click();
  await expect(page.getByText(`${doc.name.de} ist aktiv.`)).toBeVisible();
  // Ohne neues Token klappt die Karte nach der Freigabe zu; die Anleitungen sagen, dass man darauf tippt
  if (!doc.service) await card.getByRole('button', { name: new RegExp(`^${doc.name.de} Fassung`) }).click();
  return { slug, card };
}

/** Neue Fassung derselben Dateien hochladen */
async function update(page: Page, slug: string, version: string, files: Files) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Plugin hochladen' }).click();
  const manifest = JSON.stringify({ ...JSON.parse(files[MANIFEST]), id: slug, version });
  await (await chooser).setFiles({ name: 'plugin.zip', mimeType: 'application/zip', buffer: zip({ ...files, [MANIFEST]: manifest }) });
}

async function open(browser: Browser, who: Persona, path: string): Promise<{ page: Page; frame: FrameLocator; close: () => Promise<void> }> {
  const s = await openApp(browser, who);
  await s.page.goto(`/plugin/${path}`);
  return { page: s.page, frame: s.page.getByTestId('plugin-frame').frameLocator('iframe'), close: () => s.page.context().close() };
}

/** Der nächste neue Datensatz kommt an, die Antwort geht verloren: Die Seite sieht `offline` */
async function loseAnswer(page: Page, slug: string) {
  let lost = 0;
  await page.route(`**/api/v1/plugins/${slug}/records/*`, async (r) => {
    if (r.request().method() !== 'POST' || lost === 2) return r.fallback();
    if (lost++ === 0) expect((await r.fetch()).ok()).toBe(true);
    await r.abort(); // auch die eine Wiederholung, die die App selbst versucht
  });
  return () => expect(lost).toBe(2);
}

const agree = (page: Page) => page.getByRole('button', { name: 'Zustimmen', exact: true }).click();
const MISSING = 'Diese Seite gibt es nicht, oder sie ist nicht für dich freigegeben';

test.afterAll(async ({ browser }) => {
  const { page } = await openApp(browser, 'ada');
  await page.goto('/admin/plugins');
  for (const slug of installed) {
    const card = page.getByTestId(`plugin-${slug}`);
    await page.getByTestId(`plugin-expand-${slug}`).click({ timeout: 30_000 });
    await card.getByRole('button', { name: 'Entfernen', exact: true }).click();
    await card.getByRole('button', { name: 'Samt allen Daten entfernen' }).click();
    await expect(card).toHaveCount(0);
  }
  await page.context().close();
});

/** `python3 dienst.py <Befehl>` im E2E-Container; nur die Prüfung des Testzertifikats ist abgeschaltet */
function runService(cwd: string, command: string, env: Record<string, string>): { child: ChildProcess; line: (text: string) => Promise<void> } {
  const code = 'import runpy, ssl, sys; ssl._create_default_https_context = ssl._create_unverified_context; sys.path.insert(0, "."); sys.argv = ["dienst.py", sys.argv[1]]; runpy.run_path("dienst.py", run_name="__main__")';
  const child = spawn('python3', ['-u', '-B', '-c', code, command], { cwd, env: { ...process.env, ...env } });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  return { child, line: (text) => expect.poll(() => out, { timeout: 30_000 }).toContain(text) };
}

test('Vorlage formular: ausfüllen, ändern, auswerten', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, template('formular'), { role: ['Festteam', 'Tom'] });

  const mia = await open(browser, 'mia', `${slug}/start`);
  await mia.frame.getByRole('button', { name: 'Weiter zum Formular' }).click();
  await expect(mia.page.getByText('Sommerfest möchte wissen, wer du bist')).toBeVisible();
  await agree(mia.page);
  await mia.frame.getByLabel('Dein Name').fill('Mia Beispiel');
  await mia.frame.getByLabel('Kommst du?').selectOption('Ja');
  // Die Antwort auf den ersten Versuch geht verloren, danach ändert Mia noch etwas: Es bleibt bei einer
  const lost = await loseAnswer(mia.page, slug);
  await mia.frame.getByLabel('Wie viele seid ihr?').fill('2');
  await mia.frame.getByRole('button', { name: 'Antwort speichern' }).click();
  await expect(mia.frame.getByText('Keine Verbindung. Bitte später noch einmal versuchen.')).toBeVisible();
  lost();
  await mia.frame.getByLabel('Wie viele seid ihr?').fill('3');
  await mia.frame.getByRole('button', { name: 'Antwort speichern' }).click();
  await expect(mia.page.getByText('Sommerfest: Gespeichert')).toBeVisible();
  await expectLayout(mia.page, 'Vorlage formular');
  await mia.page.screenshot({ path: 'reports/vorlage-formular.png' });
  // Neu geladen steht die Antwort wieder da und wird geändert, nicht verdoppelt
  await mia.page.reload();
  await expect(mia.frame.getByLabel('Dein Name')).toHaveValue('Mia Beispiel', { timeout: 60_000 });
  await mia.frame.getByLabel('Wie viele seid ihr?').fill('4');
  await mia.frame.getByRole('button', { name: 'Antwort speichern' }).click();
  await expect(mia.page.getByText('Sommerfest: Gespeichert')).toBeVisible();
  await mia.page.goto(`/plugin/${slug}/auswertung`);
  await expect(mia.page.getByText(MISSING)).toBeVisible({ timeout: 60_000 });

  const tom = await open(browser, 'tom', `${slug}/auswertung`);
  await expect(tom.frame.getByText('Ja: 1 · Nein: 0 · Weiß ich noch nicht: 0')).toBeVisible({ timeout: 60_000 });
  await expect(tom.frame.getByRole('row')).toHaveCount(2);
  await expect(tom.frame.getByRole('cell', { name: '4', exact: true })).toBeVisible();
  await tom.page.screenshot({ path: 'reports/vorlage-auswertung.png' });
  // Auch Vereins-Admins sehen die Antworten nur mit der Rolle
  await ada.page.goto(`/plugin/${slug}/auswertung`);
  await expect(ada.page.getByText(MISSING)).toBeVisible({ timeout: 60_000 });
  for (const s of [mia, tom]) await s.close();
  await ada.page.context().close();
});

test('Vorlage web-app: eintragen, eigene Einträge löschen; Menüpunkt als Link', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, template('web-app'));
  const mia = await open(browser, 'mia', `${slug}/start`);
  await expect(mia.frame.getByText('Noch kein Eintrag.')).toBeVisible({ timeout: 60_000 });
  await mia.frame.getByLabel('Titel').fill('Suche Fahrrad');
  await mia.frame.getByLabel('Text').fill('<img src=x onerror=alert(1)>');
  // Die Antwort geht verloren, Mia drückt noch einmal: ein Eintrag, auch ohne Zustimmung
  const lost = await loseAnswer(mia.page, slug);
  await mia.frame.getByRole('button', { name: 'Eintragen' }).click();
  await expect(mia.frame.getByText('Keine Verbindung. Bitte später noch einmal versuchen.')).toBeVisible();
  lost();
  await mia.frame.getByRole('button', { name: 'Eintragen' }).click();
  await expect(mia.page.getByText('Schwarzes Brett: Eingetragen')).toBeVisible();
  await expect(mia.frame.getByRole('listitem')).toHaveCount(1);
  await expect(mia.frame.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
  await expect(mia.frame.getByRole('button', { name: 'Löschen' })).toHaveCount(0);
  await mia.page.screenshot({ path: 'reports/vorlage-web-app.png' });
  await mia.frame.getByRole('button', { name: 'Meine Einträge bearbeiten' }).click();
  await agree(mia.page);
  await expect(mia.frame.getByRole('button', { name: 'Löschen' })).toBeVisible();

  const ole = await open(browser, 'ole', `${slug}/start`);
  await expect(ole.frame.getByText('Suche Fahrrad')).toBeVisible({ timeout: 60_000 });
  await ole.frame.getByRole('button', { name: 'Meine Einträge bearbeiten' }).click();
  await agree(ole.page);
  await expect(ole.frame.getByRole('button', { name: 'Meine Einträge bearbeiten' })).toBeHidden();
  await expect(ole.frame.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  // Schritt 6 der Anleitung: ändern, dieselbe Nummer wird abgelehnt, die nächste ist sofort aktiv
  const changed = { ...template('web-app'), 'index.html': template('web-app')['index.html'].replace('Neuer Eintrag', 'Was möchtest du anbieten?') };
  await update(ada.page, slug, '1.0.0', changed);
  await expect(ada.page.getByRole('alert').filter({ hasText: 'anderem Inhalt' }).first()).toBeVisible();
  await update(ada.page, slug, '1.0.1', changed);
  await expect(ada.page.getByText('Schwarzes Brett 1.0.1 ist aktiv.')).toBeVisible();
  await mia.page.reload();
  await expect(mia.frame.getByText('Was möchtest du anbieten?')).toBeVisible({ timeout: 60_000 });
  await mia.frame.getByRole('button', { name: 'Löschen' }).click();
  await expect(mia.frame.getByText('Noch kein Eintrag.')).toBeVisible();

  // Mitgliedern den Weg zeigen: Verwaltung › Info-Seiten und Links
  await ada.page.goto('/admin/content');
  await ada.page.getByRole('button', { name: 'Link hinzufügen' }).click({ timeout: 60_000 });
  const row = ada.page.locator('[data-testid^="menu-link-"]').last();
  await row.locator('[data-testid^="link-title-"]').fill('Brett im Test');
  await row.locator('[data-testid^="link-url-"]').fill(new URL(`/plugin/${slug}/start`, ada.page.url()).href);
  await ada.page.getByTestId('info-save').click();
  await expect(ada.page.getByText('Links gespeichert.')).toBeVisible();
  await ole.page.goto('/profile');
  await expect(ole.page.getByText('Brett im Test')).toBeVisible({ timeout: 60_000 });
  const popup = ole.page.waitForEvent('popup', { timeout: 10_000 }).catch(() => null);
  await ole.page.getByText('Brett im Test').click();
  const target = (await popup) ?? ole.page;
  await expect(target).toHaveURL(new RegExp(`/plugin/${slug}/start`));
  await ada.page.getByRole('button', { name: 'Brett im Test entfernen' }).click();
  await ada.page.getByTestId('info-save').click();
  await expect(ada.page.getByText('Links gespeichert.')).toBeVisible();
  for (const s of [mia, ole]) await s.close();
  await ada.page.context().close();
});

test('Vorlage dienst: Seite spricht mit dem Dienst; Token, Einstellungen', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  await ada.page.goto('/admin/modules');
  await expect(ada.page.getByTestId('module-integrations')).toBeVisible({ timeout: 60_000 });
  await ada.page.screenshot({ path: 'reports/vorlage-module.png' });
  const { slug, card } = await install(ada.page, template('dienst/paket'));
  await ada.page.screenshot({ path: 'reports/vorlage-dienst.png', fullPage: true });
  await expect(card.getByText('Neues Token des Dienstes: nur jetzt sichtbar. Trage es beim Dienst ein.')).toBeVisible();
  await expect(card.getByText('Neues Geheimnis für Webhooks: nur jetzt sichtbar. Trage es beim Dienst ein.')).toBeVisible();
  const secret = async (id: string, re: RegExp) => re.exec((await card.getByTestId(id).textContent()) ?? '')?.[0] ?? '';
  const first = await secret('token-value', /cfi_[\w-]+/);

  // Erst das Beispiel eingetragen, später die echte Adresse: neuer Host, neuer Zugang, der alte gilt sofort nicht mehr
  const real = 'https://merkzettel.example.org';
  await card.getByRole('button', { name: 'Rechte und Zuordnung', exact: true }).click();
  await card.getByRole('textbox', { name: 'Adresse des Dienstes', exact: true }).fill(real);
  await card.getByRole('button', { name: 'Rechte und Zuordnung speichern' }).click();
  await expect(card.getByTestId('token-value')).not.toContainText(first);
  const env = { CLUBFORGE_URL: new URL(ada.page.url()).origin, CLUBFORGE_TOKEN: await secret('token-value', /cfi_[\w-]+/), CLUBFORGE_SECRET: await secret('secret-value', /whsec_[\w-]+/), DATENBANK: `/tmp/${slug}.db` };
  const me = (token: string) => ada.page.request.get('/api/v1/integration/me', { headers: { Authorization: `Bearer ${token}` } });
  expect((await me(first)).status()).toBe(401);
  expect((await me(env.CLUBFORGE_TOKEN)).status()).toBe(200);
  await card.getByLabel('Adresse des Dienstes für die Seite').fill(real);
  await card.getByRole('button', { name: 'Einstellungen speichern' }).click();
  await expect(ada.page.getByText('Gespeichert.').first()).toBeVisible();

  // Der echte Dienst läuft hier im Container; dienst.py kennt das Plugin unter seiner `id`, deshalb die Kopie mit der eigenen
  const dir = `/tmp/${slug}`;
  cpSync('plugins/vorlagen/dienst', dir, { recursive: true });
  writeFileSync(`${dir}/dienst.py`, readFileSync(`${dir}/dienst.py`, 'utf8').replace('SLUG = "merkzettel"', `SLUG = "${slug}"`));
  await runService(dir, 'karte', env).line('Karte geschrieben. In clubforge steht sie unter „Verein“.');
  const service = runService(dir, 'start', { ...env, PORT: '18080' });
  await service.line('Dienst läuft auf http://127.0.0.1:18080');

  // Die Seite ruft ihn aus dem Browser auf: mit den CORS-Antworten und der Token-Prüfung des Dienstes
  const s = await openApp(browser, 'mia');
  try {
    await s.page.route(`${real}/**`, async (route) => route.fulfill({ response: await route.fetch({ url: route.request().url().replace(real, 'http://127.0.0.1:18080') }) }));
    await s.page.goto(`/plugin/${slug}/start`);
    const frame = s.page.getByTestId('plugin-frame').frameLocator('iframe');
    await frame.getByRole('button', { name: 'Meinen Merkzettel öffnen' }).click({ timeout: 60_000 });
    await agree(s.page);
    await frame.getByLabel('Mein Merkzettel').fill('Badekappe einpacken');
    await frame.getByRole('button', { name: 'Speichern' }).click();
    await expect(s.page.getByText('Merkzettel: Gespeichert')).toBeVisible();
    await s.page.reload();
    await frame.getByRole('button', { name: 'Meinen Merkzettel öffnen' }).click({ timeout: 60_000 });
    await expect(frame.getByLabel('Mein Merkzettel')).toHaveValue('Badekappe einpacken');
    // „Heute“ zeigt nur drei Karten, und der Testverein hat schon welche; unter „Verein“ stehen alle
    await s.page.goto('/club');
    const shown = s.page.locator('[data-testid^="ext-card-"]', { hasText: 'Nächste Termine' }).first();
    await unfoldCard(shown);
    await expect(shown).toContainText('Mein Merkzettel');
    await shown.screenshot({ path: 'reports/vorlage-karte.png' });
  } finally {
    service.child.kill();
  }
  await s.page.context().close();
  await ada.page.context().close();
});

test('Rezepte mit Formular: Umfrage und Schadensmelder', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const survey = await install(ada.page, recipe('umfrage-auswertung', 'formular'), { role: ['Sportleitung', 'Tom'] });
  const damage = await install(ada.page, recipe('nur-fuer-rollen', 'formular'), { role: ['Hauswart', 'Tom'] });
  const mia = await open(browser, 'mia', `${survey.slug}/start`);
  await mia.frame.getByRole('button', { name: 'Weiter zum Formular' }).click({ timeout: 60_000 });
  await agree(mia.page);
  await mia.frame.getByLabel('Lieblingstag').selectOption('Mittwoch');
  await mia.frame.getByLabel('Ab wann?').fill('2030-09-01');
  await mia.frame.getByRole('button', { name: 'Antwort speichern' }).click();
  await expect(mia.page.getByText('Trainingszeiten: Gespeichert')).toBeVisible();
  await mia.page.goto(`/plugin/${damage.slug}/start`);
  await mia.frame.getByRole('button', { name: 'Weiter zum Formular' }).click({ timeout: 60_000 });
  await agree(mia.page);
  await mia.frame.getByLabel('Was ist kaputt?').fill('Die Tür klemmt');
  await mia.frame.getByRole('button', { name: 'Meldung speichern' }).click();
  await expect(mia.page.getByText('Schadensmelder: Gespeichert')).toBeVisible();
  await mia.page.goto(`/plugin/${damage.slug}/meldungen`);
  await expect(mia.page.getByText(MISSING)).toBeVisible({ timeout: 60_000 });

  const tom = await open(browser, 'tom', `${survey.slug}/auswertung`);
  await expect(tom.frame.getByText('Montag: 0 · Mittwoch: 1 · Samstag: 0')).toBeVisible({ timeout: 60_000 });
  // Beim Schadensmelder reicht auch „Vereins-Admins“
  for (const p of [tom.page, ada.page]) {
    await p.goto(`/plugin/${damage.slug}/meldungen`);
    await expect(p.getByTestId('plugin-frame').frameLocator('iframe').getByText('Die Tür klemmt')).toBeVisible({ timeout: 60_000 });
  }
  for (const s of [mia, tom]) await s.close();
  await ada.page.context().close();
});

test('Rezept Liste mit Bearbeiten: gleichzeitige Änderung fällt auf', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, recipe('liste-bearbeiten', 'web-app'), { role: ['Zeugwart', 'Tom'] });
  const tom = await open(browser, 'tom', `${slug}/bearbeiten`);
  await tom.frame.getByLabel('Name').fill('Wasserball');
  await tom.frame.getByLabel('Anzahl').fill('12');
  await tom.frame.getByRole('button', { name: 'Speichern' }).click();
  await expect(tom.frame.getByText('12 × Wasserball')).toBeVisible();

  const second = await open(browser, 'tom', `${slug}/bearbeiten`);
  await second.frame.getByRole('button', { name: 'Ändern' }).click({ timeout: 60_000 });
  await tom.frame.getByRole('button', { name: 'Ändern' }).click();
  await tom.frame.getByLabel('Anzahl').fill('11');
  await tom.frame.getByRole('button', { name: 'Speichern' }).click();
  await expect(tom.frame.getByText('11 × Wasserball')).toBeVisible();
  await second.frame.getByLabel('Anzahl').fill('5');
  await second.frame.getByRole('button', { name: 'Speichern' }).click();
  await expect(second.frame.getByRole('alert')).toContainText('Jemand war schneller.');
  await expect(second.frame.getByText('11 × Wasserball')).toBeVisible();

  const mia = await open(browser, 'mia', `${slug}/start`);
  await expect(mia.frame.getByText('11 × Wasserball')).toBeVisible({ timeout: 60_000 });
  await expect(mia.frame.getByRole('button')).toHaveCount(0);
  await tom.frame.getByRole('button', { name: 'Löschen' }).click();
  await expect(tom.frame.getByText('Wasserball')).toHaveCount(0);
  for (const s of [tom, second, mia]) await s.close();
  await ada.page.context().close();
});

test('Rezept Belege: Foto und PDF einreichen, die Kasse öffnet sie', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, recipe('belege-mit-foto', 'web-app'), { role: ['Kasse', 'Tom'] });
  // ein echtes Bild: Der Server liest und kodiert es neu
  const photo = Buffer.from(await ada.page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 60, height: 40 });
    c.getContext('2d')!.fillRect(0, 0, 60, 40);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));
  const mia = await open(browser, 'mia', `${slug}/start`);
  await mia.frame.getByRole('button', { name: 'Belege öffnen' }).click({ timeout: 60_000 });
  await agree(mia.page);
  const send = async (zweck: string, file: { name: string; mimeType: string; buffer: Buffer }) => {
    await mia.frame.getByLabel('Wofür').fill(zweck);
    await mia.frame.getByLabel('Foto oder PDF').setInputFiles(file);
    await mia.frame.getByRole('button', { name: 'Einreichen' }).click();
  };
  await send('Falsch', { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('kein PDF') });
  await expect(mia.frame.getByRole('alert')).toContainText('nur Fotos und PDFs');
  await send('Bälle', { name: 'quittung.png', mimeType: 'image/png', buffer: photo });
  const shown = (f: FrameLocator) => f.getByRole('img', { name: 'Beleg: Bälle' });
  await expect.poll(() => shown(mia.frame).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(60);
  await expectLayout(mia.page);
  // fast so groß wie erlaubt: Der Proxy davor muss für Dateien mehr durchlassen als für die übrige API (5 MB)
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(9_500_000, 0x20), Buffer.from('\n%%EOF\n')]);
  await send('Großes PDF', { name: 'gross.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(mia.frame.getByText('Großes PDF')).toBeVisible({ timeout: 60_000 });

  const tom = await open(browser, 'tom', `${slug}/start`);
  await tom.frame.getByRole('button', { name: 'Belege öffnen' }).click({ timeout: 60_000 });
  await agree(tom.page);
  await expect.poll(() => shown(tom.frame).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(60);
  const download = tom.page.waitForEvent('download');
  await tom.frame.getByRole('listitem').filter({ hasText: 'Bälle' }).getByRole('button', { name: 'Speichern' }).click();
  expect((await download).suggestedFilename()).toBe('quittung.webp');
  await expect(tom.frame.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  const ole = await open(browser, 'ole', `${slug}/start`);
  await ole.frame.getByRole('button', { name: 'Belege öffnen' }).click({ timeout: 60_000 });
  await agree(ole.page);
  await expect(ole.frame.getByLabel('Wofür')).toBeVisible();
  await expect(ole.frame.getByText('Bälle')).toHaveCount(0);
  await mia.frame.getByRole('listitem').filter({ hasText: 'Bälle' }).getByRole('button', { name: 'Löschen' }).click();
  await expect(mia.frame.getByText('Bälle')).toHaveCount(0);
  for (const s of [mia, tom, ole]) await s.close();
  await ada.page.context().close();
});

test('Rezept Anfragen von außen: ohne Konto ausfüllen, der Empfang übernimmt', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug, card } = await install(ada.page, recipe('anfragen-von-aussen'), { role: ['Empfang', 'Tom'] });
  await card.getByRole('switch', { name: /Probetraining anfragen/ }).click();
  await card.getByRole('button', { name: 'Formular öffnen' }).click();
  const link = (await card.getByText(/^Link zum Weitergeben: /).innerText()).replace(/^.*?: /, '');
  expect(new URL(link).pathname).toBe(`/form/${slug}/anfrage`);

  // Jemand ohne Konto, dazu ohne JavaScript
  const outside = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled: false, locale: 'de-DE' });
  const page = await outside.newPage();
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Probetraining anfragen' })).toBeVisible();
  await page.getByLabel('Dein Name').fill('Kim Beispiel');
  await page.getByLabel('Mailadresse').fill('kim');
  await page.getByLabel('Was interessiert dich?').selectOption('Rad');
  await page.waitForTimeout(3_500); // schneller füllt niemand ein Formular aus
  await page.getByRole('button', { name: 'Anfrage senden' }).click();
  await expect(page.getByLabel('Mailadresse')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Dein Name')).toHaveValue('Kim Beispiel');
  await page.getByLabel('Mailadresse').fill('kim@example.org');
  await page.waitForTimeout(3_500);
  await page.getByRole('button', { name: 'Anfrage senden' }).click();
  await expect(page.getByText('Danke! Wir melden uns in den nächsten Tagen.')).toBeVisible();
  expect(await outside.cookies()).toEqual([]);
  await outside.close();

  const tom = await openApp(browser, 'tom');
  await tom.page.goto(`/submissions/${slug}`);
  await expect(tom.page.getByText('kim@example.org')).toBeVisible({ timeout: 60_000 });
  await expect(tom.page.getByText('Rad', { exact: true })).toBeVisible();
  await expectLayout(tom.page, 'Einsendungen');
  await tom.page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(tom.page.getByText('Übernommen', { exact: true })).toBeVisible();
  await expect(tom.page.getByText('Gerade wartet nichts')).toBeVisible();

  // Wer nicht prüft, sieht nichts davon
  const mia = await openApp(browser, 'mia');
  await mia.page.goto(`/submissions/${slug}`);
  await expect(mia.page.getByText('Hier gibt es für dich nichts zu prüfen')).toBeVisible({ timeout: 60_000 });
  for (const s of [ada, tom, mia]) await s.page.context().close();
});

test('Rezept Abstimmung: eine Stimme je Person', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug, card } = await install(ada.page, recipe('abstimmung', 'web-app'), { role: ['Wahlleitung', 'Tom'] });
  await card.getByLabel('Vorschläge, mit Komma getrennt').fill('Person A, Person B');
  await card.getByRole('button', { name: 'Einstellungen speichern' }).click();
  await expect(ada.page.getByText('Gespeichert.').first()).toBeVisible();
  for (const [who, votes] of [['mia', ['Person A', 'Person B']], ['ole', ['Person B']]] as [Persona, string[]][]) {
    const s = await open(browser, who, `${slug}/start`);
    await s.frame.getByRole('button', { name: 'Abstimmen' }).click({ timeout: 60_000 });
    await agree(s.page);
    for (const v of votes) {
      await s.frame.getByRole('button', { name: `Für ${v} stimmen` }).click();
      await expect(s.frame.getByText(`Deine Stimme: ${v}`)).toBeVisible();
    }
    await s.close();
  }
  const tom = await open(browser, 'tom', `${slug}/ergebnis`);
  await expect(tom.frame.getByText('Gültige Stimmen: 2 von 2')).toBeVisible({ timeout: 60_000 });
  await expect(tom.frame.getByText('Person B: 2')).toBeVisible();

  // Wer widerruft, dessen Stimme zählt weiter, nur ohne Kennung
  const mia = await openApp(browser, 'mia');
  await mia.page.goto('/profile');
  await mia.page.getByTestId('profile-plugins-open').click({ timeout: 60_000 });
  await mia.page.getByTestId(`my-plugin-${slug}-revoke-all`).click();
  await mia.page.getByTestId(`my-plugin-${slug}-revoke-all-confirm`).click();
  await expect(mia.page.getByTestId(`my-plugin-${slug}-revoke-all-confirm`)).toHaveCount(0);
  await tom.page.reload();
  await expect(tom.frame.getByText('Gültige Stimmen: 2 von 2')).toBeVisible({ timeout: 60_000 });
  for (const p of [tom.page, mia.page, ada.page]) await p.context().close();
});

test('Rezept Buchen mit Belegung: Namen nur für die Rolle, Abbruch und Gleichzeitigkeit', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, recipe('buchen-mit-belegung', 'web-app'), { role: ['Zeugwart', 'Tom'] });
  const day = '2030-06-01';
  const records = `**/api/v1/plugins/${slug}/records`;
  const free = (f: FrameLocator, n: number) => expect(f.getByText(`Frei an diesem Tag: ${n} von 1`)).toBeVisible({ timeout: 60_000 });
  const pick = async (f: FrameLocator) => {
    await f.getByLabel('Tag').fill(day, { timeout: 60_000 });
    await f.getByLabel('Dein Name').fill('Mia Muster');
  };
  const book = (f: FrameLocator) => f.getByRole('button', { name: 'Buchen' }).click();
  const denied = { status: 403, contentType: 'application/problem+json', json: { code: 'muted', status: 403, title: 'x', detail: 'x' } };

  const mia = await open(browser, 'mia', `${slug}/start`);
  const ole = await open(browser, 'ole', `${slug}/start`);
  await pick(mia.frame);
  await expectLayout(mia.page);

  // Lehnt clubforge den zweiten Schritt ab, nimmt die Seite den ersten zurück
  await mia.page.route(`${records}/belegung*`, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill(denied)));
  await book(mia.frame);
  await agree(mia.page);
  await expect(mia.frame.getByRole('alert')).toHaveText('Das hat nicht geklappt (muted).');
  await mia.page.unrouteAll();
  await mia.page.reload();
  await pick(mia.frame);
  await free(mia.frame, 1);
  await expect(mia.frame.getByRole('listitem')).toHaveCount(0);

  // Bricht alles dazwischen ab, holt das nächste Öffnen die Belegung nach
  await mia.page.route(`${records}/belegung*`, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill(denied)));
  await mia.page.route(`${records}/buchungen/*`, (r) => r.fulfill(denied));
  await book(mia.frame);
  await expect(mia.frame.getByRole('alert')).toHaveText('Das hat nicht geklappt (muted).');
  await pick(ole.frame);
  await free(ole.frame, 1);
  await mia.page.unrouteAll();
  await mia.page.reload();
  await pick(mia.frame);
  await free(mia.frame, 0);
  await expect(mia.frame.getByRole('listitem')).toHaveCount(1);
  await mia.page.screenshot({ path: 'reports/rezept-buchen.png' });

  // Ole sieht „belegt“, aber nicht von wem; ausgebucht heißt ausgebucht
  await ole.page.reload();
  await pick(ole.frame);
  await free(ole.frame, 0);
  await expect(ole.frame.getByText('Mia Muster')).toHaveCount(0);
  await book(ole.frame);
  await agree(ole.page);
  await expect(ole.frame.getByRole('alert')).toHaveText('An diesem Tag ist nichts mehr frei.');
  // Im selben Moment: Ole sieht noch „frei“, clubforge vergibt das Zelt trotzdem nicht zweimal
  await ole.page.route(`${records}/belegung*`, (r) => r.fulfill({ json: { records: [], next_cursor: null } }));
  await ole.page.reload();
  await pick(ole.frame);
  await free(ole.frame, 1);
  await book(ole.frame);
  await expect(ole.frame.getByRole('alert')).toHaveText('An diesem Tag ist nichts mehr frei.');
  await expect(ole.frame.getByRole('listitem')).toHaveCount(0);
  await ole.page.unrouteAll();
  await ole.page.goto(`/plugin/${slug}/verwaltung`);
  await expect(ole.page.getByText(MISSING)).toBeVisible({ timeout: 60_000 });

  // Ole schreibt die `id` von Mias Buchung an der Seite vorbei in eigene Belegungen, an einem anderen und am selben Tag
  const api = `/api/v1/plugins/${slug}/records/belegung`;
  const list = async () => (await (await ole.page.request.get(api)).json()).records as { id: string; data: { tag: string; buchung: string } }[];
  const [real] = await list();
  for (const tag of ['2030-06-02', day]) {
    const fake = await ole.page.request.post(api, { headers: { 'X-CF-CSRF': '1' }, data: { owner: { type: 'club' }, data: { tag, buchung: real.data.buchung } } });
    expect(fake.status(), await fake.text()).toBe(201);
  }
  expect(await list()).toHaveLength(3);

  // Die Rolle räumt beim Öffnen die falschen weg, nicht die echte
  const tom = await open(browser, 'tom', `${slug}/verwaltung`);
  await expect(tom.frame.getByRole('listitem')).toHaveCount(1, { timeout: 60_000 });
  expect((await list()).map((r) => r.id)).toEqual([real.id]);

  // Sie sieht den Namen, storniert, und das Zelt ist für alle wieder frei
  await expect(tom.frame.getByRole('listitem')).toContainText('Mia Muster');
  await tom.frame.getByRole('button', { name: 'Stornieren' }).click();
  await expect(tom.frame.getByRole('listitem')).toHaveCount(0);
  await mia.page.reload();
  await pick(mia.frame);
  await free(mia.frame, 1);
  await book(mia.frame);
  await expect(mia.page.getByText('Zeltausleihe: Gebucht')).toBeVisible();
  await mia.frame.getByRole('button', { name: 'Stornieren' }).click();
  await free(mia.frame, 1);
  for (const s of [mia, ole, tom]) await s.close();
  await ada.page.context().close();
});

test('Rezept Namen anzeigen: getippt, aus clubforge, nach dem Widerruf', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const typed = await install(ada.page, recipe('namen-anzeigen', 'web-app'));
  const known = await install(ada.page, recipe('namen-anzeigen', 'web-app'), { rights: ['Den Namen der Person erfahren'] });
  const mia = await open(browser, 'mia', `${typed.slug}/start`);
  const start = async () => {
    await mia.frame.getByRole('button', { name: 'Etwas eintragen' }).click({ timeout: 60_000 });
    await agree(mia.page);
  };
  const name = mia.frame.getByLabel('Dein Name, für alle sichtbar');
  await start();
  await expect(name).toHaveValue('');
  await name.fill('Mia vom Kuchenteam');
  await mia.frame.getByLabel('Was bringst du mit?').fill('Käsekuchen');
  const lost = await loseAnswer(mia.page, typed.slug);
  await mia.frame.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(mia.frame.getByRole('alert')).toHaveText('Das hat nicht geklappt (offline).');
  lost();
  await mia.frame.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(mia.frame.getByText('Käsekuchen (Mia vom Kuchenteam)')).toHaveCount(1);
  await expect(mia.frame.getByRole('listitem')).toHaveCount(1);

  await mia.page.goto(`/plugin/${known.slug}/start`);
  await start();
  await expect(name).toHaveValue('Mia');
  await expect(name).not.toBeEditable();
  const real = await name.inputValue();
  await mia.frame.getByLabel('Was bringst du mit?').fill('Apfelkuchen');
  await mia.frame.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(mia.frame.getByText(`Apfelkuchen (${real})`)).toBeVisible();
  await expect(mia.frame.getByRole('button', { name: 'Löschen' })).toBeVisible();
  await mia.page.goto('/profile');
  await mia.page.getByTestId('profile-plugins-open').click({ timeout: 60_000 });
  await mia.page.getByTestId(`my-plugin-${known.slug}-revoke-all`).click();
  await mia.page.getByTestId(`my-plugin-${known.slug}-revoke-all-confirm`).click();
  await expect(mia.page.getByTestId(`my-plugin-${known.slug}-revoke-all-confirm`)).toHaveCount(0);

  // Ausgeblendet, aber noch gespeichert, wie im Rezept beschrieben
  const ole = await openApp(browser, 'ole');
  const answer = ole.page.waitForResponse((r) => r.url().includes(`/plugins/${known.slug}/records/kuchen`));
  await ole.page.goto(`/plugin/${known.slug}/start`);
  await expect(ole.page.getByTestId('plugin-frame').frameLocator('iframe').getByText('Apfelkuchen (ohne Namen)')).toBeVisible({ timeout: 60_000 });
  expect((await (await answer).json()).records[0]).toMatchObject({ author: null, data: { name: real } });
  await mia.close();
  for (const p of [ole.page, ada.page]) await p.context().close();
});

test('Vorlagen in Safari: Auswahlfelder sind hoch genug', async () => {
  const safari = await webkit.launch({ args: [] }); // ohne die Chromium-Schalter aus der Konfiguration
  const page = await safari.newPage({ viewport: { width: 390, height: 300 } });
  for (const name of ['formular', 'web-app', 'dienst/paket']) {
    await page.setContent(`<style>${template(name)['style.css']}</style><label>Tag <select><option>Montag</option></select></label><label>Text <input></label><label>Datum <input type="date"></label>`);
    // Zu niedrig (23 px) ist nur das Bedienelement von macOS, das der Browser hier im Container nicht hat
    await expect(page.locator('select')).toHaveCSS('appearance', 'none');
    for (const field of await page.locator('select, input').all()) {
      const box = (await field.boundingBox())!;
      expect(box.height, `${name}: ${await field.evaluate((e) => e.outerHTML)}`).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: 'reports/vorlage-safari.png' });
  }
  await safari.close();
});

test('Rezepte Termine anzeigen, Daten löschen, Kummerkasten', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const events = await install(ada.page, recipe('termine-anzeigen', 'web-app'), { wide: false });
  const size = await install(ada.page, recipe('daten-loeschen', 'web-app'));
  const box = await install(ada.page, recipe('kummerkasten', 'dienst/paket'));
  await box.card.getByLabel('Adresse des Dienstes für die Seite').fill(SERVICE);
  await box.card.getByLabel('Mailadresse des Vertrauensteams').fill('vertrauen@example.org');
  await box.card.getByRole('button', { name: 'Einstellungen speichern' }).click();
  await expect(ada.page.getByText('Gespeichert.').first()).toBeVisible();

  const mia = await open(browser, 'mia', `${events.slug}/start`);
  await expect(mia.frame.getByText(/\d+ dabei/).first()).toBeVisible({ timeout: 60_000 });
  await mia.frame.getByRole('listitem').first().getByRole('button').click();
  await expect(mia.page).toHaveURL(/\/events\/[0-9a-f-]{36}/);

  await mia.page.goto(`/plugin/${size.slug}/start`);
  await mia.frame.getByRole('button', { name: 'Größe M eintragen' }).click({ timeout: 60_000 });
  await agree(mia.page);
  await expect(mia.frame.getByText('Eingetragen.')).toBeVisible();
  await mia.frame.getByRole('button', { name: 'Meine Daten löschen' }).click();
  await expect(mia.frame.getByText('Gelöscht: 1')).toBeVisible();

  let got: { text?: string; token?: string } = {};
  await mia.page.route(`${SERVICE}/**`, async (route) => {
    const r = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' };
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    got = { text: r.postDataJSON().text, token: r.headers().authorization };
    return route.fulfill({ status: 200, headers, json: {} });
  });
  await mia.page.goto(`/plugin/${box.slug}/start`);
  await mia.frame.getByLabel('Deine Nachricht').fill('Die Dusche ist kalt.');
  await mia.frame.getByRole('button', { name: 'Abschicken' }).click();
  await expect(mia.frame.getByText('Danke, deine Nachricht ist angekommen.')).toBeVisible();
  expect(got.text).toBe('Die Dusche ist kalt.');
  const claims = JSON.parse(Buffer.from(got.token!.split('.')[1], 'base64url').toString());
  expect(Object.keys(claims).sort()).toEqual(['aud', 'exp']);

  // „Öffentlich“ (betrieb.md): Der gezeigte Link führt ohne Anmeldung zur Seite, die Adresse in der App weiter zur Anmeldung
  await box.card.getByRole('switch', { name: /^Öffentlich/ }).click();
  await box.card.getByRole('button', { name: 'Öffentlich machen' }).click();
  await expect(ada.page.getByText('Gespeichert.').first()).toBeVisible();
  const guest = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE' });
  const visitor = await guest.newPage();
  await visitor.goto(new URL(`/plugin/${box.slug}/start`, ada.page.url()).href);
  await expect(visitor.getByRole('button', { name: 'Mit Vereinskonto anmelden' })).toBeVisible({ timeout: 60_000 });
  await expect(visitor.getByTestId('plugin-frame')).toHaveCount(0);
  const link = /https:\S+/.exec((await box.card.getByTestId(`plugin-public-link-${box.slug}`).textContent())!)![0];
  got = {};
  await visitor.route(`${SERVICE}/**`, async (route) => {
    const r = route.request();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' };
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    got = { text: r.postDataJSON().text, token: r.headers().authorization };
    return route.fulfill({ status: 200, headers, json: {} });
  });
  await visitor.goto(link);
  await visitor.getByTestId('open-continue').click({ timeout: 60_000 });
  const page = visitor.getByTestId('plugin-frame').frameLocator('iframe');
  await page.getByLabel('Deine Nachricht').fill('Von draußen.', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Abschicken' }).click();
  await expect(page.getByText('Danke, deine Nachricht ist angekommen.')).toBeVisible();
  expect(got.text).toBe('Von draußen.');
  expect(got.token).toMatch(/^Bearer /);
  await expect(visitor.getByTestId('open-back')).toHaveCount(0);
  // Abgeschaltet führt derselbe Link nirgendwohin
  await box.card.getByRole('switch', { name: /^Öffentlich/ }).click();
  await expect(box.card.getByTestId(`plugin-public-link-${box.slug}`)).toHaveCount(0);
  await visitor.reload();
  await expect(visitor.getByTestId('open-ended')).toBeVisible({ timeout: 60_000 });
  await guest.close();
  await mia.close();
  await ada.page.context().close();
});

/** Ein Block ohne eigene Webseite: auf einer Seite aus Bausteinen und als feste Karte unter „Verein“ */
test('Feste Karte aus dem Manifest: auf einer Seite aus Bausteinen und unter „Verein“', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const doc = {
    ...JSON.parse(template('web-app')[MANIFEST]),
    blocks: [{ id: 'karte', type: 'ui.card', title: { de: 'Hallo aus dem Manifest' } }],
    pages: [{ id: 'start', title: { de: 'Bausteine' }, kind: 'blocks', blocks: ['karte'] }],
    slots: [{ slot: 'home.card', block: 'karte' }],
  };
  const { slug } = await install(ada.page, { [MANIFEST]: JSON.stringify(doc) });
  await ada.page.goto(`/plugin/${slug}/start`);
  await expect(ada.page.getByTestId('plugin-blocks')).toContainText('Hallo aus dem Manifest', { timeout: 60_000 });
  await ada.page.goto('/club');
  await expect(ada.page.getByTestId(`ext-card-${slug}-karte`)).toContainText('Hallo aus dem Manifest', { timeout: 60_000 });
  await ada.page.context().close();
});

/** Formular und Liste nur aus dem Manifest: am Termin, offline, auf einer Seite aus Blöcken und im Profil */
test('Rezept „Formular ohne Programmieren“: eintragen, auch ohne Netz, andere sehen es', async ({ browser }) => {
  test.setTimeout(300_000);
  const ada = await openApp(browser, 'ada');
  const files = recipe('formular-ohne-code');
  // Dazu ein vertrauliches Formular am Profil: nur mit Verbindung, nie in der Warteschlange
  const doc = JSON.parse(files[MANIFEST]);
  const label = { de: 'Größe' };
  doc.collections.groesse = { owner: 'member', read: ['author'], write: ['author'], schema: { type: 'object', required: ['groesse'], properties: { groesse: { type: 'string', maxLength: 5 } } } };
  doc.blocks.push({ id: 'trikot', type: 'ui.form', title: { de: 'Trikotgröße' }, collection: 'groesse', fields: [{ field: 'groesse', label, kind: 'text' }] });
  doc.blocks.push({ id: 'trikots', type: 'ui.table', title: { de: 'Meine Größen' }, collection: 'groesse', columns: [{ field: 'groesse', label }] });
  doc.slots.push({ slot: 'profile.section', block: 'trikot' }, { slot: 'profile.section', block: 'trikots' });
  const { slug } = await install(ada.page, { [MANIFEST]: JSON.stringify(doc) });
  await ada.page.context().close();

  const mia = await openApp(browser, 'mia', undefined, true);
  const id = await fixtureId(mia.page, 'E2E Latenz');
  await openOccurrence(mia.page, id);
  const form = mia.page.getByTestId('plugin-form-eintragen');
  const list = mia.page.getByTestId('plugin-table-liste');
  await expect(form).toBeVisible({ timeout: 60_000 });
  await form.getByRole('button', { name: 'Eintragen' }).click(); // Pflichtfelder fehlen
  await expect(form.getByTestId('plugin-form-eintragen-was-error')).toBeVisible();
  await form.getByLabel(/^Was\?/).fill('Apfelkuchen');
  await form.getByLabel(/^Portionen/).fill('12');
  await expectLayout(mia.page, 'Formular am Termin');
  await form.getByRole('button', { name: 'Eintragen' }).click();
  await expect(form.getByTestId('plugin-form-eintragen-done')).toBeVisible();
  await expect(list).toContainText('Apfelkuchen');

  await mia.setOffline!(true);
  await form.getByTestId('plugin-form-eintragen-again').click();
  await form.getByLabel(/^Was\?/).fill('Limonade');
  await form.getByLabel(/^Portionen/).fill('6');
  await form.getByRole('button', { name: 'Eintragen' }).click();
  await expect(list).toContainText('Limonade');
  // Die Seite aus Blöcken öffnet auch ohne Netz
  await viaClub(mia.page, `ext-menu-${slug}-alle`);
  await expect(mia.page.getByTestId('plugin-blocks').getByTestId('plugin-table-liste')).toContainText('Limonade', { timeout: 60_000 });
  await mia.setOffline!(false);

  const ole = await openApp(browser, 'ole');
  await openOccurrence(ole.page, id);
  await expect(ole.page.getByTestId('plugin-table-liste')).toContainText('Limonade', { timeout: 60_000 });
  await expect(ole.page.getByTestId('plugin-table-liste')).toContainText('Apfelkuchen');
  await ole.page.context().close();

  // Vertrauliches Formular im eigenen Profil
  await mia.page.goto('/profile');
  const size = mia.page.getByTestId('plugin-form-trikot');
  await size.getByLabel(/^Größe/).fill('M');
  await size.getByTestId('plugin-form-trikot-submit').click();
  await expect(size.getByTestId('plugin-form-trikot-done')).toBeVisible({ timeout: 30_000 });
  await expect(mia.page.getByTestId('plugin-table-trikots')).toContainText('M');
  await expectLayout(mia.page, 'Formular im Profil');
  await mia.page.context().close();
});

test('Beispiel helferplan: nur für eine private Gruppe, Eintragung und Zusage sind dasselbe', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const { slug } = await install(ada.page, folder('plugins/beispiele/helferplan/plugin'), { group: 'Orga Kasse' });

  const mia = await open(browser, 'mia', `${slug}/start`);
  await expect(mia.page.getByText(MISSING)).toBeVisible({ timeout: 60_000 });
  await mia.close();

  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const title = `Helferlauf ${Date.now().toString(36)}`;
  await ada.page.goto(`/plugin/${slug}/start`);
  const plan = ada.page.getByTestId('plugin-frame').frameLocator('iframe');
  await plan.getByRole('button', { name: day.slice(0, 4), exact: true }).click({ timeout: 60_000 });
  await plan.getByRole('button', { name: 'Neue Veranstaltung' }).click();
  await plan.getByLabel('Name', { exact: true }).fill(title);
  await plan.getByLabel('Tag', { exact: true }).fill(day);
  await plan.getByLabel('Beginn').fill('09:00');
  await plan.getByLabel('Ende').fill('12:30');
  await plan.getByRole('button', { name: 'Speichern' }).click();
  await expect(plan.getByText('Es fehlen 2')).toBeVisible();

  // Pia trägt sich im Plan ein und ist im Termin dabei
  const pia = await open(browser, 'pia', `${slug}/start`);
  await pia.frame.getByRole('button', { name: day.slice(0, 4), exact: true }).click({ timeout: 60_000 });
  await pia.frame.getByRole('button', { name: `${title}: Ich übernehme das` }).click();
  await agree(pia.page);
  await pia.frame.getByRole('radio', { name: /^Hauptverantwortlich/ }).check();
  await pia.frame.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(pia.frame.getByText('Es fehlt 1 Person')).toBeVisible();
  await expectLayout(pia.page, 'Beispiel helferplan');
  await pia.page.screenshot({ path: 'reports/helferplan.png' });
  await pia.frame.getByRole('button', { name: `${title}: Zum Termin` }).click();
  await expect(pia.page.getByRole('heading', { name: title }).first()).toBeVisible({ timeout: 30_000 });
  await expect(pia.page.getByTestId('rsvp-going')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await pia.page.screenshot({ path: 'reports/helferplan-termin.png' });

  // Ada sagt im Termin zu und steht im Plan
  await ada.page.goto(new URL(pia.page.url()).pathname);
  await ada.page.getByTestId('rsvp-going').click({ timeout: 60_000 });
  await expect(ada.page.getByTestId('rsvp-going')).toHaveAttribute('aria-pressed', 'true');
  await expect(async () => {
    await ada.page.goto(`/plugin/${slug}/start`);
    await plan.getByRole('button', { name: day.slice(0, 4), exact: true }).click();
    await expect(plan.getByText('Genug da')).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await pia.close();
  await ada.page.context().close();
});
