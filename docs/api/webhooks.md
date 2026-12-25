# Webhooks

clubforge meldet deinem Werkzeug, wenn sich etwas ändert, statt dass es ständig fragt. Jede Meldung ist ein `POST` mit JSON an deine
Adresse, signiert und mit Wiederholung.

Eine Meldung enthält **nur IDs und Zustände**. Einzelheiten holst du über die [Integrations-API](integration.md) mit den Rechten
deines Dienstkontos.

## Einrichten

1. Vereins-Admins legen unter **Verwaltung › Integrationen** ein Dienstkonto an, mit dem Recht, das zum Ereignis gehört.
2. Dort fügen sie einen Webhook hinzu: Adresse und Ereignisse.
3. Das **Geheimnis** (`whsec_…`) erscheint einmal. Damit prüft dein Empfänger die Signatur.

Dein Empfänger braucht eine Adresse, die aus dem Internet erreichbar ist: `https` auf Port 443, ohne Zugangsdaten in der Adresse.
Ziele im eigenen Netz sind [gesperrt](#erlaubte-adressen).

## So kommt eine Meldung an

<!-- erzeugt: zustellung -->

```http
POST /clubforge
Host: werkzeug.example.org
Content-Type: application/json
User-Agent: clubforge-webhooks/1
X-Clubforge-Event: CommitmentChanged
X-Clubforge-Delivery: 1cc48c44-1ed8-5efd-9f6d-d25d977ad96a
X-Clubforge-Signature: t=1798207035,v1=ccfaecfeb0da5deceaab1f2014c0e816b5800cf47c1e9977e5da1134e00c7a90

{"id":"01a2ad7d-d555-74ca-a938-7a4e7ffbb21d","data":{"guests":0,"status":"going","event_id":"01a2ad7d-d4a9-7d11-b628-d63062011231","previous":null,"member_id":"01a2ad7d-d156-7eef-bb38-f1f69b541261","occurrence_id":"26ce49b4-e9c7-521d-91a3-64904149d6dd"},"type":"CommitmentChanged","occurred_at":"2026-12-25T13:57:14.697+00:00","delivery_id":"1cc48c44-1ed8-5efd-9f6d-d25d977ad96a","created_at":"2026-12-25T13:57:15.275493+00:00"}
```

<!-- Ende erzeugt -->

| Kopfzeile | Inhalt |
|---|---|
| `X-Clubforge-Event` | Art des Ereignisses |
| `X-Clubforge-Delivery` | ID der Zustellung, bei einer Wiederholung dieselbe |
| `X-Clubforge-Signature` | `t=<Unix-Zeit>,v1=<Signatur>` |

| Feld | Bedeutung |
|---|---|
| `id` | ID des Ereignisses |
| `type` | Art des Ereignisses |
| `data` | IDs und Zustände, je nach Art |
| `delivery_id` | ID der Zustellung, wie in der Kopfzeile |
| `occurred_at` | Wann das Ereignis geschehen ist, in Weltzeit mit Millisekunden |
| `created_at` | Wann clubforge diese Zustellung angelegt hat, in Weltzeit. Meist kurz nach `occurred_at`, bei Rückstand später |

Antworte mit einem Status `2xx`, sobald du die Meldung gespeichert hast, und arbeite danach weiter.

Dein Empfänger steht im Internet. Begrenze deshalb Größe und Wartezeit einer Anfrage und nimm mehrere gleichzeitig an, damit eine
hängende Verbindung die anderen nicht aufhält. Starte nie mit leerem Geheimnis. Die Beispiele unten machen das vor.

## Signatur prüfen

Ohne Prüfung könnte dir jeder Ereignisse unterschieben. Die Signatur ist

```text
v1 = hex(HMAC-SHA256(Geheimnis, "<t>." + Rohtext))
```

- Rechne über den **unveränderten Rohtext**, bevor du JSON liest. Neu geschriebenes JSON kann anders aussehen.
- Vergleiche in konstanter Zeit (`hmac.compare_digest`, `timingSafeEqual`).
- Lehne Meldungen ab, deren `t` mehr als fünf Minuten abweicht. Sonst ließe sich eine mitgeschnittene Meldung wieder einspielen.
  Bei einer Wiederholung ist `t` neu.

**Zum Nachrechnen:** Die Meldung oben ist mit dem Geheimnis `whsec_beispiel` echt signiert. Deine Prüfung muss sie annehmen, wenn du
als aktuelle Zeit das `t` der Kopfzeile einsetzt.

### Vollständiger Empfänger in Python

<!-- erzeugt: quelltext webhook_empfaenger.py -->

```python
#!/usr/bin/env python3
"""Webhooks von clubforge annehmen: Signatur prüfen, doppelte Zustellungen erkennen. Nur Standardbibliothek.

    export WHSEC=whsec_...          # Geheimnis des Abos, einmal beim Anlegen angezeigt
    python3 webhook_empfaenger.py 8080

Das Programm lauscht nur auf dem eigenen Rechner. Davor gehört ein Webserver, der `https` auf Port 443 annimmt.
"""

import hashlib
import hmac
import json
import os
import sqlite3
import sys
import time
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 100_000  # Bytes; Meldungen von clubforge sind viel kleiner


def verify(secret: str, header: str, body: bytes, tolerance: int = 300, now: float | None = None) -> bool:
    """Stammt der unveränderte Rohtext `body` von clubforge, und ist er höchstens fünf Minuten alt?"""
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        sent, signature = int(parts["t"]), parts["v1"]
    except (KeyError, ValueError):
        return False
    if abs((time.time() if now is None else now) - sent) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{sent}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), signature.encode())


def handle(event: dict) -> None:
    """Hier beginnt dein eigener Code. Er sollte schnell sein: Nach 15 Sekunden gilt die Zustellung als gescheitert."""
    print(event["type"], json.dumps(event["data"], ensure_ascii=False), flush=True)


class Receiver(BaseHTTPRequestHandler):
    timeout = 20  # Sekunden Stille, dann legt der Server auf

    def do_POST(self) -> None:
        size = self.headers.get("Content-Length", "")
        if not size.isdecimal() or int(size) > MAX_BODY:
            return self.answer(413)
        body = self.rfile.read(int(size))
        if not verify(os.environ["WHSEC"], self.headers.get("X-Clubforge-Signature", ""), body):
            return self.answer(401)
        event = json.loads(body)
        # `with db`: Scheitert `handle`, bleibt die ID ungespeichert, und clubforge schickt die Meldung noch einmal
        with closing(sqlite3.connect("zustellungen.db", timeout=15)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at REAL)")
            db.execute("DELETE FROM seen WHERE at < ?", (time.time() - 30 * 86400,))
            # die ID aus dem unterschriebenen Text; die Kopfzeile X-Clubforge-Delivery kann jeder ändern
            if db.execute("INSERT OR IGNORE INTO seen VALUES (?, ?)", (event["delivery_id"], time.time())).rowcount:
                handle(event)
        self.answer(204)

    def answer(self, status: int) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


if __name__ == "__main__":
    if not os.environ.get("WHSEC", "").strip():
        sys.exit("WHSEC fehlt: Ohne das Geheimnis des Abos könnte jeder Meldungen fälschen.")
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Receiver).serve_forever()
```

<!-- Ende erzeugt -->

### Vollständiger Empfänger in JavaScript

<!-- erzeugt: quelltext webhook-empfaenger.mjs -->

```js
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
```

<!-- Ende erzeugt -->

### In der Shell

Eine gespeicherte Meldung nachrechnen; `body.json` ist der Rohtext:

```bash
t=1760522400   # aus der Kopfzeile
printf '%s.' "$t" | cat - body.json | openssl dgst -sha256 -hmac "$WHSEC" -r | cut -d' ' -f1
```

Den eigenen Empfänger mit einer signierten Meldung ausprobieren:

```bash
body='{"id":"test","type":"EventCreated","data":{"event_id":"test"},"delivery_id":"test"}'
t=$(date +%s)
sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac "$WHSEC" -r | cut -d' ' -f1)
curl -sS https://werkzeug.example.org/clubforge -H 'Content-Type: application/json' \
  -H "X-Clubforge-Signature: t=$t,v1=$sig" -d "$body"
```

## Wiederholung

- Erfolg ist jede Antwort `2xx`. Weiterleitungen (`3xx`) verfolgt clubforge nicht, sie zählen als Fehler.
- Nach zu vielen Fehlversuchen in Folge schaltet clubforge das Abo ab. Die Verwaltung zeigt den Grund und schaltet es wieder ein.
- Vor jedem Versuch prüft clubforge neu, ob Abo, Konto und Recht noch bestehen. Sonst bricht es die Zustellung ab.
- Das Zustell-Log in der Verwaltung zeigt Versuche, Status und Fehler, erledigte Einträge 30 Tage lang.

<!-- erzeugt: grenzen webhooks -->

| Was | Grenze | Darüber |
|---|---|---|
| Zeit für eine Antwort | 15 Sekunden insgesamt | zählt als Fehlversuch |
| Zustellungen gleichzeitig | 4 | – |
| Versuche | 7 | danach gescheitert |
| Abstand der Wiederholungen | 1 Minute, 5 Minuten, 30 Minuten, 2 Stunden, 6 Stunden, 12 Stunden | – |
| Fehlversuche in Folge | 20 | Abo wird abgeschaltet |

<!-- Ende erzeugt -->

## Erlaubte Adressen

Nur `https` auf Port 443. Gesperrt sind

- `localhost`, Namen ohne Punkt, `.local` und `.internal`,
- private, Loopback-, Link-local-, CGNAT- und Multicast-Adressen, auch als IPv4 in IPv6,
- `64:ff9b:1::/48`, 6to4 (`2002::/16`) und Teredo (`2001::/32`). Bei NAT64 (`64:ff9b::/96`) zählt die eingebettete IPv4.

clubforge löst den Namen bei jeder Zustellung selbst auf, prüft alle Adressen und verbindet sich mit einer geprüften. Proxy-Variablen der
Umgebung beachtet es dabei nicht.

**Für Tests** mit einem eigenen Empfänger erlaubt `CF_WEBHOOK_EXTRA_HOSTS` (`host:port`, durch Komma getrennt) weitere Ziele, auch ohne `https`.
**Setze das nie im Vereinsbetrieb:** Es hebelt den Schutz interner Ziele aus.

## Eigene Änderungen

Schreibt dein Werkzeug selbst [Termine](integration.md#eigene-termine-pflegen), meldet clubforge ihm auch das, mit `"by_self": true` in `data`.
Übergehe diese Meldungen, sonst antwortest du endlos auf dich selbst. Bei Änderungen anderer fehlt das Feld.

## Doppelte und Reihenfolge

**Dieselbe Meldung kann mehrmals kommen**, zum Beispiel wenn deine Antwort verloren ging. Merke dir die `delivery_id` und
übergehe, was du schon kennst. Nimm sie aus dem geprüften Rohtext, nicht aus der Kopfzeile `X-Clubforge-Delivery`: Die Signatur deckt nur
den Rohtext ab. Die Beispiele oben tun das, das in JavaScript allerdings nur bis zum Neustart.

**Die Reihenfolge ist nicht zugesagt.** Mehrere Zustellungen laufen gleichzeitig, und eine Wiederholung kommt später. Nimm eine Meldung
als Anstoß und hole den aktuellen Stand über die Integrations-API, statt den Stand aus Meldungen zusammenzurechnen.

## Katalog

<!-- erzeugt: ereignisse -->

| Ereignis | Recht | Wann | Felder in `data` |
|---|---|---|---|
| `EventCreated` | `events:read` | Termin angelegt | `event_id` |
| `EventUpdated` | `events:read` | Termin geändert | `event_id` |
| `EventDeleted` | `events:read` | Termin gelöscht | `event_id` |
| `OccurrenceChanged` | `events:read` | Einzeltermin geändert | `event_id`, `occurrence_id` |
| `OccurrenceRescheduled` | `events:read` | Einzeltermin verschoben | `event_id`, `occurrence_id` |
| `OccurrenceCancelled` | `events:read` | Einzeltermin abgesagt | `event_id`, `occurrence_id` |
| `OccurrenceUncancelled` | `events:read` | Absage zurückgenommen | `event_id`, `occurrence_id` |
| `OccurrenceDeleted` | `events:read` | Einzeltermin gelöscht | `event_id`, `occurrence_id` |
| `CommitmentChanged` | `events:read` | Zusage geändert (Person, Status, Zahl der Gäste) | `guests`, `status`, `event_id`, `previous`, `member_id`, `occurrence_id` |
| `NewsPublished` | `news:read` | Neuigkeit veröffentlicht | `audience`, `rudel_ids`, `news_post_id` |
| `RudelMemberJoined` | `members:read` | Mitglied einer Gruppe beigetreten | `rudel_id`, `member_id` |
| `RudelMemberAdded` | `members:read` | Mitglied zu einer Gruppe hinzugefügt | `rudel_id`, `member_id` |
| `RudelMemberLeft` | `members:read` | Mitglied hat eine Gruppe verlassen | `rudel_id`, `member_id` |
| `ExtensionAction` | – (nur das besitzende Konto) | Knopf in einem eigenen Anzeige-Baustein gedrückt | `key`, `type`, `action`, `owner_id`, `member_id`, `namespace`, `record_id`, `owner_type` |

<!-- Ende erzeugt -->

Nie gemeldet werden private Termine, Termine und Neuigkeiten nur an private Gruppen, Mitgliedschaften in privaten Gruppen und Kommentare
zu Zusagen. Sehen nur Verantwortliche die Teilnehmerliste, nennt `CommitmentChanged` keine Person, nur Zahlen (`counts`). Ein Konto mit
Beschränkung auf eine Gruppe bekommt nur ihre Ereignisse und die des ganzen Vereins.

`status` und `previous` bei `CommitmentChanged` sind `going`, `maybe`, `declined` oder `waitlist`.

Der Dienst eines Plugins bekommt weitere Ereignisse und statt `member_id` eine eigene Kennung; das steht in der
[Dokumentation der Plugins](../plugins/README.md).

## Beispiele je Ereignis

<!-- erzeugt: nutzdaten -->

**Termin oder Serie angelegt**

```json
{
  "id": "01a2ad7d-d4cd-702c-adc8-81dfaf05bbf2",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-25T13:57:14.547+00:00",
  "delivery_id": "f5245e91-7612-5552-b328-0fe4fb96e95e",
  "created_at": "2026-12-25T13:57:15.221067+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2ad7d-d517-7574-8fe0-704a9041975f",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-25T13:57:14.584+00:00",
  "delivery_id": "9b65e0e5-cd06-5fab-9b6b-6fac5357cdfa",
  "created_at": "2026-12-25T13:57:15.234911+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2ad7d-d52f-7972-a28f-9abc7769d806",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231",
    "occurrence_id": "26ce49b4-e9c7-521d-91a3-64904149d6dd"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-25T13:57:14.660+00:00",
  "delivery_id": "20e04dda-2f6c-50e0-93d3-75cabccfdb20",
  "created_at": "2026-12-25T13:57:15.252693+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2ad7d-d517-7671-8db9-beff2bf1299a",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231",
    "occurrence_id": "26ce49b4-e9c7-521d-91a3-64904149d6dd"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-25T13:57:14.584+00:00",
  "delivery_id": "6aba6f5f-9766-5384-b219-dca2662b6823",
  "created_at": "2026-12-25T13:57:15.264513+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2ad7d-d555-74ca-a938-7a4e7ffbb21d",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231",
    "previous": null,
    "member_id": "01a2ad7d-d156-7eef-bb38-f1f69b541261",
    "occurrence_id": "26ce49b4-e9c7-521d-91a3-64904149d6dd"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-25T13:57:14.697+00:00",
  "delivery_id": "1cc48c44-1ed8-5efd-9f6d-d25d977ad96a",
  "created_at": "2026-12-25T13:57:15.275493+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2ad7d-d585-7d13-a797-41e167c407dd",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2ad7d-d55d-7b0d-9080-7c9d214190b6",
    "occurrence_id": "ee7fdd41-2903-543c-ac48-faa2bbccdf2e"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-25T13:57:14.747+00:00",
  "delivery_id": "6da75d5e-0d3b-5128-8ceb-7054def4eec4",
  "created_at": "2026-12-25T13:57:15.286757+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2ad7d-d599-7f93-b4ef-bc202c56a38c",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231",
    "occurrence_id": "26ce49b4-e9c7-521d-91a3-64904149d6dd"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-25T13:57:14.769+00:00",
  "delivery_id": "f1876c57-eda3-59b3-9b59-6f2c981df215",
  "created_at": "2026-12-25T13:57:15.295502+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2ad7d-d5ac-74d0-b825-dff5afc48ca7",
  "data": {
    "event_id": "01a2ad7d-d4a9-7d11-b628-d63062011231",
    "occurrence_id": "26ce49b4-e9c7-521d-91a3-64904149d6dd"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-25T13:57:14.786+00:00",
  "delivery_id": "258bf2e2-2706-59fb-8b40-ca2595427b92",
  "created_at": "2026-12-25T13:57:15.303194+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2ad7d-d5d9-76b9-88ae-36a7e62de6a2",
  "data": {
    "event_id": "01a2ad7d-d5af-7353-a5a0-0227143519f1",
    "occurrence_id": "860a6af0-ba21-5f7b-8f62-949e3027c3cf"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-25T13:57:14.828+00:00",
  "delivery_id": "5e074e60-412f-529d-b760-d9c0e1627ac6",
  "created_at": "2026-12-25T13:57:15.313036+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2ad7d-d60c-711d-9f2e-0de28958de50",
  "data": {
    "event_id": "01a2ad7d-d5dd-7d51-a10a-5a01d58cc9c1"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-25T13:57:14.878+00:00",
  "delivery_id": "ff076b2e-95bd-58f8-a3fc-bbc171d7f7dc",
  "created_at": "2026-12-25T13:57:15.320697+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2ad7d-d623-7598-af9a-b7e2b3cd9948",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2ad7d-d164-7e51-a577-7ca75ff630d3"
    ],
    "news_post_id": "01a2ad7d-d60f-7b10-ae27-c5799c72f0a6"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-25T13:57:14.901+00:00",
  "delivery_id": "18bca4bd-4c75-5bd8-9f79-1eaefa4e89ec",
  "created_at": "2026-12-25T13:57:15.332549+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2ad7d-d63d-7ade-b566-79f196f0d735",
  "data": {
    "rudel_id": "01a2ad7d-d164-7e51-a577-7ca75ff630d3",
    "member_id": "01a2ad7d-d15d-7052-bcb5-33b68520d4cb"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-25T13:57:14.931+00:00",
  "delivery_id": "f825c140-9bc2-5512-b9b8-1ab23c1ad63f",
  "created_at": "2026-12-25T13:57:15.344198+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2ad7d-d64d-7839-9fe6-31d033bb6feb",
  "data": {
    "rudel_id": "01a2ad7d-d164-7e51-a577-7ca75ff630d3",
    "member_id": "01a2ad7d-d15d-7052-bcb5-33b68520d4cb"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-25T13:57:14.950+00:00",
  "delivery_id": "f1a0493b-197b-551f-8366-22211074bc3a",
  "created_at": "2026-12-25T13:57:15.355909+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2ad7d-d65f-7d5b-9c58-817894b43c0f",
  "data": {
    "rudel_id": "01a2ad7d-d164-7e51-a577-7ca75ff630d3",
    "member_id": "01a2ad7d-d15d-7052-bcb5-33b68520d4cb"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-25T13:57:14.967+00:00",
  "delivery_id": "76accc3b-a45b-5a54-a13b-9cc6dbd061a0",
  "created_at": "2026-12-25T13:57:15.365542+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2ad7d-d67a-73f7-8dcc-1dc5b439db17",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2ad7d-d156-7eef-bb38-f1f69b541261",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-25T13:57:14.998+00:00",
  "delivery_id": "e54272e0-c0d2-56e2-877d-ea0ae49b17da",
  "created_at": "2026-12-25T13:57:15.372526+00:00"
}
```

<!-- Ende erzeugt -->
