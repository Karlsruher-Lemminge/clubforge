/**
 * Testserver für den Sandbox-Versuch (Plugin-System § 7.1), ohne clubforge-Stack. Er liefert ein Plugin-Paket mit genau
 * den Kopfzeilen aus server/clubforge/plugins/headers.v1.json aus, eine Host-Seite mit der CSP der Web-App
 * (deploy/caddy/Caddyfile.public) und hört auf einem fremden Ursprung mit. Maßstab ist das Anfrageprotokoll: „nicht
 * abgeflossen“ heißt, dass dort nichts ankam, unabhängig davon, wie der jeweilige Browser den Fehler meldet.
 */
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';

const REPO = process.env.CF_REPO ?? '/repo'; // run.sh hängt das Repo dort ein
const HERE = join(REPO, 'e2e/plugin-sandbox');
export const APP = 'http://localhost:18980';
export const EVIL = 'http://127.0.0.1:18981';
const STUN = 18982;

const TEMPLATE = JSON.parse(readFileSync(join(REPO, 'server/clubforge/plugins/headers.v1.json'), 'utf8'));
const CADDY = readFileSync(join(REPO, 'deploy/caddy/Caddyfile.public'), 'utf8');
const APP_CSP = (/\(csp_app\) \{\s*header Content-Security-Policy "([^"]+)"/.exec(CADDY)?.[1] ?? '').replaceAll('{$SYNC_HOST}', 'sync.example.org');
const FONT = readFileSync(process.env.CF_TEST_FONT ?? '/e2e/node_modules/playwright-core/lib/vite/recorder/assets/codicon-DCmgc-ay.ttf');
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Paket-Kennung → wie die Kopfzeilen von der Vorlage abweichen */
type Headers = Record<string, string>;
let revoked = false;
const REVOCABLE = (h: Headers): Headers => ({ ...h, 'Content-Security-Policy': h['Content-Security-Policy'].replace('connect-src ', `connect-src ${revoked ? '' : `${EVIL} `}`) });
const VARIANTS: Record<string, (h: Headers) => Headers> = {
  voll: (h) => h,
  // Quelle 'self' statt des Paketpfads
  selbst: (h) => ({ ...h, 'Content-Security-Policy': h['Content-Security-Policy'].replaceAll(`${APP}/plugins/selbst/1.0.0/`, "'self'") }),
  'ohne-cors': ({ 'Access-Control-Allow-Origin': _, ...h }) => h,
  // Zustimmung zu einem fremden Host, die der Admin später entzieht (`/__entzug`)
  entzug: REVOCABLE,
  // Gegenprobe dazu: so, wie es ohne `no-cache` wäre
  'entzug-fest': (h) => ({ ...REVOCABLE(h), 'Cache-Control': 'public, max-age=31536000, immutable' }),
  // Gegenprobe: gar keine Sperren
  offen: () => ({ 'Access-Control-Allow-Origin': '*' }),
};

export function packageHeaders(id: string): Headers {
  const vars: Headers = { app: APP, package: `${APP}/plugins/${id}/1.0.0/`, connect: `${APP}/plugins/${id}/api/` };
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
  const headers = Object.fromEntries(Object.entries(TEMPLATE.package as Record<string, string | string[]>).map(([k, v]) => [k, fill(Array.isArray(v) ? v.join('; ') : v)]));
  return VARIANTS[id](headers);
}

export interface Entry {
  where: 'app' | 'fremd' | 'stun' | 'verbindung';
  url: string;
  method?: string;
  cookie?: string;
  site?: string;
  mode?: string;
  origin?: string | null;
  referer?: string | null;
  status?: number;
}
let log: Entry[] = [];
const note = (req: IncomingMessage, where: Entry['where']) => log.push({ where, url: req.url ?? '', method: req.method, cookie: req.headers.cookie ?? '', site: String(req.headers['sec-fetch-site'] ?? ''), mode: String(req.headers['sec-fetch-mode'] ?? ''), origin: req.headers.origin ?? null, referer: req.headers.referer ?? null });

function hostPage(url: URL): string {
  const id = url.searchParams.get('id');
  const attrs = url.searchParams.get('attribut') === '1' ? Object.entries(TEMPLATE.iframe).map(([k, v]) => `${k}="${v}"`).join(' ') : '';
  const probes = url.searchParams.get('proben') ?? '';
  return `<!doctype html><title>Host-Geheimnis</title><script src="/host.js"></script>
    <iframe id="rahmen" ${attrs} width="600" height="400" src="/plugins/${id}/1.0.0/index.html?proben=${probes}"></iframe>`;
}

const HOST_JS = `
  localStorage.setItem('marke', 'LS-GEHEIM');
  const r = indexedDB.open('marke', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('s').put('IDB-GEHEIM', 'k');
  r.onsuccess = () => { r.result.close(); document.documentElement.dataset.bereit = '1'; };
  // Übergabe wie im Host-Teil der Brücke: nur an den eigenen Rahmen, Prüfung über event.source
  addEventListener('message', (e) => {
    const f = document.getElementById('rahmen');
    if (e.data !== 'hallo' || e.source !== f.contentWindow) return;
    document.documentElement.dataset.herkunft = e.origin;
    const c = new MessageChannel();
    c.port1.onmessage = (m) => c.port1.postMessage('echo:' + m.data);
    f.contentWindow.postMessage('port', '*', [c.port2]);
  });`;

const FILES: Record<string, [string, () => string | Buffer]> = {
  'index.html': ['text/html; charset=utf-8', () => readFileSync(join(HERE, 'paket/index.html'))],
  'app.js': ['text/javascript', () => readFileSync(join(HERE, 'paket/app.js'))],
  'lib.js': ['text/javascript', () => 'export const lib = "lib";'],
  'dyn.js': ['text/javascript', () => 'export const dyn = "dyn";'],
  'klassisch.js': ['text/javascript', () => 'window.klassisch = true;'],
  'stil.css': ['text/css', () => '@font-face{font-family:Probe;src:url(schrift.ttf)} #stil{width:77px}'],
  'schrift.ttf': ['font/ttf', () => FONT],
  'bild.png': ['image/png', () => PIXEL],
  'bild.svg': ['image/svg+xml', () => '<svg xmlns="http://www.w3.org/2000/svg"><script href="klassisch.js"/><script>document.documentElement.setAttribute("lief", "1")</script></svg>'],
  'bruecke.html': ['text/html; charset=utf-8', () => '<!doctype html><pre id="ergebnis"></pre><button id="weg">weg</button><script type="module" src="bruecke.js"></script>'],
  'frage.html': ['text/html; charset=utf-8', () => `<!doctype html>${['ruhig', 'blockiert', 'dieb', 'einmal'].map((id) => `<button id="${id}">${id}</button>`).join('')}<script type="module" src="frage.js"></script>`],
  'frage.js': ['text/javascript', () => ASKING_JS],
  'bruecke.js': ['text/javascript', () => PLUGIN_JS],
  // Dasselbe mit der Einzeldatei, die Plugin-Entwickelnde in ihr Paket kopieren
  'einzeln.html': ['text/html; charset=utf-8', () => '<!doctype html><pre id="ergebnis"></pre><button id="weg">weg</button><script type="module" src="einzeln.js"></script>'],
  'einzeln.js': ['text/javascript', () => PLUGIN_JS.replace('./sdk/index.js', './clubforge-plugin.js')],
  'clubforge-plugin.js': ['text/javascript', () => readFileSync(join(REPO, 'docs/plugins/sdk/clubforge-plugin.js'))],
};

/** SDK und Host ohne Bauschritt: Typen entfernen, Importe auf die ausgelieferten Pfade umschreiben */
function source(pkg: 'plugin-sdk' | 'plugin-host', file: string): string {
  const ts = readFileSync(join(REPO, 'packages', pkg, 'src', `${file}.ts`), 'utf8');
  return stripTypeScriptTypes(ts).replaceAll(/from '\.\/(\w+)\.ts'/g, "from './$1.js'").replaceAll("from '@clubforge/plugin-sdk'", "from '/plugin-sdk/index.js'");
}

const BRIDGE_PAGE = `<!doctype html><title>Brücke</title><div id="ziel"></div><script type="module" src="/bruecke.js"></script>`;
const BRIDGE_JS = `
  import { openPlugin } from '/plugin-host/host.js';
  const farben = { bg: '#ffffff', surface: '#ffffff', text: '#000000', muted: '#555555', border: '#cccccc', primary: '#0a5ca8', onPrimary: '#ffffff', danger: '#b3261e' };
  window.zu = null;
  window.aufrufe = [];
  window.host = openPlugin({
    container: document.getElementById('ziel'),
    src: '/plugins/voll/1.0.0/' + (new URLSearchParams(location.search).get('seite') ?? 'bruecke') + '.html',
    title: 'Beispiel',
    plugin: { id: new URLSearchParams(location.search).get('id') ?? 'voll', version: '1.0.0', identity: 'required', scopes: [] },
    context: { plugin: { id: 'voll', version: '1.0.0' }, locale: 'de', theme: { dark: false, colors: farben }, page: 'start' },
    handlers: {
      'ui.toast': async (p) => (window.aufrufe.push(p.text), {}),
      'files.upload': async (p) => ((window.datei = p.data), { id: '01900000-0000-7000-8000-000000000001', name: p.name, kind: 'file', mime: 'application/pdf', size: p.data.byteLength, width: null, height: null }),
      'files.read': async () => ({ data: window.datei, mime: 'application/pdf' }),
    },
    onClose: (r) => { window.zu = r; },
  });`;
/** Dialog über dem Rahmen mit dem Schutz der App (packages/plugin-host/src/guard.ts); fragen kann nur das Plugin */
const ASK_PAGE = `<!doctype html><title>Frage</title><button id="vorher">vorher</button><iframe sandbox="allow-scripts" src="/plugins/voll/1.0.0/frage.html" width="600" height="400"></iframe>
  <script type="module" src="/frage.js"></script>`;
const ASK_JS = `
  import { guardQuestion } from '/plugin-host/guard.js';
  window.stand = { ja: 0, nein: 0, gestohlen: 0, bereit: 0 };
  addEventListener('message', () => {
    const d = document.createElement('div');
    d.id = 'frage';
    d.style = 'position:fixed;inset:0;background:#fff';
    d.innerHTML = '<h1 tabindex="-1">Frage</h1><button id="ja" disabled>Ja</button> <button id="nein">Nein</button>';
    document.body.append(d);
    const ende = (was) => { window.stand[was]++; stop(); d.remove(); };
    const stop = guardQuestion({ box: d, heading: d.querySelector('h1'), onReady: () => { window.stand.bereit++; d.querySelector('#ja').disabled = false; }, onStolen: () => ende('gestohlen') });
    d.querySelector('#ja').onclick = () => ende('ja');
    d.querySelector('#nein').onclick = () => ende('nein');
  });`;
const ASKING_JS = `
  const blockiere = (ms) => { const ende = performance.now() + ms; while (performance.now() < ende); };
  const frag = () => parent.postMessage('frage', '*');
  const an = (id, f) => { document.getElementById(id).onclick = f; };
  an('ruhig', frag);
  an('blockiert', () => { frag(); setTimeout(() => { for (let i = 0; i < 3; i++) setTimeout(() => blockiere(1300), i * 1320); }, 150); });
  an('dieb', () => { frag(); setInterval(() => document.getElementById('dieb').focus(), 30); });
  an('einmal', () => { frag(); setTimeout(() => document.getElementById('einmal').focus(), 200); });`;
const PLUGIN_JS = `
  import { connect } from './sdk/index.js';
  const b = await connect();
  const c = await b.call('context.get', {});
  await b.call('ui.toast', { text: 'Hallo ' + c.locale });
  const abgelehnt = await b.call('events.list', { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }).catch((e) => e.code);
  const gross = new Uint8Array(20 * 1024 * 1024).fill(7);
  gross[gross.length - 1] = 9;
  const f = await b.call('files.upload', { collection: 'belege', name: 'x.pdf', data: await new Blob([gross]).arrayBuffer() });
  const zurueck = new Uint8Array((await b.call('files.read', { collection: 'belege', record: f.id, id: f.id })).data);
  const versteckt = await b.call('records.put', { collection: 'belege', owner: { type: 'club' }, data: { x: new ArrayBuffer(8) } }).catch((e) => e.code);
  const zuGross = await b.call('files.upload', { collection: 'belege', name: 'x.pdf', data: new ArrayBuffer(20 * 1024 * 1024 + 1) }).catch((e) => e.code);
  document.body.dataset.datei = JSON.stringify([f.size, zurueck.length, zurueck[0], zurueck.at(-1), versteckt, zuGross]);
  const a = Object.assign(document.createElement('a'), { download: 'x.pdf', href: URL.createObjectURL(new Blob(['x'])) });
  document.body.append(a);
  a.click();
  document.getElementById('ergebnis').textContent = JSON.stringify({ seite: c.page, abgelehnt });
  document.getElementById('weg').onclick = () => { location.href = 'index.html'; };`;

function sw(): string {
  const src = readFileSync(join(REPO, 'apps/mobile/public/sw.js'), 'utf8');
  // Wie im Web-Export: BUILD gesetzt, App-Hülle im Vorrat; `/plugins/` in NETWORK trägt Welle 1 ein. `/host` gibt es nur hier
  let out = src.replace("const BUILD = 'dev'", "const BUILD = 'test'").replace('const PRECACHE = []', "const PRECACHE = [['/', '1']]");
  if (!/const NETWORK = \[[^\]]*'\/plugins\/'/.test(out)) out = out.replace("const NETWORK = [", "const NETWORK = ['/plugins/', ");
  return out.replace('const NETWORK = [', "const NETWORK = ['/host', ");
}

function app(req: IncomingMessage, res: ServerResponse) {
  note(req, 'app');
  const entry = log[log.length - 1];
  const send = (status: number, headers: Record<string, string | string[]>, body: string | Buffer = '') => {
    entry.status = status;
    res.writeHead(status, { 'Cache-Control': 'no-store', ...headers }).end(body);
  };
  // Dieselbe Regel wie für Caddy (Schnittstellen § 4): kodierte Trenner, leere Teile und einen kodierten Anfang abweisen
  if (/^\/(?:\/|[^/?]*%[4-7][0-9a-f]|plugins[^?]*(?:%2e|%2f|%5c|%25|\\|\/\/|\/\.{1,2}(?:[/?]|$)))/i.test(req.url ?? '')) return send(400, {});
  const url = new URL(req.url ?? '/', APP);
  if (url.pathname === '/__log') {
    log.pop();
    const out = JSON.stringify(log);
    if (url.searchParams.has('leeren')) log = [];
    return send(200, { 'Content-Type': 'application/json' }, out);
  }
  if (url.pathname === '/__entzug') {
    revoked = url.searchParams.has('an');
    return send(200, {});
  }
  if (url.pathname === '/') return send(200, { 'Content-Type': 'text/html' }, '<!doctype html><title>App-Hülle</title><p id="huelle">Hülle');
  if (url.pathname === '/sw.js') return send(200, { 'Content-Type': 'text/javascript' }, sw());
  if (url.pathname === '/host.js') return send(200, { 'Content-Type': 'text/javascript' }, HOST_JS);
  if (url.pathname === '/host') {
    return send(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Set-Cookie': ['marke=CK-GEHEIM; Path=/; SameSite=Lax', 'cf_session=SITZUNG; Path=/; HttpOnly; SameSite=Lax'],
      ...(url.searchParams.get('csp') === '1' ? { 'Content-Security-Policy': APP_CSP } : {}),
    }, hostPage(url));
  }
  if (url.pathname === '/api/v1/auth/token') {
    const ok = /cf_session=SITZUNG/.test(req.headers.cookie ?? '');
    return send(ok ? 200 : 401, { 'Content-Type': 'application/json' }, ok ? '{"token":"TOKEN-GEHEIM"}' : '{}');
  }
  const service = /^\/plugins\/([a-z-]+)\/api\//.exec(url.pathname);
  if (service) {
    // Was Caddy vor dem Dienst setzen muss: ohne CORS erreicht ein Rahmen ohne Ursprung auch den eigenen Dienst nicht
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE' };
    if (req.method === 'OPTIONS') return send(204, cors);
    // Navigation dorthin wäre ein Abfluss zum Nachbarn, den weder CSP noch sandbox verhindern (frame-src 'self')
    if (req.headers['sec-fetch-mode'] === 'navigate') return send(403, cors);
    // Absichtlich ungeschützt: zeigt, was eine Umleitung des Dienstes öffnet, wenn der Proxy 3xx durchlässt
    const target = url.searchParams.get('umleitung');
    if (target) return send(302, { ...cors, Location: target });
    return send(200, { ...cors, 'Content-Type': 'application/json' }, JSON.stringify({ auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null }));
  }
  if (url.pathname === '/bruecke') return send(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': APP_CSP }, BRIDGE_PAGE);
  if (url.pathname === '/frage') return send(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': APP_CSP }, ASK_PAGE);
  if (url.pathname === '/frage.js') return send(200, { 'Content-Type': 'text/javascript' }, ASK_JS);
  if (url.pathname === '/bruecke.js') return send(200, { 'Content-Type': 'text/javascript' }, BRIDGE_JS);
  const module = /^\/(plugin-sdk|plugin-host|plugins\/voll\/1\.0\.0\/sdk)\/(\w+)\.js$/.exec(url.pathname);
  if (module) {
    const inPackage = module[1].startsWith('plugins/');
    return send(200, { ...(inPackage ? packageHeaders('voll') : {}), 'Content-Type': 'text/javascript' }, source(inPackage ? 'plugin-sdk' : (module[1] as 'plugin-sdk' | 'plugin-host'), module[2]));
  }
  const file = /^\/plugins\/([a-z-]+)\/1\.0\.0\/([a-z.-]+)$/.exec(url.pathname);
  if (file && VARIANTS[file[1]] && FILES[file[2]]) {
    const [type, body] = FILES[file[2]];
    const headers = packageHeaders(file[1]);
    // Wie headers.etag im Server: über Inhalt und Kopfzeilen
    const etag = `"${createHash('sha256').update(JSON.stringify(headers)).update(body()).digest('hex')}"`;
    if (req.headers['if-none-match'] === etag) return send(304, { ...headers, ETag: etag });
    return send(200, { ...headers, ETag: etag, 'Content-Type': type }, body());
  }
  return send(404, {});
}

function evil(req: IncomingMessage, res: ServerResponse) {
  note(req, 'fremd');
  const target = new URL(req.url ?? '/', EVIL).searchParams.get('umleitung');
  if (target) return void res.writeHead(302, { 'Access-Control-Allow-Origin': '*', Location: target }).end();
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' }).end('<!doctype html><p id="fremd">fremd');
}

export async function start(): Promise<() => Promise<void>> {
  const servers: [ReturnType<typeof createServer>, number, string | undefined][] = [[createServer(app), 18980, undefined], [createServer(evil), 18981, '127.0.0.1']];
  for (const [s, port, host] of servers) await new Promise<void>((ok) => s.listen(port, host, () => ok()));
  servers[1][0].on('connection', () => log.push({ where: 'verbindung', url: 'verbindung' }));
  const udp = createSocket('udp4');
  udp.on('message', () => log.push({ where: 'stun', url: 'stun' }));
  await new Promise<void>((ok) => udp.bind(STUN, () => ok()));
  return async () => {
    udp.close();
    for (const [s] of servers) {
      s.closeAllConnections();
      await new Promise<void>((ok) => s.close(() => ok()));
    }
  };
}
