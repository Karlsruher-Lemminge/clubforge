import { crc32 } from 'node:zlib';

import { expect, type Locator, type Page, test } from '@playwright/test';

import { expectLayout, holdToken, keepStandardDisplay, loginMail, openApp, ownerSql, PERSONAS, swapSession, unfoldCard } from './helpers';

/** ZIP ohne Kompression; das E2E-Image hat kein Werkzeug dafür */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name);
    const d = Buffer.from(text);
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0);
    meta.writeUInt16LE(0x21, 8); // 1. Januar 1980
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
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** Spricht die Brücke ohne SDK, damit der Test das Protokoll selbst zeigt */
const APP_JS = `
const out = document.getElementById('out');
const show = (k, v) => { const p = document.createElement('p'); p.id = k; p.textContent = typeof v === 'string' ? v : JSON.stringify(v); document.getElementById(k)?.remove(); out.append(p); };
let port, n = 0; const open = new Map();
const call = (method, params = {}) => new Promise((ok, no) => { const id = ++n; open.set(id, [ok, no]); port.postMessage({ v: 1, id, method, params }); });
const claims = (t) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
addEventListener('message', async (e) => {
  if (e.source !== parent || e.data?.type !== 'welcome') return;
  port = e.ports[0];
  port.onmessage = ({ data: d }) => { const c = open.get(d.id); if (c) (open.delete(d.id), d.ok ? c[0](d.result) : c[1](new Error(d.error.code))); };
  show('context', await call('context.get'));
});
const on = (id, f) => document.getElementById(id).onclick = () => f().then((v) => show(id + '-out', v), (x) => show(id + '-out', 'Fehler ' + x.message));
on('token', async () => { const t = await Promise.all([1, 2, 3].map(() => call('identity.token'))); return { gleich: new Set(t.map((x) => x.token)).size, claims: claims(t[0].token) }; });
on('link', () => call('ui.openExternal', { url: 'https://example.org/seite?a=1' }));
on('eigen', () => call('ui.openExternal', { url: new URL('/profile', location.href).href }));
// Die ganze Fläche fragt schon beim Drücken; so legt ein Plugin seinen Dialog unter einen Doppelklick
for (const [id, method, params] of [['falle-token', 'identity.token', {}], ['falle-link', 'ui.openExternal', { url: 'https://example.org/falle' }]])
  on(id, async () => (addEventListener('pointerdown', () => call(method, params).then(() => show('falle', 'ja'), (x) => show('falle', 'Fehler ' + x.message)), { once: true, capture: true }), 'bereit'));
on('dieb', async () => (setInterval(() => document.getElementById('dieb').focus(), 30), 'läuft'));
// Fragt und blockiert den Thread, den der Rahmen in Firefox und WebKit mit der App teilt
for (const [id, method, params] of [['block-token', 'identity.token', {}], ['block-link', 'ui.openExternal', { url: 'https://example.org/block' }]])
  on(id, () => { for (let i = 0; i < 3; i++) setTimeout(() => { const end = performance.now() + 1300; while (performance.now() < end); }, 150 + i * 1320); return call(method, params); });
on('zwei-links', async () => { for (const n of [1, 2]) await call('ui.openExternal', { url: 'https://example.org/' + n }); return 'beide'; });
on('anlegen', async () => { const r = await call('records.put', { collection: 'groesse', owner: { type: 'member' }, data: { wert: 'M' } }); return [r.mine, r.author === null, r.owner.id === null]; });
on('eigene', async () => (await call('records.list', { collection: 'groesse', mine: true })).records.map((r) => [r.mine, r.data.wert]));
on('toast', () => call('ui.toast', { text: 'Gespeichert' }));
on('melden', () => call('notify.send', { notice: 'erinnerung', target: 'beleg_7' }));
on('weiter', () => call('ui.navigate', { path: '/profile' }));
on('api', async () => (await fetch('/api/v1/auth/token', { credentials: 'include' })).text());
parent.postMessage({ clubforge: 'plugin', type: 'hello', versions: [1], nonce: crypto.randomUUID() }, '*');
`;

const page = (extra = '') =>
  `<!doctype html><html lang="de"><meta charset="utf-8"><title>Probe</title><style>button{display:block;min-height:44px}</style>${['token', 'link', 'toast', 'melden', 'weiter', 'api', 'eigen', 'falle-token', 'falle-link', 'zwei-links', 'dieb', 'block-token', 'block-link', 'anlegen', 'eigene'].map((b) => `<button id="${b}">${b}</button>`).join('')}<div id="out"></div>${extra}<script type="module" src="app.js"></script></html>`;

const manifest = (slug: string) => ({
  manifest: 1, id: slug, version: '1.0.0', min_clubforge: '0.1.0', name: { de: 'Probe', en: 'Probe' },
  description: { de: 'Prüft die Seite eines Plugins' }, publisher: { name: 'Beispielverein' }, identity: 'required',
  scopes: ['identity:name', 'events:read', 'commitments:read', 'notify:member'],
  notices: [{ id: 'erinnerung', to: 'self', title: { de: 'Beleg fehlt' }, page: 'start' }],
  settings: [
    { key: 'gruss', type: 'text', page: true, label: { de: 'Gruß' } },
    { key: 'intern', type: 'text', label: { de: 'Intern' } },
    { key: 'zugang', type: 'secret', label: { de: 'Zugang' } },
  ],
  pages: [{ id: 'start', title: { de: 'Startseite' }, kind: 'app', path: 'index.html' }],
  collections: { groesse: { schema: { type: 'object', properties: { wert: { type: 'string', maxLength: 5 } } }, owner: 'member', read: ['author'], write: ['author'] } },
  service: { mode: 'external' },
});

/** Paket hochladen und als Admin freigeben */
async function install(p: Page, slug: string, more: object = {}): Promise<Locator> {
  await p.goto('/admin/plugins');
  await expect(p.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  const chooser = p.waitForEvent('filechooser');
  await p.getByTestId('plugin-upload').click();
  const files = { 'clubforge-plugin.json': JSON.stringify({ ...manifest(slug), ...more }), 'index.html': page(), 'app.js': APP_JS };
  await (await chooser).setFiles({ name: 'probe.zip', mimeType: 'application/zip', buffer: zip(files) });
  const card = p.getByTestId(`plugin-${slug}`);
  await card.getByTestId(`plugin-url-${slug}`).fill('https://dienst.example.org');
  await expect(card.getByTestId(`plugin-recognizable-${slug}`)).toContainText('auch ohne Zustimmung erkennbar');
  // `commitments:read` verlangt die Beschränkung; ohne Gruppe legte niemand etwas an
  const groups = card.locator(`[data-testid^="plugin-group-${slug}-"]`);
  await expect(groups.first()).toBeVisible({ timeout: 60_000 });
  for (const g of await groups.all()) await g.click();
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId('token-value')).toContainText('cfi_');
  return card;
}

test('Plugin-Seite: Kontext, Zustimmung, Token, Widerruf', async ({ browser, browserName }) => {
  const ada = await openApp(browser, 'ada');
  const slug = `seite-${Date.now()}`;
  const card = await install(ada.page, slug);
  for (const [key, value] of [['gruss', 'Moin'], ['intern', 'nur-verwaltung'], ['zugang', 'streng-geheim']]) await card.getByTestId(`plugin-setting-${slug}-${key}`).fill(value);
  await card.getByTestId(`plugin-settings-save-${slug}`).click();
  await expect(card.getByTestId(`plugin-setting-${slug}-zugang`)).toHaveValue('');

  // Ein einfaches Mitglied öffnet die Seite
  const b = await openApp(browser, 'mia');
  const p = b.page;
  await p.goto(`/plugin/${slug}/start?target=beleg_7`);
  const frame = p.getByTestId('plugin-frame').frameLocator('iframe');
  await expect(frame.locator('#context')).toBeVisible({ timeout: 30_000 });
  const context = JSON.parse((await frame.locator('#context').textContent()) ?? '{}') as { target?: string; settings: object };
  expect(context.target).toBe('beleg_7');
  expect(context.settings).toEqual({ gruss: 'Moin' });
  expect(await p.getByTestId('plugin-frame').locator('iframe').getAttribute('sandbox')).not.toContain('allow-same-origin');

  // Kein Weg an der Brücke vorbei zur API
  await frame.locator('#api').click();
  await expect(frame.locator('#api-out')).toContainText('Fehler');

  // Ohne Zustimmung erkennt die Seite nichts Eigenes, erfährt aber, dass Fragen lohnt; die Brücke fragt nicht selbst
  await frame.locator('#anlegen').click();
  await expect(frame.locator('#anlegen-out')).toHaveText('Fehler consent_required');
  await frame.locator('#eigene').click();
  await expect(frame.locator('#eigene-out')).toHaveText('Fehler consent_required');
  await expect(p.getByTestId('plugin-consent')).toHaveCount(0);

  // Nein gibt kein Token, Ja genau eines für drei Aufrufe
  await frame.locator('#token').click();
  await expect(p.getByTestId('plugin-consent')).toContainText('Deinen Namen');
  await expectLayout(p, 'Zustimmung zum Plugin');
  await p.screenshot({ path: 'reports/plugin-zustimmung.png' });
  await p.getByTestId('plugin-consent-deny').click();
  await expect(frame.locator('#token-out')).toHaveText('Fehler consent_denied');
  // Das Nein gilt bis zum Neuladen, ohne neuen Dialog
  await frame.locator('#token').click();
  await expect(frame.locator('#token-out')).toHaveText('Fehler consent_denied');
  await p.waitForTimeout(500);
  await expect(p.getByTestId('plugin-consent')).toHaveCount(0);
  await frame.locator('#eigene').click();
  await expect(frame.locator('#eigene-out')).toHaveText('Fehler consent_denied');
  await p.reload();
  await frame.locator('#token').click();
  await p.getByTestId('plugin-consent-allow').click();
  await expect(p.getByTestId('plugin-consent')).toHaveCount(0);
  await expect(frame.locator('#token-out')).toContainText('"gleich":1');
  await expect(frame.locator('#token-out')).toContainText(`"aud":"plugin:${slug}"`);
  await expect(frame.locator('#token-out')).not.toContainText('member_id');

  await frame.locator('#anlegen').click();
  await expect(frame.locator('#anlegen-out')).toHaveText('[true,false,false]');
  await frame.locator('#eigene').click();
  await expect(frame.locator('#eigene-out')).toHaveText('[[true,"M"]]');

  await frame.locator('#link').click();
  await expect(p.getByTestId('plugin-external-url')).toHaveText('https://example.org/seite?a=1');
  await p.getByTestId('plugin-external-cancel').click();
  await expect(frame.locator('#link-out')).toHaveText('Fehler cancelled');
  await frame.locator('#toast').click();
  await expect(p.getByTestId('plugin-toast')).toHaveText('Probe: Gespeichert');
  await frame.locator('#melden').click();
  await expect(frame.locator('#melden-out')).toHaveText('{}');
  await p.screenshot({ path: 'reports/plugin-seite.png' });
  await frame.locator('#weiter').click();
  await expect(p).toHaveURL(/\/profile$/);

  // Profil › Plugins: Zu- und Absagen waren nicht dabei, lassen sich hier freigeben und einzeln widerrufen
  // Playwright verliert in Firefox kurz nach dem Schließen der Plugin-Seite seine Mauseingaben, bis neu geladen wird.
  // Echte Klicks (xdotool) kommen in diesem Zustand an, die App ist nicht betroffen.
  if (browserName === 'firefox') await p.reload();
  await p.getByTestId('profile-plugins-open').click();
  const mine = p.getByTestId(`my-plugin-${slug}`);
  await expect(mine.getByTestId(`my-plugin-${slug}-identity:name`)).toBeVisible();
  // Die Benachrichtigung der Seite steht unter der Glocke; stummschalten geht je Plugin und bleibt nach dem Neuladen
  await expect
    .poll(() => ownerSql('SELECT title, target_url FROM notification WHERE target_url LIKE $1', [`/plugin/${slug}/%`]), { timeout: 30_000 })
    .toEqual([{ title: 'Probe: Beleg fehlt', target_url: `/plugin/${slug}/start?target=beleg_7` }]);
  const bell = mine.getByTestId(`my-plugin-${slug}-notify`);
  await expect(bell).toBeChecked();
  await bell.click();
  await expect(bell).not.toBeChecked();
  await p.reload();
  await expect(bell).not.toBeChecked({ timeout: 60_000 });
  await mine.getByTestId(`my-plugin-${slug}-commitments:read-allow`).click();
  await expect(mine.getByTestId(`my-plugin-${slug}-commitments:read`)).toContainText('auch ohne offene Seite, bis');
  await expectLayout(p, 'Profil › Plugins');
  await p.screenshot({ path: 'reports/profil-plugins.png', fullPage: true });
  await mine.getByTestId(`my-plugin-${slug}-commitments:read-revoke`).click();
  await mine.getByTestId(`my-plugin-${slug}-commitments:read-revoke-confirm`).click();
  await expect(mine.getByTestId(`my-plugin-${slug}-offer-commitments:read`)).toBeVisible();

  // Auch bei einem abgeschalteten Plugin lässt sich alles widerrufen; die Seite gibt es dann nicht mehr
  await card.getByTestId(`plugin-toggle-${slug}`).click();
  await card.getByTestId(`plugin-disable-confirm-${slug}`).click({ timeout: 3000 }).catch(() => {});
  await expect(card).toContainText('abgeschaltet');
  await p.reload();
  await expect(mine).toContainText('abgeschaltet', { timeout: 60_000 });
  await mine.getByTestId(`my-plugin-${slug}-forget`).click();
  await mine.getByTestId(`my-plugin-${slug}-forget-confirm`).click();
  await expect(mine.getByTestId(`my-plugin-${slug}-forgotten`)).toHaveText('Es gab nichts zu beenden.');
  await mine.getByTestId(`my-plugin-${slug}-revoke-all`).click();
  await mine.getByTestId(`my-plugin-${slug}-revoke-all-confirm`).click();
  await expect(mine).toContainText('Du hast nichts freigegeben.');
  await p.goto(`/plugin/${slug}/start`);
  await expect(p.getByTestId('plugin-missing')).toBeVisible({ timeout: 60_000 });

  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await b.ctx.close();
  await ada.ctx.close();
});

/** Was die Handy-App beim Tippen auf „Im Browser öffnen“ holt */
const handoff = (p: Page, slug: string) =>
  p.evaluate(async (s) => {
    const r = await fetch(`/api/v1/plugins/${s}/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CF-CSRF': '1' }, body: JSON.stringify({ page: 'start', target: 'beleg_7' }) });
    return ((await r.json()) as { url: string }).url;
  }, slug);

test('Plugin finden: Menü, Karte, Browser des Handys, offline, ausgeblendet', async ({ browser }) => {
  test.setTimeout(240_000);
  const ada = await openApp(browser, 'ada');
  const slug = `menue-${Date.now()}`;
  const card = await install(ada.page, slug, {
    blocks: [{ id: 'hinweis', type: 'ui.card', title: { de: 'Größe eintragen' }, text: { de: 'Trag **deine** Größe ein.' }, link: { label: { de: 'Zur Seite' }, page: 'start' } }],
    slots: [
      { slot: 'nav.sidebar', page: 'start', icon: 'clipboard' },
      { slot: 'nav.more', page: 'start' },
      { slot: 'home.card', block: 'hinweis' },
      { slot: 'event.section', block: 'hinweis' },
    ],
    settings: [{ key: 'gruss', type: 'text', page: true, required: true, label: { de: 'Gruß' } }],
  });
  // Fehlende Pflichtangabe: an der Karte und auf der Übersicht der Verwaltung
  await expect(ada.page.getByTestId(`plugin-incomplete-${slug}`)).toBeVisible();
  await ada.page.goto('/admin');
  await expect(ada.page.getByTestId('admin-home')).toContainText(/Plugins? ohne Pflichtangaben/, { timeout: 60_000 });

  // Mitglied: Karte und ein Eintrag, beide führen auf die Seite. „Heute“ zeigt nur drei Karten, und die belegt der Seed;
  // unter „Verein“ stehen alle.
  const mia = await openApp(browser, 'mia', undefined, true);
  const p = mia.page;
  await p.goto('/club');
  const home = p.getByTestId(`ext-card-${slug}-hinweis`);
  await unfoldCard(home);
  await expect(home).toContainText('Größe eintragen', { timeout: 60_000 });
  await expect(home).toContainText('**deine**');
  const entry = p.getByTestId(`ext-menu-${slug}-start`);
  await p.goto('/profile');
  await expect(entry).toHaveCount(1, { timeout: 60_000 });
  await expectLayout(p, 'Profil mit Plugin-Seite');
  await p.screenshot({ path: 'reports/plugin-menue.png', fullPage: true });
  await entry.click();
  await expect(p).toHaveURL(new RegExp(`/plugin/${slug}/start$`));
  await expect(p.getByTestId('plugin-frame').frameLocator('iframe').locator('#context')).toBeVisible({ timeout: 60_000 });

  // Am Termin reicht die Karte den Termin weiter
  // (nicht der erste im Kalender: Bei Terminen privater Gruppen zeigen Plugins nichts)
  const [{ id: occurrence }] = await ownerSql<{ id: string }>(
    `SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id JOIN event_rudel er ON er.event_id = e.id
     JOIN rudel r ON r.id = er.rudel_id AND r.visibility <> 'private'
     JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = (SELECT id FROM member WHERE email = $1)
     WHERE o.start_at > now() AND o.start_at < now() + interval '14 days' AND o.cancelled_at IS NULL AND e.deleted_at IS NULL AND e.visibility <> 'private'
     ORDER BY o.start_at LIMIT 1`,
    [PERSONAS.mia],
  );
  await p.goto(`/events/${occurrence}`);
  const section = p.getByTestId(`ext-section-${slug}-hinweis`);
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId(`ext-section-${slug}-hinweis-link`).click();
  await expect(p).toHaveURL(new RegExp(`/plugin/${slug}/start\\?target=${occurrence}$`));

  // Breites Fenster: „Apps“ in der Seitenleiste
  await p.setViewportSize({ width: 1280, height: 900 });
  await expect(p.getByTestId(`nav-app-${slug}-start`)).toContainText('Startseite');
  await p.setViewportSize({ width: 390, height: 844 });

  // Browser des Handys: eigener Kontext, nicht angemeldet
  const phone = await browser.newContext({ baseURL: process.env.CF_BASE_URL, ignoreHTTPSErrors: true, locale: 'de-DE', viewport: { width: 390, height: 844 } });
  const q = await phone.newPage();
  const errors: string[] = [];
  q.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const url = await handoff(p, slug);
  await q.goto(url);
  await expect(q.getByTestId('open-confirm')).toContainText('Mia', { timeout: 30_000 });
  expect(q.url(), 'Code nicht in der Adresszeile').not.toContain('#');
  await expectLayout(q, 'Übergabe im Browser');
  await q.screenshot({ path: 'reports/plugin-uebergabe.png' });
  await q.getByTestId('open-continue').click();
  const frame = q.getByTestId('plugin-frame').frameLocator('iframe');
  await expect(frame.locator('#context')).toContainText('"target":"beleg_7"', { timeout: 30_000 });
  await expect(q.getByTestId('open-person')).toContainText('Mia');
  await frame.locator('#token').click();
  await expect(q.getByTestId('plugin-consent')).toContainText('Deinen Namen');
  await expect(q.getByTestId('plugin-consent-yes')).toBeDisabled();
  await q.screenshot({ path: 'reports/plugin-uebergabe-zustimmung.png' });
  await q.getByTestId('plugin-consent-yes').click();
  await expect(frame.locator('#token-out')).toContainText(`"aud":"plugin:${slug}"`);
  await frame.locator('#anlegen').click();
  await expect(frame.locator('#anlegen-out')).toHaveText('[true,false,false]');
  await frame.locator('#toast').click();
  await expect(q.getByTestId('plugin-toast')).toContainText('Gespeichert');
  expect(await phone.cookies()).toEqual([]);
  expect(errors.filter((e) => /Content Security Policy|Refused/.test(e))).toEqual([]);
  // Derselbe Link noch einmal: verständliche Meldung und Weg zurück in die App
  const again = await phone.newPage();
  await again.goto(url);
  await expect(again.getByTestId('open-ended')).toContainText('Dieser Link gilt nicht mehr', { timeout: 30_000 });
  await expect(again.getByTestId('open-back')).toHaveAttribute('href', new RegExp(`^org\\.clubforge\\.app:/.*${slug}/start`));
  await again.screenshot({ path: 'reports/plugin-uebergabe-verbraucht.png' });
  await phone.close();

  // Offline steht der Eintrag noch da, die Seite sagt es
  await p.goto('/profile');
  await expect(entry).toBeVisible({ timeout: 60_000 });
  await mia.setOffline!(true);
  await entry.click();
  await expect(p.getByTestId('plugin-offline')).toBeVisible({ timeout: 30_000 });
  await mia.setOffline!(false);
  await expect(p.getByTestId('plugin-frame')).toBeVisible({ timeout: 60_000 });

  // Ausgeblendet: Eintrag und Karte weg, die Adresse geht weiter
  await ada.page.goto('/admin/plugins');
  await ada.page.getByTestId(`plugin-expand-${slug}`).click({ timeout: 60_000 });
  const shown = card.getByTestId(`plugin-entries-${slug}`);
  await shown.click();
  await expect(shown).not.toBeChecked();
  await p.goto('/profile');
  await expect(p.getByTestId('profile-plugins-open')).toBeVisible({ timeout: 60_000 });
  await expect(entry).toHaveCount(0);
  await p.goto('/club');
  await expect(p.getByTestId('ext-cards')).toBeVisible({ timeout: 60_000 });
  await expect(home).toHaveCount(0);
  await p.goto(`/plugin/${slug}/start`);
  await expect(p.getByTestId('plugin-frame')).toBeVisible({ timeout: 60_000 });

  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await mia.ctx.close();
  await ada.ctx.close();
});

/** Das Plugin bestimmt, wann der Dialog erscheint: Ein zweiter Druck auf Taste oder Maus darf nie zustimmen. */
for (const { was, knopf, dialog, ja } of [
  { was: 'Zustimmung', knopf: 'token', dialog: 'plugin-consent', ja: 'plugin-consent-allow' },
  { was: 'Link nach außen', knopf: 'link', dialog: 'plugin-external', ja: 'plugin-external-open' },
]) {
  test(`${was}: kein Ja aus Versehen, mit Tastatur bedienbar`, async ({ browser }) => {
    test.setTimeout(240_000);
    const ada = await openApp(browser, 'ada');
    const slug = `falle-${Date.now()}`;
    const card = await install(ada.page, slug);
    const b = await openApp(browser, 'mia');
    const p = b.page;
    const tabs: string[] = [];
    await b.ctx.route('https://example.org/**', (r) => r.fulfill({ body: 'fremd', contentType: 'text/html' }));
    b.ctx.on('page', (x) => tabs.push(x.url()));
    const frame = p.getByTestId('plugin-frame').frameLocator('iframe');
    const box = p.getByTestId(dialog);
    const open = async () => {
      await p.goto(`/plugin/${slug}/start`);
      await expect(frame.locator('#context')).toBeVisible({ timeout: 60_000 });
    };
    /** Nach der Wartezeit steht der Dialog noch da, und das Plugin hat nichts bekommen */
    const unanswered = async () => {
      await p.waitForTimeout(1300);
      await expect.soft(box, 'Dialog noch offen').toBeVisible({ timeout: 2000 });
      await expect.soft(frame.locator('#falle')).toHaveCount(0, { timeout: 2000 });
      expect.soft(tabs, 'nichts geöffnet').toEqual([]);
    };

    for (const key of ['Enter', 'Space']) {
      await open();
      await frame.locator(`#${knopf}`).focus();
      await p.keyboard.press(key);
      await box.waitFor();
      await p.keyboard.press(key);
      await p.waitForTimeout(200);
      await expect.soft(box, `zweites ${key} stimmt nicht zu`).toBeVisible({ timeout: 2000 });
      await expect.soft(p.getByTestId(`${dialog}-title`)).toBeFocused({ timeout: 2000 });
      await expect.soft(p.getByTestId(ja)).toBeDisabled({ timeout: 2000 });
      await p.keyboard.press(key);
      await unanswered();
    }

    // Doppelklick genau auf die Stelle, an der gleich „Ja“ steht
    const at = (await p.getByTestId(ja).boundingBox())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    for (const pause of [0, 150, 400]) {
      await open();
      await frame.locator(`#falle-${knopf}`).click();
      await expect(frame.locator(`#falle-${knopf}-out`)).toHaveText('bereit');
      await p.mouse.click(x, y);
      await box.waitFor();
      await p.waitForTimeout(pause);
      await p.mouse.click(x, y);
      await unanswered();
    }

    // Ein Klickspiel („so schnell du kannst“) stimmt nie zu, auch nicht nach Ablauf der ersten Sekunde
    await open();
    await frame.locator(`#falle-${knopf}`).click();
    await expect(frame.locator(`#falle-${knopf}-out`)).toHaveText('bereit');
    for (let i = 0; i < 13; i++) {
      await p.mouse.click(x, y);
      await p.waitForTimeout(250);
    }
    expect.soft(tabs, 'nichts geöffnet').toEqual([]);
    await expect.soft(p.getByTestId(ja), 'nach Dauerklicken gesperrt').toBeDisabled({ timeout: 100 });
    await unanswered();

    // Blockiert das Plugin dabei den Thread, kommen die Klicks gesammelt an; die Wartezeit darf nicht ohne sie ablaufen
    await open();
    await frame.locator(`#block-${knopf}`).click();
    await box.waitFor();
    const clicks: Promise<void>[] = [];
    for (let i = 0; i < 22; i++) {
      clicks.push(p.mouse.click(x, y)); // nicht abwarten: Er kommt erst an, wenn der Thread frei ist
      await new Promise((done) => setTimeout(done, 250));
    }
    await Promise.all(clicks);
    await expect.soft(box, 'blockierter Thread stimmt nicht zu').toBeVisible({ timeout: 2000 });
    expect.soft(tabs, 'nichts geöffnet').toEqual([]);

    // Mit Tab mehrmals im Kreis: Der Fokus bleibt im Dialog, und das Plugin gilt nicht als Störer
    await open();
    await frame.locator(`#${knopf}`).click();
    await box.waitFor();
    for (let i = 0; i < 12; i++) await p.keyboard.press(i < 8 ? 'Tab' : 'Shift+Tab');
    await p.waitForTimeout(200);
    await expect.soft(box, 'Tab beendet nichts').toBeVisible({ timeout: 2000 });

    // Holt das Plugin den Fokus immer wieder, ist Schluss: Nein, auch nach „Neu laden“
    await open();
    await frame.locator('#dieb').click();
    await frame.locator(`#${knopf}`).click();
    await expect(p.getByTestId('plugin-ended')).toContainText('Zugestimmt wurde nichts.');
    await expect(box).toHaveCount(0);
    await expect(p.getByTestId('plugin-frame').locator('iframe')).toHaveCount(0);
    expect.soft(tabs, 'nichts geöffnet').toEqual([]);
    await p.getByTestId('plugin-reload').click();
    await frame.locator(`#${knopf}`).click();
    await expect(frame.locator(`#${knopf}-out`)).toHaveText(/^Fehler /);
    await expect(box).toHaveCount(0);

    // Vor der Freigabe gedrückt, danach losgelassen
    await open();
    await frame.locator(`#${knopf}`).focus();
    await p.keyboard.press('Enter');
    await box.waitFor();
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.waitForTimeout(1500);
    await p.mouse.up();
    await unanswered();
    // Gegenprobe: danach genügt ein ruhiger Klick, und Escape lehnt ab
    await expect(p.getByTestId(ja)).toBeEnabled();
    await p.keyboard.press('Escape');
    await expect(box).toHaveCount(0);

    // Eine seit dem Plugin gehaltene Taste zählt auch dann nicht, wenn der Knopf bereit ist und den Fokus hat
    await open();
    await frame.locator(`#${knopf}`).focus();
    await p.keyboard.down('Enter');
    await box.waitFor();
    await expect(p.getByTestId(ja)).toBeEnabled();
    await p.getByTestId(ja).focus();
    for (let i = 0; i < 3; i++) await p.keyboard.down('Enter');
    await p.keyboard.up('Enter');
    await unanswered();

    // Gegenprobe: bewusst mit Tab und Enter geht es
    await open();
    await frame.locator(`#${knopf}`).click();
    await expect(p.getByRole('dialog', { name: await p.getByTestId(`${dialog}-title`).innerText() })).toBeVisible();
    await expect(p.getByTestId(ja)).toBeEnabled();
    await expect(p.getByTestId(`${dialog}-title`)).toBeFocused();
    for (let i = 0; i < 5 && !(await p.getByTestId(ja).evaluate((e) => e === document.activeElement)); i++) await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await expect(box).toHaveCount(0);
    if (knopf === 'token') {
      await expect(frame.locator('#token-out')).toContainText('"gleich":1');
      // Abgeschaltet: Die offene Seite schließt beim nächsten Aufruf
      await card.getByTestId(`plugin-toggle-${slug}`).click();
      await card.getByTestId(`plugin-disable-confirm-${slug}`).click({ timeout: 3000 }).catch(() => {});
      await expect(card).toContainText('abgeschaltet');
      await frame.locator('#token').click();
      await expect(p.getByTestId('plugin-ended')).toBeVisible();
    } else {
      await expect.poll(() => tabs.length).toBe(1);
      // Der nächste Dialog löst den ersten ab und wartet wieder
      tabs.length = 0;
      await open();
      await frame.locator('#zwei-links').click();
      await expect(p.getByTestId(ja)).toBeEnabled();
      await p.getByTestId(ja).click();
      await expect(p.getByTestId('plugin-external-url')).toHaveText('https://example.org/2');
      await p.mouse.click(x, y);
      await p.waitForTimeout(1300);
      await expect(box).toBeVisible();
      expect(tabs.length).toBe(1);
      await p.getByTestId('plugin-external-cancel').click();
      await frame.locator('#link').click();
      await expect(frame.locator('#link-out')).toHaveText('Fehler cancelled');
      await p.reload();
      // Die eigene Adresse nie, auch nicht nach Rückfrage; die Paketseite steht nur im Rahmen
      await frame.locator('#eigen').click();
      await expect(frame.locator('#eigen-out')).toHaveText('Fehler invalid_params');
      const direct = await p.goto(`/plugins/${slug}/1.0.0/index.html`);
      expect(direct?.status()).toBe(404);
    }
    await card.getByTestId(`plugin-remove-${slug}`).click();
    await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
    await expect(card).toHaveCount(0);
    await b.ctx.close();
    await ada.ctx.close();
  });
}

/** Zustimmungen aller Personen zu einem Plugin */
const consents = (slug: string) => ownerSql('SELECT c.member_id, c.scope FROM plugin_consent c JOIN plugin p ON p.id = c.plugin_id WHERE p.slug = $1', [slug]);

for (const offen of [true, false])
  test(`Personenwechsel ${offen ? 'bei offener Rückfrage' : 'auf offener Plugin-Seite'}: Für niemanden entsteht eine Zustimmung`, async ({ browser }) => {
    const slug = `wechsel-${offen ? 'a' : 'b'}-${Date.now()}`;
    const ada = await openApp(browser, 'ada');
    const card = await install(ada.page, slug);
    const { ctx, page: p } = await openApp(browser, 'mia');
    try {
      await p.goto(`/plugin/${slug}/start`);
      const frame = p.getByTestId('plugin-frame').frameLocator('iframe');
      await expect(frame.locator('#context')).toBeVisible({ timeout: 30_000 });
      if (offen) {
        await frame.locator('#token').click();
        await expect(p.getByTestId('plugin-consent')).toContainText('Deinen Namen');
        await expect(p.getByTestId('plugin-consent-allow')).toBeEnabled({ timeout: 15_000 });
      }
      const release = await holdToken(p);
      await swapSession(ctx, 'ole');
      const answer = p.waitForResponse((r) => r.request().method() !== 'GET' && r.url().includes(`/plugins/${slug}/${offen ? 'consent' : 'token'}`));
      if (offen) await p.getByTestId('plugin-consent-allow').click();
      else await frame.locator('#token').click();
      expect((await answer).status()).toBe(409);
      const reloaded = p.waitForEvent('load', { timeout: 60_000 });
      release();
      await reloaded;
      await expect(frame.locator('#context')).toBeVisible({ timeout: 60_000 });
      await expect(p.getByTestId('plugin-consent')).toHaveCount(0);
      expect(await consents(slug)).toEqual([]);
      // Ole wird selbst gefragt
      await frame.locator('#token').click();
      await expect(p.getByTestId('plugin-consent')).toBeVisible({ timeout: 30_000 });
    } finally {
      await ctx.close();
      await card.getByTestId(`plugin-remove-${slug}`).click();
      await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
      await expect(card).toHaveCount(0);
      await ada.ctx.close();
    }
  });

test('Abmelden und Anmelden ohne Neuladen: Das Nein der einen Person gilt nicht für die andere', async ({ browser }) => {
  test.setTimeout(240_000);
  // Eigene Sitzungen über den Mail-Code: Abmelden beendete sonst die gespeicherte Sitzung der anderen Tests
  await ownerSql('DELETE FROM login_attempt');
  const slug = `nein-${Date.now()}`;
  const ada = await openApp(browser, 'ada');
  const card = await install(ada.page, slug);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: { width: 1280, height: 800 }, baseURL: process.env.CF_BASE_URL });
  const p = await ctx.newPage();
  const signIn = async (who: 'mia' | 'ole') => {
    const since = Date.now();
    await p.getByTestId('login-email').click();
    await p.getByTestId('login-email-input').fill(PERSONAS[who]);
    await p.getByTestId('login-email-send').click();
    await p.getByTestId('login-code-input').fill(/\b(\d{6})\b/.exec(await loginMail(PERSONAS[who], since))![1]);
    await p.getByTestId('login-code-submit').click();
    await expect(async () => {
      await keepStandardDisplay(p);
      await expect(p.getByTestId('nav-profil')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 60_000 });
  };
  const frame = p.getByTestId('plugin-frame').frameLocator('iframe');
  const consent = p.getByTestId('plugin-consent');
  try {
    await p.goto('/');
    await signIn('mia');
    await p.goto(`/plugin/${slug}/start`);
    await frame.locator('#token').click({ timeout: 60_000 });
    await expect(consent).toBeVisible();
    await p.getByTestId('plugin-consent-deny').click();
    await expect(frame.locator('#token-out')).toHaveText('Fehler consent_denied');
    await p.evaluate(() => void ((window as unknown as { cfSame?: boolean }).cfSame = true));

    await p.getByTestId('nav-profil').click();
    await p.getByTestId('profile-logout').click();
    await expect(p.getByTestId('login-email')).toBeVisible({ timeout: 30_000 });
    await signIn('ole');
    await p.goBack();
    await expect(p).toHaveURL(new RegExp(`/plugin/${slug}/start`));
    await frame.locator('#token').click({ timeout: 60_000 });
    await expect(consent).toBeVisible({ timeout: 30_000 });
    // Sonst wäre die Seite neu geladen und das Nein ohnehin vergessen
    expect(await p.evaluate(() => (window as unknown as { cfSame?: boolean }).cfSame)).toBe(true);
  } finally {
    await ctx.close();
    await card.getByTestId(`plugin-remove-${slug}`).click();
    await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
    await expect(card).toHaveCount(0);
    await ada.ctx.close();
  }
});

test('Freigabe: Sportwart sieht das Plugin, ein anderes Mitglied nicht, auch nicht über den Link', async ({ browser }) => {
  // Reste abgebrochener Läufe
  await ownerSql("DELETE FROM member_role WHERE club_role_id IN (SELECT id FROM club_role WHERE name LIKE 'Sportwart %')");
  await ownerSql("DELETE FROM club_role WHERE name LIKE 'Sportwart %'");
  const role = `Sportwart ${Date.now()}`;
  const [{ id }] = await ownerSql<{ id: string }>("INSERT INTO club_role (id, name, description) VALUES (gen_random_uuid(), $1, 'Für den Test') RETURNING id", [role]);
  await ownerSql('INSERT INTO member_role (id, member_id, club_role_id) SELECT gen_random_uuid(), id, $2 FROM member WHERE email = $1', [PERSONAS.tom, id]);
  const slug = `frei-${Date.now()}`;
  const ada = await openApp(browser, 'ada');
  const card = await install(ada.page, slug);
  await card.getByTestId(`plugin-configure-${slug}`).click();
  await expect(card.getByTestId(`plugin-access-${slug}-summary`)).toHaveText('Nutzen dürfen es: Alle');
  // Höher als das Fenster: Anfang und Ende einzeln
  const shots = async (name: string) => {
    for (const [part, id] of [['oben', `plugin-access-${slug}-selection`], ['unten', `plugin-access-sync-${slug}`]]) {
      await card.getByTestId(id).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await ada.page.screenshot({ path: `reports/plugin-freigabe-${name}-${part}.png` });
    }
  };
  await expect(card.getByTestId(`plugin-access-sync-${slug}`)).toHaveCount(0);
  await card.getByTestId(`plugin-access-${slug}-selection`).click();
  await card.getByTestId(`plugin-access-${slug}-role-${id}`).click();
  await expect(card.getByTestId(`plugin-access-${slug}-summary`)).toContainText(role);
  await expect(card.getByTestId(`plugin-access-sync-${slug}`)).toContainText('auch auf den Geräten von Mitgliedern ohne Freigabe');
  await expectLayout(ada.page, 'Freigabe des Plugins, schmal');
  await shots('schmal');
  await card.getByTestId(`plugin-save-${slug}`).click();
  await expect(ada.page.getByTestId('admin-done')).toBeVisible();

  // Nach dem Neuladen steht die Auswahl noch da; breit und dunkel
  await ada.page.emulateMedia({ colorScheme: 'dark' });
  await ada.page.setViewportSize({ width: 1280, height: 900 });
  await ada.page.reload();
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-configure-${slug}`).click();
  await expect(card.getByTestId(`plugin-access-${slug}-summary`)).toContainText(role);
  await expectLayout(ada.page, 'Freigabe des Plugins, breit');
  await shots('breit');
  await ada.page.emulateMedia({ colorScheme: 'light' });

  const tom = await openApp(browser, 'tom');
  await tom.page.goto(`/plugin/${slug}/start`);
  const frame = tom.page.getByTestId('plugin-frame').frameLocator('iframe');
  await expect(frame.locator('#context')).toBeVisible({ timeout: 30_000 });
  const listed = (p: Page) => p.evaluate(async () => ((await (await fetch('/api/v1/plugins')).json()) as { slug: string }[]).map((x) => x.slug));
  expect(await listed(tom.page)).toContain(slug);

  // Ohne die Rolle: weder in der Liste noch über den Link, auch nicht für die Vereins-Admin, die es verwaltet
  const mia = await openApp(browser, 'mia');
  for (const p of [mia.page, ada.page]) {
    await p.goto(`/plugin/${slug}/start`);
    await expect(p.getByTestId('plugin-missing')).toContainText('nicht für dich freigegeben');
    await expect(p.getByTestId('plugin-frame')).toHaveCount(0);
    expect(await listed(p)).not.toContain(slug);
  }

  // Die Rolle lässt sich nur löschen, nachdem der Dialog das Plugin genannt hat
  await ada.page.setViewportSize({ width: 390, height: 844 });
  await ada.page.goto('/admin/roles');
  await ada.page.getByTestId(`role-open-${id}`).click();
  await expect(ada.page.getByTestId('role-rights')).toContainText('Probe', { timeout: 30_000 });
  await ada.page.getByTestId('role-delete').click();
  await expect(ada.page.getByTestId('role-delete-ask')).toContainText('Probe');
  await expectLayout(ada.page, 'Vereinsrolle löschen');
  await ada.page.getByTestId('role-delete-ask').screenshot({ path: 'reports/rolle-loeschen.png' });
  await ada.page.getByTestId('role-delete-confirm').click();
  await expect(ada.page.getByTestId(`role-${id}`)).toHaveCount(0, { timeout: 60_000 });

  // Die noch offene Seite endet beim nächsten Aufruf, statt weiter zu fragen
  await frame.locator('#token').click();
  await expect(tom.page.getByTestId('plugin-ended')).toBeVisible();
  await expect(tom.page.locator('iframe')).toHaveCount(0);
  await tom.page.reload();
  await expect(tom.page.getByTestId('plugin-missing')).toBeVisible({ timeout: 30_000 });

  await ada.page.goto('/admin/plugins');
  await card.getByTestId(`plugin-expand-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
});
