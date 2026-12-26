"""Push-Gateway (SPEC-desktop § 3): Annahme von Web Push der Instanzen, Abholen über WebSocket, Prüfungen.

Das Gateway läuft hier im Testprozess (uvicorn in einem Faden, eigene SQLite-Datei). Gesendet wird mit demselben Code
wie an Browser (`push.send_push`, pywebpush mit VAPID und `aes128gcm`), abgeholt wie von der Desktop-App; entschlüsselt
wird mit `http_ece`. Am Ende läuft ein Zustellauftrag der Instanz über `delivery` bis zum Gerät.
"""

# ruff: noqa: F811  (importierte Fixtures aus test_delivery werden als Parameter genutzt)

import base64
import json
import os
import socket
import threading
import time
from types import SimpleNamespace
from uuid import UUID

import http_ece
import httpx
import jwt
import pytest
import uvicorn
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text
from websockets.sync.client import connect

from clubforge import push
from clubforge.ids import uuid7
from clubforge.pushgw import store as gwstore
from clubforge.pushgw.app import create_app

from .conftest import PERSONAS
from .test_delivery import MARK, SIGNER, go, make_delivery


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def pub_bytes(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def signer_pub() -> str:
    return b64(SIGNER.public_key.public_bytes(serialization.Encoding.X962,
                                              serialization.PublicFormat.UncompressedPoint))


class Gateway:
    def __init__(self, tmp_path) -> None:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.app = create_app(public_url=self.base, db_path=str(tmp_path / "pushgw.sqlite"),
                              blocked_keys=frozenset({"gesperrt"}))
        self.server = uvicorn.Server(uvicorn.Config(self.app, host="127.0.0.1", port=self.port, log_level="warning",
                                                    ws_ping_interval=None))
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        for _ in range(100):
            if self.server.started:
                break
            time.sleep(0.05)
        self.http = httpx.Client(base_url=self.base, timeout=10)
        self.extra = frozenset({f"127.0.0.1:{self.port}"})

    def stop(self) -> None:
        self.server.should_exit = True
        self.thread.join(5)


@pytest.fixture(scope="module")
def gw(tmp_path_factory):
    g = Gateway(tmp_path_factory.mktemp("pushgw"))
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("CF_PUSH_EXTRA_HOSTS", ",".join(g.extra))
        yield g
    g.stop()


class Device:
    """Eine Desktop-App: Geräte-Token beim Gateway, je Verein ein Endpunkt mit eigenen Schlüsseln."""

    def __init__(self, gw: Gateway, vapid_key: str | None = None) -> None:
        self.gw = gw
        r = gw.http.post("/v1/devices", json={"platform": "macos"})
        assert r.status_code == 201, r.text
        self.id, self.token = r.json()["device_id"], r.json()["token"]
        self.priv = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        r = gw.http.post("/v1/endpoints", json={"vapid_key": vapid_key or signer_pub()}, headers=self.h)
        assert r.status_code == 201, r.text
        self.endpoint_id, self.endpoint = r.json()["endpoint_id"], r.json()["endpoint"]

    @property
    def h(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"}

    @property
    def sub(self):
        return SimpleNamespace(endpoint=self.endpoint, p256dh=b64(pub_bytes(self.priv)), auth=b64(self.auth))

    def send(self, payload: dict, **kw):
        return push.send_push(self.sub, payload, signer=SIGNER, extra_hosts=self.gw.extra, **kw)

    def stream(self):
        return connect(self.gw.base.replace("http", "ws") + "/v1/stream", additional_headers=self.h, open_timeout=5)

    def decrypt(self, msg: dict) -> dict:
        data = base64.urlsafe_b64decode(msg["payload"] + "=" * (-len(msg["payload"]) % 4))
        return json.loads(http_ece.decrypt(data, private_key=self.priv, auth_secret=self.auth, version="aes128gcm"))


def recv(ws, timeout: float = 5) -> dict:
    return json.loads(ws.recv(timeout=timeout))


def drain(ws, timeout: float = 0.5) -> list[dict]:
    out = []
    while True:
        try:
            out.append(recv(ws, timeout))
        except TimeoutError:
            return out


# ---------------------------------------------------------------- Instanz: Allowlist und Abo


def test_gateway_host_is_an_allowed_push_target():
    gw = "https://push.example.org"
    assert push.endpoint_allowed("https://push.example.org/v1/push/abc", frozenset(), gateway=gw)
    assert push.endpoint_allowed("https://push.example.org:443/v1/push/abc", frozenset(), gateway=gw)
    for bad in ("http://push.example.org/v1/push/abc", "https://push.example.org:8443/v1/push/abc",
                "https://evil.example.org/v1/push/abc", "https://push.example.org.evil.example/x"):
        assert not push.endpoint_allowed(bad, frozenset(), gateway=gw), bad
    # ohne Gateway, oder eins ohne https / mit eigenem Port: nichts zusätzlich erlaubt
    for g in ("", "http://push.example.org", "https://push.example.org:8443"):
        assert not push.endpoint_allowed("https://push.example.org/v1/push/abc", frozenset(), gateway=g), g


# ---------------------------------------------------------------- Gateway


def test_push_reaches_connected_device_and_ack_removes_it(gw):
    d = Device(gw)
    with d.stream() as ws:
        assert d.send({"title": "Hallo", "url": "/chats/1", "priority": "normal"}, topic="t1") == ("ok", "")
        m = recv(ws)
        assert m["type"] == "msg" and m["endpoint_id"] == d.endpoint_id and m["topic"] == "t1"
        assert d.decrypt(m) == {"title": "Hallo", "url": "/chats/1", "priority": "normal"}
        assert gw.app.state.store.queued(d.id) == 1
        ws.send(json.dumps({"type": "ack", "id": m["id"]}))
        for _ in range(50):
            if not gw.app.state.store.queued(d.id):
                break
            time.sleep(0.02)
        assert gw.app.state.store.queued(d.id) == 0


def test_offline_queue_topic_replacement_and_redelivery(gw):
    d = Device(gw)
    d.send({"title": "alt"}, topic="chat")
    d.send({"title": "neu"}, topic="chat")
    d.send({"title": "andere"})
    with d.stream() as ws:
        got = drain(ws)
        assert [d.decrypt(m)["title"] for m in got] == ["neu", "andere"]
        ws.send(json.dumps({"type": "ack", "id": got[0]["id"]}))
        time.sleep(0.2)
    # nicht bestätigt: kommt beim nächsten Verbinden wieder
    with d.stream() as ws:
        assert [d.decrypt(m)["title"] for m in drain(ws)] == ["andere"]


def test_new_connection_replaces_old_one(gw):
    d = Device(gw)
    with d.stream() as first, d.stream() as second:
        time.sleep(0.2)
        d.send({"title": "x"})
        assert d.decrypt(recv(second))["title"] == "x"
        with pytest.raises(Exception):  # noqa: B017 – abgelöst: geschlossen, egal mit welcher Ausnahme
            recv(first, 1)


def test_stream_needs_device_token(gw):
    with pytest.raises(Exception):  # noqa: B017 – Handshake abgelehnt
        connect(gw.base.replace("http", "ws") + "/v1/stream", additional_headers={"Authorization": "Bearer falsch"},
                open_timeout=5)


def test_vapid_is_checked(gw):
    d = Device(gw)
    other = push.vapid_signer(ec.generate_private_key(ec.SECP256R1()))
    # fremde Instanz: Endpunkt ist an den Schlüssel der eigenen gebunden
    assert push.send_push(d.sub, {"title": "x"}, signer=other, extra_hosts=gw.extra)[0] == "rejected"
    path = d.endpoint.removeprefix(gw.base)
    body = {"content": b"x" * 40, "headers": {"Content-Encoding": "aes128gcm", "TTL": "60"}}
    assert gw.http.post(path, **body).status_code == 401  # ohne Anmeldung
    key = signer_pub()

    def token(**claims) -> str:
        pem = SIGNER.private_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                               serialization.NoEncryption())
        return jwt.encode({"aud": gw.base, "exp": int(time.time()) + 600, "sub": "mailto:a@example.org", **claims},
                          pem, algorithm="ES256")

    def post(t: str, k: str = key, **headers):
        h = {"Authorization": f"vapid t={t}, k={k}", "Content-Encoding": "aes128gcm", "TTL": "60", **headers}
        return gw.http.post(path, content=b"x" * 40, headers=h)

    assert post(token(aud="https://anders.example.org")).status_code == 401
    assert post(token(exp=int(time.time()) - 10)).status_code == 401
    assert post(token(exp=int(time.time()) + 3 * 24 * 3600)).status_code == 401  # zu lange gültig
    assert post(token(), k="gesperrt").status_code == 403
    assert post(token(), **{"Content-Encoding": "aesgcm"}).status_code == 415
    assert post(token(), TTL="").status_code == 400
    assert post(token(), Topic="mit Leerzeichen").status_code == 400
    assert post(token()).status_code == 201
    r = gw.http.post(path, content=b"x" * 5000, headers={"Authorization": f"vapid t={token()}, k={key}",
                                                        "Content-Encoding": "aes128gcm", "TTL": "60"})
    assert r.status_code == 413


def test_unknown_or_deleted_endpoint_is_gone(gw):
    d = Device(gw)
    r = gw.http.delete(f"/v1/endpoints/{d.endpoint_id}", headers=d.h)
    assert r.status_code == 200
    assert d.send({"title": "x"})[0] == "gone"  # die Instanz löscht ihr Abo daraufhin
    assert gw.http.delete(f"/v1/endpoints/{d.endpoint_id}", headers=d.h).status_code == 404
    other = Device(gw)
    assert gw.http.delete(f"/v1/endpoints/{other.endpoint_id}", headers=d.h).status_code == 404  # fremdes Gerät
    assert gw.http.delete("/v1/devices/me", headers=other.h).status_code == 200
    assert other.send({"title": "x"})[0] == "gone"


def test_endpoint_needs_device_and_valid_key(gw):
    assert gw.http.post("/v1/endpoints", json={"vapid_key": signer_pub()}).status_code == 401
    d = Device(gw)
    assert gw.http.post("/v1/endpoints", json={"vapid_key": b64(b"\x04" + b"\x00" * 64)},
                        headers=d.h).status_code == 422
    assert gw.http.post("/v1/devices", json={"platform": "amiga"}).status_code == 422


def test_ttl_zero_only_while_connected(gw):
    d = Device(gw)
    assert d.send({"title": "weg"}, ttl=0)[0] == "ok"
    assert gw.app.state.store.queued(d.id) == 0


def test_store_limits_and_expiry(tmp_path):
    now = [1000.0]
    s = gwstore.Store(str(tmp_path / "s.sqlite"), clock=lambda: now[0])
    device, _ = s.create_device("windows")
    ep = s.create_endpoint(device, b"\x04" + b"\x01" * 64)
    for i in range(gwstore.MAX_QUEUE_PER_DEVICE + 5):
        s.put(ep, f"{i}".encode(), 60, None, "normal")
    pending = s.pending(device)
    assert len(pending) == gwstore.MAX_QUEUE_PER_DEVICE and pending[0].payload == b"5"  # älteste fallen weg
    now[0] += 61
    assert s.pending(device) == []
    assert s.housekeeping()[0] == gwstore.MAX_QUEUE_PER_DEVICE
    now[0] += gwstore.DEVICE_IDLE + 1
    assert s.housekeeping()[1] == 1 and s.endpoint_by_opaque(ep.opaque) is None
    for _ in range(gwstore.MAX_ENDPOINTS_PER_DEVICE):
        assert s.create_endpoint(s.create_device("macos")[0], b"\x04" + b"\x01" * 64)
    d2, _ = s.create_device("macos")
    for _ in range(gwstore.MAX_ENDPOINTS_PER_DEVICE):
        s.create_endpoint(d2, b"\x04" + b"\x01" * 64)
    assert s.create_endpoint(d2, b"\x04" + b"\x01" * 64) is None


# ---------------------------------------------------------------- Ende zu Ende: Zustellauftrag der Instanz


@pytest.fixture
def member(owner) -> UUID:
    """Mitglied ohne Persona und ohne Geräte (anderes als in test_delivery)."""
    with owner.connect() as c:
        m = c.execute(text("""SELECT id FROM member WHERE status = 'active' AND id <> ALL(:p) ORDER BY id
                              OFFSET 9 LIMIT 1"""), {"p": list(PERSONAS.values())}).scalar_one()
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": m})
    yield m
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": m})
        c.execute(text("DELETE FROM notification_delivery WHERE target_url LIKE :x"), {"x": MARK + "%"})


def test_delivery_job_reaches_desktop_app(gw, owner, member):
    d = Device(gw)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth, device_name)
                          VALUES (:i, :m, :e, :k, :a, 'clubforge auf macOS')"""),
                  {"i": uuid7(), "m": member, "e": d.endpoint, "k": d.sub.p256dh, "a": d.sub.auth})
    did = make_delivery(owner, member, title="Neue Nachricht", body="Hallo", tag="conv:1")
    with d.stream() as ws:
        assert go(did) == 1
        got = d.decrypt(recv(ws))
    assert got["title"] == "Neue Nachricht" and got["body"] == "Hallo" and got["url"] == f"{MARK}/{did}"


@pytest.mark.parametrize("content", [b'{"platform":"linux","x":"' + b"a" * 65536 + b'"}', None])
def test_large_bodies_are_refused_before_parsing(gw, content):
    """Der Dienst gehört allen Vereinen: Niemand darf seinen Speicher füllen, auch nicht ohne Content-Length."""
    r = gw.http.post("/v1/devices", content=content or (b" " * 4096 for _ in range(5)),
                     headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["code"] == "payload_too_large"
