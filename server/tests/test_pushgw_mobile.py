"""Push-Gateway für iPhone und Android: Geräte anlegen, Token-Wechsel, Aufräumen und der Weg einer Nachricht von
`push.send_push` der Instanz bis zu den nachgebauten Servern von Apple und Google (`push_fakes.py`). Braucht keine
Datenbank der Instanz; die Desktop-App prüft `test_pushgw.py`."""

import asyncio
import base64
import json
import logging
import os
import socket
import sqlite3
import threading
import time
from types import SimpleNamespace

import http_ece
import httpx
import jwt
import pytest
import uvicorn
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from websockets.sync.client import connect

from clubforge import push
from clubforge.pushgw import app as gwapp
from clubforge.pushgw.apns import Apns, ApnsKey, payload
from clubforge.pushgw.fcm import Fcm
from clubforge.pushgw.provider import Push, Result
from clubforge.pushgw.relay import Relay
from clubforge.pushgw.store import DEVICE_IDLE, MOBILE_IDLE, Store, Target

from .push_fakes import APNS_KEY, APP_ID, FCM_KEY, TEAM, FakeApns, FakeFcm, fcm_error

SIGNER = push.vapid_signer(ec.generate_private_key(ec.SECP256R1()))
IOS = Target("apns", "ab" * 32, "token", "production", APP_ID)


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def b64d(v: str) -> bytes:
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


def pub(key) -> bytes:
    return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


class Gateway:
    def __init__(self, tmp_path, **kw) -> None:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        self.base = f"http://127.0.0.1:{port}"
        self.app = gwapp.create_app(public_url=self.base, db_path=str(tmp_path / "gw.sqlite"), **kw)
        self.store: Store = self.app.state.store
        self.server = uvicorn.Server(uvicorn.Config(self.app, host="127.0.0.1", port=port, log_level="warning"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        wait(lambda: self.server.started)
        self.http = httpx.Client(base_url=self.base, timeout=10)
        self.extra = frozenset({f"127.0.0.1:{port}"})

    def stop(self) -> None:
        self.http.close()
        self.server.should_exit = True
        self.thread.join(5)


def wait(cond, timeout: float = 5) -> None:
    end = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < end, "Zeit abgelaufen"
        time.sleep(0.02)


@pytest.fixture
def apple(tmp_path):
    f = FakeApns(tmp_path)
    yield f
    f.stop()


@pytest.fixture
def google():
    f = FakeFcm()
    yield f
    f.stop()


@pytest.fixture
def gw(tmp_path, apple, google):
    apns = Apns(TEAM, {e: ApnsKey(e, APNS_KEY) for e in ("production", "sandbox")},
                urls={"production": apple.url, "sandbox": apple.url}, verify=apple.verify)
    fcm = Fcm("p", "a@example.org", FCM_KEY, url=google.url, token_url=f"{google.url}/token")
    g = Gateway(tmp_path, apns=apns, fcm=fcm, relay_timeout=1.0)
    yield g
    g.stop()


def body(platform: str = "ios", **kw) -> dict:
    t = {"ios": {"transport": "apns", "target": os.urandom(32).hex()},
         "android": {"transport": "fcm", "target": "fcm:" + b64(os.urandom(60))}}[platform]
    return {"platform": platform, **t, "target_kind": "token", "environment": "production", "app_id": APP_ID, **kw}


class Phone:
    """App auf dem Handy: ein Gerät, je Verein ein Endpunkt mit eigenen Schlüsseln."""

    def __init__(self, gw: Gateway, platform: str = "ios", confirmed: bool = True, **kw) -> None:
        self.gw, self.body = gw, body(platform, **kw)
        r = gw.http.post("/v1/devices", json=self.body)
        assert r.status_code == 201, r.text
        self.id, self.h = r.json()["device_id"], {"Authorization": f"Bearer {r.json()['token']}"}
        if confirmed:
            wait(lambda: self.device.confirmed)
        self.priv, self.auth = ec.generate_private_key(ec.SECP256R1()), os.urandom(16)
        self.endpoint_id, self.sub = self.club()

    def club(self):
        r = self.gw.http.post("/v1/endpoints", json={"vapid_key": b64(pub(SIGNER.public_key))}, headers=self.h)
        assert r.status_code == 201, r.text
        return r.json()["endpoint_id"], SimpleNamespace(endpoint=r.json()["endpoint"], auth=b64(self.auth),
                                                        p256dh=b64(pub(self.priv.public_key())))

    @property
    def device(self):
        return self.gw.store.device(self.id)

    def send(self, data: dict | None = None, sub=None, **kw):
        return push.send_push(sub or self.sub, data or {"title": "x"}, signer=SIGNER, extra_hosts=self.gw.extra, **kw)

    def put(self, **kw) -> httpx.Response:
        return self.gw.http.put("/v1/devices/me/target", headers=self.h,
                                json={k: v for k, v in (self.body | kw).items() if k != "platform"})

    def decrypt(self, v: str) -> dict:
        return json.loads(http_ece.decrypt(b64d(v), private_key=self.priv, auth_secret=self.auth, version="aes128gcm"))


# ---------------------------------------------------------------- Speicher

# Stand 0.7.0, wörtlich: So sehen bestehende Dateien aus
SCHEMA_070 = """
CREATE TABLE device (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, platform TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'ws', created_at REAL NOT NULL, last_seen REAL NOT NULL);
CREATE TABLE endpoint (id TEXT PRIMARY KEY, opaque TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE, vapid_key BLOB NOT NULL, created_at REAL NOT NULL);
CREATE INDEX endpoint_device ON endpoint(device_id);
CREATE TABLE message (id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL REFERENCES endpoint(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE, payload BLOB NOT NULL, topic TEXT,
  urgency TEXT NOT NULL, created_at REAL NOT NULL, expires_at REAL NOT NULL, seq INTEGER NOT NULL);
CREATE INDEX message_device ON message(device_id, seq);
CREATE INDEX message_topic ON message(endpoint_id, topic);
"""


def test_existing_database_is_migrated(tmp_path):
    path = str(tmp_path / "alt.sqlite")
    db = sqlite3.connect(path)
    db.executescript(SCHEMA_070)
    db.execute("INSERT INTO device VALUES ('d', 'h', 'macos', 'ws', 1000, 1000)")
    db.execute("INSERT INTO endpoint VALUES ('e', 'o', 'd', x'04', 1000)")
    db.execute("INSERT INTO message VALUES ('m', 'e', 'd', x'01', NULL, 'normal', 1000, 5000, 7)")
    db.commit()
    db.close()
    for _ in range(2):  # der zweite Start findet nichts mehr zu tun
        s = Store(path, clock=lambda: 2000.0)
        d = s.device("d")
        assert d.transport == "ws" and d.target is None and s.endpoint_by_opaque("o").device_id == "d"
        assert [m.id for m in s.pending("d")] == ["m"]
        phone, _ = s.create_device("ios", IOS)
        assert s.device(phone).target == IOS and not s.device(phone).confirmed
        s.close()


def test_idle_time_differs(tmp_path):
    now = [1000.0]
    s = Store(str(tmp_path / "s.sqlite"), clock=lambda: now[0])
    desktop, phone, active = s.create_device("macos")[0], s.create_device("ios", IOS)[0], s.create_device("ios", IOS)[0]
    now[0] += DEVICE_IDLE + 1
    assert s.housekeeping()[1] == 1 and s.device(desktop) is None and s.device(phone)
    s.set_target(active, IOS)  # Start der App
    now[0] = 1000.0 + MOBILE_IDLE + 1
    assert MOBILE_IDLE == 270 * 24 * 3600
    assert s.housekeeping()[1] == 1 and s.device(phone) is None and s.device(active)


def test_new_target_must_be_confirmed_again(tmp_path):
    s = Store(str(tmp_path / "s.sqlite"))
    d, _ = s.create_device("ios", IOS)
    s.confirm(d, IOS.target, "sandbox")
    assert s.device(d).confirmed and s.device(d).target.environment == "sandbox"
    s.set_target(d, IOS)  # dieselbe Meldung: bestätigt bleibt es, die berichtigte Umgebung auch
    assert s.device(d).confirmed and s.device(d).target.environment == "sandbox"
    new = Target("apns", "cd" * 32, "token", "production", APP_ID)
    s.set_target(d, new)
    assert s.device(d).target == new and not s.device(d).confirmed
    s.confirm(d, IOS.target, "production")  # verspätete Antwort zum alten Ziel
    assert not s.device(d).confirmed and not s.drop_target(d, IOS.target)
    assert s.drop_target(d, new.target) and s.device(d) is None


# ---------------------------------------------------------------- Geräte


def test_device_input(gw):
    def post(b):
        return gw.http.post("/v1/devices", json=b)

    assert post({"platform": "macos"}).status_code == 201  # Desktop-App wie bisher
    for bad in (body(transport="fcm"), body("android", transport="apns"), body(target_kind="fid"),
                body(target="../../x" * 8), body(target="abc"), body("android", target="a b" * 10),
                body(environment="test"), {"platform": "ios"}, {"platform": "amiga"}):
        assert post(bad).status_code == 422, bad
    r = post(body(app_id="org.example.fremd"))
    assert (r.status_code, r.json()["code"]) == (422, "unknown_app")
    assert post(body("android", target_kind="fid", target="cAbCdEfGhIjKlMnOpQrStU")).status_code == 201


@pytest.mark.parametrize(("host", "want"), [
    ("192.0.2.1", "192.0.2.1"), ("::ffff:192.0.2.1", "192.0.2.1"),  # Proxy mit gemeinsamem IPv4/IPv6-Socket
    ("2001:db8:1:2:3::4", "2001:db8:1:2::/64"), ("testclient", "testclient")])
def test_client_key(host, want):
    assert gwapp.client_key(SimpleNamespace(client=SimpleNamespace(host=host))) == want


def test_transport_not_set_up(tmp_path, google):
    fcm = Fcm("p", "a@example.org", FCM_KEY, url=google.url, token_url=f"{google.url}/token")
    g = Gateway(tmp_path, fcm=fcm)
    try:
        assert g.http.get("/v1/info").json() == {"transports": ["ws", "fcm"]}
        r = g.http.post("/v1/devices", json=body())
        assert (r.status_code, r.json()["code"]) == (503, "transport_unavailable")
        assert g.http.post("/v1/devices", json=body("android")).status_code == 201
    finally:
        g.stop()


def test_info(gw):
    assert gw.http.get("/v1/info").json() == {"transports": ["ws", "apns", "fcm"]}


def test_put_target(gw, apple):
    p = Phone(gw)
    before = len(apple.seen)
    assert p.put().status_code == 204 and p.device.confirmed
    assert len(apple.seen) == before  # bekanntes Ziel: keine Test-Mitteilung bei jedem Start
    r = p.put(target="cd" * 32)
    assert r.status_code == 204 and not r.content
    wait(lambda: p.device.confirmed)
    assert p.device.target.target == "cd" * 32
    assert p.send() == ("ok", "") and apple.seen[-1].path.endswith("cd" * 32)
    assert p.put(app_id="org.example.fremd").status_code == 422
    assert p.put(**{k: body("android")[k] for k in ("transport", "target")}).status_code == 422
    unknown = {"Authorization": "Bearer x"}
    assert gw.http.put("/v1/devices/me/target", json=body(), headers=unknown).status_code == 401
    desk = gw.http.post("/v1/devices", json={"platform": "macos"}).json()
    r = gw.http.put("/v1/devices/me/target", json=body(), headers={"Authorization": f"Bearer {desk['token']}"})
    assert (r.status_code, r.json()["code"]) == (409, "not_mobile")


def test_invented_token_disappears(gw, apple, google):
    apple.reply = lambda _: (400, {"reason": "BadDeviceToken"})
    google.reply = lambda _: fcm_error(404, "NOT_FOUND", "UNREGISTERED")
    for platform in ("ios", "android"):
        r = gw.http.post("/v1/devices", json=body(platform)).json()
        wait(lambda r=r: gw.store.device(r["device_id"]) is None)
        h = {"Authorization": f"Bearer {r['token']}"}
        assert gw.http.put("/v1/devices/me/target", json=body(platform), headers=h).status_code == 401


def test_phone_has_no_stream(gw):
    with pytest.raises(Exception):  # noqa: B017 – Handshake abgelehnt
        connect(gw.base.replace("http", "ws") + "/v1/stream", additional_headers=Phone(gw).h, open_timeout=5)


def test_devices_per_target_are_limited(gw):
    """Dasselbe Token mit vielen Geräten würde die Grenze je Gerät aushebeln. Wer ein fremdes Token kennt, darf das
    echte Gerät dabei nicht verdrängen."""
    real = Phone(gw)
    same = {"target": real.body["target"]}
    others = [Phone(gw, **same) for _ in range(2)]
    r = gw.http.post("/v1/devices", json=body(**same))
    assert (r.status_code, r.json()["code"]) == (409, "too_many_devices")
    foreign = Phone(gw)
    r = foreign.put(**same)  # auch nicht über einen Token-Wechsel
    assert (r.status_code, r.json()["code"]) == (409, "too_many_devices")
    assert foreign.device.target.target == foreign.body["target"]
    assert real.send() == ("ok", "") and real.put().status_code == 204
    assert gw.http.delete("/v1/devices/me", headers=others[0].h).status_code == 200
    assert Phone(gw, **same).send() == ("ok", "")


def test_registrations_per_target_are_limited(gw):
    """Löschen und neu anlegen setzt die Grenze je Gerät nicht beliebig oft zurück."""
    b = body()
    for _ in range(10):
        r = gw.http.post("/v1/devices", json=b)
        assert r.status_code == 201
        gw.http.delete("/v1/devices/me", headers={"Authorization": f"Bearer {r.json()['token']}"})
    assert gw.http.post("/v1/devices", json=b).status_code == 429
    assert gw.http.post("/v1/devices", json=body()).status_code == 201


def test_unused_device_makes_room(tmp_path):
    """Geräte ohne Endpunkt (abgebrochene Anmeldung) weichen nach einer Stunde, benutzte nie."""
    now = [1000.0]
    s = Store(str(tmp_path / "s.sqlite"), clock=lambda: now[0])
    used, a, b = (s.create_device("ios", IOS)[0] for _ in range(3))
    s.create_endpoint(used, b"k")
    assert s.create_device("ios", IOS) is None
    now[0] += 3601
    s.create_endpoint(b, b"k")
    new, _ = s.create_device("ios", IOS)
    assert s.device(a) is None and s.device(used) and s.device(b)
    s.create_endpoint(new, b"k")
    now[0] += 200 * 24 * 3600
    assert s.create_device("ios", IOS) is None and s.device(used)


# ---------------------------------------------------------------- Nachrichten


def test_push_reaches_iphone_and_android(gw, apple, google):
    for platform, fake in (("ios", apple), ("android", google)):
        p = Phone(gw, platform)
        assert p.send({"title": "Hallo", "url": "/chats/1"}, topic="t1", urgency="high") == ("ok", "")
        got = fake.seen[-1].body
        e, b = (got["cf"]["e"], got["cf"]["b"]) if platform == "ios" else \
            (got["message"]["data"]["cf_e"], got["message"]["data"]["cf_b"])
        assert e == p.endpoint_id and p.decrypt(b) == {"title": "Hallo", "url": "/chats/1"}
        assert gw.store.queued(p.id) == 0  # nichts abgelegt
        assert "Hallo" not in json.dumps(got)


def test_gone_deletes_device_for_all_clubs(gw, apple):
    p = Phone(gw)
    _, other = p.club()
    apple.reply = lambda _: (410, {"reason": "Unregistered", "timestamp": 1})
    n = len(apple.seen)
    assert p.send() == ("gone", "HTTP 410")
    assert p.device is None
    assert p.send(sub=other) == ("gone", "HTTP 404") and len(apple.seen) == n + 1  # Apple nicht noch einmal fragen


@pytest.mark.parametrize("reply", [(403, {"reason": "InvalidProviderToken"}), (400, {"reason": "BadTopic"}),
                                   (429, {"reason": "TooManyRequests"}), (500, {"reason": "InternalServerError"}),
                                   (418, {}), "hang"])
def test_our_own_faults_never_delete(gw, apple, reply):
    """Die Instanz muss `retry` sehen: Bei `rejected` löscht sie das Abo nach fünf Nachrichten."""
    p = Phone(gw)
    apple.reply = lambda _: reply
    t = time.monotonic()
    assert p.send()[0] == "retry"
    assert time.monotonic() - t < 3
    apple.reply = lambda _: (200, {})
    assert p.send() == ("ok", "")


class Scripted:
    """Anbieter mit vorgegebenen Ergebnissen; "hang" antwortet nie."""

    production = True

    def __init__(self) -> None:
        self.calls, self.result = 0, Result("ok")

    def ready(self, _: Target) -> bool:
        return True

    async def send(self, *_) -> Result:
        self.calls += 1
        if self.result == "hang":
            await asyncio.sleep(60)
        return self.result


def test_silent_provider_is_paused(tmp_path):
    """Antwortet Apple nicht, kostet jede Nachricht das ganze Zeitlimit, und die Instanz stellt der Reihe nach zu."""
    now = [1000.0]
    store, apns, fcm = Store(str(tmp_path / "s.sqlite")), Scripted(), Scripted()
    relay = Relay(store, apns, fcm, timeout=0.05, clock=lambda: now[0])
    phone = store.device(store.create_device("ios", IOS)[0])
    android = store.device(store.create_device("android", Target("fcm", "x" * 20, "token", "production", APP_ID))[0])
    message = Push("e", b"x", 60)

    def send(device=phone):
        r = asyncio.run(relay.send(device, message))
        return r.status, r.reason

    def results(*rs):
        out = []
        for apns.result in rs:
            out.append(send())
        return out

    # nur in Folge: eine Antwort dazwischen, auch eine schlechte, beginnt von vorn
    read_timeout = Result("unavailable", "ReadTimeout", timeout=True)
    results("hang", read_timeout, Result("unavailable", "Shutdown"), "hang", "hang")
    assert apns.calls == 5 and results(Result("ok")) == [("ok", "")]
    results("hang", "hang", "hang")
    n = apns.calls
    assert results("hang", "hang") == [("unavailable", "paused")] * 2 and apns.calls == n
    assert send(android) == ("ok", "") and store.device(phone.id)  # Google läuft weiter, das Gerät bleibt
    now[0] += 30
    assert results("hang") == [("unavailable", "timeout")] and apns.calls == n + 1  # Probeversuch
    assert results(Result("ok")) == [("unavailable", "paused")] and apns.calls == n + 1  # gescheitert: wieder Pause
    now[0] += 30
    assert results(Result("ok"), "hang", Result("ok")) == [("ok", ""), ("unavailable", "timeout"), ("ok", "")]


def test_only_one_probe_at_a_time(tmp_path):
    now = [1000.0]
    store, apns = Store(str(tmp_path / "s.sqlite")), Scripted()
    relay = Relay(store, apns, None, timeout=0.05, clock=lambda: now[0])
    phone = store.device(store.create_device("ios", IOS)[0])

    async def burst(n):
        return [r.reason for r in await asyncio.gather(*(relay.send(phone, Push("e", b"x", 60)) for _ in range(n)))]

    apns.result = "hang"
    asyncio.run(burst(3))
    now[0] += 30
    assert sorted(asyncio.run(burst(5))) == ["paused"] * 4 + ["timeout"] and apns.calls == 4


def test_info_needs_the_production_key(tmp_path, apple):
    """Nur Sandbox: Store-Builds könnten sich nicht anmelden, also bietet die App nichts an."""
    apns = Apns(TEAM, {"sandbox": ApnsKey("s", APNS_KEY)}, urls={"sandbox": apple.url}, verify=apple.verify)
    g = Gateway(tmp_path, apns=apns)
    try:
        assert g.http.get("/v1/info").json() == {"transports": ["ws"]}
        assert g.http.post("/v1/devices", json=body(environment="sandbox")).status_code == 201
    finally:
        g.stop()


def test_unexpected_error_never_deletes(gw, monkeypatch):
    p = Phone(gw)

    async def broken(*_):
        raise RuntimeError("kaputt")

    monkeypatch.setattr(gw.app.state.relay.providers["apns"], "send", broken)
    assert p.send() == ("retry", "HTTP 503") and p.device


def test_token_change_while_sending(gw, apple):
    p = Phone(gw)

    def reply(s):
        if s.path.endswith(p.body["target"]):
            p.gw.store.set_target(p.id, Target("apns", "cd" * 32, "token", "production", APP_ID))
            return 410, {"reason": "Unregistered"}
        return 200, {}

    apple.reply = reply
    assert p.send() == ("retry", "HTTP 503")
    assert p.send() == ("ok", "") and p.device.target.target == "cd" * 32


def test_wrong_environment_is_corrected(gw, apple):
    apple.reply = lambda s: (200, {}) if jwt.get_unverified_header(s.headers["authorization"][7:])["kid"] == \
        "sandbox" else (400, {"reason": "BadDeviceToken"})
    p = Phone(gw)
    assert p.device.target.environment == "sandbox"
    n = len(apple.seen)
    assert p.send() == ("ok", "") and len(apple.seen) == n + 1  # direkt an die richtige
    assert p.put().status_code == 204 and p.device.target.environment == "sandbox"


def test_size_limit(gw, apple):
    p = Phone(gw)
    n = gwapp.MAX_MOBILE_PAYLOAD
    assert len(payload(Push(p.endpoint_id, b"x" * n, 60))) <= 4096
    fits = n - 103 - len('{"title":""}')  # Verschlüsselung macht den Klartext 103 Byte länger
    assert p.send({"title": "x" * fits}) == ("ok", "")
    assert p.send({"title": "x" * (fits + 1)}) == ("rejected", "HTTP 413")
    # längste Nachricht aus delivery._prepare_push: 120 und 200 Zeichen, je vier Byte
    big = {"title": "🚴" * 120, "url": "/chats/" + "x" * 200, "priority": "normal", "body": "🚴" * 200,
           "tag": "conv:" + "x" * 40, "count": 12}
    assert p.send(big) == ("ok", "")


def test_unconfirmed_device_is_limited(gw, apple):
    apple.reply = lambda _: (503, {"reason": "Shutdown"})
    p = Phone(gw, confirmed=False)
    for _ in range(10):
        assert p.send() == ("retry", "HTTP 503")
    assert p.send() == ("retry", "HTTP 429")
    apple.reply = lambda _: (200, {})
    assert p.put().status_code == 204  # nächster Start der App holt die Bestätigung nach
    wait(lambda: p.device.confirmed)
    assert all(p.send() == ("ok", "") for _ in range(12))


def test_limit_per_device_across_clubs(gw):
    p = Phone(gw)
    subs = [p.sub, p.club()[1], p.club()[1]]
    out = [p.send(sub=subs[i % 3])[1] for i in range(121)]
    assert out[:120] == [""] * 120 and out[120] == "HTTP 429"


def test_no_contact_and_no_token_in_the_log(gw, apple, google, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    for name in ("httpx", "clubforge.pushgw"):
        logging.getLogger(name).addHandler(caplog.handler)
    monkeypatch.setattr(push, "settings", SimpleNamespace(vapid_subject="mailto:admin@example.org", host="h",
                                                          push_gateway=""))
    phones = [Phone(gw), Phone(gw, "android")]
    for reply_a, reply_g in (((200, {}), (200, {})),
                             ((403, {"reason": "InvalidProviderToken"}), fcm_error(403, "PERMISSION_DENIED")),
                             ("hang", (500, {})),
                             ((410, {"reason": "Unregistered"}), fcm_error(404, "NOT_FOUND", "UNREGISTERED"))):
        apple.reply, google.reply = (lambda _, r=reply_a: r), (lambda _, r=reply_g: r)
        for p in phones:
            p.send()
    text = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith(("clubforge.pushgw", "httpx")))
    assert "InvalidProviderToken" in text  # das Protokoll wird überhaupt erfasst
    assert "admin@example.org" not in text
    assert not any(p.body["target"] in text for p in phones)
