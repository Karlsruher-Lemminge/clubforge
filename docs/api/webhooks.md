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
X-Clubforge-Delivery: e9b1ca37-0f6f-5246-80d1-a401ee96d8e8
X-Clubforge-Signature: t=1798256421,v1=bff8902bfa541c67644b6054a7b6f41fe03bd0f5e6d8898e131a4427b4e8a03b

{"id":"01a2b06f-6719-7c28-b371-dc2cdf7a9625","data":{"guests":0,"status":"going","event_id":"01a2b06f-66a8-7999-89ff-f935a0622ef0","previous":null,"member_id":"01a2b06f-623f-7416-a0be-b867d0ae199b","occurrence_id":"c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"},"type":"CommitmentChanged","occurred_at":"2026-12-26T03:40:20.623+00:00","delivery_id":"e9b1ca37-0f6f-5246-80d1-a401ee96d8e8","created_at":"2026-12-26T03:40:21.082473+00:00"}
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
  "id": "01a2b06f-66be-7043-95a6-2259e30e29a4",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0"
  },
  "type": "EventCreated",
  "occurred_at": "2026-12-26T03:40:20.525+00:00",
  "delivery_id": "b3469912-69ad-5424-8947-1a55b65b0832",
  "created_at": "2026-12-26T03:40:21.051189+00:00"
}
```

**Termin oder Serie geändert**

```json
{
  "id": "01a2b06f-66e2-7785-bd84-21a79eb926d0",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0"
  },
  "type": "EventUpdated",
  "occurred_at": "2026-12-26T03:40:20.549+00:00",
  "delivery_id": "578f102d-26cb-5da1-a534-c1e321d62966",
  "created_at": "2026-12-26T03:40:21.060190+00:00"
}
```

**Einzeltermin geändert**

```json
{
  "id": "01a2b06f-66f2-7842-9a8c-a0d2e5a6ea43",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0",
    "occurrence_id": "c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"
  },
  "type": "OccurrenceChanged",
  "occurred_at": "2026-12-26T03:40:20.585+00:00",
  "delivery_id": "627332ae-c6c4-5b28-af49-b1cd647f2dd3",
  "created_at": "2026-12-26T03:40:21.068053+00:00"
}
```

**Einzeltermin verschoben**

```json
{
  "id": "01a2b06f-66e1-7b2f-bcdd-e339ace65bfe",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0",
    "occurrence_id": "c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"
  },
  "type": "OccurrenceRescheduled",
  "occurred_at": "2026-12-26T03:40:20.549+00:00",
  "delivery_id": "ab6a7491-a298-53d6-a94c-ec6495681222",
  "created_at": "2026-12-26T03:40:21.075374+00:00"
}
```

**Zusage, mit Person**

```json
{
  "id": "01a2b06f-6719-7c28-b371-dc2cdf7a9625",
  "data": {
    "guests": 0,
    "status": "going",
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0",
    "previous": null,
    "member_id": "01a2b06f-623f-7416-a0be-b867d0ae199b",
    "occurrence_id": "c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T03:40:20.623+00:00",
  "delivery_id": "e9b1ca37-0f6f-5246-80d1-a401ee96d8e8",
  "created_at": "2026-12-26T03:40:21.082473+00:00"
}
```

**Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen**

```json
{
  "id": "01a2b06f-6740-7eec-bcc0-85b83129d5e0",
  "data": {
    "counts": {
      "going": 0,
      "maybe": 1,
      "guests": 0,
      "waitlist": 0
    },
    "event_id": "01a2b06f-671f-7f99-9183-a05cf377d695",
    "occurrence_id": "43e4dc2d-8549-5abb-a8ad-74bf32bb8d14"
  },
  "type": "CommitmentChanged",
  "occurred_at": "2026-12-26T03:40:20.663+00:00",
  "delivery_id": "77ecedab-8733-51ac-a43b-e4e97deb4466",
  "created_at": "2026-12-26T03:40:21.089325+00:00"
}
```

**Einzeltermin abgesagt**

```json
{
  "id": "01a2b06f-6753-7f07-b09b-40d8775c34be",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0",
    "occurrence_id": "c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"
  },
  "type": "OccurrenceCancelled",
  "occurred_at": "2026-12-26T03:40:20.681+00:00",
  "delivery_id": "48dd125c-2855-5cbb-8043-bc753b73593d",
  "created_at": "2026-12-26T03:40:21.095887+00:00"
}
```

**Absage zurückgenommen**

```json
{
  "id": "01a2b06f-6764-7e26-ba05-cb94007e11e1",
  "data": {
    "event_id": "01a2b06f-66a8-7999-89ff-f935a0622ef0",
    "occurrence_id": "c5594a56-7af2-5c5f-ad3b-6a3d64ab8755"
  },
  "type": "OccurrenceUncancelled",
  "occurred_at": "2026-12-26T03:40:20.698+00:00",
  "delivery_id": "c10de171-f471-5fe8-a3aa-4893dd0fe502",
  "created_at": "2026-12-26T03:40:21.102826+00:00"
}
```

**Einzeltermin gelöscht**

```json
{
  "id": "01a2b06f-678a-728d-9cb8-944170c962af",
  "data": {
    "event_id": "01a2b06f-6766-7af8-9c3a-e0471ea8cd55",
    "occurrence_id": "4e0cfa22-ce66-5b2e-86f1-1cf13fb7876b"
  },
  "type": "OccurrenceDeleted",
  "occurred_at": "2026-12-26T03:40:20.734+00:00",
  "delivery_id": "3beb80cf-206b-5c5e-89d3-46dc752f25c1",
  "created_at": "2026-12-26T03:40:21.108433+00:00"
}
```

**Termin oder Serie gelöscht**

```json
{
  "id": "01a2b06f-67af-7912-9cae-c92f2284a564",
  "data": {
    "event_id": "01a2b06f-678c-7fdc-8869-150bb27c8df5"
  },
  "type": "EventDeleted",
  "occurred_at": "2026-12-26T03:40:20.773+00:00",
  "delivery_id": "310036b5-9a5c-5477-a5ca-fe829e410c5c",
  "created_at": "2026-12-26T03:40:21.114276+00:00"
}
```

**Neuigkeit veröffentlicht**

```json
{
  "id": "01a2b06f-67ba-70af-ac46-38891c48ceb4",
  "data": {
    "audience": "rudel",
    "rudel_ids": [
      "01a2b06f-624a-74d0-8355-52aa5186e6a4"
    ],
    "news_post_id": "01a2b06f-67b2-72e0-a763-658fa11ab9f4"
  },
  "type": "NewsPublished",
  "occurred_at": "2026-12-26T03:40:20.790+00:00",
  "delivery_id": "a5c68dda-5efc-509f-bb82-d2766419c96f",
  "created_at": "2026-12-26T03:40:21.119506+00:00"
}
```

**Kim tritt der Gruppe bei**

```json
{
  "id": "01a2b06f-67c3-76e9-b9a2-490d6f1b396a",
  "data": {
    "rudel_id": "01a2b06f-624a-74d0-8355-52aa5186e6a4",
    "member_id": "01a2b06f-6245-7695-bd23-387661536798"
  },
  "type": "RudelMemberJoined",
  "occurred_at": "2026-12-26T03:40:20.801+00:00",
  "delivery_id": "c25ff2cb-ce98-5f51-aa7f-aa3aa5f3bde2",
  "created_at": "2026-12-26T03:40:21.125407+00:00"
}
```

**Kim verlässt die Gruppe**

```json
{
  "id": "01a2b06f-67cc-7612-bc25-b51a61c3d1a8",
  "data": {
    "rudel_id": "01a2b06f-624a-74d0-8355-52aa5186e6a4",
    "member_id": "01a2b06f-6245-7695-bd23-387661536798"
  },
  "type": "RudelMemberLeft",
  "occurred_at": "2026-12-26T03:40:20.810+00:00",
  "delivery_id": "3f705622-e019-52f7-871f-2cfa1e88851f",
  "created_at": "2026-12-26T03:40:21.130506+00:00"
}
```

**Paula nimmt Kim auf**

```json
{
  "id": "01a2b06f-67d4-7588-9024-2bebc3a4b644",
  "data": {
    "rudel_id": "01a2b06f-624a-74d0-8355-52aa5186e6a4",
    "member_id": "01a2b06f-6245-7695-bd23-387661536798"
  },
  "type": "RudelMemberAdded",
  "occurred_at": "2026-12-26T03:40:20.818+00:00",
  "delivery_id": "5c8fac0c-7eee-5a1d-a253-01fcbfee20c2",
  "created_at": "2026-12-26T03:40:21.135123+00:00"
}
```

**Otto drückt den Knopf in der Karte**

```json
{
  "id": "01a2b06f-67e3-7081-b17c-08b16a6e5f5a",
  "data": {
    "key": "heute",
    "type": "ui.card",
    "action": "kommt",
    "owner_id": null,
    "member_id": "01a2b06f-623f-7416-a0be-b867d0ae199b",
    "namespace": "hallenplan",
    "record_id": "c279f931-8efa-5de5-9dfc-a10e054305a0",
    "owner_type": "club"
  },
  "type": "ExtensionAction",
  "occurred_at": "2026-12-26T03:40:20.833+00:00",
  "delivery_id": "c291b62e-b47d-5c9b-94a7-558ca8fc4abc",
  "created_at": "2026-12-26T03:40:21.139762+00:00"
}
```

**Kim steht nicht mehr in der Mitgliederliste**

```json
{
  "id": "01a2b06f-67e8-7ba4-ac9d-e0e82f2d4583",
  "data": {
    "member_id": "01a2b06f-6245-7695-bd23-387661536798"
  },
  "type": "MemberUnlisted",
  "occurred_at": "2026-12-26T03:40:20.838+00:00",
  "delivery_id": "491f66aa-e9a5-5aa8-bfc2-2df8d5057f92",
  "created_at": "2026-12-26T03:40:21.144204+00:00"
}
```

**Kim steht in der Mitgliederliste**

```json
{
  "id": "01a2b06f-6247-7c77-a238-e7e40af86d66",
  "data": {
    "member_id": "01a2b06f-6245-7695-bd23-387661536798"
  },
  "type": "MemberListed",
  "occurred_at": "2026-12-26T03:40:19.397+00:00",
  "delivery_id": "7d6bb17e-944a-5c07-b640-7a415709c5b0",
  "created_at": "2026-12-26T03:40:21.149027+00:00"
}
```

<!-- Ende erzeugt -->
