"""Zustellung (SPEC.md F-NOT-01/03, P7 Teil B): Geräte-Abos, Web Push (VAPID, Verschlüsselung, Bündelung, Wiederholung),
Mail (SMTP gegen Mailpit, Abmelden mit einem Klick), Vorprüfungen des Zustell-Jobs.

Der Job läuft hier im Testprozess mit vorgegebener Uhr: Die Aufträge bekommen `not_before` in einer Stunde und der Job
läuft mit „jetzt + 2 Stunden“. So holt der Worker des Stacks (echte Uhr) sie nie ab. Push geht an einen kleinen
Empfänger im Test, der wie ein Push-Dienst annimmt; die Nachricht wird mit den Schlüsseln des „Browsers“ entschlüsselt.
"""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

import base64
import contextlib
import itertools
import json
import os
import threading
import time
from datetime import UTC, date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import http_ece
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text

from clubforge import delivery, keys, mail, push
from clubforge.config import settings
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.mail import build_mail, build_notice_mail, read_unsubscribe_token, unsubscribe_token
from clubforge.notify_model import APP_BLOCKED_TAG
from clubforge.notify_rules import BY_KEY

from .conftest import PERSONAS, token_for
from .test_chats import RUDEL, _cleanup, channel_of, rudel  # noqa: F401
from .test_notifications import post, set_level

MAILPIT = os.environ.get("CF_MAILPIT_URL", "")
LATER = datetime.now(UTC) + timedelta(hours=2)  # „jetzt“ des Jobs
SIGNER_KEY = ec.generate_private_key(ec.SECP256R1())
SIGNER = push.vapid_signer(SIGNER_KEY)
MARK = f"/pytest-delivery/{uuid4().hex[:8]}"  # Ziel-URL-Präfix: daran räumt das Modul seine Aufträge wieder auf


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


# ---------------------------------------------------------------- Testumgebung


class Receiver:
    """Nimmt Push wie ein Push-Dienst an. Der Pfad `/s/<Status>/…` bestimmt die Antwort."""

    def __init__(self) -> None:
        self.got: list[tuple[str, dict, bytes]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                if self.path.startswith("/tropf"):  # hält jede einzelne Frist ein, wird aber nie fertig
                    with contextlib.suppress(OSError):
                        for b in itertools.chain(b"HTTP/1.1 201 ", itertools.repeat(65)):
                            self.wfile.write(bytes([b]))
                            time.sleep(0.05)
                    return
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                outer.got.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
                self.send_response(int(self.path.split("/")[2]))
                self.send_header("Content-Length", "0")
                self.end_headers()

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture(scope="module")
def receiver():
    r = Receiver()
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("CF_PUSH_EXTRA_HOSTS", f"127.0.0.1:{r.port}")
        yield r
    r.server.shutdown()


@pytest.fixture(scope="module")
def member(owner) -> UUID:
    """Ein aktives Mitglied ohne Persona: hat keine Geräte und keine Einstellungen, die andere Tests stören."""
    with owner.connect() as c:
        return c.execute(text("""SELECT id FROM member WHERE status = 'active' AND id <> ALL(:p) ORDER BY id
                                 OFFSET 7 LIMIT 1"""), {"p": list(PERSONAS.values())}).scalar_one()


@pytest.fixture(autouse=True, scope="module")
def _clean(owner, member):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM notification_delivery WHERE target_url LIKE :m"), {"m": MARK + "%"})
        c.execute(text("DELETE FROM push_subscription WHERE endpoint LIKE 'http://127.0.0.1:%' "
                       "OR endpoint LIKE 'https://fcm.googleapis.com/fcm/send/pytest-%'"))
        c.execute(text("DELETE FROM notification WHERE target_url LIKE :m"), {"m": MARK + "%"})
        c.execute(text("DELETE FROM notification_pref WHERE member_id = :m"), {"m": member})


@pytest.fixture(autouse=True)
def _no_devices(owner, member):
    """Jeder Test beginnt ohne Geräte der Testperson."""
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": member})


class Device:
    """Ein „Browser“: Schlüsselpaar und Abo, das auf den Test-Empfänger zeigt."""

    def __init__(self, owner, member: UUID, receiver: Receiver, status: int = 201) -> None:
        self.priv = ec.generate_private_key(ec.SECP256R1())
        self.auth = os.urandom(16)
        self.path = f"/s/{status}/{uuid4().hex}"
        self.endpoint = f"http://127.0.0.1:{receiver.port}{self.path}"
        self.receiver = receiver
        pub = self.priv.public_key().public_bytes(serialization.Encoding.X962,
                                                  serialization.PublicFormat.UncompressedPoint)
        with owner.begin() as c:
            c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth, device_name)
                              VALUES (:i, :m, :e, :k, :a, 'Test')"""),
                      {"i": uuid7(), "m": member, "e": self.endpoint, "k": b64(pub), "a": b64(self.auth)})

    def answer(self, owner, status: int) -> None:
        """Der Push-Dienst dieses Geräts antwortet ab jetzt anders; Abo und Schlüssel bleiben."""
        old, self.path = self.path, f"/s/{status}/{self.path.split('/')[3]}"
        with owner.begin() as c:
            c.execute(text("UPDATE push_subscription SET endpoint = replace(endpoint, :o, :n) WHERE endpoint LIKE :l"),
                      {"o": old, "n": self.path, "l": f"%{old}"})

    def calls(self) -> int:
        """Alle Versuche, auch abgelehnte."""
        return sum(path.split("/")[3] == self.path.split("/")[3] for path, _, _ in self.receiver.got)

    def received(self) -> list[tuple[dict, dict]]:
        """(Kopfzeilen, entschlüsselter Inhalt) aller Push an dieses Gerät."""
        out = []
        for path, headers, body in self.receiver.got:
            if path == self.path:
                data = http_ece.decrypt(body, private_key=self.priv, auth_secret=self.auth, version="aes128gcm")
                out.append((headers, json.loads(data)))
        return out


def make_delivery(owner, member: UUID, channel: str = "push", *, title="Titel", body: str | None = "Text",
                  tag: str | None = None, bundle_title: str | None = None, priority="normal", rule_key="chat_message",
                  message_id: UUID | None = None, conversation_id: UUID | None = None, only_if_unread=False,
                  notification_id: UUID | None = None, created_at: datetime | None = None,
                  command_id: UUID | None = None) -> UUID:
    did = uuid7()
    with owner.begin() as c:
        c.execute(
            text("""INSERT INTO notification_delivery
                      (id, member_id, notification_id, rule_key, channel, priority, not_before, title, body, target_url,
                       message_id, conversation_id, tag, only_if_unread, bundle_title, created_at, command_id)
                    VALUES (:id, :m, :n, :k, :ch, :pr, now() + interval '1 hour', :ti, :b, :u, :msg, :conv, :tag,
                            :un, :bt, coalesce(:ca, now()), :cmd)"""),
            {"id": did, "m": member, "n": notification_id, "k": rule_key, "ch": channel, "pr": priority, "ti": title,
             "b": body, "u": f"{MARK}/{did}", "msg": message_id, "conv": conversation_id, "tag": tag,
             "un": only_if_unread, "bt": bundle_title, "ca": created_at, "cmd": command_id})
    return did


def row(owner, did: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT * FROM notification_delivery WHERE id = :i"), {"i": did}).one()


def go(*ids: UUID, now: datetime = LATER) -> int:
    return delivery.deliver_due(now, only=list(ids), signer=SIGNER)


# ---------------------------------------------------------------- Allowlist


def test_endpoint_allowlist():
    ok = ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/x",
          "https://web.push.apple.com/QXYZ", "https://fcm.googleapis.com:443/x",
          "https://par02p.notify.windows.com/w/?token=x", "https://android.googleapis.com/gcm/send/x"]
    bad = ["http://fcm.googleapis.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.1/x",
           "https://[::1]/x", "https://fcm.googleapis.com.evil.example/x", "https://evilfcm.googleapis.com/x",
           "https://x.fcm.googleapis.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x",
           "https://evil-push.apple.com/x", "https://push.apple.com/x", "ftp://fcm.googleapis.com/x", "", "fcm",
           "https://fcm.googleapis.com/x#frag", "https://" + "a" * 1000 + ".push.apple.com/x",
           "https://docker.internal/x", "https://api:8000/x", "https://postgres/x",
           # Backslash: endet hier noch richtig, verbunden würde mit dem Namen davor
           "https://ziel.example\\.push.apple.com/x", "https://127.0.0.1\\.notify.windows.com/x",
           "https://web.push.apple.com/a\\b", "https://web.push.apple.com/a b", "https://ziel_.push.apple.com/x"]
    for u in ok:
        assert push.endpoint_allowed(u, frozenset()), u
    for u in bad:
        assert not push.endpoint_allowed(u, frozenset()), u
    # Test-Ziel: nur genau dieser Host mit Port, auch ohne https
    extra = frozenset({"127.0.0.1:9999"})
    assert push.endpoint_allowed("http://127.0.0.1:9999/s/201/x", extra)
    assert not push.endpoint_allowed("http://127.0.0.1:9998/x", extra)
    assert not push.endpoint_allowed("http://127.0.0.1/x", extra)


def test_a_dripping_push_service_does_not_hold_the_delivery(receiver, monkeypatch):
    """Der Faden für Push und Mail ist einer für alle: Die Antwort hat eine Gesamtfrist."""
    monkeypatch.setattr(push, "TOTAL_S", 1.0)
    ec_key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    sub = SimpleNamespace(endpoint=f"http://127.0.0.1:{receiver.port}/tropf",
                          auth=base64.urlsafe_b64encode(b"a" * 16).decode(),
                          p256dh=base64.urlsafe_b64encode(ec_key).decode())
    began = time.monotonic()
    assert push.send_push(sub, {"title": "x"})[0] == "retry" and time.monotonic() - began < 5


def test_device_names():
    assert push.device_name_from("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0") == (
        "Firefox auf Linux")
    assert push.device_name_from("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 "
                                 "Mobile Safari/604.1") == "Safari auf iPhone"
    assert push.device_name_from(None) == "Browser"


# ---------------------------------------------------------------- REST: Geräte


def auth(who: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(who)}"}


def sub_body(endpoint: str | None = None, **kw) -> dict:
    priv = ec.generate_private_key(ec.SECP256R1())
    pub = priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return {"endpoint": endpoint or f"https://fcm.googleapis.com/fcm/send/pytest-{uuid4().hex}",
            "keys": {"p256dh": b64(pub), "auth": b64(os.urandom(16))}, "expirationTime": None, **kw}


def test_vapid_key_is_public_and_valid(client):
    r = client.get("/api/v1/push/vapid-key")  # ohne Anmeldung
    assert r.status_code == 200
    raw = base64.urlsafe_b64decode(r.json()["public_key"] + "==")
    assert len(raw) == 65 and raw[0] == 4
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)  # gültiger Punkt
    assert r.json()["public_key"] == keys.vapid_public_b64()


def test_subscriptions_crud_and_privacy(client, member):
    other = PERSONAS["tom"]
    assert client.post("/api/v1/me/push-subscriptions", json=sub_body()).status_code == 401
    assert client.get("/api/v1/me/push-subscriptions").status_code == 401
    body = sub_body(device_name="  Mein Telefon ")
    ua = {"User-Agent": "Firefox/130.0 Linux"}
    r = client.post("/api/v1/me/push-subscriptions", json=body, headers=auth(member) | ua)
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    assert r.json()["device_name"] == "Mein Telefon"
    lst = client.get("/api/v1/me/push-subscriptions", headers=auth(member)).json()
    assert [(s["id"], s["endpoint"], s["device_name"]) for s in lst] == [(sid, body["endpoint"], "Mein Telefon")]
    assert lst[0]["last_success_at"] is None and lst[0]["created_at"].endswith("Z")
    # andere Personen sehen und löschen fremde Geräte nicht
    assert client.get("/api/v1/me/push-subscriptions", headers=auth(other)).json() == []
    assert client.delete(f"/api/v1/me/push-subscriptions/{sid}", headers=auth(other)).status_code == 404
    # erneutes Anmelden desselben Browsers aktualisiert, legt kein zweites Gerät an
    again = client.post("/api/v1/me/push-subscriptions", json=body, headers=auth(member))
    assert again.status_code == 201 and again.json()["id"] == sid
    assert len(client.get("/api/v1/me/push-subscriptions", headers=auth(member)).json()) == 1
    # gemeinsam genutzter Browser: das neue Konto übernimmt das Abo, das alte verliert es
    taken = client.post("/api/v1/me/push-subscriptions", json=body, headers=auth(other))
    assert taken.status_code == 201
    assert client.get("/api/v1/me/push-subscriptions", headers=auth(member)).json() == []
    assert [s["endpoint"] for s in client.get("/api/v1/me/push-subscriptions", headers=auth(other)).json()] == [
        body["endpoint"]]
    assert client.delete(f"/api/v1/me/push-subscriptions/{taken.json()['id']}", headers=auth(other)).status_code == 200
    assert client.delete(f"/api/v1/me/push-subscriptions/{taken.json()['id']}", headers=auth(other)).status_code == 404


def test_subscribe_validation(client, member):
    h = auth(member)
    post_ = lambda b: client.post("/api/v1/me/push-subscriptions", json=b, headers=h)  # noqa: E731
    assert post_(sub_body("http://fcm.googleapis.com/fcm/send/x")).status_code == 422  # kein https
    assert post_(sub_body("https://intern.example/x")).status_code == 422  # kein bekannter Push-Dienst
    assert post_(sub_body("https://127.0.0.1/x")).status_code == 422
    assert post_(sub_body("https://api:8000/api/v1/healthz")).status_code == 422
    bad_key = sub_body()
    bad_key["keys"]["p256dh"] = b64(b"\x02" + os.urandom(64))  # kein unkomprimierter Punkt (erstes Byte ≠ 4)
    assert post_(bad_key).json()["code"] == "invalid_keys"
    short_auth = sub_body()
    short_auth["keys"]["auth"] = b64(os.urandom(8))
    assert post_(short_auth).json()["code"] == "invalid_keys"
    assert post_({"endpoint": "https://fcm.googleapis.com/x"}).status_code == 422
    assert client.get("/api/v1/me/push-subscriptions", headers=h).json() == []


def test_at_most_twenty_devices(client, member):
    for _ in range(22):
        assert client.post("/api/v1/me/push-subscriptions", json=sub_body(), headers=auth(member)).status_code == 201
    assert len(client.get("/api/v1/me/push-subscriptions", headers=auth(member)).json()) == 20


def test_rls_for_api_role(api_engine, owner, member, receiver):
    d = Device(owner, member, receiver)
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(PERSONAS["tom"])})
        assert c.execute(text("SELECT count(*) FROM push_subscription")).scalar_one() == 0  # fremde Zeilen unsichtbar
        assert c.execute(text("DELETE FROM push_subscription WHERE endpoint = :e"), {"e": d.endpoint}).rowcount == 0
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member)})
        assert c.execute(text("SELECT count(*) FROM push_subscription")).scalar_one() == 1
    # Anlegen nur über die Funktion, Aufträge und Mail-Zustand gar nicht
    for sql in ("INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth) VALUES (gen_random_uuid(), "
                "cf_member(), 'https://fcm.googleapis.com/x', repeat('a', 87), repeat('b', 22))",
                "UPDATE push_subscription SET failures = 9", "SELECT 1 FROM member_mail_state"):
        with pytest.raises(Exception, match="permission denied|row-level security"), api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member)})
            c.execute(text(sql))


# ---------------------------------------------------------------- Push senden


def test_push_is_encrypted_and_signed(owner, member, receiver):
    dev = Device(owner, member, receiver)
    did = make_delivery(owner, member, title="Mia in Rennrad-Kanal", body="Hallo zusammen", tag=str(uuid4()),
                        priority="high")
    assert go(did) == 1
    r = row(owner, did)
    assert (r.status, r.attempts, r.reason) == ("sent", 1, None) and r.sent_at == LATER
    (headers, data), = dev.received()
    assert data == {"id": str(did), "title": "Mia in Rennrad-Kanal", "body": "Hallo zusammen", "url": r.target_url,
                    "priority": "high", "tag": r.tag, "count": 1}
    assert headers["content-encoding"] == "aes128gcm" and headers["urgency"] == "high"
    assert headers["ttl"] == str(24 * 3600) and len(headers["topic"]) == 32
    # VAPID: Schlüssel im Kopf ist der des Absenders; die Signatur gehört zum Push-Dienst (aud)
    scheme, _, rest = headers["authorization"].partition(" ")
    parts = dict(p.strip().split("=", 1) for p in rest.split(","))
    assert scheme == "vapid" and parts["k"] == keys.vapid_public_b64(SIGNER_KEY)
    claims = jwt.decode(parts["t"], SIGNER_KEY.public_key(), algorithms=["ES256"], audience=f"http://127.0.0.1:{receiver.port}")
    assert claims["sub"] and claims["exp"] > time.time()
    with owner.connect() as c:
        s = c.execute(text("SELECT last_success_at, failures FROM push_subscription WHERE member_id = :m"),
                      {"m": member}).one()
    assert s.last_success_at == LATER and s.failures == 0


def test_push_without_text_for_ttl_conversations(owner, member, receiver):
    """Der Consumer legt Aufträge zu selbstlöschenden Unterhaltungen ohne Text an; im Push steht dann kein `body`."""
    dev = Device(owner, member, receiver)
    go(make_delivery(owner, member, body=None))
    (_, data), = dev.received()
    assert "body" not in data and data["title"] == "Titel"


def test_push_without_tag_has_own_topic(owner, member, receiver):
    """Eine Wiederholung ersetzt die erste Anzeige auch ohne `tag`: Kennung ist der Auftrag."""
    dev = Device(owner, member, receiver)
    ids = [make_delivery(owner, member) for _ in range(2)]
    for did in ids:
        go(did)
    got = dev.received()
    assert [d["id"] for _, d in got] == [str(i) for i in ids] and all("tag" not in d for _, d in got)
    assert [h["topic"] for h, _ in got] == [push.topic_for(b64(dev.auth), str(i)) for i in ids]


def test_badge_only_for_gateway_devices(owner, member, receiver, monkeypatch):
    """Browser zeigen keine Zahl am Symbol; gezählt wird nur, wenn ein Gerät am Push-Gateway hängt (test_badge.py)."""
    dev = Device(owner, member, receiver)
    counted = []
    monkeypatch.setattr(delivery.badge, "unread", lambda *a: counted.append(a) or 7)
    go(make_delivery(owner, member))
    monkeypatch.setattr(push, "gateway_host", lambda *a: "127.0.0.1")
    go(make_delivery(owner, member))
    assert [d.get("badge") for _, d in dev.received()] == [None, 7] and len(counted) == 1


def test_push_goes_to_all_devices(owner, member, receiver):
    a, b = Device(owner, member, receiver), Device(owner, member, receiver)
    did = make_delivery(owner, member)
    go(did)
    assert len(a.received()) == len(b.received()) == 1
    assert row(owner, did).status == "sent"


def test_bundling_within_two_minutes(owner, member, receiver):
    dev = Device(owner, member, receiver)
    tag = str(uuid4())
    title = "Mia in Rennrad-Kanal"
    bt = "{n} neue Nachrichten in Rennrad-Kanal"
    ids = [make_delivery(owner, member, title=title, body=f"Nachricht {i}", tag=tag, bundle_title=bt) for i in range(3)]
    for i, did in enumerate(ids):
        go(did, now=LATER + timedelta(seconds=20 * i))
    got = [d for _, d in dev.received()]
    assert [d["title"] for d in got] == [title, bt.replace("{n}", "2"), bt.replace("{n}", "3")]
    assert [d["count"] for d in got] == [1, 2, 3]
    assert got[2]["body"] == "Nachricht 2"
    assert len({h["topic"] for h, _ in dev.received()}) == 1  # der Push-Dienst ersetzt die wartende
    # nach mehr als zwei Minuten Pause beginnt wieder bei 1; eine andere Unterhaltung zählt für sich
    later = make_delivery(owner, member, title=title, tag=tag, bundle_title=bt)
    go(later, now=LATER + timedelta(minutes=5))
    other = make_delivery(owner, member, title="Anderer", tag=str(uuid4()), bundle_title="{n} neue Nachrichten in X")
    go(other, now=LATER + timedelta(minutes=5, seconds=10))
    assert [d["count"] for _, d in dev.received()][3:] == [1, 1]


def test_topic_does_not_link_devices(owner, member, receiver):
    """Push-Dienst und Gateway sollen nicht sehen, welche Geräte zur selben Unterhaltung gehören."""
    a, b = Device(owner, member, receiver), Device(owner, member, receiver)
    tag, other = str(uuid4()), str(uuid4())
    for t in (tag, tag, other):
        go(make_delivery(owner, member, tag=t))
    topics = [[h["topic"] for h, _ in d.received()] for d in (a, b)]
    for first, second, third in topics:
        assert first == second != third
    assert not set(topics[0]) & set(topics[1])


def test_gone_subscription_is_deleted(owner, member, receiver):
    gone, good = Device(owner, member, receiver, status=410), Device(owner, member, receiver)
    did = make_delivery(owner, member)
    go(did)
    assert row(owner, did).status == "sent"  # das andere Gerät hat angenommen
    with owner.connect() as c:
        left = c.execute(text("SELECT endpoint FROM push_subscription WHERE member_id = :m"),
                         {"m": member}).scalars().all()
    assert left == [good.endpoint] and len(gone.receiver.got) >= 1
    # nur ein erloschenes Gerät: nichts mehr zu tun
    only_gone = Device(owner, member, receiver, status=404)
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE endpoint = :e"), {"e": good.endpoint})
    did = make_delivery(owner, member)
    go(did)
    r = row(owner, did)
    assert (r.status, r.reason) == ("suppressed", "no_device") and only_gone.endpoint


def test_no_device_is_suppressed(owner, member):
    did = make_delivery(owner, member)
    go(did)
    r = row(owner, did)
    assert (r.status, r.reason) == ("suppressed", "no_device")


def test_transient_errors_retry_with_backoff_then_fail(owner, member, receiver):
    Device(owner, member, receiver, status=503)
    did = make_delivery(owner, member)
    now = LATER
    waits = []
    for attempt in range(1, delivery.MAX_ATTEMPTS + 1):
        assert go(did, now=now) == 1
        r = row(owner, did)
        assert r.attempts == attempt
        if attempt < delivery.MAX_ATTEMPTS:
            assert r.status == "pending" and r.last_error == "HTTP 503"
            waits.append(r.not_before - now)
            assert go(did, now=now) == 0  # noch nicht fällig
            now = r.not_before
    assert waits == [delivery.BACKOFF[0], delivery.BACKOFF[1], delivery.BACKOFF[2], delivery.BACKOFF[3]]
    assert (r.status, r.reason) == ("failed", "max_attempts")
    assert go(did, now=now + timedelta(days=1)) == 0  # fertig: wird nicht mehr angefasst


def test_retry_reaches_only_the_missing_device(owner, member, receiver):
    """Browser hat die Nachricht, das Handy gerade nicht: Der Auftrag bleibt für das Handy offen, der Browser
    bekommt sie nicht noch einmal."""
    browser, phone = Device(owner, member, receiver), Device(owner, member, receiver, status=503)
    broken = Device(owner, member, receiver, status=403)
    did = make_delivery(owner, member)
    go(did)
    r = row(owner, did)
    assert (r.status, r.attempts, r.last_error, r.sent_at) == ("pending", 1, "HTTP 503", LATER)
    assert r.not_before == LATER + delivery.BACKOFF[0]
    phone.answer(owner, 201)
    go(did, now=r.not_before)
    r = row(owner, did)
    assert (r.status, r.attempts, r.reason, r.last_error) == ("sent", 2, None, None) and r.sent_at == LATER
    assert (browser.calls(), phone.calls(), broken.calls()) == (1, 2, 1)
    assert len(phone.received()) == 1


@pytest.mark.parametrize("end", ["max_attempts", "gone", "rejected", "read"])
def test_delivered_once_counts_as_sent(owner, member, receiver, end):
    """Ein Gerät hat sie: Am Ende gilt der Auftrag als zugestellt, gleich, woran die übrigen scheitern."""
    browser, phone = Device(owner, member, receiver), Device(owner, member, receiver, status=503)
    nid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, target_url)
                          VALUES (:i, :m, 'pytest', 'x', :u)"""), {"i": nid, "m": member, "u": f"{MARK}/{nid}"})
    did = make_delivery(owner, member, notification_id=nid)
    go(did)
    if end in ("gone", "rejected"):
        phone.answer(owner, 410 if end == "gone" else 403)
    elif end == "read":
        with owner.begin() as c:
            c.execute(text("UPDATE notification SET read_at = now() WHERE id = :i"), {"i": nid})
    calls = phone.calls()
    for _ in range(delivery.MAX_ATTEMPTS):
        go(did, now=row(owner, did).not_before)
    r = row(owner, did)
    assert (r.status, r.sent_at) == ("sent", LATER) and browser.calls() == 1
    assert r.attempts == (delivery.MAX_ATTEMPTS if end == "max_attempts" else 2)
    assert phone.calls() - calls == {"max_attempts": delivery.MAX_ATTEMPTS - 1, "read": 0}.get(end, 1)
    assert end not in ("max_attempts", "read", "rejected") or r.reason == end


def test_device_removed_while_waiting(owner, member, receiver):
    Device(owner, member, receiver)
    phone = Device(owner, member, receiver, status=503)
    did = make_delivery(owner, member)
    go(did)
    with owner.begin() as c:
        c.execute(text("DELETE FROM push_subscription WHERE endpoint = :e"), {"e": phone.endpoint})
    go(did, now=row(owner, did).not_before)
    assert row(owner, did).status == "sent"


def test_bundle_counts_half_delivered(owner, member, receiver):
    """Was der Browser schon hat, zählt beim Bündeln mit, auch wenn das Handy noch fehlt."""
    browser, phone = Device(owner, member, receiver), Device(owner, member, receiver, status=503)
    tag, bt = str(uuid4()), "{n} neue Nachrichten"
    first, second = (make_delivery(owner, member, tag=tag, bundle_title=bt) for _ in range(2))
    go(first)
    go(second, now=LATER + timedelta(seconds=10))
    assert [d["count"] for _, d in browser.received()] == [1, 2]
    phone.answer(owner, 201)
    go(first, second, now=LATER + timedelta(seconds=60))
    assert [d["count"] for _, d in phone.received()] == [2, 2] and len(browser.received()) == 2


@pytest.mark.parametrize("case", ["newer", "same_time", "no_tag"])
def test_retry_does_not_replace_newer_push(owner, member, receiver, case):
    """Das Handy verpasst Nachricht 1 und bekommt Nachricht 2: Die Wiederholung von 1 würde 2 auf dem Gerät ersetzen."""
    browser, phone = Device(owner, member, receiver), Device(owner, member, receiver, status=503)
    tag, at = None if case == "no_tag" else str(uuid4()), datetime.now(UTC)
    old = make_delivery(owner, member, title="ALT", tag=tag, created_at=at)
    new = make_delivery(owner, member, title="NEU", tag=tag,
                        created_at=at if case == "same_time" else at + timedelta(seconds=10))
    go(old)
    phone.answer(owner, 201)
    go(new, now=LATER + timedelta(seconds=10))
    go(old, now=row(owner, old).not_before)
    assert [d["title"] for _, d in phone.received()] == (["NEU"] if case == "newer" else ["NEU", "ALT"])
    assert [d["title"] for _, d in browser.received()] == ["ALT", "NEU"]
    assert [row(owner, i).status for i in (old, new)] == ["sent", "sent"]


def test_first_attempt_ignores_newer_push(owner, member, receiver):
    """Nur Wiederholungen entfallen: Ein aufgeschobener Auftrag geht beim ersten Versuch hinaus wie bisher."""
    dev, tag, at = Device(owner, member, receiver), str(uuid4()), datetime.now(UTC)
    old = make_delivery(owner, member, title="ALT", tag=tag, created_at=at - timedelta(minutes=1))
    go(make_delivery(owner, member, title="NEU", tag=tag, created_at=at))
    go(old)
    assert [d["title"] for _, d in dev.received()] == ["NEU", "ALT"]


def test_batch_is_sent_oldest_first(owner, member, receiver):
    dev, tag, at = Device(owner, member, receiver), str(uuid4()), datetime.now(UTC)
    ids = [make_delivery(owner, member, title=str(age), tag=tag, created_at=at - timedelta(minutes=age))
           for age in (1, 3, 0, 2)]
    go(*ids)
    assert [d["title"] for _, d in dev.received()] == ["3", "2", "1", "0"]


def test_rejected_subscription_is_dropped_after_repeated_failures(owner, member, receiver):
    Device(owner, member, receiver, status=403)
    for _ in range(delivery.SUB_MAX_FAILURES):
        did = make_delivery(owner, member)
        go(did)
        assert row(owner, did).status in ("failed", "suppressed")
    with owner.connect() as c:
        left = c.execute(text("SELECT count(*) FROM push_subscription WHERE member_id = :m"), {"m": member})
        assert left.scalar_one() == 0


def test_disallowed_endpoint_is_never_called(owner, member, receiver):
    """Eine nicht erlaubte Adresse wird nicht angefragt – auch nicht, wenn sie schon in der Tabelle steht."""
    dev = Device(owner, member, receiver)
    with owner.begin() as c:
        c.execute(text("UPDATE push_subscription SET endpoint = :e WHERE member_id = :m"),
                  {"e": f"http://localhost:{receiver.port}/s/201/{uuid4().hex}-blocked", "m": member})
    did = make_delivery(owner, member)
    go(did)
    assert row(owner, did).status == "failed" and dev.received() == []
    assert not any(p.endswith("-blocked") for p, _, _ in receiver.got)


def test_expired_and_stale_deliveries_are_dropped(owner, member, receiver):
    dev = Device(owner, member, receiver)
    expired = make_delivery(owner, member, message_id=uuid7())  # Nachricht gibt es nicht mehr (selbstlöschend)
    stale = make_delivery(owner, member, created_at=datetime.now(UTC) - timedelta(hours=8))
    go(expired, stale)
    assert (row(owner, expired).status, row(owner, expired).reason) == ("suppressed", "message_expired")
    assert (row(owner, stale).status, row(owner, stale).reason) == ("suppressed", "stale")
    assert dev.received() == []


def test_outdated_cancellations_are_dropped(owner, member, receiver):
    """Absagen und Zurücknehmen im Wechsel: Zugestellt wird nur, was beim Senden noch stimmt"""
    Device(owner, member, receiver)
    off = make_delivery(owner, member, rule_key="occurrence_cancelled")
    on = make_delivery(owner, member, rule_key="occurrence_uncancelled")
    with owner.begin() as c:
        occ = c.execute(text("SELECT id FROM occurrence WHERE cancelled_at IS NULL LIMIT 1")).scalar_one()
        c.execute(
            text("UPDATE notification_delivery SET target_url = :u WHERE id = ANY(:i)"),
            {"u": f"/events/{occ}", "i": [off, on]},
        )
    go(off, on)
    assert (row(owner, off).status, row(owner, off).reason) == ("suppressed", "outdated")
    assert row(owner, on).status == "sent"
    sent = 1
    for _ in range(delivery.REPEAT_MAX + 1):
        did = make_delivery(owner, member, rule_key="occurrence_uncancelled")
        with owner.begin() as c:
            c.execute(text("UPDATE notification_delivery SET target_url = :u WHERE id = :i"),
                      {"u": f"/events/{occ}", "i": did})
        go(did)
        sent += row(owner, did).status == "sent"
    last = row(owner, did)  # die letzte gilt und kommt später, ohne als Fehlversuch zu zählen
    assert sent == delivery.REPEAT_MAX and (last.status, last.reason, last.attempts) == ("pending", "repeated", 0)


@pytest.mark.parametrize("key", ["carpool_joined", "carpool_changed", "rudel_join_request", "commitment_set_for_me"])
def test_the_same_notice_again_and_again_is_slowed_down(owner, member, receiver, key):
    """Einsteigen und Aussteigen im Wechsel: vier kommen gleich, danach wartet die jüngste, ältere fallen weg"""
    Device(owner, member, receiver)
    url = f"/events/{uuid7()}"
    ids = [make_delivery(owner, member, rule_key=key) for _ in range(delivery.REPEAT_MAX + 2)]
    with owner.begin() as c:
        c.execute(text("UPDATE notification_delivery SET target_url = :u WHERE id = ANY(:i)"), {"u": url, "i": ids})
    for did in ids:
        go(did)
    got = [(row(owner, d).status, row(owner, d).reason) for d in ids]
    assert got == [("sent", None)] * delivery.REPEAT_MAX + [("suppressed", "outdated"), ("pending", "repeated")]


def test_inactive_member_gets_nothing(owner, receiver):
    with owner.connect() as c:
        gone = c.execute(text("SELECT id FROM member WHERE status <> 'active' LIMIT 1")).scalar()
    if gone is None:
        pytest.skip("kein ausgetretenes Mitglied im Bestand")
    did = make_delivery(owner, gone)
    go(did)
    assert row(owner, did).reason == "member_inactive"


def test_blocked_member_gets_only_the_block_mail(owner, member, receiver):
    """App-Sperre (Migration 0021): Push und Mail werden verworfen, nur die Mail über die Sperre selbst geht noch
    hinaus. Die Glocke bleibt (die Person sieht sie nicht, der Sync liefert ihr nichts)."""
    dev = Device(owner, member, receiver)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Pytest' WHERE id = :m"),
                  {"m": member})
    try:
        push_ = make_delivery(owner, member)
        mail_ = make_delivery(owner, member, "mail", rule_key="occurrence_cancelled")
        block_push = make_delivery(owner, member, rule_key="moderation_action", tag=APP_BLOCKED_TAG)
        other_mod = make_delivery(owner, member, "mail", rule_key="moderation_action")
        block_mail = make_delivery(owner, member, "mail", rule_key="moderation_action", tag=APP_BLOCKED_TAG,
                                   title="App-Zugang gesperrt", body=f"Sperre {uuid4().hex[:8]}")
        go(push_, mail_, block_push, other_mod, block_mail)
        for did in (push_, mail_, block_push, other_mod):
            assert (row(owner, did).status, row(owner, did).reason) == ("suppressed", "app_blocked")
        assert row(owner, block_mail).status == "sent", row(owner, block_mail).last_error
        assert dev.received() == []
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :m"),
                      {"m": member})


def test_command_result_seen_on_device_drops_push_and_mail(owner, member, receiver):
    """Issue #7: Ergebnis einer Zusage. Hat das Gerät den Hinweis als gesehen gemeldet (`command_log.seen_at`), gehen
    weder Push noch Mail; sonst schon. `seen_at` eines Commands gilt nur für die Person, der er gehört."""
    dev = Device(owner, member, receiver)
    seen, unseen = uuid7(), uuid7()
    with owner.begin() as c:
        for key, at in ((seen, datetime.now(UTC)), (unseen, None)):
            c.execute(text("""INSERT INTO command_log (id, member_id, name, status_code, result, seen_at)
                              VALUES (:i, :m, 'commitment.set', 409, '{}', :s)"""), {"i": key, "m": member, "s": at})
    try:
        push_ = make_delivery(owner, member, rule_key="commitment_rejected", command_id=seen)
        mail_ = make_delivery(owner, member, "mail", rule_key="commitment_rejected", command_id=seen)
        sent = make_delivery(owner, member, rule_key="commitment_rejected", command_id=unseen,
                             title="Zusage hat nicht geklappt", body="Pytest-Termin: Der Termin ist leider voll.")
        go(push_, mail_, sent)
        for did in (push_, mail_):
            assert (row(owner, did).status, row(owner, did).reason) == ("suppressed", "seen")
        assert row(owner, sent).status == "sent", row(owner, sent).last_error
        assert [p["title"] for _, p in dev.received()] == ["Zusage hat nicht geklappt"]
        # Fremdes Protokoll: zählt nicht als gesehen (die ID stammt aus dem Ereignis, nicht vom Gerät)
        other = one_member(owner, member)
        with owner.begin() as c:
            c.execute(text("UPDATE command_log SET member_id = :o WHERE id = :i"), {"o": other, "i": seen})
        again = make_delivery(owner, member, rule_key="commitment_rejected", command_id=seen)
        go(again)
        assert row(owner, again).status == "sent"
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM command_log WHERE id = ANY(:i)"), {"i": [seen, unseen]})


def one_member(owner, besides: UUID) -> UUID:
    with owner.connect() as c:
        return c.execute(text("SELECT id FROM member WHERE status = 'active' AND id <> :m ORDER BY id LIMIT 1"),
                         {"m": besides}).scalar_one()


def join(owner, rid: UUID, who: UUID) -> None:
    """Mitgliedschaft direkt anlegen (ohne Ereignis); `_cleanup` aus test_chats räumt das Rudel samt Mitgliedern ab."""
    with owner.begin() as c:
        if not c.execute(text("SELECT 1 FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                         {"r": rid, "m": who}).first():
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :r, :m)"),
                      {"i": uuid7(), "r": rid, "m": who})


def test_only_if_unread_is_dropped_when_read(owner, member, rudel):
    """Erwähnung nach 24 h (F-NOT-01): Hat die Person die Unterhaltung inzwischen gelesen, geht keine Mail."""
    chan = channel_of(owner, rudel)
    mid = post(owner, chan, PERSONAS["mia"], "hallo")
    join(owner, rudel, member)  # die Vorprüfung verlangt, dass die Person den Kanal noch lesen darf
    set_level(owner, chan, member, "all")
    unread = make_delivery(owner, member, "mail", rule_key="mention", message_id=mid, conversation_id=chan,
                           only_if_unread=True)
    read = make_delivery(owner, member, "mail", rule_key="mention", message_id=mid, conversation_id=chan,
                         only_if_unread=True)
    plain = make_delivery(owner, member, "mail", rule_key="mention", message_id=mid, conversation_id=chan)
    with owner.begin() as c:
        c.execute(text("UPDATE conversation_participant SET last_read_at = now() + interval '1 minute' "
                       "WHERE conversation_id = :c AND member_id = :m"), {"c": chan, "m": member})
    go(read)
    assert (row(owner, read).status, row(owner, read).reason) == ("suppressed", "read")
    go(plain)  # ohne „nur wenn ungelesen“ zählt der Lesestand nicht
    assert row(owner, plain).reason != "read"
    with owner.begin() as c:
        c.execute(text("UPDATE conversation_participant SET last_read_at = NULL WHERE conversation_id = :c "
                       "AND member_id = :m"), {"c": chan, "m": member})
    go(unread)
    assert row(owner, unread).reason != "read"


def test_only_if_unread_checks_the_bell_entry(owner, member):
    nid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, body, target_url, read_at)
                          VALUES (:i, :m, 'mention', 't', 'b', :u, now())"""),
                  {"i": nid, "m": member, "u": f"{MARK}/bell"})
    did = make_delivery(owner, member, "mail", rule_key="mention", only_if_unread=True, notification_id=nid)
    go(did)
    assert row(owner, did).reason == "read"


@pytest.mark.parametrize("seen", ["browser", "before", "never"])
def test_push_retry_checks_conversation_read_state(owner, member, rudel, receiver, seen):
    """Am Rechner gelesen: Das Handy meldet sie nicht nach. Der erste Versuch fragt nicht nach dem Lesestand."""
    chan = channel_of(owner, rudel)
    mid = post(owner, chan, PERSONAS["mia"], "hallo")
    join(owner, rudel, member)
    set_level(owner, chan, member, "all")
    browser, phone = Device(owner, member, receiver), Device(owner, member, receiver, status=503)

    def read_until(offset: str) -> None:
        with owner.begin() as c:
            c.execute(text("UPDATE conversation_participant SET last_read_at = now() + CAST(:o AS interval) "
                           "WHERE conversation_id = :c AND member_id = :m"), {"o": offset, "c": chan, "m": member})

    did = make_delivery(owner, member, message_id=mid, conversation_id=chan)
    read_until("1 minute" if seen == "before" else "-1 hour")
    go(did)
    assert len(browser.received()) == 1 and phone.calls() == 1
    if seen == "browser":
        read_until("1 minute")
    phone.answer(owner, 201)
    go(did, now=row(owner, did).not_before)
    r = row(owner, did)
    assert (r.status, r.reason) == ("sent", None if seen == "never" else "read")
    assert len(phone.received()) == (1 if seen == "never" else 0) and len(browser.received()) == 1


def test_expired_message_discards_pending_deliveries(owner, member, rudel):
    """expire_messages (Teil A) und die Vorprüfung des Jobs ergänzen sich: gelöscht ist gelöscht."""
    from clubforge.worker import expire_messages

    chan = channel_of(owner, rudel)
    mid = post(owner, chan, PERSONAS["mia"], "geheim")
    with owner.begin() as c:
        c.execute(text("UPDATE message SET expires_at = now() - interval '1 minute' WHERE id = :m"), {"m": mid})
    did = make_delivery(owner, member, message_id=mid, conversation_id=chan)
    expire_messages()
    r = row(owner, did)
    assert (r.status, r.reason, r.body) == ("suppressed", "message_expired", None)


def test_claimed_rows_are_not_taken_twice(owner, member, receiver):
    """Während ein Auftrag bearbeitet wird, ist er für andere Worker nicht fällig (Lease)."""
    Device(owner, member, receiver)
    did = make_delivery(owner, member)
    with owner.begin() as c:
        c.execute(text("UPDATE notification_delivery SET not_before = :n WHERE id = :i"), {"n": LATER, "i": did})
    a = delivery.deliver_due(LATER, only=[did], signer=SIGNER, limit=1)
    b = delivery.deliver_due(LATER, only=[did], signer=SIGNER, limit=1)
    assert (a, b) == (1, 0)


# ---------------------------------------------------------------- Mail


def mailpit(path: str, method="GET", **kw):
    assert MAILPIT, "CF_MAILPIT_URL fehlt: der Dienst mailpit gehört zu den Tests (compose.yaml)"
    return httpx.request(method, MAILPIT + path, timeout=10, **kw)


def find_mail(subject: str, timeout: float = 10.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        msgs = mailpit("/api/v1/search", params={"query": f'subject:"{subject}"'}).json()["messages"]
        if msgs:
            return msgs[0]
        time.sleep(0.3)
    raise AssertionError(f"Keine Mail mit dem Betreff {subject!r}")


def headers_of(mail_id: str) -> dict[str, list[str]]:
    return {k.lower(): v for k, v in mailpit(f"/api/v1/message/{mail_id}/headers").json().items()}


@pytest.fixture
def email_of(owner, member) -> str:
    with owner.connect() as c:
        return c.execute(text("SELECT email FROM member WHERE id = :m"), {"m": member}).scalar_one()


def test_build_mail_headers_and_escaping(member):
    m = build_mail(to="x@example.org", member_id=member, rule_key="occurrence_cancelled",
                   title="Termin abgesagt\r\nBcc: boese@example.org",
                   body='<script>alert(1)</script> & "Zeilen"\nzwei', target_url="/events/abc")
    assert "Bcc" not in m and "\n" not in m["Subject"] and "\r" not in m["Subject"]
    assert m["From"] == settings.mail_from and m["Reply-To"] is None
    assert m["Auto-Submitted"] == "auto-generated" and m["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    link = m["List-Unsubscribe"].strip("<>")
    assert link.startswith(settings.public_url + "/api/v1/notifications/unsubscribe?t=")
    html = m.get_body(("html",)).get_content()
    assert "<script>" not in html and "&lt;script&gt;" in html
    assert 'href="' + settings.public_url + '/events/abc"' in html
    assert "Einstellungen ändern" in html and "Einstellungen ändern" in m.get_body(("plain",)).get_content()
    # ein fremder Zielpfad (kein Schrägstrich am Anfang) landet nie als Link auf eine andere Seite
    evil = build_mail(to="x@example.org", member_id=member, rule_key="mention", title="t", body=None,
                      target_url="https://evil.example/x")
    assert 'href="https://evil.example' not in evil.get_body(("html",)).get_content()



def test_notice_mail_has_no_unsubscribe():
    """Hinweis zum eigenen Konto: keine Regel der Matrix, also kein Abmelde-Link; der Fuß sagt, warum."""
    m = build_notice_mail(to="x@example.org", title="Adresse\r\nBcc: boese@example.org", body="<b>neu</b>")
    assert "Bcc" not in m and "\n" not in m["Subject"] and m["List-Unsubscribe"] is None
    assert m["Auto-Submitted"] == "auto-generated"
    html, plain = m.get_body(("html",)).get_content(), m.get_body(("plain",)).get_content()
    assert "&lt;b&gt;neu" in html and "unsubscribe" not in html and "lässt sich nicht abbestellen" in plain
    en = build_notice_mail(to="x@example.org", title="t", body="b", locale="en")
    assert "cannot be unsubscribed" in en.get_body(("plain",)).get_content()

def test_unsubscribe_tokens(member):
    tok = unsubscribe_token(member, "mention")
    assert read_unsubscribe_token(tok) == (member, "mention")
    mac = tok.split(".")[1]
    forged = [tok[:-2] + ("aa" if not tok.endswith("aa") else "bb"), "x." + mac, "", "abc", tok + "x",
              unsubscribe_token(member, "mention").split(".")[0] + "." + mac[::-1],
              base64.urlsafe_b64encode(f"{member}.keine_regel".encode()).decode().rstrip("=") + "." + mac]
    for t in forged:
        with pytest.raises(Exception, match="Link"):
            read_unsubscribe_token(t)
    assert read_unsubscribe_token(unsubscribe_token(member, "reaction"))[1] == "reaction"
    assert set(BY_KEY) >= {"mention", "occurrence_changed"}


def test_unsubscribe_links_expire_after_13_months(member):
    sent = date(2027, 1, 10)
    tok = unsubscribe_token(member, "mention", today=sent)
    assert read_unsubscribe_token(tok, today=sent + timedelta(days=mail.UNSUB_TTL_DAYS)) == (member, "mention")
    with pytest.raises(Problem) as e:
        read_unsubscribe_token(tok, today=sent + timedelta(days=mail.UNSUB_TTL_DAYS + 1))
    assert e.value.status == 410 and e.value.code == "link_expired"
    # Links ohne Datum (vor der Änderung verschickt) bis LEGACY_UNTIL
    payload = f"{member}.mention".encode()
    legacy = base64.urlsafe_b64encode(payload).decode().rstrip("=") + "." + mail._mac(payload)
    assert read_unsubscribe_token(legacy, today=mail.LEGACY_UNTIL) == (member, "mention")
    with pytest.raises(Problem):
        read_unsubscribe_token(legacy, today=mail.LEGACY_UNTIL + timedelta(days=1))


def test_unsubscribe_needs_an_active_member(client, owner, member):
    tok = unsubscribe_token(member, "mention")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": member})
    try:
        r = client.post(f"/api/v1/notifications/unsubscribe?t={tok}")
        assert r.status_code == 400 and r.json()["code"] == "invalid_token"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": member})


def test_mail_arrives_with_working_one_click_unsubscribe(owner, client, member, email_of):
    subject = f"Termin abgesagt {uuid4().hex[:8]}"
    did = make_delivery(owner, member, "mail", title="Termin abgesagt", body=subject, rule_key="occurrence_cancelled")
    go(did)
    assert row(owner, did).status == "sent", row(owner, did).last_error
    found = find_mail(subject)
    try:
        assert found["To"][0]["Address"] == email_of
        # Standard: Vereinsname und noreply@<Host der öffentlichen Adresse> (CF_MAIL_FROM nicht gesetzt)
        assert found["From"]["Address"] == settings.mail_from.rsplit("<", 1)[1].rstrip(">")
        assert found["From"]["Name"] == settings.mail_from.rsplit("<", 1)[0].strip()
        h = headers_of(found["ID"])
        assert "reply-to" not in h
        assert h["list-unsubscribe-post"] == ["List-Unsubscribe=One-Click"]
        link = h["list-unsubscribe"][0].strip("<>")
        full = mailpit(f"/api/v1/message/{found['ID']}").json()
        assert "Einstellungen ändern" in full["HTML"]
        assert settings.public_url + "/profile/notifications" in full["HTML"]
        assert "In der App öffnen" in full["Text"] and subject in full["Text"]
        # Ein-Klick-Abmeldung ohne Anmeldung: POST an die Adresse aus dem Kopf (hier gegen die API im Testnetz)
        u = urlsplit(link)
        assert "t" in parse_qs(u.query), link
        token = parse_qs(u.query)["t"][0]
        assert client.get(u.path, params={"t": token}).status_code == 200  # Bestätigungsseite ändert noch nichts
        with owner.connect() as c:
            assert c.execute(text("SELECT count(*) FROM notification_pref WHERE member_id = :m AND mail = false"),
                             {"m": member}).scalar_one() == 0
        r = client.post(u.path, params={"t": token}, content="List-Unsubscribe=One-Click",
                        headers={"Content-Type": "application/x-www-form-urlencoded"})
        assert r.status_code == 200, r.text
        with owner.connect() as c:
            pref = c.execute(text("""SELECT push, mail, bell FROM notification_pref
                                     WHERE member_id = :m AND event_type = 'occurrence_cancelled'"""),
                             {"m": member}).one()
        assert tuple(pref) == (None, False, None)  # nur Mail aus, alles andere bleibt Standard
        # zweimal ist unschädlich; andere Mailtypen bleiben unberührt
        assert client.post(u.path, params={"t": token}).status_code == 200
        with owner.connect() as c:
            assert c.execute(text("SELECT count(*) FROM notification_pref WHERE member_id = :m"),
                             {"m": member}).scalar_one() == 1
        assert client.post(u.path, params={"t": token[:-3] + "xyz"}).status_code == 400
        assert client.post(u.path, params={"t": "murks"}).status_code == 400
        assert client.post(u.path).status_code == 422
    finally:
        mailpit("/api/v1/messages", "DELETE", json={"IDs": [found["ID"]]})


def test_mail_failure_retries(owner, member, monkeypatch):
    """Ein SMTP-Fehler ist vorübergehend: der Auftrag bleibt offen und wird später erneut versucht."""
    from clubforge import mail

    def boom(msg):
        raise ConnectionRefusedError("kein SMTP")

    monkeypatch.setattr(mail, "send_mail", boom)
    did = make_delivery(owner, member, "mail", rule_key="mention")
    go(did)
    r = row(owner, did)
    assert r.status == "pending" and "ConnectionRefusedError" in r.last_error
    assert r.not_before == LATER + delivery.BACKOFF[0]

    def refuse(msg):
        raise mail.MailPermanentError("550 unbekannt")

    monkeypatch.setattr(mail, "send_mail", refuse)
    did = make_delivery(owner, member, "mail", rule_key="mention")
    go(did)
    r = row(owner, did)
    assert (r.status, r.reason, r.last_error) == ("failed", "rejected", "550 unbekannt")


def test_stack_worker_ignores_future_deliveries(owner, member, receiver):
    """Der Worker des Stacks arbeitet fällige Aufträge ab, unsere liegen eine Stunde in der Zukunft."""
    Device(owner, member, receiver)
    did = make_delivery(owner, member)
    time.sleep(4)
    assert row(owner, did).status == "pending" and row(owner, did).attempts == 0
