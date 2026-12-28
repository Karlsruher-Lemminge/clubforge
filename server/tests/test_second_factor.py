"""Zweiter Schritt beim Anmelden (second_factor.py): Codes, Passkeys, Ersatzcodes, Pflicht mit Frist, Zurücksetzen.
Nur mit eigens angelegten Personen; der Passkey ist ein Schlüsselpaar im Test."""

import base64
import hashlib
import json
import re
import secrets
import struct
import time
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import cbor2
import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import text

from clubforge import second_factor as sf
from clubforge.auth import create_session
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.login_broker import native_redirects

from .conftest import API, PERSONAS
from .test_privacy import make_member

ADA = PERSONAS["ada"]
BASE = "/api/v1/auth/second-factor"


def b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def run(owner, sql: str, **p):
    with owner.begin() as c:
        r = c.execute(text(sql), p)
        return r.all() if r.returns_rows else r.rowcount


class Device:
    """Ein Gerät mit eigener Sitzung (Cookie wie im Browser)"""

    def __init__(self, member: UUID, kind: str = "web"):
        self.member = member
        self.sid, self.raw = create_session(member, kind)
        self.http = httpx.Client(base_url=API, timeout=30, headers={
            "X-CF-CSRF": "1", "Cookie": f"__Host-cf_session={self.raw}"})

    def token(self) -> dict:
        r = self.http.get("/api/v1/auth/token")
        assert r.status_code == 200, r.text
        return r.json()

    def post(self, path: str, body: dict | None = None):
        return self.http.post(BASE + path, json=body or {})

    def me(self) -> tuple[int, str | None]:
        """Irgendein Endpunkt, der eine fertige Anmeldung verlangt"""
        r = self.http.get("/api/v1/me/identities")
        return r.status_code, None if r.status_code == 200 else r.json()["code"]


class Passkey:
    def __init__(self):
        self.key, self.id, self.count = ec.generate_private_key(ec.SECP256R1()), secrets.token_bytes(16), 0

    def _client(self, kind: str, challenge: str, origin: str) -> bytes:
        return json.dumps({"type": f"webauthn.{kind}", "challenge": challenge, "origin": origin}).encode()

    def _head(self, rp: str, flags: int) -> bytes:
        self.count += 1
        return hashlib.sha256(rp.encode()).digest() + bytes([flags]) + struct.pack(">I", self.count)

    def create(self, o: dict, origin: str = settings.public_url) -> dict:
        n = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32), -3: n.y.to_bytes(32)})
        data = self._head(o["rp"]["id"], 0x45) + bytes(16) + struct.pack(">H", len(self.id)) + self.id + cose
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "response": {
            "clientDataJSON": b64(self._client("create", o["challenge"], origin)),
            "transports": ["internal", "erfunden"],
            "attestationObject": b64(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": data}))}}

    def get(self, o: dict, origin: str = settings.public_url) -> dict:
        client, data = self._client("get", o["challenge"], origin), self._head(o["rpId"], 0x05)
        sig = self.key.sign(data + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        return {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key", "response": {
            "clientDataJSON": b64(client), "authenticatorData": b64(data), "signature": b64(sig)}}


def ok(r, status: int = 200):
    assert r.status_code == status, r.text
    return r.json() if r.content else None


def problem(r) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


def add_totp(d: Device) -> tuple[bytes, list[str] | None]:
    s = ok(d.post("/totp/start"))
    secret = base64.b32decode(s["secret"])
    done = ok(d.post("/totp/confirm", {"setup": s["setup"], "code": sf.totp(secret, int(time.time()) // 30)}))
    return secret, done["codes"]


def fresh_code(owner, d: Device, secret: bytes) -> str:
    """Der eben benutzte Code gilt nicht noch einmal; für den Test zählt er als lange her."""
    run(owner, "UPDATE second_factor SET last_step = 0 WHERE member_id = :m", m=d.member)
    return sf.totp(secret, int(time.time()) // 30)


def add_passkey(d: Device) -> tuple[Passkey, list[str] | None]:
    k = Passkey()
    return k, ok(d.post("/passkey/register", {"credential": k.create(ok(d.post("/passkey/options",
                                                                               {"purpose": "register"})))}))["codes"]


@pytest.fixture
def paula(owner):
    return make_member(owner, "zweiter")


@pytest.fixture
def boss(owner):
    m = make_member(owner, "zweiteradmin")
    run(owner, "UPDATE member SET is_club_admin = true WHERE id = :m", m=m)
    yield m
    run(owner, "UPDATE member SET is_club_admin = false WHERE id = :m", m=m)


# ---------------------------------------------------------------- Codes


def test_totp_matches_rfc_6238():
    secret = b"12345678901234567890"
    for at, code in ((59, "287082"), (1111111109, "081804"), (1234567890, "005924"), (20000000000, "353130")):
        assert sf.totp(secret, at // 30) == code


def test_app_code_guards_every_other_device(owner, paula):
    first, other = Device(paula), Device(paula)
    assert first.token()["second_factor"] is None and other.me() == (200, None)
    secret, codes = add_totp(first)
    assert len(codes) == 10 and all(re.fullmatch(r"[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}", c) for c in codes)
    assert first.me() == (200, None)  # hier ist er gerade bestätigt worden
    # das andere Gerät war schon angemeldet und muss jetzt trotzdem bestätigen; der Sync nimmt sein Token nicht
    t = other.token()
    assert t["second_factor"] == "verify"
    assert jwt.decode(t["token"], options={"verify_signature": False})["aud"] == ["api"]
    assert other.me() == (403, "second_factor_required")
    assert httpx.get(f"{API}/api/v1/me/identities", headers={"Authorization": f"Bearer {t['token']}"}).json()[
        "code"] == "second_factor_required"
    s = ok(other.http.get(BASE))
    assert s["state"] == "verify" and s["kinds"] == ["totp"] and s["methods"] == []
    assert problem(other.post("/verify", {"code": "000000"})) == (400, "invalid_code")
    code = fresh_code(owner, other, secret)
    ok(other.post("/verify", {"code": f"{code[:3]} {code[3:]}"}), 204)
    t = other.token()
    assert t["second_factor"] is None and other.me() == (200, None)
    assert "powersync" in jwt.decode(t["token"], options={"verify_signature": False})["aud"]
    assert problem(Device(paula).post("/verify", {"code": code})) == (400, "invalid_code")  # jeder Code gilt einmal


def test_secret_is_not_readable_in_the_database(owner, paula):
    secret, codes = add_totp(Device(paula))
    [r] = run(owner, "SELECT secret_enc FROM second_factor WHERE member_id = :m", m=paula)
    assert base64.b32encode(secret).decode() not in r.secret_enc
    hashes_ = {x.code_hash for x in run(owner, "SELECT code_hash FROM second_factor_code WHERE member_id = :m",
                                        m=paula)}
    assert len(hashes_) == 10 and not hashes_ & {c.replace("-", "") for c in codes}


def test_backup_code_works_once(paula):
    _, codes = add_totp(Device(paula))
    d = Device(paula)
    ok(d.post("/verify", {"code": codes[0].lower()}), 204)
    assert d.me() == (200, None) and ok(d.http.get(BASE))["codes_left"] == 9
    assert problem(Device(paula).post("/verify", {"code": codes[0]})) == (400, "invalid_code")
    new = ok(d.post("/codes"))["codes"]  # neue Codes: die alten gelten nicht mehr
    assert problem(Device(paula).post("/verify", {"code": codes[1]})) == (400, "invalid_code")
    ok(Device(paula).post("/verify", {"code": new[1]}), 204)


def test_guessing_stops_after_five(owner, paula):
    secret, codes = add_totp(Device(paula))
    d = Device(paula)
    wrong = "111111" if fresh_code(owner, d, secret) != "111111" else "222222"
    assert [d.post("/verify", {"code": wrong}).status_code for _ in range(6)] == [400] * 5 + [429]
    assert Device(paula).post("/verify", {"code": fresh_code(owner, d, secret)}).status_code == 429  # je Person
    ok(d.post("/verify", {"code": codes[0]}), 204)  # der Ersatzcode bleibt als Ausweg


def test_odd_digits_are_just_wrong(paula):
    d = Device(paula)
    s = ok(d.post("/totp/start"))
    assert problem(d.post("/totp/confirm", {"setup": s["setup"], "code": "１２３４５６"})) == (400, "invalid_code")


# ---------------------------------------------------------------- Passkeys


def test_passkey_confirms_a_sign_in(paula):
    k, codes = add_passkey(Device(paula))
    assert len(codes) == 10
    d = Device(paula)
    o = ok(d.post("/passkey/options", {"purpose": "verify"}))
    assert o["allowCredentials"] == [{"id": b64(k.id), "type": "public-key", "transports": ["internal"]}]
    answer = k.get(o)
    ok(d.post("/passkey/verify", {"credential": answer}), 204)
    assert d.me() == (200, None)
    # dieselbe Antwort noch einmal, von einem anderen Gerät
    e = Device(paula)
    ok(e.post("/passkey/options", {"purpose": "verify"}))
    assert problem(e.post("/passkey/verify", {"credential": answer})) == (400, "passkey_failed")
    assert e.me() == (403, "second_factor_required")


@pytest.mark.parametrize("trick", ["origin", "key", "foreign", "garbage"])
def test_wrong_passkeys_are_refused(owner, paula, trick):
    k, _ = add_passkey(Device(paula))
    d = Device(paula)
    o = ok(d.post("/passkey/options", {"purpose": "verify"}))
    if trick == "origin":
        c = k.get(o, "https://boese.example")
    elif trick == "key":
        k.key = ec.generate_private_key(ec.SECP256R1())
        c = k.get(o)
    elif trick == "foreign":  # gültiger Passkey einer anderen Person
        c = add_passkey(Device(make_member(owner, "fremd")))[0].get(o)
    else:
        c = {"id": 7, "response": []}
    assert problem(d.post("/passkey/verify", {"credential": c})) == (400, "passkey_failed")
    assert d.me() == (403, "second_factor_required")


def test_pending_session_cannot_change_anything(paula):
    first = Device(paula)
    add_totp(first)
    d = Device(paula)
    [m] = ok(first.http.get(BASE))["methods"]
    for r in (d.post("/totp/start"), d.post("/passkey/options", {"purpose": "register"}), d.post("/codes"),
              d.http.delete(f"{BASE}/{m['id']}"),
              d.http.post("/api/v1/me/app-deletion", json={"erase_messages": False}),
              d.post("/browser", {"purpose": "register", "challenge": "x" * 43, "state": "s",
                                  "redirect_uri": next(iter(native_redirects()))})):
        assert problem(r) == (403, "second_factor_required")
    assert d.http.post("/api/v1/auth/logout").status_code in (200, 204)


def test_an_old_session_cannot_set_one_up(owner, paula):
    d = Device(paula)
    run(owner, "UPDATE session SET created_at = now() - interval '2 hours' WHERE id = :s", s=d.sid)
    assert problem(d.post("/totp/start")) == (403, "login_required") and not ok(d.http.get(BASE))["fresh"]
    # für den zweiten gilt die strengere Regel (zehn Minuten)
    e = Device(paula)
    add_totp(e)
    run(owner, "UPDATE session SET created_at = now() - interval '20 minutes' WHERE id = :s", s=e.sid)
    assert problem(e.post("/passkey/options", {"purpose": "register"})) == (403, "login_required")


# ---------------------------------------------------------------- Seite im Browser für App und Desktop


def browser(d: Device, purpose: str) -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    url = ok(d.post("/browser", {"purpose": purpose, "state": "st", "redirect_uri": next(iter(native_redirects())),
                                 "challenge": b64(hashlib.sha256(verifier.encode()).digest())}))["url"]
    return parse_qs(urlsplit(url).query)["t"][0], verifier


def answer(k: Passkey, t: str, register: bool) -> str:
    anyone = httpx.Client(base_url=API, timeout=30)  # der System-Browser hat keine Sitzung
    html = anyone.get(f"{BASE}/browser", params={"t": t})
    assert html.status_code == 200 and "passkey-go" in html.text and "script-src 'nonce-" in html.headers[
        "content-security-policy"]
    o = ok(anyone.post(f"{BASE}/browser/options", json={"t": t}))
    url = ok(anyone.post(f"{BASE}/browser/finish", json={"t": t, "credential": (k.create if register else k.get)(o)}))[
        "url"]
    q = parse_qs(urlsplit(url).query)
    assert url.startswith(next(iter(native_redirects()))) and q["state"] == ["st"]
    return q["second_code"][0]


def test_app_uses_the_browser_for_passkeys(paula):
    first, k = Device(paula, "native"), Passkey()
    t, verifier = browser(first, "register")
    code = answer(k, t, register=True)
    assert ok(first.http.get(BASE))["kinds"] == []  # erst die App schließt es ab
    assert len(ok(first.post("/browser/complete", {"code": code, "code_verifier": verifier}))["codes"]) == 10
    d, stranger = Device(paula, "native"), Device(paula, "native")
    t, verifier = browser(d, "verify")
    code = answer(k, t, register=False)
    # weder eine andere Sitzung noch ein anderer Prüfwert
    assert problem(stranger.post("/browser/complete", {"code": code, "code_verifier": verifier}))[0] == 400
    assert problem(d.post("/browser/complete", {"code": code, "code_verifier": "x" * 43}))[0] == 400
    assert d.me()[0] == 403 and stranger.me()[0] == 403
    ok(d.post("/browser/complete", {"code": code, "code_verifier": verifier}))
    assert d.me() == (200, None) and stranger.me()[0] == 403


def test_browser_page_needs_a_valid_ticket():
    r = httpx.get(f"{API}{BASE}/browser", params={"t": "erfunden"})
    assert r.status_code == 410 and "passkey-go" not in r.text
    assert httpx.post(f"{API}{BASE}/browser/options", json={"t": "erfunden"}).status_code == 410


# ---------------------------------------------------------------- Pflicht und Frist


def due(owner, m: UUID, when: datetime) -> None:
    run(owner, "UPDATE second_factor_grace SET due_at = :d WHERE member_id = :m", d=when, m=m)


def test_admins_have_a_week_and_are_never_locked_out(owner, boss):
    d = Device(boss)
    t = d.token()
    left = datetime.fromisoformat(t["second_factor_due"]) - datetime.now(UTC)
    assert t["second_factor"] == "ask" and timedelta(days=6, hours=23) < left <= timedelta(days=7)
    assert d.me() == (200, None) and d.token()["second_factor_due"] == t["second_factor_due"]  # läuft nicht neu an
    due(owner, boss, datetime.now(UTC) - timedelta(minutes=1))
    t = d.token()
    assert t["second_factor"] == "setup" and d.me() == (403, "second_factor_setup")
    assert jwt.decode(t["token"], options={"verify_signature": False})["aud"] == ["api"]
    # auch nach der Frist: neu anmelden und einrichten geht
    late = Device(boss)
    add_totp(late)
    assert late.me() == (200, None) and late.token()["second_factor"] is None
    [m] = ok(late.http.get(BASE))["methods"]
    assert problem(late.http.delete(f"{BASE}/{m['id']}")) == (409, "second_factor_needed")
    add_passkey(late)  # mit einem anderen geht das Entfernen
    assert late.http.delete(f"{BASE}/{m['id']}").status_code == 204


def test_duty_by_role_and_for_everyone(owner, paula):
    role = uuid7()
    d = Device(paula)
    before = run(owner, "SELECT value FROM club_setting WHERE key = 'sign_in'")
    assert before == [], "Der Stack hat schon eine Einstellung"
    run(owner, "INSERT INTO club_role (id, name) VALUES (:r, :n)", r=role, n=f"Pytest Kasse {str(role)[-6:]}")
    run(owner, "INSERT INTO member_role (id, member_id, club_role_id) VALUES (:i, :m, :r)", i=uuid7(), m=paula, r=role)
    try:
        assert d.token()["second_factor"] is None
        run(owner, """INSERT INTO club_setting (id, key, value) VALUES (:i, 'sign_in', CAST(:v AS jsonb))""", i=uuid7(),
            v=json.dumps({"second_factor_roles": [str(role)]}))
        assert d.token()["second_factor"] == "ask"
        run(owner, "DELETE FROM member_role WHERE club_role_id = :r", r=role)
        assert d.token()["second_factor"] is None  # mit der Rolle endet die Pflicht, und die Frist mit ihr
        assert run(owner, "SELECT 1 FROM second_factor_grace WHERE member_id = :m", m=paula) == []
        run(owner, """UPDATE club_setting SET value = '{"second_factor_all": true}' WHERE key = 'sign_in'""")
        assert d.token()["second_factor"] == "ask"
    finally:
        run(owner, "DELETE FROM club_setting WHERE key = 'sign_in'")
        run(owner, "DELETE FROM second_factor_grace WHERE due_at < now() + interval '1 year'")
        run(owner, "DELETE FROM member_role WHERE club_role_id = :r", r=role)
        run(owner, "DELETE FROM club_role WHERE id = :r", r=role)


def test_voluntary_step_can_be_removed(paula):
    d = Device(paula)
    add_totp(d)
    [m] = ok(d.http.get(BASE))["methods"]
    assert d.http.delete(f"{BASE}/{m['id']}").status_code == 204
    assert ok(d.http.get(BASE))["codes_left"] == 0 and Device(paula).me() == (200, None)


# ---------------------------------------------------------------- Verwaltung


def push(owner, m: UUID) -> None:
    run(owner, """INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                  VALUES (:i, :m, :e, repeat('x', 87), repeat('x', 22))""", i=uuid7(), m=m, e=f"https://push.example/{m}")


def test_admin_resets_a_lost_device(owner, paula, boss):
    d, admin = Device(paula), Device(boss)
    add_totp(d)
    add_totp(admin)
    path = f"/api/v1/admin/second-factor/{paula}/reset"
    assert problem(d.http.post(path)) == (403, "forbidden")
    assert problem(admin.http.post(f"/api/v1/admin/second-factor/{boss}/reset")) == (409, "own_account")
    r = ok(admin.http.get("/api/v1/admin/second-factor"))
    assert r["admins"]["ready"] >= 1 and r["all"]["ready"] >= 2 and r["grace_days"] == 7
    [row] = [m for m in ok(admin.http.get("/api/v1/admin/members", params={"q": "Paula zweiter"}))["members"]
             if m["id"] == str(paula)]
    assert row["second_factor"] == ["totp"] and row["second_factor_required"] is False
    push(owner, paula)
    ok(admin.http.post(path), 204)
    assert run(owner, "SELECT 1 FROM push_subscription WHERE member_id = :m", m=paula) == []
    assert d.http.get("/api/v1/auth/token").status_code == 401  # überall abgemeldet
    assert Device(paula).me() == (200, None)
    assert run(owner, "SELECT 1 FROM second_factor_code WHERE member_id = :m", m=paula) == []
    acts = {a.action for a in run(owner, "SELECT action FROM audit_log WHERE target_id = :m", m=paula)}
    assert {"second_factor.add", "second_factor.reset"} <= acts
    run(owner, "UPDATE session SET created_at = now() - interval '20 minutes' WHERE id = :s", s=admin.sid)
    assert problem(admin.http.post(path)) == (403, "login_required")


def test_reset_on_the_server(owner, boss):
    from clubforge.admin import second_factor_reset

    d = Device(boss)
    add_passkey(d)
    push(owner, boss)
    [mail] = run(owner, "SELECT email FROM member WHERE id = :m", m=boss)
    assert second_factor_reset(mail.email).startswith("Zweiter Schritt entfernt")
    assert run(owner, "SELECT 1 FROM push_subscription WHERE member_id = :m", m=boss) == []
    assert d.http.get("/api/v1/auth/token").status_code == 401 and Device(boss).token()["second_factor"] == "ask"


def test_changes_are_mailed(owner, paula):
    d = Device(paula)
    add_totp(d)
    deadline = time.monotonic() + 30
    while not (found := run(owner, """SELECT title, body FROM notification_delivery WHERE member_id = :m
                                      AND rule_key = 'identity_changed' AND channel = 'mail'""", m=paula)):
        assert time.monotonic() < deadline
        time.sleep(0.5)
    assert found[0].title == "Zweiter Schritt eingerichtet" and "Authenticator-App" in found[0].body
