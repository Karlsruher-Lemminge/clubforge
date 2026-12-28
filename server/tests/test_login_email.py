"""Anmeldung per Link und Code (SPEC-anmeldung § 4.2) gegen die API des Stacks, Mails über Mailpit."""

import base64
import hashlib
import re
import secrets
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from clubforge import login_email
from clubforge.ids import uuid7
from clubforge.personal.oauth import AUTHORIZE

from .test_delivery import mailpit


@pytest.fixture
def person(owner):
    """Eigenes Mitglied mit einer Adresse der Quelle `other`; Grenzen der Anmeldung vorher leeren."""
    mid, addr = uuid7(), f"login-{secrets.token_hex(5)}@example.org"
    with owner.begin() as c:
        c.execute(text("DELETE FROM login_attempt"))
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status)
                          VALUES (:m, 'Lina Beispiel', 'Lina', 'Beispiel', :e, 'active')"""), {"m": mid, "e": addr})
        c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                          VALUES (gen_random_uuid(), :m, :e, 'other', 1)"""), {"m": mid, "e": addr})
    yield mid, addr
    with owner.begin() as c:  # zuerst stilllegen: andere Tests wählen aktive Mitglieder nach ID
        c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() WHERE id = :m"), {"m": mid})
    with owner.begin() as c:
        for t in ("session", "login_ticket", "member_email", "member_setting", "rudel_membership"):
            c.execute(text(f"DELETE FROM {t} WHERE member_id = :m"), {"m": mid})
        c.execute(text("DELETE FROM login_attempt"))
    try:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member WHERE id = :m"), {"m": mid})
    except IntegrityError:  # Projektionen oder Ereignisse hängen noch dran: dann bleibt es stillgelegt
        pass


def mail_to(addr: str, timeout: float = 10.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        # montags kann vom Worker auch eine Wochenzusammenfassung kommen
        query = f'to:"{addr}" !subject:"zusammenfassung"'
        msgs = mailpit("/api/v1/search", params={"query": query}).json()["messages"]
        if msgs:
            return mailpit(f"/api/v1/message/{msgs[0]['ID']}").json()
        time.sleep(0.3)
    raise AssertionError(f"Keine Mail an {addr}")


def link_and_code(addr: str) -> tuple[str, str]:
    body = mail_to(addr)["Text"]
    token = re.search(r"/api/v1/auth/email/link\?t=([A-Za-z0-9_-]+)", body).group(1)
    code = re.search(r"\b(\d{6})\b", body).group(1)
    return token, code


def start(http, addr: str, **kw):
    return http.post("/api/v1/auth/email/start", json={"email": addr, **kw})


def test_email_start_same_answer_for_unknown_and_known(client, person):
    _, addr = person
    unknown = f"niemand-{secrets.token_hex(4)}@example.org"
    a, b = start(client, unknown), start(client, addr.upper())
    assert a.status_code == b.status_code == 202 and a.json() == b.json() == {"ok": True}
    assert mail_to(addr)["Subject"].endswith("Dein Anmelde-Link")
    time.sleep(1)
    assert mailpit("/api/v1/search", params={"query": f'to:"{unknown}"'}).json()["messages"] == []


@pytest.mark.parametrize("target", ["/calendar", AUTHORIZE])
def test_link_get_does_not_consume_and_post_logs_in(client, person, target):
    _, addr = person
    assert start(client, addr, next=target).status_code == 202
    token, _ = link_and_code(addr)
    for _ in range(2):  # Mailprogramme öffnen Links vorab
        page = client.get("/api/v1/auth/email/link", params={"t": token})
        assert page.status_code == 200 and 'data-kind="confirm"' in page.text
        assert "form-action 'self'" in page.headers["content-security-policy"]
    r = client.post("/api/v1/auth/email/link", content=f"t={token}",
                    headers={"Content-Type": "application/x-www-form-urlencoded"}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == target
    assert r.headers["set-cookie"].startswith("__Host-cf_session=")
    again = client.post("/api/v1/auth/email/link", content=f"t={token}",
                        headers={"Content-Type": "application/x-www-form-urlencoded"}, follow_redirects=False)
    assert again.status_code == 410 and 'data-kind="expired"' in again.text


def test_link_is_not_accepted_from_another_site(client, person):
    """Sonst meldet eine fremde Seite jemanden unbemerkt im Konto einer anderen Person an."""
    _, addr = person
    start(client, addr)
    token, _ = link_and_code(addr)

    def send(site: str):
        return client.post("/api/v1/auth/email/link", content=f"t={token}", follow_redirects=False,
                           headers={"Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": site})

    for site in ("cross-site", "same-site"):
        r = send(site)
        assert r.status_code == 403 and "set-cookie" not in r.headers
    r = send("same-origin")  # der Link ist noch gültig
    assert r.status_code == 303 and r.headers["set-cookie"].startswith("__Host-cf_session=")


def test_code_logs_in_once_on_any_device(client, person):
    mid, addr = person
    start(client, addr)
    _, code = link_and_code(addr)
    wrong = "000000" if code != "000000" else "111111"
    r = client.post("/api/v1/auth/native/email", json={"email": addr, "code": wrong})
    assert r.status_code == 400 and r.json()["code"] == "invalid_code"
    r = client.post("/api/v1/auth/native/email", json={"email": addr, "code": code, "platform": "android"})
    assert r.status_code == 200 and r.json()["member_id"] == str(mid) and r.json()["refresh_token"]
    assert client.post("/api/v1/auth/email/verify", json={"email": addr, "code": code}).status_code == 400


def test_wrong_codes_are_limited_per_address(client, person):
    _, addr = person
    start(client, addr)
    _, code = link_and_code(addr)
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(5):
        assert client.post("/api/v1/auth/email/verify", json={"email": addr, "code": wrong}).status_code == 400
    r = client.post("/api/v1/auth/email/verify", json={"email": addr, "code": code})
    assert r.status_code == 429 and r.json()["code"] == "rate_limited"


def test_limits_see_through_spellings_of_one_mailbox(client, person):
    """Gmail kennt Punkte und `+…` nicht: Alle Schreibweisen sind ein Postfach, also eine Grenze."""
    name = f"login{secrets.token_hex(4)}"
    spellings = [f"{local}@{host}" for local, host in (
        (name, "gmail.com"), (f"{name}+a", "gmail.com"), (f"{name[:3]}.{name[3:]}", "googlemail.com"),
        (f"{name}+b", "gmail.com"))]
    assert [start(client, a).status_code for a in spellings] == [202, 202, 202, 429]
    codes = [client.post("/api/v1/auth/email/verify", json={"email": f"{name}+{i}@gmail.com", "code": "000000"})
             for i in range(6)]
    assert [r.status_code for r in codes] == [400] * 5 + [429]


@pytest.mark.parametrize("ip,most", [("1.1.1.1", 30), ("172.18.0.1", 300), ("2001:db8::/64", 300),
                                     ("2600:1f00::/64", 30)])
def test_shared_addresses_have_more_room(person, owner, ip, most):
    """Hinter einer internen Adresse stehen alle (eigener Proxy, Docker): Eine Person sperrte sonst die Anmeldung."""
    from clubforge.login_email import _key, over_limit

    with owner.connect() as c:
        for n, hit in ((most - 1, False), (1, True)):
            c.execute(text("INSERT INTO login_attempt (kind, key_hash) SELECT 'ip', :k FROM generate_series(1, :n)"),
                      {"k": _key(ip), "n": n})
            assert over_limit(c, "ip", ip, record=False) is hit
        c.rollback()


def test_rate_limit_counts_unknown_addresses_too(client, person):
    unknown = f"niemand-{secrets.token_hex(4)}@example.org"
    for _ in range(3):
        assert start(client, unknown).status_code == 202
    assert start(client, unknown).status_code == 429  # sonst verriete 429 eine Mitgliedschaft


def test_native_link_returns_code_to_the_app(client, person):
    mid, addr = person
    redirect = client.get("/api/v1/auth/config").json()["native_redirect_uri"]
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    assert start(client, addr, client="native", challenge=challenge, state="st-9", redirect_uri=redirect
                 ).status_code == 202
    token, _ = link_and_code(addr)
    assert 'data-kind="confirm_app"' in client.get("/api/v1/auth/email/link", params={"t": token}).text
    page = client.post("/api/v1/auth/email/link", content=f"t={token}",
                       headers={"Content-Type": "application/x-www-form-urlencoded"})
    # nie eine Weiterleitung auf das App-Schema nach dem Formular (form-action), sondern ein Link
    assert page.status_code == 200 and 'data-kind="open_app"' in page.text
    href = re.search(r'id="login-open-app" href="([^"]+)"', page.text).group(1).replace("&amp;", "&")
    assert href.startswith(redirect + "?")
    q = parse_qs(urlsplit(href).query)
    assert q["state"] == ["st-9"]
    r = client.post("/api/v1/auth/native/redeem", json={"code": q["code"][0], "code_verifier": verifier})
    assert r.status_code == 200 and r.json()["member_id"] == str(mid)


def test_native_start_needs_own_redirect(client, person):
    _, addr = person
    r = start(client, addr, client="native", challenge="a" * 43, state="s",
              redirect_uri="org.clubforge.app:/oauth/fremd.example.org")
    assert r.status_code == 400 and r.json()["code"] == "invalid_redirect"


def test_only_allowed_sources_get_a_link(client, person, owner):
    _, addr = person
    with owner.begin() as c:
        c.execute(text("""UPDATE auth_provider SET settings = '{"sources": ["primary"]}' WHERE id = 'email'"""))
    try:
        time.sleep(5.5)  # Zwischenspeicher der Wege in der API
        assert start(client, addr).status_code == 202
        time.sleep(1.5)
        assert mailpit("/api/v1/search", params={"query": f'to:"{addr}"'}).json()["messages"] == []
    finally:
        with owner.begin() as c:
            c.execute(text("""UPDATE auth_provider SET settings = '{"sources": null}' WHERE id = 'email'"""))
        time.sleep(5.5)


def test_blocked_member_may_only_delete_the_account(client, person, owner):
    """App-Sperre: Der Link kommt, die Sitzung taugt aber nur zum Löschen des App-Kontos (Migration 0050)."""
    mid, addr = person
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Ton' WHERE id = :m"),
                  {"m": mid})
    assert start(client, addr).status_code == 202
    _, code = link_and_code(addr)
    s = client.post("/api/v1/auth/native/email", json={"email": addr, "code": code}).json()
    assert s["account_blocked"] is True and s["account_delete_at"] is None
    h = {"Authorization": f"Bearer {s['token']}"}
    for method, path in (("GET", "/api/v1/search?q=lauf"), ("GET", "/api/v1/me/deletion-request"),
                         ("POST", "/api/v1/commands/profile.set_display_name")):
        r = client.request(method, path, headers=h | {"Idempotency-Key": str(uuid7())},
                           json={"display_name": "X"} if method == "POST" else None)
        assert (r.status_code, r.json()["code"]) == (403, "app_blocked"), path
    assert client.post("/api/v1/me/app-deletion", json={}, headers=h).status_code == 200
    # weiter gesperrt, auch nach dem Wiederherstellen
    from .conftest import token_for
    h = {"Authorization": f"Bearer {token_for(mid)}"}
    assert client.get("/api/v1/search?q=lauf", headers=h).json()["code"] == "app_deletion_pending"
    assert client.post("/api/v1/me/app-deletion/restore", headers=h).json() == {"restored": True, "blocked": True}
    assert client.get("/api/v1/search?q=lauf", headers=h).json()["code"] == "app_blocked"
    with owner.begin() as c:
        c.execute(text("DELETE FROM audit_log WHERE actor_id = :m"), {"m": mid})


def test_emergency_link_without_mail(client, person):
    _, addr = person
    url = login_email.emergency_link(addr)
    token = parse_qs(urlsplit(url).query)["t"][0]
    assert client.get("/api/v1/auth/email/link", params={"t": token}).status_code == 200
    assert login_email.emergency_link("niemand@example.org") is None


def test_link_next_must_be_local(client, person):
    _, addr = person
    assert start(client, addr, next="//evil.example.org/x").status_code == 202
    token, _ = link_and_code(addr)
    r = client.post("/api/v1/auth/email/link", content=f"t={token}",
                    headers={"Content-Type": "application/x-www-form-urlencoded"}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/"
