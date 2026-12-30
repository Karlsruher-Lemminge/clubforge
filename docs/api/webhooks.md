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
X-Clubforge-Delivery: b63bb8aa-33c9-5f5f-988f-ac44680f0028
X-Clubforge-Signature: t=1798266835,v1=0b213b1765a6b328644633fb786c79671466d9e3874c9c0218360c4792fdbd5e

{"id":"01a2b10e-4c36-7dfe-a8d3-34a755d8399e","data":{"guests":0,"status":"going","event_id":"01a2b10e-4b2f-774d-8cd7-509e2d673a38","previous":null,"member_id":"01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d","occurrence_id":"1d697e58-7654-58e1-838e-e01cd4be662b"},"type":"CommitmentChanged","occurred_at":"2026-12-26T06:33:53.942+00:00","delivery_id":"b63bb8aa-33c9-5f5f-988f-ac44680f0028","created_at":"2026-12-26T06:33:55.053520+00:00"}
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
- Vor jedem Versuch prüft clubforge neu, ob Abo, Konto und Recht noch bestehen und das Ereignis noch abonniert ist. Sonst bricht es die
  Zustellung ab.
- Ist die Adresse [nicht erlaubt](#erlaubte-adressen), etwa weil der Name auf eine private Adresse zeigt, scheitert die Zustellung
  sofort, ohne Wiederholung.
- Ist das Modul **Integrationen** aus, entstehen keine Meldungen. Sie kommen auch nach dem Einschalten nicht nach.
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

Nur `https` auf Port 443, höchstens 1000 Zeichen, ohne Zugangsdaten und ohne `#`. Gesperrt sind

- `localhost`, Namen ohne Punkt, `.localhost`, `.local` und `.internal`,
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
  "id": "01a2b10e-4b52-75a4-a401-20a25d1e8227",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-26T06:33:53.718+00:00",
  "delivery_id": "e86a68a5-121a-5fe4-958a-a985089b1036",
  "created_at": "2026-12-26T06:33:54.980724+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2b10e-4baf-7025-bb5f-c4f81714ad8e",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-26T06:33:53.758+00:00",
  "delivery_id": "035755cc-d805-59c6-a9de-2ebc2faf3b62",
  "created_at": "2026-12-26T06:33:55.001949+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2b10e-4bd9-720c-9395-cce86e2359ff",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38",
    "occurrence_id": "1d697e58-7654-58e1-838e-e01cd4be662b"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-26T06:33:53.850+00:00",
  "delivery_id": "a9f6dce1-e282-5d85-ad7d-2bd4804da604",
  "created_at": "2026-12-26T06:33:55.016793+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2b10e-4bae-7041-82bf-0cef8a486ab2",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38",
    "occurrence_id": "1d697e58-7654-58e1-838e-e01cd4be662b"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-26T06:33:53.758+00:00",
  "delivery_id": "a9f3af7d-9bd1-5aba-be98-66c1526632c1",
  "created_at": "2026-12-26T06:33:55.033784+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2b10e-4c36-7dfe-a8d3-34a755d8399e",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38",
    "previous": null,
    "member_id": "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d",
    "occurrence_id": "1d697e58-7654-58e1-838e-e01cd4be662b"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T06:33:53.942+00:00",
  "delivery_id": "b63bb8aa-33c9-5f5f-988f-ac44680f0028",
  "created_at": "2026-12-26T06:33:55.053520+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2b10e-4caf-762a-a380-318c9483c048",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2b10e-4c48-73ce-b72b-712e89c4d939",
    "occurrence_id": "59a0621a-d2e5-53ed-924f-52bf91ae0948"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T06:33:54.072+00:00",
  "delivery_id": "7d112c84-969a-515f-a816-62f40c4f538b",
  "created_at": "2026-12-26T06:33:55.076245+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2b10e-4cdc-7e9f-a24e-fccda4093661",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38",
    "occurrence_id": "1d697e58-7654-58e1-838e-e01cd4be662b"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-26T06:33:54.113+00:00",
  "delivery_id": "738d3103-71a8-5e5a-b7ee-2fb8c1917335",
  "created_at": "2026-12-26T06:33:55.098990+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2b10e-4d09-73ac-bf58-2418f97e6c8a",
  "data": {
    "event_id": "01a2b10e-4b2f-774d-8cd7-509e2d673a38",
    "occurrence_id": "1d697e58-7654-58e1-838e-e01cd4be662b"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-26T06:33:54.153+00:00",
  "delivery_id": "3b70e41c-6d77-5fd0-9e00-620b161f736e",
  "created_at": "2026-12-26T06:33:55.119739+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2b10e-4de5-7e92-b5ec-c0dc25515aa8",
  "data": {
    "event_id": "01a2b10e-4d0f-7bb2-b34d-0c49ca3a366f",
    "occurrence_id": "fe1d0fc6-3a9d-5b22-9a0a-087a4f2a2f24"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-26T06:33:54.321+00:00",
  "delivery_id": "7e7ad0e7-fe56-5462-8e52-b7b01fa5c15f",
  "created_at": "2026-12-26T06:33:55.140632+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2b10e-4e93-77b4-a028-7e0365c6be1c",
  "data": {
    "event_id": "01a2b10e-4df0-7713-b1cf-6aeb0b1908b3"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-26T06:33:54.544+00:00",
  "delivery_id": "c90182c0-e035-5e1a-8d2f-031a8e36ae2d",
  "created_at": "2026-12-26T06:33:55.182409+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2b10e-4eae-7c4a-9140-a207dee1c8dd",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82"
    ],
    "news_post_id": "01a2b10e-4e97-7f2d-9cb0-4381e28c508b"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-26T06:33:54.592+00:00",
  "delivery_id": "0769b3d8-5d09-5201-a644-8aaa86f76b11",
  "created_at": "2026-12-26T06:33:55.272928+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2b10e-4ec4-7e2c-add5-f4875a1d36a3",
  "data": {
    "rudel_id": "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82",
    "member_id": "01a2b10e-2adb-7d21-b2fa-ce5ebd20e679"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-26T06:33:54.621+00:00",
  "delivery_id": "fab934c9-e789-5fd5-9f01-3c9b783ba7e3",
  "created_at": "2026-12-26T06:33:55.316928+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2b10e-4ed7-78aa-81e4-44dfb6277a59",
  "data": {
    "rudel_id": "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82",
    "member_id": "01a2b10e-2adb-7d21-b2fa-ce5ebd20e679"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-26T06:33:54.643+00:00",
  "delivery_id": "a12127e2-0fbb-56fd-892c-a38ddf6273dd",
  "created_at": "2026-12-26T06:33:55.354307+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2b10e-4ef6-7761-827a-1ee4d33d04a9",
  "data": {
    "rudel_id": "01a2b10e-2b52-73a4-9cdf-f7b8973d7d82",
    "member_id": "01a2b10e-2adb-7d21-b2fa-ce5ebd20e679"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-26T06:33:54.667+00:00",
  "delivery_id": "353a6e78-7679-50f8-8eff-d18a4a65c4b3",
  "created_at": "2026-12-26T06:33:55.390868+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2b10e-4f25-7a6c-b0a0-58aa5b02cee5",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2b10e-2a5e-75ec-a4a2-afbd708b0e5d",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-26T06:33:54.721+00:00",
  "delivery_id": "b4083074-f88e-5897-b213-4e046c0a8676",
  "created_at": "2026-12-26T06:33:55.430561+00:00"
}
```

**Kim steht nicht mehr in der Mitgliederliste**

```json
{
  "id": "01a2b10e-4f3d-74fe-9125-81fb9cf522fa",
  "data": {
    "member_id": "01a2b10e-2adb-7d21-b2fa-ce5ebd20e679"
  },
  "type": "MemberUnlisted",
  "occurred_at": "2026-12-26T06:33:54.736+00:00",
  "delivery_id": "4187b0d3-4a80-52fd-a892-13590ad62128",
  "created_at": "2026-12-26T06:33:55.476245+00:00"
}
```

**Kim steht in der Mitgliederliste**

```json
{
  "id": "01a2b10e-2ae1-7f5a-acb8-9ce30f74ba5f",
  "data": {
    "member_id": "01a2b10e-2adb-7d21-b2fa-ce5ebd20e679"
  },
  "type": "MemberListed",
  "occurred_at": "2026-12-26T06:33:45.436+00:00",
  "delivery_id": "e176ec20-ef77-50d3-b4f8-30971414a346",
  "created_at": "2026-12-26T06:33:55.503274+00:00"
}
```

<!-- Ende erzeugt -->
