"""Gegenstück zu scripts/check-caddy.sh: `serve` spielt die API, `check <url>` stellt die Anfragen."""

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
        if not fresh:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_DELETE = answer

    def log_message(self, *_) -> None:
        pass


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


def check(base: str) -> int:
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
    for path in ("/plugins/a/api/a%20b", "/plugins/a/api/%C3%BCber", "/plugins/a/api/x?x=%2f", "/plugins/a/api/x?u=..//%2e",
                 "/plugins/a/1.0.0/a..b.js", "/plugins/a/1.0.0/.x", "/api/v1/search?q=%2e%2e//", "/api/v1/files/a%2fb"):
        status, h = ask(base, path)
        expect(path, (status, seen(h).get("path")), (200, path))
    expect("App mit Umlaut", ask(base, "/chats/%C3%BC")[0], 200)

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
    sys.exit(check(sys.argv[2]))
