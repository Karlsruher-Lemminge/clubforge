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
from http.server import BaseHTTPRequestHandler, HTTPServer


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
    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not verify(os.environ["WHSEC"], self.headers.get("X-Clubforge-Signature", ""), body):
            return self.answer(401)
        event = json.loads(body)
        with sqlite3.connect("zustellungen.db") as db:  # scheitert `handle`, bleibt die ID ungespeichert
            db.execute("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at REAL)")
            db.execute("DELETE FROM seen WHERE at < ?", (time.time() - 30 * 86400,))
            if db.execute("INSERT OR IGNORE INTO seen VALUES (?, ?)", (event["id"], time.time())).rowcount:
                handle(event)
        self.answer(204)

    def answer(self, status: int) -> None:
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(sys.argv[1])), Receiver).serve_forever()
