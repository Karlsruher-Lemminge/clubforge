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
X-Clubforge-Delivery: 7844a981-19c3-522a-9885-436080dd6774
X-Clubforge-Signature: t=1798254027,v1=20eab1af0a58d0de566f0ed3fa86803ce5a2ed4cddd9ff231bab65d9bc0ca57b

{"id":"01a2b04a-dc17-7810-8900-0c229042b86a","data":{"guests":0,"status":"going","event_id":"01a2b04a-d9f6-7a4e-9e48-32b755788dca","previous":null,"member_id":"01a2b04a-cf94-7567-adb9-8aa988abb61d","occurrence_id":"736b5f01-7f91-5eb8-846f-d2b570e19dfd"},"type":"CommitmentChanged","occurred_at":"2026-12-26T03:00:25.708+00:00","delivery_id":"7844a981-19c3-522a-9885-436080dd6774","created_at":"2026-12-26T03:00:27.121925+00:00"}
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
  "id": "01a2b04a-da66-738c-bc77-62ef8cd5f419",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-26T03:00:25.210+00:00",
  "delivery_id": "ccf62cf7-da4e-5506-b689-27d3f20fafbe",
  "created_at": "2026-12-26T03:00:27.054565+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2b04a-db41-7c59-95db-ac3b180cec7b",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-26T03:00:25.326+00:00",
  "delivery_id": "72d96f14-e794-5252-a1a7-69e277b8affd",
  "created_at": "2026-12-26T03:00:27.076873+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2b04a-db98-7b4e-87b9-35a00d427d9f",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca",
    "occurrence_id": "736b5f01-7f91-5eb8-846f-d2b570e19dfd"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-26T03:00:25.549+00:00",
  "delivery_id": "400d7bad-fc32-5a6c-bf08-9491028e8df0",
  "created_at": "2026-12-26T03:00:27.090879+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2b04a-db40-7817-b401-9cabe266df5a",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca",
    "occurrence_id": "736b5f01-7f91-5eb8-846f-d2b570e19dfd"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-26T03:00:25.326+00:00",
  "delivery_id": "3907a63b-e7c8-5007-b32e-92a81f8b39ea",
  "created_at": "2026-12-26T03:00:27.104242+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2b04a-dc17-7810-8900-0c229042b86a",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca",
    "previous": null,
    "member_id": "01a2b04a-cf94-7567-adb9-8aa988abb61d",
    "occurrence_id": "736b5f01-7f91-5eb8-846f-d2b570e19dfd"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T03:00:25.708+00:00",
  "delivery_id": "7844a981-19c3-522a-9885-436080dd6774",
  "created_at": "2026-12-26T03:00:27.121925+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2b04a-dcda-73ee-9145-86cc2a60dea6",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2b04a-dc2b-79e0-989d-21d328d9190c",
    "occurrence_id": "23ce99c8-e8de-59b2-aab8-7d026ea85752"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T03:00:25.890+00:00",
  "delivery_id": "005f2638-33f1-538c-bc9b-3ea01e9c3571",
  "created_at": "2026-12-26T03:00:27.140103+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2b04a-dd49-7708-9d7d-9700bcfc071a",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca",
    "occurrence_id": "736b5f01-7f91-5eb8-846f-d2b570e19dfd"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-26T03:00:25.973+00:00",
  "delivery_id": "7ac1d3bc-2c79-5fb8-ab12-547c97f8e0bb",
  "created_at": "2026-12-26T03:00:27.154935+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2b04a-dd9e-7ce9-adc5-8198f0b40aea",
  "data": {
    "event_id": "01a2b04a-d9f6-7a4e-9e48-32b755788dca",
    "occurrence_id": "736b5f01-7f91-5eb8-846f-d2b570e19dfd"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-26T03:00:26.064+00:00",
  "delivery_id": "96f408d3-f312-5c0c-9a16-1d6aa53b1ade",
  "created_at": "2026-12-26T03:00:27.165920+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2b04a-df63-7701-bf4b-86b16e92bbd7",
  "data": {
    "event_id": "01a2b04a-dda2-7676-8aad-d4b46a2f6c07",
    "occurrence_id": "072b91bd-8744-506c-a17d-13b777946892"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-26T03:00:26.524+00:00",
  "delivery_id": "2284e54c-1e56-5317-899a-35f29aebc729",
  "created_at": "2026-12-26T03:00:27.238946+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2b04a-e012-7cf6-953b-72d111c86469",
  "data": {
    "event_id": "01a2b04a-df66-7cea-b9ae-37a4bac9b8a8"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-26T03:00:26.710+00:00",
  "delivery_id": "0ac97a58-b92f-5a6a-93b7-41bdc7c24310",
  "created_at": "2026-12-26T03:00:27.248481+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2b04a-e01d-73c3-80c4-9993a21e1adc",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2b04a-cfa1-7beb-9339-ca0c4c40eaf7"
    ],
    "news_post_id": "01a2b04a-e015-739d-bbef-cf5a81023857"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-26T03:00:26.777+00:00",
  "delivery_id": "903620d2-2213-51b9-8634-280803b8cf82",
  "created_at": "2026-12-26T03:00:27.256359+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2b04a-e026-7fe6-b720-29e400686793",
  "data": {
    "rudel_id": "01a2b04a-cfa1-7beb-9339-ca0c4c40eaf7",
    "member_id": "01a2b04a-cf9b-7e1a-86b2-48af7232e08d"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-26T03:00:26.788+00:00",
  "delivery_id": "47405ce4-c995-5299-970e-4c9732d3cd50",
  "created_at": "2026-12-26T03:00:27.265344+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2b04a-e030-7d57-9ec2-155dbf3ebe2c",
  "data": {
    "rudel_id": "01a2b04a-cfa1-7beb-9339-ca0c4c40eaf7",
    "member_id": "01a2b04a-cf9b-7e1a-86b2-48af7232e08d"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-26T03:00:26.798+00:00",
  "delivery_id": "8819a156-47ed-5d93-b853-ff7a2d4dc063",
  "created_at": "2026-12-26T03:00:27.274407+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2b04a-e039-761a-80fe-6da7f11d1744",
  "data": {
    "rudel_id": "01a2b04a-cfa1-7beb-9339-ca0c4c40eaf7",
    "member_id": "01a2b04a-cf9b-7e1a-86b2-48af7232e08d"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-26T03:00:26.806+00:00",
  "delivery_id": "53441bff-f693-526b-8966-c0352e78592a",
  "created_at": "2026-12-26T03:00:27.282656+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2b04a-e04c-77be-8f1d-68b55c92a8c5",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2b04a-cf94-7567-adb9-8aa988abb61d",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-26T03:00:26.827+00:00",
  "delivery_id": "95f55fdc-09dc-5341-9e12-b57bc111ddbd",
  "created_at": "2026-12-26T03:00:27.290167+00:00"
}
```

**Kim steht nicht mehr in der Mitgliederliste**

```json
{
  "id": "01a2b04a-e052-7f02-95d8-166083617892",
  "data": {
    "member_id": "01a2b04a-cf9b-7e1a-86b2-48af7232e08d"
  },
  "type": "MemberUnlisted",
  "occurred_at": "2026-12-26T03:00:26.832+00:00",
  "delivery_id": "aa7b7ded-9aea-5ede-9867-fdcd87cfc08b",
  "created_at": "2026-12-26T03:00:27.299017+00:00"
}
```

**Kim steht in der Mitgliederliste**

```json
{
  "id": "01a2b04a-cf9d-7587-b609-3086198d5638",
  "data": {
    "member_id": "01a2b04a-cf9b-7e1a-86b2-48af7232e08d"
  },
  "type": "MemberListed",
  "occurred_at": "2026-12-26T03:00:22.555+00:00",
  "delivery_id": "94cba35e-22cc-5048-8af0-3d24e88cd6c6",
  "created_at": "2026-12-26T03:00:27.306644+00:00"
}
```

<!-- Ende erzeugt -->
