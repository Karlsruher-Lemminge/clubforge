"""Vertrag der Cookie-Sitzung über Stränge hinweg: Umbenennung des Cookies (feat/store) und Version je Sitzung
(feat/diagnose) ändern dieselben Zeilen in auth.py. Gewinnt beim Zusammenführen eine Seite, bekommen Browser mit dem
alten Cookie 401 und die Web-App löscht ihre lokalen Daten, oder die Version fehlt.

Dazu das gelöschte App-Konto (0050): `/auth/token` antwortet weiter, sonst käme niemand zu „Wiederherstellen“."""

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.auth import LEGACY_SESSION_COOKIE, SESSION_COOKIE, create_session

from . import test_privacy as privacy
from .conftest import PERSONAS
from .test_privacy import make_member

MIA, OLE = PERSONAS["mia"], PERSONAS["ole"]
SESSIONS: list[UUID] = []
_members = privacy._cleanup  # räumt die Personen aus make_member auf


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM session WHERE id = ANY(:s)"), {"s": SESSIONS})


@pytest.fixture(scope="module", autouse=True)
def _own_audit(owner, _members):
    """Läuft vor `_members`: Wer sich selbst löscht, steht als handelnde Person im Protokoll."""
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM audit_log WHERE actor_id = ANY(:m)"), {"m": privacy.MEMBERS})


def web_session(who: UUID = MIA) -> tuple[UUID, str]:
    sid, raw = create_session(who, "web")
    SESSIONS.append(sid)
    return sid, raw


def version(owner, sid: UUID) -> tuple:
    with owner.connect() as c:
        return tuple(c.execute(text("SELECT app_version, platform FROM session WHERE id = :s"), {"s": sid}).one())


def call(client, path: str, *cookies: tuple[str, str]):
    client.cookies.clear()
    r = client.get(path, headers={"Cookie": "; ".join(f"{k}={v}" for k, v in cookies), "X-CF-App-Version": "0.8.7"})
    client.cookies.clear()
    return r, {line.split("=")[0]: line for line in r.headers.get_list("set-cookie")}


@pytest.mark.parametrize("name", [SESSION_COOKIE, LEGACY_SESSION_COOKIE])
def test_both_cookies_keep_the_session_and_store_the_version(client, owner, name):
    sid, raw = web_session()
    r, cookies = call(client, "/api/v1/auth/token", (name, raw))
    assert r.status_code == 200, r.text
    assert version(owner, sid) == ("0.8.7", "web")
    if name == SESSION_COOKIE:
        assert cookies == {}
    else:
        assert cookies[SESSION_COOKIE].startswith(f"{SESSION_COOKIE}={raw};") and "Secure" in cookies[SESSION_COOKIE]
        assert "Max-Age=0" in cookies[LEGACY_SESSION_COOKIE]
    assert call(client, "/api/v1/me", (name, raw))[0].status_code == 200


def test_two_old_cookies_store_the_version_but_are_not_rewritten(client, owner):
    """Ein Geschwister-Host kann ein zweites `cf_session` setzen: Es gilt dieselbe Sitzung wie in `/me`."""
    (a, mia), (b, ole) = web_session(), web_session(OLE)
    old = ((LEGACY_SESSION_COOKIE, mia), (LEGACY_SESSION_COOKIE, ole))
    r, cookies = call(client, "/api/v1/auth/token", *old)
    assert r.status_code == 200 and cookies == {}
    who = r.json()["member_id"]
    assert call(client, "/api/v1/me", *old)[0].json()["id"] == who
    used, other = (a, b) if who == str(MIA) else (b, a)
    assert version(owner, used) == ("0.8.7", "web") and version(owner, other)[0] is None


def test_a_later_foreign_session_signs_in_nobody_and_stores_nothing(client, owner):
    """0.8 → 0.7 → 0.8 auf einem geteilten Gerät: `/auth/token` prüft das wie `current`."""
    (a, mia), (b, ole) = web_session(), web_session(OLE)
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, mia), (LEGACY_SESSION_COOKIE, ole))
    assert r.status_code == 401 and r.json()["code"] == "unauthenticated" and cookies == {}
    assert version(owner, a)[0] is None and version(owner, b)[0] is None
    # umgekehrt hat sich die Person mit dem neuen Cookie zuletzt angemeldet
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, ole), (LEGACY_SESSION_COOKIE, mia))
    assert r.status_code == 200 and r.json()["member_id"] == str(OLE) and cookies == {}
    assert version(owner, b) == ("0.8.7", "web") and version(owner, a)[0] is None


def test_a_broken_new_cookie_never_falls_back_to_the_old(client, owner):
    sid, raw = web_session()
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, "kaputt"), (LEGACY_SESSION_COOKIE, raw))
    assert r.status_code == 401 and cookies == {}
    assert version(owner, sid)[0] is None


def deleted_member(owner, tag: str) -> UUID:
    mid = make_member(owner, tag)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": mid})
    return mid


@pytest.mark.parametrize("name", [SESSION_COOKIE, LEGACY_SESSION_COOKIE])
def test_deleted_account_keeps_the_cookie_contract(client, owner, name):
    sid, raw = web_session(deleted_member(owner, "cookie"))
    r, cookies = call(client, "/api/v1/auth/token", (name, raw))
    assert r.status_code == 200 and r.json()["account_delete_at"], r.text
    assert r.headers["cache-control"] == "no-store" and version(owner, sid) == ("0.8.7", "web")
    if name == SESSION_COOKIE:
        assert cookies == {}
    else:
        assert cookies[SESSION_COOKIE].startswith(f"{SESSION_COOKIE}={raw};") and "Secure" in cookies[SESSION_COOKIE]
        assert "Max-Age=0" in cookies[LEGACY_SESSION_COOKIE]
    r, _ = call(client, "/api/v1/me", (name, raw))
    assert r.status_code == 403 and r.json()["code"] == "app_deletion_pending"


def test_two_old_cookies_of_deleted_accounts_are_not_rewritten(client, owner):
    people = [deleted_member(owner, t) for t in ("alt1", "alt2")]
    old = [(LEGACY_SESSION_COOKIE, web_session(m)[1]) for m in people]
    r, cookies = call(client, "/api/v1/auth/token", *old)
    assert r.status_code == 200 and r.json()["account_delete_at"] and cookies == {}
    # dieselbe Sitzung gilt für Rückfrage und Wiederherstellen
    who = r.json()["member_id"]
    r = client.post("/api/v1/me/app-deletion/restore",
                    headers={"Cookie": "; ".join(f"{k}={v}" for k, v in old), "X-CF-CSRF": "1"})
    assert r.status_code == 200, r.text
    with owner.connect() as c:
        back = c.execute(text("SELECT id FROM member WHERE id = ANY(:m) AND app_deletion_at IS NULL"),
                         {"m": people}).scalars().all()
    assert [str(b) for b in back] == [who]


@pytest.mark.parametrize("name", [SESSION_COOKIE, LEGACY_SESSION_COOKIE])
def test_deleting_the_account_clears_both_cookies(client, owner, name):
    _, raw = web_session(make_member(owner, "weg"))
    client.cookies.clear()
    r = client.post("/api/v1/me/app-deletion", json={}, headers={"Cookie": f"{name}={raw}", "X-CF-CSRF": "1"})
    assert r.status_code == 200, r.text
    lines = {line.split("=")[0]: line for line in r.headers.get_list("set-cookie")}
    for n in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        assert "Max-Age=0" in lines[n] and "Secure" in lines[n]
