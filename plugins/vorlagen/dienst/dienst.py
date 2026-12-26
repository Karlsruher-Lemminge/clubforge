#!/usr/bin/env python3
"""Dienst zum Plugin „Merkzettel“: Vorlage für einen eigenen Dienst, nur mit der Python-Standardbibliothek (ab 3.10).

    python3 dienst.py karte     Karte „Nächste Termine“ einmal schreiben und fertig
    python3 dienst.py start     dauerhaft laufen, auf 127.0.0.1:8080 (anderer Port: PORT=…)

Zugang aus der Umgebung: CLUBFORGE_URL, CLUBFORGE_TOKEN, für `start` auch CLUBFORGE_SECRET. Die Merkzettel stehen in
merkzettel.db (anderer Ort: DATENBANK=…). Vor den Dienst gehört ein Webserver, der https spricht; als Container neben
clubforge (Dockerfile) nicht."""

import json
import os
import sqlite3
import sys
import threading
import time
import traceback
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

import clubforge_api as cf

SLUG = "merkzettel"  # die `id` aus dem Manifest
DATABASE = os.environ.get("DATENBANK") or os.path.join(os.environ.get("DATA_DIR", ""), "merkzettel.db")
PAGE = ("/zettel", "/api/zettel")  # als Container neben clubforge kommen die Aufrufe der Seite unter /api an
MAX_BODY = 100_000
# Sekunden. `occurred_at` ist der Beginn des Widerrufs, wirksam ist er einen Moment später. Ein Token von dazwischen hat
# noch die alte Zustimmung, sein `iat` liegt aber schon danach
MARGIN = 5
EVERYONE = "*"  # Widerruf für alle; die Kennung einer Person sieht nie so aus
card_due = threading.Event()  # die Karte ist veraltet


# ---------------------------------------------------------------- Karte unter „Verein“


def day(iso: str) -> str:
    """Tag in der Zeitzone dieses Rechners; clubforge schickt UTC mit `Z`, das Python 3.10 noch nicht liest"""
    return f"{datetime.fromisoformat(iso.replace('Z', '+00:00')).astimezone():%d.%m.}"


def write_card() -> None:
    settings = cf.api("GET", "/plugin")["settings"]
    now = datetime.now(timezone.utc)
    end = now + timedelta(days=min(max(settings["tage"] or 14, 1), 365))
    found = cf.api("GET", f"/events?from={quote(now.isoformat())}&to={quote(end.isoformat())}")["occurrences"]
    # Nur Termine für alle: clubforge nennt dem Dienst auch die einzelner Gruppen (`rudel_ids`). Eine Karte am ganzen
    # Verein sehen alle, auch wer nicht in der Gruppe ist und den Termin in der App nicht findet
    public = [o for o in found if not o["cancelled_at"] and not o["rudel_ids"]]
    coming = sorted(public, key=lambda o: o["start_at"])[:5]
    items = [{"label": o["title"][:80], "value": f"{day(o['start_at'])}, {o['going']} dabei"} for o in coming]
    cf.api("PUT", f"/ext/{SLUG}/ui.card/termine", {"owner_type": "club", "data": {
        "v": 1, "title": "Nächste Termine", "items": items, **({} if items else {"text": "Gerade steht nichts an."}),
        "link": {"label": "Mein Merkzettel", "url": f"{cf.URL}/erweiterung/{SLUG}/start"}}})


def keep_card_fresh() -> None:
    """Schreibt die Karte nach Änderungen neu, höchstens alle 10 Sekunden, sonst stündlich. Viele Zusagen auf einmal
    werden so ein einziger Aufruf; clubforge erlaubt 120 Anfragen je Minute."""
    while True:
        card_due.clear()
        try:
            drop_old_marks()
            write_card()
        except Exception:  # der Dienst läuft weiter, der nächste Versuch kommt
            traceback.print_exc()
        time.sleep(10)
        card_due.wait(3600)


# ---------------------------------------------------------------- Merkzettel je Person


def update_database() -> None:
    """Eine merkzettel.db aus einer älteren Fassung kennt `ausgestellt` nicht. Mit 0 gilt ein alter Zettel als älter als
    jeder Widerruf und wird mit dem nächsten gelöscht."""
    with closing(database()) as db, db:
        if "ausgestellt" not in [column[1] for column in db.execute("PRAGMA table_info(zettel)")]:
            db.execute("ALTER TABLE zettel ADD COLUMN ausgestellt REAL NOT NULL DEFAULT 0")


def database() -> sqlite3.Connection:
    db = sqlite3.connect(DATABASE, timeout=10)
    # `ausgestellt`: `iat` des Tokens, mit dem gespeichert wurde; `bis`: Zeitpunkt des Widerrufs plus `MARGIN`. Beides
    # von clubforge, damit es nicht darauf ankommt, wie genau die Uhr dieses Rechners geht
    db.execute("CREATE TABLE IF NOT EXISTS zettel (person TEXT PRIMARY KEY, text TEXT NOT NULL, ausgestellt REAL)")
    db.execute("CREATE TABLE IF NOT EXISTS widerruf (person TEXT PRIMARY KEY, bis REAL)")
    return db


def read_note(person: str) -> str:
    with closing(database()) as db:
        row = db.execute("SELECT text FROM zettel WHERE person = ?", (person,)).fetchone()
        return row[0] if row else ""


def write_note(person: str, text: str, issued: float) -> bool:
    """False: Das Token stammt von vor dem Widerruf oder kurz danach. Es gilt bis zu fünf Minuten, speichert aber nichts"""
    with closing(database()) as db, db:
        return db.execute("""
            INSERT INTO zettel SELECT :person, :text, :issued
            WHERE NOT EXISTS (SELECT 1 FROM widerruf WHERE person IN (:person, :everyone) AND bis >= :issued)
            ON CONFLICT (person) DO UPDATE SET text = excluded.text, ausgestellt = excluded.ausgestellt""",
            {"person": person, "everyone": EVERYONE, "text": text, "issued": issued}).rowcount > 0


def forget(person: str, until: float) -> None:
    """Löscht, was bis dahin gespeichert wurde. Kommt der Hinweis verspätet, bleibt, was nach neuer Zustimmung kam."""
    with closing(database()) as db, db:
        db.execute("""INSERT INTO widerruf VALUES (?, ?)
                      ON CONFLICT (person) DO UPDATE SET bis = max(bis, excluded.bis)""", (person, until))
        db.execute("DELETE FROM zettel WHERE person = ? AND ausgestellt <= ?", (person, until))


def drop_old_marks() -> None:
    """Nach einer Stunde gilt längst kein Token von vor dem Widerruf mehr; die Kennung soll dann auch hier weg sein"""
    with closing(database()) as db, db:
        db.execute("DELETE FROM widerruf WHERE bis < ?", (time.time() - 3600,))


def forget_everyone(until: float) -> None:
    """Auch nach dem Entfernen des Plugins gelten Tokens noch bis zu fünf Minuten, deshalb ein Widerruf für alle."""
    forget(EVERYONE, until)
    with closing(database()) as db, db:
        db.execute("DELETE FROM zettel WHERE ausgestellt <= ?", (until,))


# ---------------------------------------------------------------- Ereignisse von clubforge


def handle(event: dict) -> None:
    """Darf mehrfach dasselbe Ereignis bekommen: Alles hier lässt sich gefahrlos wiederholen."""
    kind, data = event["type"], event["data"]
    # `occurred_at` fehlt Hinweisen, die schon vor dem Update von clubforge unterwegs waren
    at = datetime.fromisoformat((event.get("occurred_at") or event["created_at"]).replace("Z", "+00:00")).timestamp()
    at += MARGIN
    if kind == "MemberAnonymized":
        forget(data["person"], at)
    elif kind == "ConsentRevoked":
        # `actions` beendet nur, was aus Formularen und Knöpfen kam; mit `scope` ist nur ein einzelnes Recht weg
        if data["scope"] is None and data["kind"] != "actions":
            forget(data["person"], at)
    elif kind == "PluginUninstalled":
        forget_everyone(at)
    elif kind != "MemberDeactivated":  # ausgetreten: Gelöscht wird erst mit MemberAnonymized, 30 Tage später
        card_due.set()


class Handler(BaseHTTPRequestHandler):
    timeout = 20

    def answer(self, status: int, body: dict | None = None) -> None:
        raw = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        # Die Plugin-Seite hat keinen eigenen Ursprung („Origin: null“). `*` ist hier in Ordnung: Zugang gibt allein das
        # Token, Cookies gibt es nicht
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def body(self) -> bytes | None:
        """None: ohne Längenangabe, zu groß, oder die Verbindung brach mittendrin ab"""
        size = self.headers.get("Content-Length", "")
        if not size.isdecimal() or len(size) > 9 or int(size) > MAX_BODY:
            return None
        raw = self.rfile.read(int(size))
        return raw if len(raw) == int(size) else None

    def text(self, raw: bytes | None, longest: int) -> str | None:
        """`text` aus dem JSON einer Anfrage, None bei allem, was sich nicht speichern lässt"""
        try:
            value = json.loads(raw or b"")["text"]
            value.encode()  # ein halbes Zeichen ("\ud800") ist gültiges JSON, aber kein Text
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
            return None
        return value if len(value) <= longest else None

    def who(self) -> dict | None:
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        return cf.person(token, SLUG) if scheme == "Bearer" else None

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.answer(204)  # der Browser fragt vor jeder Anfrage mit Token

    def do_GET(self) -> None:  # noqa: N802
        person = self.who()
        if self.path not in PAGE:
            self.answer(404)
        elif person is None:
            self.answer(401)
        else:
            self.answer(200, {"text": read_note(person["sub"])})

    def do_PUT(self) -> None:  # noqa: N802
        raw, person = self.body(), self.who()
        if self.path not in PAGE:
            return self.answer(404)
        if person is None:
            return self.answer(401)
        text = self.text(raw, 2000)
        if text is None:
            return self.answer(422)
        if not write_note(person["sub"], text, person["iat"]):
            return self.answer(401)
        self.answer(200, {"text": text})

    def do_POST(self) -> None:  # noqa: N802
        raw = self.body()
        if self.path != "/webhook":
            return self.answer(404)
        if raw is None or not cf.webhook_ok(self.headers.get("X-Clubforge-Signature", ""), raw):
            return self.answer(401)
        handle(json.loads(raw))  # wirft es, bekommt clubforge keine Antwort und versucht es später noch einmal
        self.answer(204)


def server(port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((os.environ.get("HOST", "127.0.0.1"), port), Handler)


def main() -> None:
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    needed = ["CLUBFORGE_URL", "CLUBFORGE_TOKEN"] + (["CLUBFORGE_SECRET"] if command == "start" else [])
    if command not in ("karte", "start"):
        sys.exit(__doc__)
    if missing := [k for k in needed if not os.environ.get(k)]:
        sys.exit(f"In der Umgebung fehlt: {', '.join(missing)}")
    if command == "karte":
        write_card()
        print("Karte geschrieben. In clubforge steht sie unter „Verein“.")
        return
    update_database()
    threading.Thread(target=keep_card_fresh, daemon=True).start()
    port = int(os.environ.get("PORT", "8080"))
    print(f"Dienst läuft auf http://127.0.0.1:{port}")
    server(port).serve_forever()


if __name__ == "__main__":
    main()
