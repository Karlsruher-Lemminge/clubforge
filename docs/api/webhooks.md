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
X-Clubforge-Delivery: fc032b0a-936b-57bd-ac2b-66291037921b
X-Clubforge-Signature: t=1798237084,v1=b51e01c40677b2ad38bded49f0c2a0c0bc08c10d35e8fd6f9aa4d115c3f6327d

{"id":"01a2af48-580d-7c84-8c9d-7e439142c9dc","data":{"guests":0,"status":"going","event_id":"01a2af48-5746-7df9-bcf3-202e9b490c91","previous":null,"member_id":"01a2af48-52bc-771f-8b2f-029fba9f8e90","occurrence_id":"51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"},"type":"CommitmentChanged","occurred_at":"2026-12-25T22:18:03.645+00:00","delivery_id":"fc032b0a-936b-57bd-ac2b-66291037921b","created_at":"2026-12-25T22:18:04.324831+00:00"}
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

## Ausprobieren und nachholen

- **Probe senden** (Verwaltung › Integrationen, am Webhook) schickt eine Meldung `WebhookTest` mit leerem `data`, signiert wie jede
  andere. Antworte auch darauf mit `2xx`. Überhaupt gilt: Eine Art, die dein Empfänger nicht kennt, nimmt er an und lässt sie liegen.
- **Erneut senden** im Zustell-Log holt eine Meldung bis zu 30 Tage lang nach, etwa nach einem Ausfall. `id` und `delivery_id` bleiben
  gleich, deshalb erkennt dein Empfänger Doppeltes. Was das Konto heute nicht mehr sehen darf, geht nicht noch einmal hinaus.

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
  "id": "01a2af48-576e-72d9-838c-3ee97aa42a62",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-25T22:18:03.470+00:00",
  "delivery_id": "545c56cc-fbb0-5970-a5a0-72f6f720ff53",
  "created_at": "2026-12-25T22:18:04.271077+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2af48-57ae-7934-8ba9-9a49702234b6",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-25T22:18:03.514+00:00",
  "delivery_id": "ffa341a3-02a7-549a-ba4d-e9d5a354fae6",
  "created_at": "2026-12-25T22:18:04.287329+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2af48-57cd-7268-a6da-013fd4a5002e",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91",
    "occurrence_id": "51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-25T22:18:03.578+00:00",
  "delivery_id": "e5724262-9e3a-58ad-8f31-7920b646337c",
  "created_at": "2026-12-25T22:18:04.300223+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2af48-57ae-7de4-80ef-f91f72342e04",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91",
    "occurrence_id": "51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-25T22:18:03.514+00:00",
  "delivery_id": "c9a7b521-edd9-58dd-9abf-28a57ac5c545",
  "created_at": "2026-12-25T22:18:04.311968+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2af48-580d-7c84-8c9d-7e439142c9dc",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91",
    "previous": null,
    "member_id": "01a2af48-52bc-771f-8b2f-029fba9f8e90",
    "occurrence_id": "51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-25T22:18:03.645+00:00",
  "delivery_id": "fc032b0a-936b-57bd-ac2b-66291037921b",
  "created_at": "2026-12-25T22:18:04.324831+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2af48-5854-7162-9071-ee1346f9590b",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2af48-5817-72cc-88e4-8d7a6b1e9905",
    "occurrence_id": "ab03d5c2-3398-5791-9b2a-340e292ea7c7"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-25T22:18:03.715+00:00",
  "delivery_id": "8d7919af-dc4b-5e32-9673-fa3d1ee6694e",
  "created_at": "2026-12-25T22:18:04.336570+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2af48-5876-7adf-a906-3b9f6cd0c0e1",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91",
    "occurrence_id": "51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-25T22:18:03.748+00:00",
  "delivery_id": "d92e8cb9-64cc-5564-b289-304eca47d230",
  "created_at": "2026-12-25T22:18:04.349092+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2af48-5891-7f2d-8a93-8fe8a479ab73",
  "data": {
    "event_id": "01a2af48-5746-7df9-bcf3-202e9b490c91",
    "occurrence_id": "51557ff0-ab4f-568a-b7b7-6cc363ab3fa4"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-25T22:18:03.775+00:00",
  "delivery_id": "ff3fa82b-29a7-5f07-88e3-54efe73f8ef3",
  "created_at": "2026-12-25T22:18:04.359512+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2af48-58e1-7bea-b4fa-ac058f2b9eab",
  "data": {
    "event_id": "01a2af48-5895-7fb5-ae6c-df3d65ff0eaa",
    "occurrence_id": "109cf1f9-4300-58da-bf95-eb01ff4d5c9c"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-25T22:18:03.850+00:00",
  "delivery_id": "8fea6d6d-1063-52d8-b0d4-848c9018f302",
  "created_at": "2026-12-25T22:18:04.371032+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2af48-592f-7c57-9ea7-53ea845a0cac",
  "data": {
    "event_id": "01a2af48-58e4-780f-95f8-85f4fd9c9bd2"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-25T22:18:03.928+00:00",
  "delivery_id": "18c84906-216e-54a2-a248-1998b06bc93b",
  "created_at": "2026-12-25T22:18:04.381176+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2af48-5946-71aa-8efc-97ec4388176b",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2af48-52c7-73d7-8e3b-7e03a3c229bb"
    ],
    "news_post_id": "01a2af48-5934-736f-869b-5bad1ef4ca96"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-25T22:18:03.965+00:00",
  "delivery_id": "d4939d9d-7a87-57ce-a16e-3de8236daf62",
  "created_at": "2026-12-25T22:18:04.391015+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2af48-5954-72eb-a028-0243f19f0385",
  "data": {
    "rudel_id": "01a2af48-52c7-73d7-8e3b-7e03a3c229bb",
    "member_id": "01a2af48-52c2-7591-b2c4-c8c2318a8feb"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-25T22:18:03.984+00:00",
  "delivery_id": "34cf76dc-8e0a-5bb5-8bd3-41c5f8a82620",
  "created_at": "2026-12-25T22:18:04.404712+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2af48-5963-7e28-8753-297ae8416924",
  "data": {
    "rudel_id": "01a2af48-52c7-73d7-8e3b-7e03a3c229bb",
    "member_id": "01a2af48-52c2-7591-b2c4-c8c2318a8feb"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-25T22:18:04.000+00:00",
  "delivery_id": "53cf1dcb-09bf-5a55-9362-e6770966c3f2",
  "created_at": "2026-12-25T22:18:04.414950+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2af48-596f-7c33-882f-d2703632fef8",
  "data": {
    "rudel_id": "01a2af48-52c7-73d7-8e3b-7e03a3c229bb",
    "member_id": "01a2af48-52c2-7591-b2c4-c8c2318a8feb"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-25T22:18:04.012+00:00",
  "delivery_id": "2378ec06-8a53-59d0-901a-faf94f05e366",
  "created_at": "2026-12-25T22:18:04.425146+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2af48-598d-7b00-b207-84ce52221689",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2af48-52bc-771f-8b2f-029fba9f8e90",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-25T22:18:04.042+00:00",
  "delivery_id": "b2f60c5d-4807-52aa-8068-442b5da34692",
  "created_at": "2026-12-25T22:18:04.434386+00:00"
}
```

<!-- Ende erzeugt -->
