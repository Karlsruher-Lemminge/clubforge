"""Gegenstück zu scripts/check-caddy.sh: `serve` spielt die API, `dienst` den Dienst eines Plugins, `check <url>` stellt die
Anfragen von außen und aus dem Netz von clubforge, `innen` die aus dem Netz des Plugins."""

import http.client
import json
import ssl
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

# Wie `package_headers`, mit Werten, an denen sich Vertauschungen zeigen
PACKAGE = {
    "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; frame-ancestors https://app.example.org",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Permissions-Policy": "camera=(), geolocation=()",
}
ETAG = '"' + "a" * 64 + '"'
BODY = b"export const a = 1;\n" * 200  # groß genug, dass Caddy komprimiert


class Api(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        try:
            while length > 0:
                length -= len(self.rfile.read(min(length, 65536)) or b"x" * length)
        except OSError:
            self.close_connection = True
            return
        package = self.path.startswith("/plugins/") and "ohne-kopf" not in self.path
        fresh = package and self.headers.get("If-None-Match") == ETAG
        body = b"" if fresh else BODY if package else b"{}"
        self.send_response(304 if fresh else 200)
        for k, v in ({**PACKAGE, "ETag": ETAG, "Content-Type": "text/javascript"} if package else
                     {"Content-Type": "application/json"}).items():
            self.send_header(k, v)
        self.send_header("X-Seen", json.dumps({"path": self.path, "cookie": self.headers.get("Cookie")}))
        self.send_header("X-Von", self.headers.get("X-Forwarded-For") or "")
        if not fresh:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_DELETE = answer

    def log_message(self, *_) -> None:
        pass


class Dienst(BaseHTTPRequestHandler):
    """Dienst, der alles schickt, was nicht durchkommen darf"""

    protocol_version = "HTTP/1.1"

    def answer(self) -> None:
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        body = json.dumps({"path": self.path, "method": self.command,
                           "headers": sorted(k.lower() for k in self.headers), "auth": self.headers.get("Authorization"),
                           "browser": self.headers.get("User-Agent")}).encode()
        self.send_response(302 if "weiter" in self.path else 418 if "fehler" in self.path else 200)
        for k, v in (("Content-Type", "application/json"), ("Set-Cookie", "cf_session=boese"), ("Clear-Site-Data", '"*"'),
                     ("Service-Worker-Allowed", "/"), ("Location", "https://example.org/"), ("Refresh", "0;url=https://example.org/"),
                     ("Content-Security-Policy", "default-src *"), ("Access-Control-Allow-Origin", "https://example.org"),
                     ("Access-Control-Allow-Credentials", "true"), ("Cache-Control", "public, max-age=999"), ("Link", "</x>; rel=preload"),
                     ("X-Eigenes", "1"), ("Content-Disposition", 'attachment; filename="a.csv"'), ("Content-Length", str(len(body)))):
            self.send_header(k, v)
        if "fehler" in self.path:
            self.send_header("Retry-After", "30")
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = answer

    def log_message(self, *_) -> None:
        pass


def fetch(base: str, path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    """Wie `ask`, dazu der Inhalt"""
    u = urlsplit(base)
    tls = {"context": ssl._create_unverified_context()} if u.scheme == "https" else {}
    c = (http.client.HTTPSConnection if tls else http.client.HTTPConnection)(u.hostname, u.port, timeout=20, **tls)
    try:
        c.request(method, path, body, headers or {})
        r = c.getresponse()
        return r.status, r.getheaders(), r.read()
    finally:
        c.close()


def check_dienst(base: str, expect) -> None:
    person = {"Cookie": "cf_session=geheim", "Authorization": "Bearer abc", "X-Forwarded-For": "203.0.113.9", "Forwarded": "for=203.0.113.9",
              "X-Real-IP": "203.0.113.9", "User-Agent": "Test", "Referer": "https://app.example.org/x", "Origin": "null",
              "Accept-Language": "de", "Sec-Fetch-Site": "cross-site", "Accept-Encoding": "identity"}
    allowed = {"content-type", "content-disposition", "access-control-allow-origin", "content-security-policy", "x-content-type-options",
               "referrer-policy", "cache-control", "content-length", "date", "strict-transport-security", "vary", "via",
               "transfer-encoding", "connection", "alt-svc", "server"}
    for method in ("GET", "POST", "PUT", "PATCH", "DELETE"):
        status, h, raw = fetch(base, "/plugins/zettel/api/liste/a%20b?x=%2f", method, person, None if method == "GET" else b"{}")
        expect(f"Dienst {method}", status, 200)
        got = json.loads(raw)
        expect("Weg beim Dienst", (got["path"], got["method"], got["auth"]), ("/api/liste/a%20b?x=%2f", method, "Bearer abc"))
        expect("Kopfzeilen beim Dienst", set(got["headers"]) - {"host", "authorization", "accept-encoding", "content-length", "via", "user-agent"}, set())
        expect("Browser beim Dienst", got["browser"], "clubforge")
        expect("Kopfzeilen des Dienstes", {k.lower() for k, _ in h} - allowed, set())
        names = [k.lower() for k, _ in h]
        expect("doppelte Kopfzeilen", sorted({k for k in names if names.count(k) > 1} - {"vary"}), [])
        d = {k.lower(): v for k, v in h}
        expect("feste Kopfzeilen", (d["access-control-allow-origin"], d["content-security-policy"], d["cache-control"], d["content-type"],
                                    d["content-disposition"]),
               ("*", "default-src 'none'; sandbox; frame-ancestors 'none'", "no-store", "application/json", 'attachment; filename="a.csv"'))
    status, h, _ = fetch(base, "/plugins/zettel/api/fehler", headers={"Accept-Encoding": "gzip"})
    d = {k.lower(): v for k, v in h}
    expect("Fehler des Dienstes", (status, d.get("access-control-allow-origin"), d.get("retry-after")), (418, "*", "30"))
    status, h, raw = fetch(base, "/plugins/zettel/api/weiter")
    expect("Umleitung", (status, "location" in {k.lower() for k, _ in h}, raw), (502, False, b""))
    expect("als Seite geöffnet", fetch(base, "/plugins/zettel/api/x", headers={"Sec-Fetch-Mode": "navigate"})[0], 403)
    expect("Wechsel des Protokolls", fetch(base, "/plugins/zettel/api/x", headers={"Connection": "Upgrade", "Upgrade": "websocket"})[0], 400)
    status, h, raw = fetch(base, "/plugins/zettel/api/x", "OPTIONS", {"Origin": "null", "Access-Control-Request-Method": "PUT"})
    d = {k.lower(): v for k, v in h}
    expect("Vorabfrage", (status, d.get("access-control-allow-origin"), d.get("access-control-allow-headers"), "PUT" in d.get("access-control-allow-methods", "")),
           (204, "*", "authorization, content-type", True))
    expect("Dienst, den es nicht gibt", fetch(base, "/plugins/fehlt/api/x")[0], 502)
    expect("webhook von außen", "x-seen" in {k.lower() for k, _ in fetch(base, "/plugins/zettel/webhook")[1]}, True)
    try:
        status = fetch(base, "/plugins/zettel/api/x", "POST", body=b"x" * 5_100_000)[0]
    except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
        status = 413
    expect("zu groß für den Dienst", status, 413)
    # Aus dem Netz von clubforge: Webhooks, sonst nichts
    status, _, raw = fetch("http://plugin-zettel:8080", "/webhook", "POST", {"X-Clubforge-Signature": "t=1"}, b"{}")
    expect("Webhook", (status, json.loads(raw)["path"], "x-clubforge-signature" in json.loads(raw)["headers"]), (200, "/webhook", True))
    for path, method in (("/api/x", "POST"), ("/webhook", "GET"), ("/", "GET")):
        expect(f"innen {method} {path}", fetch("http://plugin-zettel:8080", path, method)[0], 404)


def check_innen() -> int:
    """Aus dem Netz des Plugins: die Schnittstelle für Dienste und die Schlüssel, sonst nichts von clubforge"""
    bad = []
    cases = [("/api/v1/integration/plugin", "clubforge", 200), ("/api/v1/auth/jwks.json", "clubforge", 200), ("/api/v1/me", "clubforge", 404),
             ("/api/v1/integration/../me", "clubforge", 404), ("/api/v1/integration/%2e%2e/me", "clubforge", 404), ("/", "clubforge", 404),
             ("/api/v1/integration/plugin", "api", 404), ("/webhook", "plugin-zettel:8080", 404)]
    for path, host, want in cases:
        status, h, _ = fetch("http://clubforge:8080", path, "POST" if path == "/webhook" else "GET", {"Host": host, "Cookie": "a=b"})
        seen = json.loads(dict(h).get("X-Seen", "{}"))
        if status != want or seen.get("cookie") or (want == 200 and seen.get("path") != path):
            bad.append(f"{host}{path}: {status} {seen} statt {want}")
    for host, port in (("api", 8000), ("example.org", 443), ("1.1.1.1", 443)):
        try:
            http.client.HTTPConnection(host, port, timeout=3).connect()
            bad.append(f"{host}:{port} ist aus dem Netz des Plugins erreichbar")
        except OSError:
            pass
    print(f"aus dem Netz des Plugins: {len(cases) + 3 - len(bad)} von {len(cases) + 3} Prüfungen bestanden", *bad, sep="\n")
    return bool(bad)


def ask(base: str, path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    """Schickt den Pfad unverändert, wie `curl --path-as-is`."""
    u = urlsplit(base)
    tls = {"context": ssl._create_unverified_context()} if u.scheme == "https" else {}
    c = (http.client.HTTPSConnection if tls else http.client.HTTPConnection)(u.hostname, u.port, timeout=20, **tls)
    try:
        c.request(method, path, body, headers or {})
        r = c.getresponse()
        r.read()
        return r.status, r.getheaders()
    finally:
        c.close()


def check(base: str, proxy: bool) -> int:
    for _ in range(60):
        try:
            ask(base, "/api/v1/healthz")
            break
        except OSError:
            time.sleep(0.5)
    bad, done = [], 0

    def expect(what: str, got, want) -> None:
        nonlocal done
        done += 1
        if got != want:
            bad.append(f"{what}: {got!r} statt {want!r}")

    def seen(headers: list) -> dict:
        return json.loads(dict(headers).get("X-Seen", "{}"))

    # Woher eine Anfrage kommt, glaubt Caddy nur einem eingetragenen Proxy (CF_TRUSTED_PROXIES), und dem nur die letzte
    # Adresse; die API nimmt die erste
    first = dict(ask(base, "/api/v1/me", headers={"X-Forwarded-For": "203.0.113.1, 198.51.100.7"})[1])["X-Von"].split(",")[0]
    expect("Adresse hinter dem Proxy" if proxy else "erfundene Adresse", first if proxy else first in ("203.0.113.1", "198.51.100.7"),
           "198.51.100.7" if proxy else False)

    # Paketdatei: jede Kopfzeile genau einmal und so, wie die API sie schickt; nichts von `(sicherheit)`
    own = {k.lower() for k in PACKAGE}
    for encoding in ("identity", "gzip"):
        status, h = ask(base, "/plugins/a/1.0.0/js/app.js", headers={"Cookie": "cf_session=geheim", "Accept-Encoding": encoding})
        expect(f"Paketdatei {encoding}", status, 200)
        expect("Kopfzeilen des Pakets", sorted((k, v) for k, v in h if k.lower() in own), sorted(PACKAGE.items()))
        names = {k.lower() for k, _ in h}
        for k in ("x-frame-options", "x-robots-tag"):
            expect(k, k in names, False)
        expect("Cookie an der API", seen(h).get("cookie"), None)
        tag = dict(h)["Etag" if "Etag" in dict(h) else "ETag"]
        status, h = ask(base, "/plugins/a/1.0.0/js/app.js", headers={"If-None-Match": tag, "Accept-Encoding": encoding})
        expect(f"304 {encoding}", status, 304)
        expect("CSP bei 304", dict(h).get("Content-Security-Policy"), PACKAGE["Content-Security-Policy"])
    status, h = ask(base, "/plugins/ohne-kopf")
    expect("ohne eigene CSP", "sandbox" in dict(h)["Content-Security-Policy"], True)

    # Gegenprobe: Außerhalb der Pakete bleiben Cookie und Schutz der App
    status, h = ask(base, "/api/v1/me", headers={"Cookie": "cf_session=geheim"})
    expect("Cookie an der übrigen API", seen(h)["cookie"], "cf_session=geheim")
    for path in ("/api/v1/me", "/", "/erweiterung/a/start", "/plugin", "/pluginsx/"):
        h = dict(ask(base, path)[1])
        expect(f"X-Frame-Options {path}", h.get("X-Frame-Options"), "DENY")
        expect(f"Referrer-Policy {path}", h.get("Referrer-Policy"), "strict-origin")

    # Öffentliche Formulare: von der API, ohne Cookie
    for method in ("GET", "POST"):
        status, h = ask(base, "/formular/a/b", method, {"Cookie": "cf_session=geheim"}, b"x=1")
        expect(f"/formular {method}", (status, seen(h)), (200, {"path": "/formular/a/b", "cookie": None}))
        expect("CSP /formular", "form-action 'none'" in dict(h)["Content-Security-Policy"], True)

    # Bildschirm im Vereinsheim: ebenso; benachbarte Pfade bleiben bei der App
    status, h = ask(base, "/anzeige/abc", headers={"Cookie": "cf_session=geheim"})
    expect("/anzeige", (status, seen(h)), (200, {"path": "/anzeige/abc", "cookie": None}))
    expect("CSP /anzeige", "form-action 'none'" in dict(h)["Content-Security-Policy"], True)

    # Kalender für die Vereinswebsite: ebenso, dazu als Einziges ohne X-Frame-Options (die CSP der API regelt es).
    # Antwortet die API ohne CSP, bleibt es gesperrt
    status, h = ask(base, "/embed/calendar/abc.ics", headers={"Cookie": "cf_session=geheim"})
    expect("/embed/calendar", (status, seen(h)), (200, {"path": "/embed/calendar/abc.ics", "cookie": None}))
    expect("Einbetten /embed/calendar", (dict(h).get("X-Frame-Options"),
           dict(h)["Content-Security-Policy"].endswith("frame-ancestors 'none'")), (None, True))
    for path in ("/embed/calendar", "/embed/anderes", "/embed/calendarx/abc"):
        expect(f"X-Frame-Options {path}", dict(ask(base, path)[1]).get("X-Frame-Options"), "DENY")

    # Safari synchronisiert über WebSocket und lässt ihn nur zu, wenn die CSP `wss://` nennt; `https://` genügt dort nicht
    connect = next(d for d in dict(ask(base, "/")[1])["Content-Security-Policy"].split("; ") if d.startswith("connect-src")).split()
    expect("CSP connect-src", [any(c.startswith(f"{s}://") and "sync.example.org" in c for c in connect) for s in ("https", "wss")], [True, True])

    # Teilen: Das Formular liest nur der Service Worker; ohne ihn geht es ungelesen weiter zur Seite
    status, h = ask(base, "/share", "POST", {"Content-Type": "multipart/form-data; boundary=x"}, b"--x--")
    expect("POST /share", (status, dict(h).get("Location"), seen(h)), (303, "/share?failed=1", {}))
    expect("GET /share", ask(base, "/share?failed=1")[0], 200)

    # MCP: jede Methode erreicht die API, ohne Cookie; benachbarte Pfade bleiben bei der App
    for method in ("POST", "GET", "DELETE"):
        status, h = ask(base, "/mcp", method, {"Cookie": "cf_session=geheim", "Authorization": "Bearer cfk_x"}, b"{}")
        expect(f"/mcp {method}", (status, seen(h)), (200, {"path": "/mcp", "cookie": None}))
        expect("X-Frame-Options /mcp", dict(h).get("X-Frame-Options"), "DENY")
    # Anmeldung der Assistenten: Beschreibungen immer von der API, nie die Startseite der App; nur `authorize` und die
    # übrige API bekommen das Cookie
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
                 "/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/mcp",
                 "/.well-known/openid-configuration", "/.well-known/openid-configuration/mcp"):
        status, h = ask(base, path, headers={"Cookie": "cf_session=geheim"})
        expect(path, (status, seen(h)), (200, {"path": path, "cookie": None}))
    status, h = ask(base, "/api/v1/oauth/authorize?a=b", headers={"Cookie": "cf_session=geheim"})
    expect("authorize", seen(h), {"path": "/api/v1/oauth/authorize?a=b", "cookie": "cf_session=geheim"})
    for path in ("/mcpx", "/mcp-hilfe", "/.well-known/anderes"):
        expect(path, seen(ask(base, path)[1]), {})

    # Kodierte und verschachtelte Pfade
    for path in ("/plugins/a/api/%2e%2e/%2e%2e/b/api/x", "/plugins/a/%2E%2E/b", "/plugins/a/api/..%2f..%2fb", "/plugins/a%2Fapi/x",
                 "/plugins/a/api/%5c..%5cb", "/plugins/a/api/%252e%252e/b", "/plugins/a/api/..\\b", "/plugins/a//b", "/plugins//a/x",
                 "/plugins/a/../b/x", "/plugins/a/..", "/plugins/a/./b", "/plugins/..", "/%70lugins/a/1.0.0/x", "/plugin%73/a/x",
                 "/%50LUGINS/a/x", "//plugins/a/x", "//api/v1/me", "/%61pi/v1/me", "/PLUGINS/a/%2e%2e/b", "/plugins%2fa/x", "/%6dcp"):
        status, h = ask(base, path)
        expect(path, (status, seen(h)), (400, {}))
    for path in ("/plugins/a/1.0.0/a%20b", "/plugins/a/1.0.0/%C3%BCber", "/plugins/a/1.0.0/x?x=%2f", "/plugins/a/1.0.0/x?u=..//%2e",
                 "/plugins/a/1.0.0/a..b.js", "/plugins/a/1.0.0/.x", "/api/v1/search?q=%2e%2e//", "/api/v1/files/a%2fb"):
        status, h = ask(base, path)
        expect(path, (status, seen(h).get("path")), (200, path))
    expect("App mit Umlaut", ask(base, "/chats/%C3%BC")[0], 200)

    check_dienst(base, expect)

    # Größengrenzen
    for path, size, want in (("/api/v1/admin/plugins", 11_900_000, 200), ("/api/v1/admin/plugins", 12_100_000, 413),
                             ("/api/v1/admin/plugins/a/settings", 5_100_000, 413), ("/api/v1/me", 5_100_000, 413),
                             ("/api/v1/plugins/a/files/belege?name=x", 20_900_000, 200),
                             ("/api/v1/plugins/a/files/belege?name=x", 26_300_000, 413),
                             ("/api/v1/plugins/a/records/belege", 5_100_000, 413),
                             ("/mcp", 900_000, 200), ("/mcp", 1_100_000, 413)):
        try:
            status = ask(base, path, "POST", body=b"x" * size)[0]
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            status = 413  # Caddy schließt, bevor alles gesendet ist
        expect(f"{path} mit {size} Bytes", status, want)
    print(f"{done - len(bad)} von {done} Prüfungen bestanden")
    print(*bad, sep="\n")
    return bool(bad)


if __name__ == "__main__":
    if sys.argv[1] == "serve":
        ThreadingHTTPServer(("", 8000), Api).serve_forever()
    if sys.argv[1] == "dienst":
        ThreadingHTTPServer(("", 8080), Dienst).serve_forever()
    if sys.argv[1] == "innen":
        sys.exit(check_innen())
    sys.exit(check(sys.argv[2], sys.argv[3:] == ["proxy"]))
