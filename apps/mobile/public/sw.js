/* Service Worker der Web-App: zeigt Web-Push-Benachrichtigungen und öffnet beim Tippen die Ziel-Seite (P7).
 * Nutzlast (JSON, vom Server verschlüsselt gesendet): { title, body?, url, tag?, count?, priority? }.
 * Gleicher `tag` ersetzt die vorige Anzeige derselben Unterhaltung (Bündelung, F-NOT-01). */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  const title = data.title || 'Neue Benachrichtigung';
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

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Nur Seiten dieser App: eine fremde Adresse in der Nutzlast öffnet nie etwas anderes
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  const url = target.origin === self.location.origin ? target.pathname + target.search + target.hash : '/';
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
