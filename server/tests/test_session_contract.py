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

MIA = PERSONAS["mia"]
SESSIONS: list[UUID] = []


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM session WHERE id = ANY(:s)"), {"s": SESSIONS})


def web_session() -> tuple[UUID, str]:
    sid, raw = create_session(MIA, "web")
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


def test_a_broken_new_cookie_never_falls_back_to_the_old(client, owner):
    sid, raw = web_session()
    r, cookies = call(client, "/api/v1/auth/token", (SESSION_COOKIE, "kaputt"), (LEGACY_SESSION_COOKIE, raw))
    assert r.status_code == 401 and cookies == {}
    assert version(owner, sid)[0] is None
