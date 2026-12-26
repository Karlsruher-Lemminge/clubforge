"""Was jeder Dienst eines clubforge-Plugins braucht, nur mit der Python-Standardbibliothek (ab 3.10):

    api(…)              Schnittstelle von clubforge aufrufen (docs/api/integration.md)
    webhook_ok(…)       Kommt diese Nachricht wirklich von clubforge?
    person(…)           Wer steht hinter dem Token, das die Plugin-Seite mitschickt?
    anonymous_ok(…)     dasselbe für ein Plugin mit `"identity": "none"`: kommt aus dem Verein, ohne Person

Zugang aus der Umgebung: CLUBFORGE_URL, CLUBFORGE_TOKEN (cfi_…), CLUBFORGE_SECRET (whsec_…)."""

import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.request

import ed25519

URL = os.environ.get("CLUBFORGE_URL", "").rstrip("/")  # Adresse, unter der Mitglieder clubforge öffnen
API = os.environ.get("CLUBFORGE_API", URL).rstrip("/")  # Adresse für Aufrufe; als Container neben clubforge eine eigene
TOKEN = os.environ.get("CLUBFORGE_TOKEN", "")
SECRET = os.environ.get("CLUBFORGE_SECRET", "")
WAIT = 60  # Sekunden zwischen zwei Abrufen der Schlüssel, höchstens
_keys: dict[str, bytes] = {}
_fetched = float("-inf")  # nicht 0: Kurz nach dem Start des Rechners ist die Uhr von `monotonic` noch jünger


class ApiError(Exception):
    """clubforge hat abgelehnt; `code` steht in docs/plugins/fehlersuche.md"""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(f"{status} {code}: {detail}")
        self.status, self.code = status, code


def fetch(path: str, method: str = "GET", body: dict | None = None, token: str | None = None) -> dict:
    headers = {"Content-Type": "application/json"} | ({"Authorization": f"Bearer {token}"} if token else {})
    req = urllib.request.Request(API + path, method=method, headers=headers,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            problem = json.loads(raw)
        except ValueError:
            problem = {}
        raise ApiError(e.code, problem.get("code", "unbekannt"), str(problem.get("detail", ""))) from None


def api(method: str, path: str, body: dict | None = None) -> dict:
    """`path` ab /api/v1/integration, etwa `/events`"""
    return fetch(f"/api/v1/integration{path}", method, body, TOKEN)


def webhook_ok(header: str, body: bytes, now: float | None = None) -> bool:
    """Prüft X-Clubforge-Signature über die unveränderten Bytes. Älter als fünf Minuten gilt nicht: Sonst ließe sich
    eine mitgeschnittene Nachricht später noch einmal schicken."""
    if not SECRET:
        return False  # mit leerem Geheimnis könnte jeder unterschreiben
    try:
        parts = dict(p.split("=", 1) for p in header.split(","))
        t = int(parts["t"])
    except (ValueError, KeyError):
        return False
    mac = hmac.new(SECRET.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return abs(int(now or time.time()) - t) <= 300 and hmac.compare_digest(mac.encode(), parts.get("v1", "").encode())


def _b64(v: str) -> bytes:
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


def _key(kid: str) -> bytes | None:
    """Öffentlicher Schlüssel von clubforge. Unbekannte `kid` holt die Liste neu, aber nicht bei jeder Anfrage."""
    global _fetched
    if kid not in _keys and time.monotonic() - _fetched > WAIT:
        found = {k["kid"]: _b64(k["x"]) for k in fetch("/api/v1/auth/jwks.json")["keys"] if k.get("crv") == "Ed25519"}
        _keys.clear()
        _keys.update(found)
        _fetched = time.monotonic()
    return _keys.get(kid)


def _claims(token: str, audience: str) -> dict | None:
    try:
        head, payload, signature = token.split(".")
        h, c, s = json.loads(_b64(head)), json.loads(_b64(payload)), _b64(signature)
        if h["alg"] != "EdDSA":  # nie das Verfahren nehmen, das die Nachricht vorschlägt
            return None
        key = _key(str(h["kid"]))
        good = key is not None and ed25519.verify(key, f"{head}.{payload}".encode(), s)
        return c if good and c["aud"] == audience and c["exp"] > time.time() else None
    except (ValueError, KeyError, TypeError, RecursionError):
        return None


def person(token: str, slug: str) -> dict | None:
    """Angaben aus einem Plugin-Token (`identity.token`), None bei einem ungültigen. `sub` ist die Kennung der Person:
    Sie gilt nur für dieses Plugin und bleibt gleich. `iat`: wann es ausgestellt wurde. `name`, `roles` … stehen nur mit
    dem passenden Recht darin."""
    c = _claims(token, f"plugin:{slug}")
    return c if c and c.get("iss") == URL and isinstance(c.get("sub"), str) \
        and isinstance(c.get("iat"), (int, float)) else None


def anonymous_ok(token: str, slug: str) -> bool:
    """Zugang ohne Person (`access.token`)"""
    return _claims(token, f"plugin-anonym:{slug}") is not None
