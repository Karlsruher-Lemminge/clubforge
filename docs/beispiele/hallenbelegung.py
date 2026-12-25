#!/usr/bin/env python3
"""Beispiel: Hallenbelegung als Karte auf der Startseite (docs/api/integration.md). Fiktive Daten, nur Standardbibliothek.

Vorbereitung unter Verwaltung › Integrationen: Dienstkonto „Hallenbelegung“ mit dem Recht `ext:write:halle` anlegen, Token
erzeugen. Für den Knopf zusätzlich ein Webhook-Abo auf „Knopf in einem eigenen Anzeige-Baustein gedrückt“ an die
öffentliche https-Adresse, unter der `empfang` läuft (z. B. hinter einem Reverse-Proxy).

    export CLUBFORGE_URL=https://app.example.org CLUBFORGE_TOKEN=cfi_...
    python3 hallenbelegung.py karte                # Karte schreiben oder aktualisieren (z. B. per cron alle 15 min)
    python3 hallenbelegung.py loeschen             # Karte entfernen
    WHSEC=whsec_... python3 hallenbelegung.py empfang 8080   # Knopfdrücke annehmen (Signatur wird geprüft)
"""

import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer

NAMESPACE = os.environ.get("NAMESPACE", "halle")

# Fiktive Belegung; in echt käme das aus dem Buchungssystem der Halle
BELEGUNG = [
    ("Halle 1", "frei ab 18:00"),
    ("Halle 2", "Schwimmen bis 20:00"),
    ("Kraftraum", "frei"),
]


def api(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"{os.environ['CLUBFORGE_URL'].rstrip('/')}/api/v1/integration{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {os.environ['CLUBFORGE_TOKEN']}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path}: {e.code} {e.read().decode(errors='replace')}")


def karte() -> None:
    frei = sum(1 for _, s in BELEGUNG if s.startswith("frei"))
    data = {
        "v": 1,
        "title": "Hallenbelegung heute",
        "text": f"Stand {datetime.now():%H:%M} Uhr. **Bitte Hallenschuhe mitbringen.**",
        "metrics": [{"label": "Frei", "value": str(frei)}, {"label": "Belegt", "value": str(len(BELEGUNG) - frei)}],
        "items": [{"label": name, "value": stand} for name, stand in BELEGUNG],
        "link": {"label": "Ganzer Plan", "url": "https://halle.example.org/plan"},
        "button": {"label": "Ich komme heute", "action": "kommt"},
        "order": 10,
    }
    r = api("PUT", f"/ext/{NAMESPACE}/ui.card/heute", {"owner_type": "club", "data": data})
    print("Karte geschrieben:", r["id"])


def loeschen() -> None:
    print(api("DELETE", f"/ext/{NAMESPACE}/ui.card/heute"))


def verify(secret: str, header: str, body: bytes, tolerance: int = 300) -> bool:
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t = int(parts["t"])
    except (ValueError, KeyError):
        return False
    if abs(time.time() - t) > tolerance:
        return False
    mac = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, parts.get("v1", ""))


class Empfang(BaseHTTPRequestHandler):
    seen: set[str] = set()

    def do_POST(self):  # noqa: N802
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not verify(os.environ["WHSEC"], self.headers.get("X-Clubforge-Signature", ""), body):
            self.send_response(401)
            self.end_headers()
            return
        delivery = self.headers.get("X-Clubforge-Delivery", "")
        if delivery not in self.seen:  # Wiederholungen derselben Zustellung nur einmal zählen
            self.seen.add(delivery)
            ev = json.loads(body)
            if ev["type"] == "ExtensionAction" and ev["data"]["action"] == "kommt":
                print(f"Mitglied {ev['data']['member_id']} kommt heute in die Halle")
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "karte"
    if cmd == "karte":
        karte()
    elif cmd == "loeschen":
        loeschen()
    elif cmd == "empfang":
        HTTPServer(("127.0.0.1", int(sys.argv[2]) if len(sys.argv) > 2 else 8080), Empfang).serve_forever()
    else:
        sys.exit(__doc__)
