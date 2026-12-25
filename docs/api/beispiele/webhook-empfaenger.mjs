#!/usr/bin/env node
// Webhooks von clubforge annehmen: Signatur prüfen, doppelte Zustellungen erkennen. Node 18 oder neuer, keine Pakete.
//
//   export WHSEC=whsec_...          # Geheimnis des Abos, einmal beim Anlegen angezeigt
//   node webhook-empfaenger.mjs 8080
//
// Das Programm lauscht nur auf dem eigenen Rechner. Davor gehört ein Webserver, der https auf Port 443 annimmt.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

/** Stammt der unveränderte Rohtext `body` (Buffer) von clubforge, und ist er höchstens fünf Minuten alt? */
export function verify(secret, header, body, { tolerance = 300, now = Date.now() / 1000 } = {}) {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.split(/=(.*)/s, 2)));
  if (!/^\d+$/.test(parts.t ?? '') || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return false;
  if (Math.abs(now - Number(parts.t)) > tolerance) return false;
  const expected = createHmac('sha256', secret).update(`${parts.t}.`).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}

/** Hier beginnt dein eigener Code. Er sollte schnell sein: Nach 15 Sekunden gilt die Zustellung als gescheitert. */
function handle(event) {
  console.log(event.type, JSON.stringify(event.data));
}

const MAX_BODY = 100_000; // Bytes; Meldungen von clubforge sind viel kleiner

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const secret = process.env.WHSEC ?? '';
  if (!secret.trim()) {
    console.error('WHSEC fehlt: Ohne das Geheimnis des Abos könnte jeder Meldungen fälschen.');
    process.exit(1);
  }
  const seen = new Set(); // nach einem Neustart leer: für echte Aufgaben in einer Datenbank aufheben
  // nach 20 Sekunden ohne vollständige Anfrage legt der Server auf
  createServer({ requestTimeout: 20_000, connectionsCheckingInterval: 5_000 }, async (request, response) => {
    const answer = (status) => response.writeHead(status, { connection: 'close' }).end();
    try {
      if (!(Number(request.headers['content-length']) <= MAX_BODY)) return answer(413); // auch, wenn die Länge fehlt
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks); // erst prüfen, dann als JSON lesen
      if (!verify(secret, request.headers['x-clubforge-signature'], body)) return answer(401);
      const event = JSON.parse(body);
      // die ID aus dem unterschriebenen Text; die Kopfzeile X-Clubforge-Delivery kann jeder ändern
      if (!seen.has(event.delivery_id)) {
        handle(event);
        seen.add(event.delivery_id);
      }
      answer(204);
    } catch (error) {
      // abgebrochene Verbindung oder Fehler in `handle`: weiterlaufen, clubforge schickt die Meldung noch einmal
      console.error(String(error));
      if (!response.headersSent) answer(500);
    }
  }).listen(Number(process.argv[2]), '127.0.0.1');
}
