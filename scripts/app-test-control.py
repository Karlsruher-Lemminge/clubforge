#!/usr/bin/env python3
"""Gegenseite für die App-Abläufe, gestartet von scripts/app-test.sh: Was ein Ablauf auf dem Gerät nicht selbst kann,
ruft er per http ab (bausteine/steuern.js). Nur Standardbibliothek, lauscht nur auf 127.0.0.1.

  /offline, /online        Verbindung des Emulators zum Server trennen und wieder herstellen (nur mit --local)
  /silent                  dasselbe ohne Abbruch, wie WLAN ohne Internet: Offene Verbindungen bleiben stehen, es
                           kommt nur nichts mehr durch. Auch nach /online bleiben sie tot, erst neue gehen wieder
  /event?waitlist=0|1      TRAINER legt morgen einen Termin mit einem Platz an → {"id": …, "title": …};
                           mit closing=1 endet die Anmeldung in ein bis zwei Minuten
  /closed?id=…             antwortet, sobald die Anmeldung zu ist
  /going?id=…              OTHER sagt zu und nimmt den Platz
  /cancel?id=…             TRAINER sagt den Termin ab

Die beiden Personen melden sich beim ersten Bedarf mit dem Code aus Mailpit an, einmal je Lauf.
"""
import argparse
import http.client
import json
import os
import re
import socket
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta
from datetime import time as clock
from http.server import BaseHTTPRequestHandler, HTTPServer
from zoneinfo import ZoneInfo

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--port", type=int, default=0, help="0: ein freier, er steht in der ersten Zeile der Ausgabe")
ap.add_argument("--host", required=True)
ap.add_argument("--mailpit", required=True)
ap.add_argument("--ca")
ap.add_argument("--local", action="store_true")
ap.add_argument("--device", help="Seriennummer für adb")
ap.add_argument("--ports", default="", help="Ports des Servers, die durch dieses Skript laufen, mit Komma")
ap.add_argument("--trainer", default="tom.trainer@example.org")
ap.add_argument("--other", default="ole.offline@example.org")
# „Schwimmen Frühgruppe“ im Testverein: ids.stable("rudel", "schwimmen")
ap.add_argument("--group", default="16609206-c47e-505f-b73f-b99f5a4a0cb8")
opt = ap.parse_args()

NAME, _, PORT = opt.host.partition(":")
TLS = ssl.create_default_context(cafile=opt.ca)
# Einfache Testzertifikate (selbstsigniert, ohne Schlüsselkennung) lehnt Python ab 3.13 sonst ab
TLS.verify_flags &= ~ssl.VERIFY_X509_STRICT


class Server(http.client.HTTPSConnection):
    """Mit --local wie `curl --resolve`: Der Name bleibt, verbunden wird mit diesem Rechner."""

    def connect(self) -> None:
        raw = socket.create_connection(("127.0.0.1" if opt.local else NAME, int(PORT or 443)), 20)
        self.sock = TLS.wrap_socket(raw, server_hostname=NAME)


def api(method: str, path: str, body: dict | None = None, token: str | None = None) -> dict:
    head = {"Content-Type": "application/json"}
    if token:
        head["Authorization"] = f"Bearer {token}"
    if path.startswith("/commands/"):
        head["Idempotency-Key"] = uuid7()
    c = Server(NAME, int(PORT or 443), timeout=20)
    c.request(method, f"/api/v1{path}", json.dumps(body) if body is not None else None, head)
    r = c.getresponse()
    data = r.read().decode()
    c.close()
    if r.status >= 300:
        raise RuntimeError(f"{method} {path}: {r.status} {data[:300]}")
    return json.loads(data) if data else {}


def uuid7() -> str:
    n = time.time_ns() // 1_000_000 << 80 | 0x7 << 76 | 0b10 << 62 | int.from_bytes(os.urandom(7), "big")
    return str(uuid.UUID(int=n))


def mailpit(path: str) -> dict:
    with urllib.request.urlopen(f"{opt.mailpit}/api/v1{path}", timeout=10) as r:
        return json.load(r)


tokens: dict[str, dict] = {}


def token(mail: str) -> str:
    have = tokens.get(mail)
    if have and have["expires_at"] > time.time() + 30:
        return have["token"]
    if have:
        got = api("POST", "/auth/refresh", {"refresh_token": have["refresh_token"]})
    else:
        query = "/search?limit=1&query=" + urllib.parse.quote(f'to:"{mail}"')
        old = {m["ID"] for m in mailpit(query)["messages"]}
        api("POST", "/auth/email/start", {"email": mail})
        code = None
        end = time.time() + 40
        while not code and time.time() < end:
            time.sleep(1)
            for m in mailpit(query)["messages"]:
                hit = m["ID"] not in old and re.search(r": (\d{6})\s", mailpit(f"/message/{m['ID']}")["Text"])
                code = hit and hit[1]
        if not code:
            raise RuntimeError(f"Keine Anmelde-Mail an {mail}: höchstens 3 in 15 Minuten und 10 am Tag je Adresse")
        got = api("POST", "/auth/native/email", {"email": mail, "code": code, "device_name": "App-Test"})
    tokens[mail] = {**(have or {}), **got}
    return tokens[mail]["token"]


def occurrence(who: str, title: str) -> str:
    query = urllib.parse.urlencode({"q": title, "types": "event"})
    for _ in range(20):
        for h in api("GET", f"/search?{query}", token=token(who))["hits"]:
            if h["title"] == title:
                return h["occurrence_id"]
        time.sleep(1)
    raise RuntimeError(f"Nicht gefunden: {title}")


closes: dict[str, float] = {}


def event(waitlist: bool, closing: bool) -> dict:
    title = f"App-Test {int(time.time())}"
    now = datetime.now(ZoneInfo("Europe/Berlin")).replace(tzinfo=None)
    start = datetime.combine(now.date() + timedelta(days=1), clock(18))
    deadline = int((start - now).total_seconds() // 60) - 1 if closing else 0
    api("POST", "/commands/event.create", {
        "id": uuid7(), "title": title, "local_start": start.isoformat(), "duration_min": 60,
        "visibility": "rudel", "rudel_ids": [opt.group],
        "capacity": 1, "waitlist": waitlist, "rsvp_deadline_min": deadline}, token(opt.trainer))
    oid = occurrence(opt.trainer, title)
    closes[oid] = (start - timedelta(minutes=deadline)).replace(tzinfo=ZoneInfo("Europe/Berlin")).timestamp()
    return {"id": oid, "title": title}


class Line:
    """Reicht einen Port des Emulators an den Server durch. Getrennt heißt wie im Flugmodus: Offene Verbindungen brechen
    ab, neue kommen nicht zustande. `adb reverse --remove` ließe die offenen und damit den Abgleich weiterlaufen."""

    online = True
    silent = False
    open: set[socket.socket] = set()
    dead: set[socket.socket] = set()

    def __init__(self, port: int) -> None:
        self.port = port
        self.listener = socket.create_server(("127.0.0.1", 0))
        threading.Thread(target=self.accept, daemon=True).start()
        subprocess.run(["adb", "-s", opt.device, "reverse", f"tcp:{port}", f"tcp:{self.listener.getsockname()[1]}"],
                       check=True, capture_output=True, timeout=20)

    def accept(self) -> None:
        while True:
            near = self.listener.accept()[0]
            if Line.silent:
                # Verbunden, aber stumm; das Lesen merkt, wenn das Gerät aufgibt
                Line.dead.add(near)
                threading.Thread(target=self.copy, args=(near, near), daemon=True).start()
                continue
            try:
                if not Line.online:
                    raise OSError
                far = socket.create_connection(("127.0.0.1", self.port), 10)
            except OSError:
                near.close()
                continue
            far.settimeout(None)
            Line.open |= {near, far}
            for pair in ((near, far), (far, near)):
                threading.Thread(target=self.copy, args=pair, daemon=True).start()

    @staticmethod
    def copy(src: socket.socket, dst: socket.socket) -> None:
        try:
            while data := src.recv(65536):
                if src not in Line.dead:
                    dst.sendall(data)
        except OSError:
            pass
        for s in (src, dst):
            Line.cut(s)

    @staticmethod
    def cut(s: socket.socket) -> None:
        Line.open.discard(s)
        Line.dead.discard(s)
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        s.close()


def network(on: bool, silent: bool = False) -> dict:
    if not lines:
        raise RuntimeError("Trennen geht nur im Android-Emulator mit --local")
    Line.online, Line.silent = on, silent
    if silent:
        Line.dead |= Line.open
    elif not on:
        for s in list(Line.open):
            Line.cut(s)
    return {"online": on}


def answer(path: str, q: dict[str, str]) -> dict:
    match path:
        case "/offline" | "/online":
            return network(path == "/online")
        case "/silent":
            return network(False, silent=True)
        case "/event":
            return event(q.get("waitlist") == "1", q.get("closing") == "1")
        case "/going":
            return api("POST", "/commands/commitment.set", {"occurrence_id": q["id"], "status": "going"},
                       token(opt.other))
        case "/closed":
            time.sleep(max(0, closes[q["id"]] - time.time()) + 2)
            return {}
        case "/cancel":
            return api("POST", "/commands/occurrence.cancel", {"occurrence_id": q["id"], "reason": "App-Test"},
                       token(opt.trainer))
    raise RuntimeError(f"Unbekannt: {path}")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        url = urllib.parse.urlsplit(self.path)
        try:
            status, out = 200, answer(url.path, dict(urllib.parse.parse_qsl(url.query)))
        except (RuntimeError, OSError, KeyError, subprocess.SubprocessError, urllib.error.URLError) as e:
            status, out = 500, {"error": f"{type(e).__name__}: {e}"}
        data = json.dumps(out).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


lines = [Line(int(p)) for p in opt.ports.split(",") if p and opt.device]
httpd = HTTPServer(("127.0.0.1", opt.port), Handler)
print(httpd.server_port, flush=True)
httpd.serve_forever()
