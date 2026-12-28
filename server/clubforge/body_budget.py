"""Grenze für Anfragen, die gerade gelesen werden: FastAPI liest den JSON-Inhalt, bevor es die Anmeldung prüft. Ohne
Grenze füllten viele offene Anfragen den Speicher der API, auch ohne Konto.

Der Inhalt zählt ab dem ersten Byte bis zur Antwort, je Anschluss und für alle zusammen, und muss in `READ_S` ankommen.
Gezählt wird, was er ausgepackt belegt: Aus 5 MB leerer Objekte werden sonst über 100 MB. Ausgenommen ist, was erst nach
der Anmeldung liest und eigene Grenzen hat (Dateien, Videos, Plugin-Pakete)."""

import asyncio
import re
from collections import Counter

from starlette.requests import HTTPConnection

from .errors import Problem, problem_handler
from .login_email import _client_ip, _shared

PER_ADDRESS, TOTAL, READ_S = 40 * 1024 * 1024, 300 * 1024 * 1024, 60
UPLOADS = re.compile(r"/api/v1/(files(/face-check|/videos)?|plugins/[^/]+/files/[^/]+|admin/plugins)")


def weight(raw: bytes) -> int:
    """Geschätzter Speicher des ausgepackten JSON"""
    return len(raw) + 160 * raw.count(b"{") + 88 * raw.count(b"[") + 32 * raw.count(b",")


class BodyBudget:
    def __init__(self, app, per_address: int = PER_ADDRESS, total: int = TOTAL, read_s: float = READ_S) -> None:
        self.app, self.per_address, self.total, self.read_s = app, per_address, total, read_s
        self.used: Counter[str] = Counter()
        self.sum = 0

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS") or UPLOADS.fullmatch(scope["path"]):
            return await self.app(scope, receive, send)
        who, mine, body = _client_ip(HTTPConnection(scope)), 0, bytearray()
        most = self.total if _shared(who) else self.per_address  # eigener Proxy davor: Dahinter stehen alle

        async def refuse() -> None:
            await (await problem_handler(HTTPConnection(scope), Problem(
                503, "busy", "Der Server ist gerade ausgelastet, bitte gleich noch einmal versuchen")))(
                    scope, receive, send)

        try:
            try:
                async with asyncio.timeout(self.read_s):
                    more = True
                    while more:
                        msg = await receive()
                        if msg["type"] == "http.disconnect":
                            return None
                        n = weight(msg.get("body", b""))
                        if self.used[who] + n > most or self.sum + n > self.total:
                            return await refuse()
                        mine, self.sum = mine + n, self.sum + n
                        self.used[who] += n
                        body += msg.get("body", b"")
                        more = msg.get("more_body", False)
            except TimeoutError:
                return await refuse()
            data, given = bytes(body), False
            body.clear()

            async def replay():
                nonlocal given
                if given:
                    return await receive()
                given = True
                return {"type": "http.request", "body": data, "more_body": False}

            return await self.app(scope, replay, send)
        finally:
            self.sum -= mine
            self.used[who] -= mine
            if not self.used[who]:
                del self.used[who]
