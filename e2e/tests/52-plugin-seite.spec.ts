import { crc32 } from 'node:zlib';

import { expect, type Page, test } from '@playwright/test';

import { expectLayout, openApp } from './helpers';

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
on('toast', () => call('ui.toast', { text: 'Gespeichert' }));
on('weiter', () => call('ui.navigate', { path: '/profil' }));
on('api', async () => (await fetch('/api/v1/auth/token', { credentials: 'include' })).text());
parent.postMessage({ clubforge: 'plugin', type: 'hello', versions: [1], nonce: crypto.randomUUID() }, '*');
`;

const page = (extra = '') =>
  `<!doctype html><html lang="de"><meta charset="utf-8"><title>Probe</title><style>button{display:block;min-height:44px}</style>${['token', 'link', 'toast', 'weiter', 'api'].map((b) => `<button id="${b}">${b}</button>`).join('')}<div id="out"></div>${extra}<script type="module" src="app.js"></script></html>`;

const manifest = (slug: string) => ({
  manifest: 1, id: slug, version: '1.0.0', min_clubforge: '0.1.0', name: { de: 'Probe', en: 'Probe' },
  description: { de: 'Prüft die Seite eines Plugins' }, publisher: { name: 'Beispielverein' }, identity: 'required',
  scopes: ['identity:name', 'events:read', 'commitments:read'],
  settings: [
    { key: 'gruss', type: 'text', page: true, label: { de: 'Gruß' } },
    { key: 'intern', type: 'text', label: { de: 'Intern' } },
    { key: 'zugang', type: 'secret', label: { de: 'Zugang' } },
  ],
  pages: [{ id: 'start', title: { de: 'Startseite' }, kind: 'app', path: 'index.html' }],
  service: { mode: 'external' },
});

test('Plugin-Seite: Kontext, Zustimmung, Token, Widerruf', async ({ browser }) => {
  const ada = await openApp(browser, 'ada');
  const slug = `seite-${Date.now()}`;
  const upload = async (p: Page) => {
    const chooser = p.waitForEvent('filechooser');
    await p.getByTestId('plugin-upload').click();
    const files = { 'clubforge-plugin.json': JSON.stringify(manifest(slug)), 'index.html': page(), 'app.js': APP_JS };
    await (await chooser).setFiles({ name: 'probe.zip', mimeType: 'application/zip', buffer: zip(files) });
  };
  await ada.page.goto('/admin/plugins');
  await expect(ada.page.getByTestId('plugins-panel')).toBeVisible({ timeout: 60_000 });
  await upload(ada.page);
  const card = ada.page.getByTestId(`plugin-${slug}`);
  await card.getByTestId(`plugin-url-${slug}`).fill('https://dienst.example.org');
  await card.getByTestId(`plugin-approve-${slug}`).click();
  await expect(card.getByTestId('token-value')).toContainText('cfi_');
  for (const [key, value] of [['gruss', 'Moin'], ['intern', 'nur-verwaltung'], ['zugang', 'streng-geheim']]) await card.getByTestId(`plugin-setting-${slug}-${key}`).fill(value);
  await card.getByTestId(`plugin-settings-save-${slug}`).click();
  await expect(card.getByTestId(`plugin-setting-${slug}-zugang`)).toHaveValue('');

  // Ein einfaches Mitglied öffnet die Seite
  const b = await openApp(browser, 'mia');
  const p = b.page;
  await p.goto(`/erweiterung/${slug}/start?ziel=beleg_7`);
  const frame = p.getByTestId('plugin-frame').frameLocator('iframe');
  await expect(frame.locator('#context')).toBeVisible({ timeout: 30_000 });
  const context = JSON.parse((await frame.locator('#context').textContent()) ?? '{}') as { target?: string; settings: object };
  expect(context.target).toBe('beleg_7');
  expect(context.settings).toEqual({ gruss: 'Moin' });
  expect(await p.getByTestId('plugin-frame').locator('iframe').getAttribute('sandbox')).not.toContain('allow-same-origin');

  // Kein Weg an der Brücke vorbei zur API
  await frame.locator('#api').click();
  await expect(frame.locator('#api-out')).toContainText('Fehler');

  // Nein gibt kein Token, Ja genau eines für drei Aufrufe
  await frame.locator('#token').click();
  await expect(p.getByTestId('plugin-consent')).toContainText('Deinen Namen');
  await expectLayout(p, 'Zustimmung zum Plugin');
  await p.screenshot({ path: 'reports/plugin-zustimmung.png' });
  await p.getByTestId('plugin-consent-deny').click();
  await expect(frame.locator('#token-out')).toHaveText('Fehler consent_denied');
  await frame.locator('#token').click();
  await p.getByTestId('plugin-consent-allow').click();
  await expect(p.getByTestId('plugin-consent')).toHaveCount(0);
  await expect(frame.locator('#token-out')).toContainText('"gleich":1');
  await expect(frame.locator('#token-out')).toContainText(`"aud":"plugin:${slug}"`);
  await expect(frame.locator('#token-out')).not.toContainText('member_id');

  await frame.locator('#link').click();
  await expect(p.getByTestId('plugin-external-url')).toHaveText('https://example.org/seite?a=1');
  await p.getByTestId('plugin-external-cancel').click();
  await expect(frame.locator('#link-out')).toHaveText('Fehler cancelled');
  await frame.locator('#toast').click();
  await expect(p.getByTestId('plugin-toast')).toHaveText('Probe: Gespeichert');
  await p.screenshot({ path: 'reports/plugin-seite.png' });
  await frame.locator('#weiter').click();
  await expect(p).toHaveURL(/\/profil$/);

  // Profil › Plugins: Zu- und Absagen waren nicht dabei, lassen sich hier freigeben und einzeln widerrufen
  await p.getByTestId('profile-plugins-open').click();
  const mine = p.getByTestId(`my-plugin-${slug}`);
  await expect(mine.getByTestId(`my-plugin-${slug}-identity:name`)).toBeVisible();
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
  await mine.getByTestId(`my-plugin-${slug}-revoke-all`).click();
  await mine.getByTestId(`my-plugin-${slug}-revoke-all-confirm`).click();
  await expect(mine).toContainText('Du hast nichts freigegeben.');
  await p.goto(`/erweiterung/${slug}/start`);
  await expect(p.getByTestId('plugin-missing')).toBeVisible({ timeout: 60_000 });

  await card.getByTestId(`plugin-remove-${slug}`).click();
  await card.getByTestId(`plugin-remove-${slug}-confirm`).click();
  await expect(card).toHaveCount(0);
  await b.ctx.close();
  await ada.ctx.close();
});
