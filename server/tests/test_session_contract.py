"""Vertrag der Cookie-Sitzung über Stränge hinweg: Umbenennung des Cookies (feat/store) und Version je Sitzung
(feat/diagnose) ändern dieselben Zeilen in auth.py. Gewinnt beim Zusammenführen eine Seite, bekommen Browser mit dem
alten Cookie 401 und die Web-App löscht ihre lokalen Daten, oder die Version fehlt.

feat/konto ergänzt hier: `/auth/token` mit gelöschtem App-Konto (200, `account_delete_at`; `/me` dann 403) und
`/me/app-deletion`, das beide Cookies löscht."""

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.auth import LEGACY_SESSION_COOKIE, SESSION_COOKIE, create_session

from .conftest import PERSONAS

MIA, OLE = PERSONAS["mia"], PERSONAS["ole"]
SESSIONS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM session WHERE id = ANY(:s)"), {"s": SESSIONS})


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
