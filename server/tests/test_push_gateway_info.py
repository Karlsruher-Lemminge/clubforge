"""Stündliche Abfrage des Push-Gateways durch die Instanz (`push_gateway.py`)."""

import dataclasses
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from clubforge import push, push_gateway
from clubforge.push_gateway import KEEP, Poller


@pytest.fixture
def gateway():
    """Antwortet auf /v1/info mit `answer` = (Status, Inhalt, Kopfzeilen)."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            srv.paths.append(self.path)
            status, body, headers = srv.answer
            self.send_response(status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.end_headers()
            try:
                self.wfile.write(body if isinstance(body, bytes) else json.dumps(body).encode())
            except ConnectionError:
                pass

        def log_message(self, *_: object) -> None:
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    srv.paths, srv.answer = [], (200, {"transports": ["ws", "apns", "fcm"]}, {})
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    srv.url = f"http://127.0.0.1:{srv.server_port}"
    yield srv
    srv.shutdown()


def test_known_transports_only(gateway):
    p = Poller(gateway.url + "/")
    assert p.transports() == []  # vor der ersten Antwort
    assert p.refresh() and p.transports() == ["apns", "fcm"] and gateway.paths == ["/v1/info"]
    gateway.answer = (200, {"transports": ["ws", "neu", {"x": 1}, "fcm"], "mehr": 1}, {})
    assert p.refresh() and p.transports() == ["fcm"]
    gateway.answer = (404, {}, {})  # Gateway vor 0.8.0
    assert p.refresh() and p.transports() == []


@pytest.mark.parametrize("answer", [
    (500, {}, {}), (200, b"<html>", {}), (200, ["apns"], {}), (200, {"transports": "apns"}, {}), (200, b"\xff", {}),
    (200, b" " * 20_000 + b"{}", {}), (302, {}, {"Location": "/v1/info"})])
def test_bad_answer_keeps_last_state(gateway, answer):
    now = [0.0]
    p = Poller(gateway.url, clock=lambda: now[0])
    assert p.refresh()
    gateway.answer = answer
    assert not p.refresh() and p.transports() == ["apns", "fcm"]
    assert len(gateway.paths) == 2  # keiner Weiterleitung gefolgt
    now[0] = KEEP
    assert p.transports() == []


def test_unreachable():
    p = Poller("http://127.0.0.1:1")
    assert not p.refresh() and p.transports() == []


def test_only_a_trusted_gateway_is_asked(gateway, monkeypatch):
    """Ohne Gateway, ohne https oder mit eigenem Port läuft kein Faden."""
    asked = threading.Event()
    monkeypatch.setattr(push_gateway.poller, "refresh", lambda: asked.set() or True)
    stop = threading.Event()
    for url in ("", "http://push.example.org", "https://push.example.org:8443"):
        monkeypatch.setattr(push, "settings", dataclasses.replace(push.settings, push_gateway=url))
        push_gateway.start(stop)
        assert not asked.wait(0.2), url
    monkeypatch.setattr(push, "settings", dataclasses.replace(push.settings, push_gateway="https://push.example.org"))
    push_gateway.start(stop)
    assert asked.wait(2)
    stop.set()
