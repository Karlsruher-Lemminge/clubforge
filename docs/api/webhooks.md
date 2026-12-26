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
X-Clubforge-Delivery: bba54b83-d1d3-5f72-9150-e3ccded9aaf9
X-Clubforge-Signature: t=1798249977,v1=b3e0bcdfddafd187bf6e96f899a4c9b2c25ef1c9220efd618f82dea116bfca37

{"id":"01a2b00d-139b-7371-8f82-c284ac62c442","data":{"guests":0,"status":"going","event_id":"01a2b00d-11af-77b4-a400-bd8eeed1aafe","previous":null,"member_id":"01a2b00d-098e-7cc8-abf4-321899fc211c","occurrence_id":"ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"},"type":"CommitmentChanged","occurred_at":"2026-12-26T01:52:56.689+00:00","delivery_id":"bba54b83-d1d3-5f72-9150-e3ccded9aaf9","created_at":"2026-12-26T01:52:57.727805+00:00"}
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

## Mitgliederliste nachführen

`MemberListed` und `MemberUnlisted` melden, wenn jemand in der Mitgliederliste erscheint oder daraus verschwindet, etwa für einen
Mailverteiler. Zeigt der Verein Mitglieder erst nach ihrer ersten Anmeldung, kommt `MemberListed` auch erst dann. Schaltet er diese
Einstellung um, kommen viele Meldungen auf einmal. Ein auf eine Gruppe beschränktes Konto erfährt nur von Personen, die in diesem
Moment in der Gruppe sind; neue Gruppenmitglieder melden `RudelMemberJoined` und `RudelMemberAdded`. Gleiche deshalb regelmäßig mit
`GET /members` ab.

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
| `MemberListed` | `members:read` | Mitglied neu in der Mitgliederliste | `member_id` |
| `MemberUnlisted` | `members:read` | Mitglied nicht mehr in der Mitgliederliste | `member_id` |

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
  "id": "01a2b00d-1216-7b9c-ad64-ab509edf147f",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-26T01:52:56.243+00:00",
  "delivery_id": "98de8f3f-127e-5ee7-856d-a3f93893904c",
  "created_at": "2026-12-26T01:52:57.700395+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2b00d-12da-78fd-83e4-07d9b3566012",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-26T01:52:56.348+00:00",
  "delivery_id": "4c003d4e-8c2c-5992-9fbb-9345c709fc36",
  "created_at": "2026-12-26T01:52:57.709479+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2b00d-131d-7244-afef-711af8f04b21",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe",
    "occurrence_id": "ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-26T01:52:56.544+00:00",
  "delivery_id": "975d1b5c-53d5-5ff4-bae4-ffecba70fe99",
  "created_at": "2026-12-26T01:52:57.715520+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2b00d-12da-7c9d-99f1-14f983510d0c",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe",
    "occurrence_id": "ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-26T01:52:56.348+00:00",
  "delivery_id": "a2fca182-a71f-59e7-9629-7c239750f185",
  "created_at": "2026-12-26T01:52:57.721781+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2b00d-139b-7371-8f82-c284ac62c442",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe",
    "previous": null,
    "member_id": "01a2b00d-098e-7cc8-abf4-321899fc211c",
    "occurrence_id": "ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T01:52:56.689+00:00",
  "delivery_id": "bba54b83-d1d3-5f72-9150-e3ccded9aaf9",
  "created_at": "2026-12-26T01:52:57.727805+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2b00d-1440-73ee-8830-1865339e7dd3",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2b00d-13ad-76a1-9c50-4eb6e12f1a57",
    "occurrence_id": "c86b626e-ce8d-5266-8dad-76ccc8369d9f"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T01:52:56.856+00:00",
  "delivery_id": "af04669f-26ae-5bb0-9241-54e4c4c311c5",
  "created_at": "2026-12-26T01:52:57.733607+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2b00d-1495-703a-8365-c2af78f363a5",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe",
    "occurrence_id": "ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-26T01:52:56.916+00:00",
  "delivery_id": "cd64725d-6ab6-586f-a04a-21566a3534d7",
  "created_at": "2026-12-26T01:52:57.739309+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2b00d-14db-7922-a9bf-e109971de3ac",
  "data": {
    "event_id": "01a2b00d-11af-77b4-a400-bd8eeed1aafe",
    "occurrence_id": "ba6f8be7-52a0-5e5c-be55-8803f2a6f2b3"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-26T01:52:56.986+00:00",
  "delivery_id": "b18df5a4-e49e-57b7-a126-d7d3b0413397",
  "created_at": "2026-12-26T01:52:57.744870+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2b00d-158f-74f9-9e5b-7369a9f27c15",
  "data": {
    "event_id": "01a2b00d-14dd-7b40-a7fd-c842c5106f35",
    "occurrence_id": "7fb00ece-00bd-5104-80ec-fd1b1b343824"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-26T01:52:57.161+00:00",
  "delivery_id": "fb5babd0-9869-5bfc-9934-b868151e9e0b",
  "created_at": "2026-12-26T01:52:57.750247+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2b00d-1641-7be8-9965-04f672e5c7a4",
  "data": {
    "event_id": "01a2b00d-1591-7e9d-a112-4433b2854c50"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-26T01:52:57.341+00:00",
  "delivery_id": "b1ba921a-e63f-5beb-8531-8624428e11a1",
  "created_at": "2026-12-26T01:52:57.755674+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2b00d-1650-7caa-b1ff-752433db4ba4",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2b00d-0997-7891-a5c1-42ab5dcacd39"
    ],
    "news_post_id": "01a2b00d-1643-739a-a5a9-f0f3a1c51ce2"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-26T01:52:57.418+00:00",
  "delivery_id": "fa49f22c-12a5-596e-a0d6-97b1e0cda8cd",
  "created_at": "2026-12-26T01:52:57.761119+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2b00d-1659-7874-8a23-3e22bc291657",
  "data": {
    "rudel_id": "01a2b00d-0997-7891-a5c1-42ab5dcacd39",
    "member_id": "01a2b00d-0993-77c1-867d-540b4580e402"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-26T01:52:57.429+00:00",
  "delivery_id": "368cb268-f012-5848-b496-9b4dbb508ab6",
  "created_at": "2026-12-26T01:52:57.766830+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2b00d-1664-7a79-8163-3e7b789abd03",
  "data": {
    "rudel_id": "01a2b00d-0997-7891-a5c1-42ab5dcacd39",
    "member_id": "01a2b00d-0993-77c1-867d-540b4580e402"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-26T01:52:57.442+00:00",
  "delivery_id": "e565ad79-c557-5afe-9d01-982d94626d07",
  "created_at": "2026-12-26T01:52:57.772010+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2b00d-1671-7e98-b9bb-5811a1173783",
  "data": {
    "rudel_id": "01a2b00d-0997-7891-a5c1-42ab5dcacd39",
    "member_id": "01a2b00d-0993-77c1-867d-540b4580e402"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-26T01:52:57.451+00:00",
  "delivery_id": "e8156fec-24e2-5768-b99d-b2aebcd4d18d",
  "created_at": "2026-12-26T01:52:57.777053+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2b00d-1687-7c3f-90b6-1b7546b70374",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2b00d-098e-7cc8-abf4-321899fc211c",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-26T01:52:57.477+00:00",
  "delivery_id": "28e0ef2a-1801-543b-9ce7-a30238ab45f7",
  "created_at": "2026-12-26T01:52:57.781637+00:00"
}
```

**Kim steht nicht mehr in der Mitgliederliste**

```json
{
  "id": "01a2b00d-168d-79ca-adda-08146bbd532e",
  "data": {
    "member_id": "01a2b00d-0993-77c1-867d-540b4580e402"
  },
  "type": "MemberUnlisted",
  "occurred_at": "2026-12-26T01:52:57.482+00:00",
  "delivery_id": "c4e3956c-2fad-55ce-88d1-f0dfda285d57",
  "created_at": "2026-12-26T01:52:57.786641+00:00"
}
```

**Kim steht in der Mitgliederliste**

```json
{
  "id": "01a2b00d-0994-7666-9773-ed2f3061f8b1",
  "data": {
    "member_id": "01a2b00d-0993-77c1-867d-540b4580e402"
  },
  "type": "MemberListed",
  "occurred_at": "2026-12-26T01:52:54.163+00:00",
  "delivery_id": "71b566df-c56f-55b9-900a-8ab796e39177",
  "created_at": "2026-12-26T01:52:57.791899+00:00"
}
```

<!-- Ende erzeugt -->
