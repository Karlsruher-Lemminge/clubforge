/* Service Worker der Web-App.
 *
 * Web Push (P7): zeigt Benachrichtigungen und öffnet beim Tippen die Ziel-Seite.
 * Nutzlast (JSON, vom Server verschlüsselt gesendet): { title, body?, url, tag?, count?, priority? }.
 * Gleicher `tag` ersetzt die vorige Anzeige derselben Unterhaltung (Bündelung, F-NOT-01).
 *
 * Offline-Start (Issue #8): Die App-Hülle (index.html, JS, Schriften, PowerSync-Worker und -WASM) liegt in einem Cache
 * je Build; die Daten bringt PowerSync selbst mit. PRECACHE und BUILD trägt scripts/build-sw.mjs beim Web-Export ein,
 * im Entwicklungsserver bleibt BUILD 'dev' und der Worker greift in keine Anfrage ein.
 * Eine neue Fassung wartet, bis die App sie übernimmt (Nachricht `cf-skip-waiting`): auf Tippen oder still beim Öffnen und
 * nach langer Pause, nie mitten in der Sitzung (src/pwa.web.ts); sind alle Fenster zu, übernimmt sie beim nächsten Start von selbst.
 * Nie aus dem Cache: API (auch Dateien unter /api/v1/files), Instanz-Manifest, Karten (/maps/), Vereinslogos
 * (/branding/), Plugins (/plugins/), öffentliche Formulare, Bildschirme und Kalender (/form/, /screen/,
 * /embed/calendar/), Seiten des Servers und alles von anderen Ursprüngen (PowerSync, Anmeldung).
 *
 * Teilen (F-CHAT-12): Das System schickt Geteiltes als Formular an /share (`share_target`, server/clubforge/webapp.py). Der Worker
 * legt es in den Cache `cf-share` und öffnet die Auswahlseite, der Server bekommt nichts davon. Auch eine fremde Seite könnte
 * dieses Formular abschicken: Mehr als die Auswahlseite löst es nicht aus, senden muss die Person selbst.
 */

const BUILD = 'dev';
const PRECACHE = [];
const PREFIX = 'cf-shell-';
const CACHE = PREFIX + BUILD;
const REV = new Map(PRECACHE);
const NETWORK = ['/api/', '/.well-known/', '/maps/', '/branding/', '/plugins/', '/form/', '/screen/', '/embed/calendar/'];
const SERVER_PAGES = new Set(['/privacy', '/delete-account', '/datenschutz', '/konto-loeschen', '/mcp', '/sw.js']);

const SHARE = '/share';
const SHARE_CACHE = 'cf-share';
const SHARE_TTL_MS = 60 * 60 * 1000;
const SHARE_KEEP = 5; // ältere, nie abgeholte Vorgänge
const SHARE_FILES = 10; // wie an einer Nachricht, weitere nennt die Seite nur
const SHARE_BYTES = 1024 * 1024 * 1024;
const SHARE_TEXT = 200000; // die Seite lehnt schon weit darunter ab, nennt aber die Länge

const keyFor = (path, rev) => `${path}?cf-rev=${rev}`;

/** Umgeleitete Antworten taugen nicht als Seite; Inhalt und Kopf werden neu verpackt. */
function plain(res) {
  if (!res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Hülle laden. Unveränderte Dateien (gleiche Prüfsumme) kommen aus dem Cache der vorigen Fassung. Einzelne Fehler
 * brechen die Installation nicht ab: ohne Service Worker gäbe es auch kein Web Push. */
async function precache() {
  const cache = await caches.open(CACHE);
  await Promise.allSettled(
    PRECACHE.map(async ([path, rev]) => {
      const key = keyFor(path, rev);
      if (await cache.match(key)) return;
      const old = await caches.match(key);
      if (old) return cache.put(key, old);
      const res = await fetch(new Request(path, { cache: 'reload', credentials: 'same-origin' }));
      if (res.ok) await cache.put(key, plain(res));
    }),
  );
}

self.addEventListener('install', (event) => {
  if (BUILD === 'dev') {
    self.skipWaiting();
    return;
  }
  // Chrome ab 123: Anfragen an Server-Pfade gehen direkt ins Netz, ohne den Worker erst zu wecken (Latenz der API)
  let routes = Promise.resolve();
  try {
    if (event.addRoutes && typeof URLPattern !== 'undefined') {
      const rules = NETWORK.map((p) => ({ condition: { urlPattern: new URLPattern({ pathname: `${p}*` }) }, source: 'network' }));
      routes = event.addRoutes(rules).catch(() => undefined);
    }
  } catch (e) {
    // ältere Fassung der Schnittstelle: dann entscheidet der fetch-Handler
  }
  event.waitUntil(Promise.all([routes, precache()]));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (BUILD !== 'dev') {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
      }
      if (await caches.has(SHARE_CACHE)) await pruneShares(await caches.open(SHARE_CACHE));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'cf-skip-waiting') self.skipWaiting();
});

async function fromCache(key, request) {
  const hit = await (await caches.open(CACHE)).match(key);
  return hit || fetch(request);
}

/** Abgelaufenes und Überzähliges löschen; Kennung und Zeit stehen in der Adresse, der Inhalt muss dafür nicht gelesen werden. */
async function pruneShares(cache) {
  const keys = await cache.keys();
  const at = new Map();
  for (const k of keys) {
    const m = /^\/share\/([^/]+)\/meta$/.exec(new URL(k.url).pathname);
    if (m) at.set(m[1], Number(new URL(k.url).searchParams.get('at')) || 0);
  }
  const fresh = [...at].filter(([, t]) => Math.abs(Date.now() - t) < SHARE_TTL_MS).sort((a, b) => b[1] - a[1]);
  const keep = new Set(fresh.slice(0, SHARE_KEEP - 1).map(([id]) => id));
  await Promise.all(keys.filter((k) => !keep.has(new URL(k.url).pathname.split('/')[2])).map((k) => cache.delete(k)));
}

async function takeShare(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open(SHARE_CACHE);
    await pruneShares(cache);
    const id = crypto.randomUUID();
    const text = (name) => String(form.get(name) || '').slice(0, SHARE_TEXT);
    const files = [];
    for (const f of form.getAll('files')) {
      if (typeof f === 'string' || (!f.name && !f.size)) continue; // leeres Dateifeld
      const n = files.length;
      const stored =
        n < SHARE_FILES &&
        f.size <= SHARE_BYTES &&
        // Kein Platz: Die Seite nennt die Datei und sagt, dass sie nicht übernommen wurde
        (await cache.put(`${SHARE}/${id}/${n}`, new Response(f)).then(
          () => true,
          () => false,
        ));
      files.push({ name: f.name, type: f.type, size: f.size, stored });
    }
    const at = Date.now();
    const meta = { id, at, title: text('title'), text: text('text'), url: text('url'), files };
    await cache.put(`${SHARE}/${id}/meta?at=${at}`, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
    return Response.redirect(`${SHARE}?id=${id}`, 303);
  } catch (e) {
    return Response.redirect(`${SHARE}?failed=1`, 303);
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Auch im Entwicklungs-Worker, sonst ließe sich Teilen dort nicht ausprobieren. Nie in einem Rahmen einer anderen Seite
  if (request.method === 'POST' && request.mode === 'navigate' && request.destination === 'document') {
    const to = new URL(request.url);
    if (to.origin === self.location.origin && to.pathname === SHARE) event.respondWith(takeShare(request));
    return;
  }
  if (BUILD === 'dev') return;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (SERVER_PAGES.has(path) || NETWORK.some((p) => path.startsWith(p))) return;
  // Seiten der App sind alle dieselbe index.html (Caddy: try_files … /index.html)
  if (request.mode === 'navigate') {
    const rev = REV.get('/');
    if (rev) event.respondWith(fromCache(keyFor('/', rev), request));
    return;
  }
  const rev = url.search ? undefined : REV.get(path);
  if (rev) event.respondWith(fromCache(keyFor(path, rev), request));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  // Der Server schickt immer einen übersetzten Titel; sonst neutral der Name des Servers statt eines festen Satzes
  const title = data.title || self.location.hostname;
  const options = {
    body: data.body || undefined,
    tag: data.tag || undefined,
    // Eine ersetzte Anzeige soll trotzdem wieder auffallen
    renotify: Boolean(data.tag),
    requireInteraction: data.priority === 'high',
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

/** Pfad auf diesem Ursprung: beginnt mit genau einem `/` (nicht `//` oder `/\`). */
function isLocalPath(p) {
  return typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\');
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Nur Seiten dieser App: eine fremde Adresse in der Nutzlast öffnet nie etwas anderes
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  let url = target.origin === self.location.origin ? target.pathname + target.search + target.hash : '/';
  // `//host/…` wäre für Browser und Router eine fremde Adresse (protokollrelativ)
  if (!isLocalPath(url)) url = '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'cf-open', url });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
