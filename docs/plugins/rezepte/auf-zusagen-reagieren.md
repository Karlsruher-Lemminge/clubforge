# Der Dienst reagiert auf Zusagen

**Ergebnis:** Sagt jemand zu oder ab, steht kurz danach im Termin, wie viele Plätze noch frei sind.

**Grundlage:** [Vorlage `dienst`](../../../plugins/vorlagen/dienst). Du brauchst `clubforge_api.py`, `ed25519.py` und `dienst.py`, dazu eine
[öffentliche https-Adresse](../schnellstart/dienst.md#mit-öffentlicher-adresse) oder den Dienst als [Container neben clubforge](../betrieb.md#dienst-neben-clubforge).

Datei `clubforge-plugin.json`, ohne ZIP hochladen:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "freie-plaetze",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Freie Plätze" },
  "description": { "de": "Zeigt im Termin, wie viele Plätze noch frei sind." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["events:read"],
  "service": { "mode": "external" },
  "webhooks": ["CommitmentChanged"]
}
```

Datei `plaetze.py`, neben `dienst.py`:

```python plaetze.py
import json
import os
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from urllib.parse import quote

import clubforge_api as cf
from dienst import Handler


def capacity(occurrence: str) -> int | None:
    """Platzgrenze des Termins; None: keine, oder er liegt nicht in den nächsten 60 Tagen"""
    now = datetime.now(timezone.utc)
    end = now + timedelta(days=60)
    found = cf.api("GET", f"/events?from={quote(now.isoformat())}&to={quote(end.isoformat())}")["occurrences"]
    return next((o["capacity"] for o in found if o["id"] == occurrence), None)


def handle(event: dict) -> None:
    if event["type"] != "CommitmentChanged":
        return
    occurrence, counts = event["data"]["occurrence_id"], event["data"]["counts"]
    limit = capacity(occurrence)
    if limit is None:
        return
    free = max(0, limit - counts["going"] - counts["guests"])
    cf.api("PUT", f"/ext/freie-plaetze/ui.section/{occurrence}", {
        "owner_type": "occurrence", "owner_id": occurrence,
        "data": {"v": 1, "title": "Freie Plätze", "metrics": [
            {"label": "frei", "value": str(free)}, {"label": "Warteliste", "value": str(counts["waitlist"])}]}})


class Plaetze(Handler):
    def do_GET(self) -> None:  # noqa: N802
        self.answer(404)

    do_PUT = do_GET

    def do_POST(self) -> None:  # noqa: N802
        raw = self.body()
        if self.path != "/webhook" or raw is None or \
                not cf.webhook_ok(self.headers.get("X-Clubforge-Signature", ""), raw):
            return self.answer(401)
        handle(json.loads(raw))
        self.answer(204)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "8080"))), Plaetze).serve_forever()
```

## Was du wissen musst

- Der Dienst erfährt **nicht, wer** zu- oder abgesagt hat, nur `occurrence_id`, `event_id` und die Zahlen in `counts`.
- Der Abschnitt hängt am Termin (`owner_type: occurrence`). Ihn sieht nur, wer den Termin sieht. Schreibst du dieselben Zahlen auf eine Karte für den ganzen
  Verein, nimm nur Termine mit leerem `rudel_ids` ([warum](../datenschutz.md#nicht-mehr-zeigen-als-die-app)).
- Sehen nur Verantwortliche die Teilnehmerliste eines Termins, kommt gar kein Ereignis.
- Ereignisse können mehrfach und in anderer Reihenfolge ankommen. Hier schadet das kaum: Derselbe Schlüssel ersetzt den Abschnitt. Wer
  es ganz genau braucht, holt die Zahlen frisch über `GET /events`, statt `counts` zu nehmen.
- Antworte binnen 15 Sekunden mit einem Status 2xx. Sonst versucht clubforge es bis zu sechsmal wieder und schaltet die Ereignisse
  nach 20 Fehlversuchen in Folge ab. Dauert deine Arbeit länger, erledige sie nach der Antwort.
- Bei Beschränkung auf Gruppen darf der Dienst nur an deren Terminen etwas anzeigen, sonst antwortet clubforge mit `invalid_owner`.
