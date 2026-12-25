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
X-Clubforge-Delivery: 106e8c63-cf86-5724-95fd-dbc07bf4fb8b
X-Clubforge-Signature: t=1798199050,v1=86edbc51e4970d7c261b61e31118d538a8402294a037c72f2a43d1fcc4845e7a

{"id":"01a2ad03-fdae-7772-9800-3b74d5e7d373","data":{"guests":0,"status":"going","event_id":"01a2ad03-fcef-7401-a83f-de7f4b5428d6","previous":null,"member_id":"01a2ad03-f5f9-7ff9-a708-1906fb10859f","occurrence_id":"b15c9320-5ba0-537c-9e61-22f109d33a53"},"type":"CommitmentChanged","delivery_id":"106e8c63-cf86-5724-95fd-dbc07bf4fb8b","created_at":"2026-12-25T11:44:10.301036+00:00"}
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
| `created_at` | Wann das Ereignis geschehen ist, in Weltzeit |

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
  "id": "01a2ad03-fd12-767e-b904-c04dc312260f",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6"
  },
  "type": "EventCreated",
  "delivery_id": "8392b929-71f0-5cd5-8071-033cf4e7feb5",
  "created_at": "2026-12-25T11:44:10.227018+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2ad03-fd52-7c6e-8b55-389f22fd3d55",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6"
  },
  "type": "EventUpdated",
  "delivery_id": "5c741ccf-6a31-5387-b7ad-df5762a1303e",
  "created_at": "2026-12-25T11:44:10.247663+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2ad03-fd6f-7749-a9d5-b9a843653004",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6",
    "occurrence_id": "b15c9320-5ba0-537c-9e61-22f109d33a53"
  },
  "type": "OccurrenceChanged",
  "delivery_id": "aae5fe90-cb14-5fea-b957-147203e47940",
  "created_at": "2026-12-25T11:44:10.268813+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2ad03-fd51-7894-9c40-0e3407cdc799",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6",
    "occurrence_id": "b15c9320-5ba0-537c-9e61-22f109d33a53"
  },
  "type": "OccurrenceRescheduled",
  "delivery_id": "3aef7959-2b7e-5aaa-82e1-9923b196abcc",
  "created_at": "2026-12-25T11:44:10.285802+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2ad03-fdae-7772-9800-3b74d5e7d373",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6",
    "previous": null,
    "member_id": "01a2ad03-f5f9-7ff9-a708-1906fb10859f",
    "occurrence_id": "b15c9320-5ba0-537c-9e61-22f109d33a53"
  },
  "type": "CommitmentChanged",
  "delivery_id": "106e8c63-cf86-5724-95fd-dbc07bf4fb8b",
  "created_at": "2026-12-25T11:44:10.301036+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2ad03-fdf4-76fb-9247-575c8100bdc1",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2ad03-fdb9-7b68-bb96-ab377e1bfc32",
    "occurrence_id": "87859b5d-cd84-52c4-b5a5-0b4deaa278d0"
  },
  "type": "CommitmentChanged",
  "delivery_id": "d49c678c-f89e-5f6d-bed9-5daa27b02aeb",
  "created_at": "2026-12-25T11:44:10.313902+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2ad03-fe19-7abf-be1f-6f142867e374",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6",
    "occurrence_id": "b15c9320-5ba0-537c-9e61-22f109d33a53"
  },
  "type": "OccurrenceCancelled",
  "delivery_id": "5b061418-1b59-5d7f-b4b7-ca5356cf99ba",
  "created_at": "2026-12-25T11:44:10.329646+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2ad03-fe33-784b-a109-e4ebaea9bc68",
  "data": {
    "event_id": "01a2ad03-fcef-7401-a83f-de7f4b5428d6",
    "occurrence_id": "b15c9320-5ba0-537c-9e61-22f109d33a53"
  },
  "type": "OccurrenceUncancelled",
  "delivery_id": "9ef85dbb-fd32-5ead-ba93-8316b8e91f69",
  "created_at": "2026-12-25T11:44:10.345221+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2ad03-fe72-73d7-bf27-e8ca5812a30b",
  "data": {
    "event_id": "01a2ad03-fe36-7d1d-8e0b-92658a59c4b9",
    "occurrence_id": "96029baf-d68b-53bb-a1d2-e8fbee06ce97"
  },
  "type": "OccurrenceDeleted",
  "delivery_id": "427094e8-f86c-5de3-94b4-d9aa8d7b86dc",
  "created_at": "2026-12-25T11:44:10.363086+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2ad03-feab-7cc4-8c18-a7042887d291",
  "data": {
    "event_id": "01a2ad03-fe75-7d7c-ac62-31242df58ecd"
  },
  "type": "EventDeleted",
  "delivery_id": "6d701436-05c5-509f-8a01-5b09107b039c",
  "created_at": "2026-12-25T11:44:10.384503+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2ad03-febb-73c8-8c48-8f3b38753f8f",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2ad03-f61e-7e60-be1d-3c82dde8d744"
    ],
    "news_post_id": "01a2ad03-feae-7935-b087-2d5c5ba639a1"
  },
  "type": "NewsPublished",
  "delivery_id": "e45d2fe9-a926-5f25-a573-0e0e943dc765",
  "created_at": "2026-12-25T11:44:10.412693+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2ad03-fecd-7694-887d-862aadd8f09f",
  "data": {
    "rudel_id": "01a2ad03-f61e-7e60-be1d-3c82dde8d744",
    "member_id": "01a2ad03-f60a-7646-bad0-244f7d6b983b"
  },
  "type": "RudelMemberJoined",
  "delivery_id": "0b7442e6-a98b-55a0-bc9f-ddf309638935",
  "created_at": "2026-12-25T11:44:10.447307+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2ad03-fedb-74d3-80e1-f8f4303be0d4",
  "data": {
    "rudel_id": "01a2ad03-f61e-7e60-be1d-3c82dde8d744",
    "member_id": "01a2ad03-f60a-7646-bad0-244f7d6b983b"
  },
  "type": "RudelMemberLeft",
  "delivery_id": "e458f7fb-4f6e-540e-a518-65641aebb5b2",
  "created_at": "2026-12-25T11:44:10.472274+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2ad03-feef-7248-b75e-dd47b196ef4a",
  "data": {
    "rudel_id": "01a2ad03-f61e-7e60-be1d-3c82dde8d744",
    "member_id": "01a2ad03-f60a-7646-bad0-244f7d6b983b"
  },
  "type": "RudelMemberAdded",
  "delivery_id": "28b3bc12-25a2-553c-ada0-07e5a3ef6947",
  "created_at": "2026-12-25T11:44:10.491979+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2ad03-ff18-7523-8f5e-5826cc27b69f",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2ad03-f5f9-7ff9-a708-1906fb10859f",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "delivery_id": "853b372c-ff08-584d-824c-4b9e18a8de34",
  "created_at": "2026-12-25T11:44:10.510618+00:00"
}
```

<!-- Ende erzeugt -->
