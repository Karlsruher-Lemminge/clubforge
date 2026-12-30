"""Vertrag der Cookie-Sitzung über Stränge hinweg: Name des Cookies und Version je Sitzung hängen in auth.py an
denselben Zeilen. Gewinnt beim Zusammenführen eine Seite, fehlt die Version oder ein altes Cookie zählt wieder.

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


def test_cookie_keeps_the_session_and_stores_the_version(client, owner):
    sid, raw = web_session()
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, raw))
    assert r.status_code == 200 and cookies == {}, r.text
    assert version(owner, sid) == ("0.8.7", "web")
    assert call(client, "/api/v1/me", (SESSION_COOKIE, raw))[0].status_code == 200


def test_old_cookie_neither_signs_in_nor_stores_anything(client, owner):
    (a, mia), (b, ole) = web_session(), web_session(OLE)
    r, cookies = call(client, "/api/v1/auth/token", (LEGACY_SESSION_COOKIE, mia), (LEGACY_SESSION_COOKIE, ole))
    assert r.status_code == 401 and r.json()["code"] == "unauthenticated" and cookies == {}
    assert version(owner, a)[0] is None and version(owner, b)[0] is None
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, mia), (LEGACY_SESSION_COOKIE, ole))
    assert r.status_code == 200 and r.json()["member_id"] == str(MIA) and cookies == {}
    assert version(owner, a) == ("0.8.7", "web") and version(owner, b)[0] is None


def deleted_member(owner, tag: str) -> UUID:
    mid = make_member(owner, tag)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": mid})
    return mid


def test_deleted_account_keeps_the_cookie_contract(client, owner):
    sid, raw = web_session(deleted_member(owner, "cookie"))
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, raw))
    assert r.status_code == 200 and r.json()["account_delete_at"] and cookies == {}, r.text
    assert r.headers["cache-control"] == "no-store" and version(owner, sid) == ("0.8.7", "web")
    r, _ = call(client, "/api/v1/me", (SESSION_COOKIE, raw))
    assert r.status_code == 403 and r.json()["code"] == "app_deletion_pending"


def test_deleting_the_account_clears_both_cookies(client, owner):
    _, raw = web_session(make_member(owner, "weg"))
    client.cookies.clear()
    r = client.post("/api/v1/me/app-deletion", json={}, headers={"Cookie": f"{SESSION_COOKIE}={raw}", "X-CF-CSRF": "1"})
    assert r.status_code == 200, r.text
    lines = {line.split("=")[0]: line for line in r.headers.get_list("set-cookie")}
    for n in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        assert "Max-Age=0" in lines[n] and "Secure" in lines[n]
