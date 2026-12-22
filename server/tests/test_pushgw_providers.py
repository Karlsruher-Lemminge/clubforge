"""APNs und FCM des Push-Gateways gegen nachgebaute Server (`push_fakes.py`): Form der Nachricht nach der Nahtstelle
mit der App, Anmeldung, Übersetzung der Fehler. Braucht keine Datenbank."""

import asyncio
import base64
import json

import jwt
import pytest

from clubforge.pushgw import provider
from clubforge.pushgw.apns import Apns, ApnsKey, load_apns
from clubforge.pushgw.fcm import Fcm, load_fcm
from clubforge.pushgw.provider import Push
from clubforge.pushgw.store import Target

from .push_fakes import APNS_KEY, APP_ID, FCM_KEY, TEAM, FakeApns, FakeFcm, fcm_error, pem

BODY = b"\x00\xff\xfe" * 20
PUSH = Push("e1", BODY, 3600, "high", "topic1")
IPHONE = Target("apns", "ab" * 32, "token", "production", APP_ID)
ANDROID = Target("fcm", "tok:abc_-1", "token", "production", APP_ID)


def b64d(v: str) -> bytes:
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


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


def make_apns(apple, envs=("production",), clock=lambda: 1_800_000_000.0) -> Apns:
    return Apns(TEAM, {e: ApnsKey(f"KEY{e[:4]}", APNS_KEY) for e in envs},
                urls={"production": apple.url, "sandbox": apple.url}, verify=apple.verify, clock=clock)


def make_fcm(google, **kw) -> Fcm:
    return Fcm("projekt-1", "gw@projekt-1.example.org", FCM_KEY, url=google.url, token_url=f"{google.url}/token", **kw)


def run(p, *sends):
    """Mehrere Sendungen nacheinander in einer Ereignisschleife, wie im Dienst."""
    async def go():
        try:
            return [await p.send(*s) for s in sends]
        finally:
            await p.aclose()
    return asyncio.run(go())


# ---------------------------------------------------------------- Apple


def test_apns_message(apple):
    assert [r.status for r in run(make_apns(apple), (IPHONE, PUSH))] == ["ok"]
    s = apple.seen[0]  # der Server spricht nur HTTP/2
    assert s.path == f"/3/device/{'ab' * 32}"
    assert s.body == {"aps": {"alert": {"title": "clubforge", "body": "Neue Mitteilung"}, "mutable-content": 1},
                      "cf": {"v": 1, "e": "e1", "b": base64.urlsafe_b64encode(BODY).decode().rstrip("=")}}
    assert b64d(s.body["cf"]["b"]) == BODY
    h = s.headers
    assert (h["apns-push-type"], h["apns-topic"], h["apns-priority"]) == ("alert", APP_ID, "10")
    assert h["apns-expiration"] == str(1_800_000_000 + 3600)
    assert 0 < len(h["apns-collapse-id"]) <= 64 and "topic1" not in h["apns-collapse-id"]
    token = h["authorization"].removeprefix("bearer ")
    assert jwt.get_unverified_header(token)["kid"] == "KEYprod"
    claims = jwt.decode(token, APNS_KEY.public_key(), algorithms=["ES256"], options={"verify_iat": False})
    assert claims == {"iss": TEAM, "iat": 1_800_000_000}


def test_apns_urgency_ttl_topic_and_test_message(apple):
    run(make_apns(apple), (IPHONE, Push("e1", BODY, 0, "low")), (IPHONE, None))
    low, test = apple.seen
    assert low.headers["apns-priority"] == "5" and low.headers["apns-expiration"] == "0"
    assert "apns-collapse-id" not in low.headers
    # unsichtbar: kein Hinweis, kein `cf`
    assert test.headers["apns-push-type"] == "background" and test.body == {"aps": {"content-available": 1}}
    assert low.conn == test.conn == 1  # eine Verbindung für alles


def test_apns_token_is_reused_and_renewed(apple):
    now = [1_800_000_000.0]
    p = make_apns(apple, clock=lambda: now[0])

    async def go():
        for step in (0, 39 * 60, 2 * 60):
            now[0] += step
            await p.send(IPHONE, PUSH)
        await p.aclose()

    asyncio.run(go())
    a, b, c = (s.headers["authorization"] for s in apple.seen)
    assert a == b != c


def test_apns_expired_provider_token_is_renewed_once(apple):
    now = [1_800_000_000.0]
    p = make_apns(apple, clock=lambda: now[0])

    async def go():
        first = await p.send(IPHONE, PUSH)
        apple.reply = lambda s: (403, {"reason": "ExpiredProviderToken"}) if len(apple.seen) == 2 else (200, {})
        now[0] += 25 * 60
        renewed = await p.send(IPHONE, PUSH)
        apple.reply = lambda s: (403, {"reason": "ExpiredProviderToken"})
        fresh = await p.send(IPHONE, PUSH)  # Token ist jung: nicht noch einmal, Apple sperrt sonst
        await p.aclose()
        return first, renewed, fresh

    first, renewed, fresh = asyncio.run(go())
    assert (first.status, renewed.status, fresh.status) == ("ok", "ok", "unavailable")
    assert len(apple.seen) == 4


@pytest.mark.parametrize(("status", "reason", "want", "config"), [
    (410, "Unregistered", "gone", False), (410, "ExpiredToken", "gone", False),
    (400, "BadDeviceToken", "gone", False), (400, "DeviceTokenNotForTopic", "gone", False),
    (403, "InvalidProviderToken", "unavailable", True), (403, "BadEnvironmentKeyIdInToken", "unavailable", True),
    (400, "BadTopic", "unavailable", True), (400, "TopicDisallowed", "unavailable", True),
    (400, "GanzNeu", "unavailable", True), (404, "BadPath", "unavailable", True),
    (413, "PayloadTooLarge", "unavailable", True),
    (429, "TooManyRequests", "throttled", False), (429, "TooManyProviderTokenUpdates", "unavailable", True),
    (500, "InternalServerError", "unavailable", False), (503, "Shutdown", "unavailable", False)])
def test_apns_errors(apple, status, reason, want, config):
    apple.reply = lambda _: (status, {"reason": reason})
    r, = run(make_apns(apple), (IPHONE, PUSH))
    assert (r.status, r.reason, r.config) == (want, reason, config)


def test_apns_wrong_environment(apple):
    """Ein Sandbox-Token, das die App als Produktion meldet, gilt nicht als erfunden."""
    sandbox = lambda s: "KEYsand" == jwt.get_unverified_header(s.headers["authorization"][7:])["kid"]  # noqa: E731
    apple.reply = lambda s: (200, {}) if sandbox(s) else (400, {"reason": "BadDeviceToken"})
    r, = run(make_apns(apple, ("production", "sandbox")), (IPHONE, PUSH))
    assert (r.status, r.environment) == ("ok", "sandbox")
    # antwortet die andere Umgebung nicht eindeutig, bleibt das Gerät
    apple.reply = lambda s: (503, {"reason": "Shutdown"}) if sandbox(s) else (400, {"reason": "BadDeviceToken"})
    assert run(make_apns(apple, ("production", "sandbox")), (IPHONE, PUSH))[0].status == "unavailable"
    apple.reply = lambda s: (400, {"reason": "BadDeviceToken"})
    assert run(make_apns(apple, ("production", "sandbox")), (IPHONE, PUSH))[0].status == "gone"


def test_apns_broken_sandbox_key_does_not_keep_dead_devices(apple):
    keys = {"production": (400, {"reason": "BadDeviceToken"}), "sandbox": (403, {"reason": "InvalidProviderToken"})}

    def reply(s):
        kid = jwt.get_unverified_header(s.headers["authorization"][7:])["kid"]
        return keys["production" if kid == "KEYprod" else "sandbox"]

    apple.reply = reply
    envs = ("production", "sandbox")
    assert run(make_apns(apple, envs), (IPHONE, PUSH))[0].status == "gone"
    # umgekehrt bleibt das Gerät: Ist der Schlüssel der Produktion kaputt, träfe es echte Handys
    keys = {"production": keys["sandbox"], "sandbox": keys["production"]}
    dev = Target("apns", IPHONE.target, "token", "sandbox", APP_ID)
    assert run(make_apns(apple, envs), (dev, PUSH))[0].status == "unavailable"


def test_apns_without_key_for_environment(apple):
    p = make_apns(apple, ("sandbox",))
    assert not p.ready(IPHONE)
    r, = run(p, (IPHONE, PUSH))
    assert (r.status, r.config) == ("unavailable", True) and not apple.seen


def test_apns_dead_connection_is_replaced(apple, monkeypatch):
    apple.reply = lambda s: "goaway" if s.conn == 1 else (200, {})
    assert run(make_apns(apple), (IPHONE, PUSH))[0].status == "ok"
    assert apple.conns == 2
    # keine Antwort (Verbindung im NAT verschwunden): Zeitlimit, die nächste Nachricht nimmt eine neue
    monkeypatch.setattr(provider, "ATTEMPT_TIMEOUT", 0.3)
    apple.reply = lambda s: "hang" if s.conn == 3 else (200, {})
    first, second = run(make_apns(apple), (IPHONE, PUSH), (IPHONE, PUSH))
    assert (first.status, first.timeout, second.status) == ("unavailable", True, "ok")
    assert apple.conns == 4


def test_apns_unreachable():
    p = Apns(TEAM, {"production": ApnsKey("K", APNS_KEY)}, urls={"production": "https://127.0.0.1:1"})
    assert run(p, (IPHONE, PUSH))[0].status == "unavailable"


# ---------------------------------------------------------------- Google


def test_fcm_message(google):
    fid = Target("fcm", "cAbCdEfGhIjKlMnOpQrStU", "fid", "production", APP_ID)
    assert [r.status for r in run(make_fcm(google), (ANDROID, PUSH), (fid, Push("e2", BODY, 0)), (ANDROID, None))] == \
        ["ok"] * 3
    a, f, test = google.seen
    assert a.path == "/v1/projects/projekt-1/messages:send" and a.headers["authorization"] == "Bearer tok1"
    assert a.body == {"message": {
        "token": "tok:abc_-1", "data": {"cf_v": "1", "cf_e": "e1",
                                        "cf_b": base64.urlsafe_b64encode(BODY).decode().rstrip("=")},
        "android": {"priority": "HIGH", "ttl": "3600s"}}}
    assert f.body["message"]["fid"] == fid.target and "token" not in f.body["message"]
    assert f.body["message"]["android"]["ttl"] == "0s"
    assert test.body["validate_only"] is True and "cf_b" not in test.body["message"]["data"]
    assert len(google.logins) == 1  # Anmeldung wird wiederverwendet
    assert google.logins[0]["iss"] == "gw@projekt-1.example.org"
    assert google.logins[0]["scope"] == "https://www.googleapis.com/auth/firebase.messaging"


def test_fcm_token_renewed_on_401(google):
    google.reply = lambda s: (200, {}) if s.headers["authorization"] == "Bearer tok2" else \
        fcm_error(401, "UNAUTHENTICATED")
    assert run(make_fcm(google), (ANDROID, PUSH))[0].status == "ok"
    google.reply = lambda s: fcm_error(401, "UNAUTHENTICATED")
    r, = run(make_fcm(google), (ANDROID, PUSH))
    assert (r.status, r.config) == ("unavailable", True)


@pytest.mark.parametrize(("answer", "want", "config"), [
    (fcm_error(404, "NOT_FOUND", "UNREGISTERED"), "gone", False),
    (fcm_error(404, "NOT_FOUND"), "unavailable", True),  # falsches Projekt, das Gerät kann nichts dafür
    (fcm_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "message.token"), "gone", False),
    (fcm_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "message.data"), "unavailable", True),
    (fcm_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT"), "unavailable", True),
    (fcm_error(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH"), "unavailable", True),
    (fcm_error(403, "PERMISSION_DENIED"), "unavailable", True),
    (fcm_error(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"), "throttled", False),
    (fcm_error(503, "UNAVAILABLE", "UNAVAILABLE"), "unavailable", False),
    ((500, {}), "unavailable", False), ((418, {}), "unavailable", True)])
def test_fcm_errors(google, answer, want, config):
    google.reply = lambda _: answer
    r, = run(make_fcm(google), (ANDROID, PUSH))
    assert (r.status, r.config) == (want, config)


def test_fcm_retry_after(google):
    google.reply = lambda _: fcm_error(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED")
    google.headers = {"Retry-After": "5"}
    assert run(make_fcm(google), (ANDROID, PUSH))[0].retry_after == 60  # Google verlangt mindestens eine Minute
    google.headers = {"Retry-After": "300"}
    assert run(make_fcm(google), (ANDROID, PUSH))[0].retry_after == 300


def test_fcm_login_fails(google):
    google.auth = lambda: (400, {"error": "invalid_grant"})
    r, = run(make_fcm(google), (ANDROID, PUSH))
    assert (r.status, r.config) == ("unavailable", True) and not google.seen
    google.auth = lambda: (503, {})
    r, = run(make_fcm(google), (ANDROID, PUSH))
    assert (r.status, r.config) == ("unavailable", False)


# ---------------------------------------------------------------- Schlüssel laden


def test_load_apns(tmp_path, caplog):
    good, bad = tmp_path / "a.p8", tmp_path / "b.p8"
    good.write_bytes(pem(APNS_KEY))
    bad.write_text("kaputt")
    env = {"PUSHGW_APNS_TEAM_ID": TEAM, "PUSHGW_APNS_KEY_ID": "K1", "PUSHGW_APNS_KEY_FILE": str(good)}
    assert load_apns({}) is None and not caplog.records
    assert set(load_apns(env).keys) == {"production"}
    both = env | {"PUSHGW_APNS_SANDBOX_KEY_ID": "K2", "PUSHGW_APNS_SANDBOX_KEY_FILE": str(bad)}
    assert set(load_apns(both).keys) == {"production"}  # die kaputte Sandbox stört die Produktion nicht
    assert "sandbox" in caplog.text
    assert load_apns(env | {"PUSHGW_APNS_KEY_FILE": str(tmp_path / "fehlt")}) is None
    assert load_apns(env | {"PUSHGW_APNS_TEAM_ID": ""}) is None


def test_load_fcm(tmp_path):
    f = tmp_path / "konto.json"
    account = {"type": "service_account", "project_id": "projekt-1", "client_email": "a@example.org",
               "private_key": pem(FCM_KEY).decode()}
    f.write_text(json.dumps(account))
    env = {"PUSHGW_FCM_ACCOUNT_FILE": str(f)}
    assert load_fcm({}) is None and load_fcm(env).project_id == "projekt-1"
    for broken in ({"project_id": "../x"}, {"private_key": "x"}, {"client_email": None}):
        f.write_text(json.dumps(account | broken))
        assert load_fcm(env) is None, broken
    f.write_text("{")
    assert load_fcm(env) is None
