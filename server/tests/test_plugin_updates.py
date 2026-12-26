"""Neue Fassungen eines Plugins finden und holen (plugins/updates.py)."""

import hashlib
import json
import threading
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from clubforge import main
from clubforge.plugins import updates

from .conftest import token_for
from .test_plugin_records import ok, problem
from .test_plugin_records_db import manifest
from .test_plugins_registry import ADA, MIA, _clean, insert, slug  # noqa: F401


@pytest.fixture
def client():
    """Im Testprozess: Nur er erreicht den kleinen Server unten"""
    return TestClient(main.app)


@pytest.fixture
def host(monkeypatch):
    """Kleiner Server im Testprozess: Pfad → (Status, Inhalt oder Ziel der Weiterleitung)"""
    pages: dict[str, tuple[int, bytes]] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            status, body = pages.get(self.path, (404, b""))
            self.send_response(status)
            if status in (301, 302):
                self.send_header("Location", body.decode())
                body = b""
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("CF_WEBHOOK_EXTRA_HOSTS", f"127.0.0.1:{srv.server_port}")
    yield f"http://127.0.0.1:{srv.server_port}", pages
    srv.shutdown()


INFO = "https://updates.example.org/info.json"


def plan(slug: str, version: str = "1.0.0", **more) -> dict:  # noqa: F811
    return {**manifest(slug, {}), "service": None, "roles": [], "version": version, "update_url": INFO, **more}


def offer(host, doc: dict, **more) -> bytes:
    base, pages = host
    raw = json.dumps(doc).encode()
    pages["/paket.json"] = (200, raw)
    pages["/info.json"] = (200, json.dumps({"version": doc["version"], "url": f"{base}/paket.json",
                                           "sha256": hashlib.sha256(raw).hexdigest(), **more}).encode())
    return raw


@pytest.fixture
def plugin(owner, slug, host, monkeypatch):  # noqa: F811
    pid, _ = insert(owner, plan(slug), [])
    real = updates.fetch  # das Manifest nennt nur https; im Test liegt die Datei nebenan
    monkeypatch.setattr(updates, "fetch", lambda url, *a: real(url.replace("https://updates.example.org", host[0]), *a))
    return pid


def call(client, method: str, slug: str, path: str = "", who=ADA, **kw):  # noqa: F811
    return client.request(method, f"/api/v1/admin/plugins/{slug}{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}"}, **kw)


def state(client, slug: str) -> dict:  # noqa: F811
    return next(p for p in ok(call(client, "GET", ""))["plugins"] if p["slug"] == slug)


def test_suchen_und_holen(client, slug, plugin, host):  # noqa: F811
    offer(host, plan(slug, "1.1.0"), notes={"de": "Neu"})
    r = ok(call(client, "POST", slug, "/update/check", json={}))
    assert r == {"found": {"version": "1.1.0", "notes": {"de": "Neu"}, "usable": True}, "error": None}
    s = state(client, slug)
    assert s["version"] == "1.0.0" and s["updates"]["found"] == r["found"] and not s["updates"]["check"]
    r = ok(call(client, "POST", slug, "/update", json={"version": "1.1.0"}))
    assert (r["version"], r["state"]) == ("1.1.0", "active")
    s = state(client, slug)
    assert s["version"] == "1.1.0" and s["updates"]["found"] is None


def test_mehr_rechte_brauchen_die_freigabe(client, slug, plugin, host):  # noqa: F811
    offer(host, plan(slug, "1.1.0", scopes=["events:read"]))
    assert ok(call(client, "POST", slug, "/update", json={"version": "1.1.0"}))["state"] == "review"
    assert state(client, slug)["version"] == "1.0.0"


def test_falsche_dateien_aendern_nichts(client, slug, plugin, host):  # noqa: F811
    base, pages = host
    offer(host, plan(slug, "1.1.0"))
    assert problem(call(client, "POST", slug, "/update", json={"version": "1.0.9"})) == (409, "version_changed")
    pages["/paket.json"] = (200, b"{}")
    assert problem(call(client, "POST", slug, "/update", json={"version": "1.1.0"})) == (502, "update_mismatch")
    offer(host, plan(f"{slug[:30]}-x", "1.1.0"))  # ein anderes Plugin
    assert problem(call(client, "POST", slug, "/update", json={"version": "1.1.0"})) == (502, "update_mismatch")
    assert state(client, slug)["version"] == "1.0.0"
    assert len([p for p in ok(call(client, "GET", ""))["plugins"] if p["slug"].startswith(slug[:30])]) == 1


def test_nichts_neues_und_fehler(client, slug, plugin, host):  # noqa: F811
    base, pages = host
    offer(host, plan(slug, "1.0.0"))
    assert ok(call(client, "POST", slug, "/update/check", json={})) == {"found": None, "error": None}
    offer(host, plan(slug, "1.1.0"), min_clubforge="99.0.0")
    assert ok(call(client, "POST", slug, "/update/check", json={}))["found"]["usable"] is False
    pages["/info.json"] = (200, b"<html>")
    r = ok(call(client, "POST", slug, "/update/check", json={}))
    assert r["found"] is None and r["error"]
    assert state(client, slug)["updates"]["found"]["version"] == "1.1.0"  # ein Fehler löscht den Hinweis nicht


def test_weiterleitungen(host):
    base, pages = host
    pages.update({"/a": (302, b"/b"), "/b": (200, b"ok"), "/kreis": (302, b"/kreis"),
                  "/intern": (302, b"http://169.254.169.254/latest"), "/lokal": (302, b"https://localhost/x")})
    assert updates.fetch(f"{base}/a", 10, 5) == b"ok"
    for path in ("/kreis", "/intern", "/lokal", "/fehlt"):
        with pytest.raises(updates.Unreachable):
            updates.fetch(f"{base}{path}", 10, 5)
    with pytest.raises(updates.Unreachable, match="zu groß"):
        updates.fetch(f"{base}/b", 1, 5)


def test_taeglich_nur_auf_wunsch(client, owner, slug, plugin, host):  # noqa: F811
    offer(host, plan(slug, "1.1.0"))

    def checked():
        with owner.connect() as c:
            return c.execute(text("SELECT update_checked_at FROM plugin WHERE id = :p"), {"p": plugin}).scalar()

    now = datetime.now(UTC)
    while updates.daily(now):
        pass
    assert checked() is None
    with owner.begin() as c:  # statt über die API: der Worker des Stacks soll nicht nach draußen fragen
        c.execute(text("UPDATE plugin SET update_check = true WHERE id = :p"), {"p": plugin})
    while updates.daily(now):
        pass
    first = checked()
    assert first is not None
    assert not updates.daily(now) and updates.daily(now + timedelta(hours=25))
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET update_check = false WHERE id = :p"), {"p": plugin})


def test_schalter_und_rechte(client, owner, slug, plugin, host):  # noqa: F811
    assert problem(call(client, "POST", slug, "/update/check", MIA, json={})) == (403, "forbidden")
    assert problem(call(client, "POST", slug, "/update", MIA, json={"version": "1.1.0"})) == (403, "forbidden")
    offer(host, plan(slug, "1.1.0", update_url="https://anderswo.example.org/info.json"))
    with owner.begin() as c:
        c.execute(text("""UPDATE plugin SET update_check = true, update_checked_at = now() WHERE id = :p"""),
                  {"p": plugin})
    ok(call(client, "POST", slug, "/update", json={"version": "1.1.0"}))
    assert state(client, slug)["updates"]["check"] is False  # neue Adresse: neu entscheiden
