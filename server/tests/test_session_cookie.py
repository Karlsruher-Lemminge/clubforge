"""Sitzungs-Cookie `__Host-cf_session` und Übergang vom alten Namen (Entwurf Plugin-System § 7.1)."""

import pytest
from fastapi import Response

from clubforge.auth import LEGACY_SESSION_COOKIE, SESSION_COOKIE, create_session, set_session_cookie

from .conftest import PERSONAS

MIA, OLE = PERSONAS["mia"], PERSONAS["ole"]
TOKEN = "/api/v1/auth/token"


def set_cookies(resp) -> dict[str, tuple[str, set[str]]]:
    """Name → (Wert, Attribute klein) aus den einzelnen Set-Cookie-Zeilen."""
    get = getattr(resp.headers, "get_list", None) or resp.headers.getlist
    out = {}
    for line in get("set-cookie"):
        first, *attrs = [p.strip() for p in line.split(";")]
        name, _, value = first.partition("=")
        out[name] = (value.strip('"'), {a.lower() for a in attrs})
    return out


def assert_host_prefix(attrs: set[str]) -> None:
    """Sonst verwirft der Browser die Zeile, beim Setzen wie beim Löschen."""
    assert {"secure", "path=/", "httponly", "samesite=lax"} <= attrs
    assert not any(a.startswith("domain") for a in attrs)


def test_login_sets_new_and_removes_old():
    resp = Response()
    set_session_cookie(resp, "sid.secret")
    got = set_cookies(resp)
    assert SESSION_COOKIE == "__Host-cf_session" and got[SESSION_COOKIE][0] == "sid.secret"
    assert_host_prefix(got[SESSION_COOKIE][1])
    assert got[LEGACY_SESSION_COOKIE][0] == "" and "max-age=0" in got[LEGACY_SESSION_COOKIE][1]


def test_old_cookie_still_works_and_is_rewritten(client):
    _, raw = create_session(MIA, "web")
    r = client.get("/api/v1/me", cookies={LEGACY_SESSION_COOKIE: raw})
    assert r.status_code == 200, r.text
    r = client.get(TOKEN, cookies={LEGACY_SESSION_COOKIE: raw})
    assert r.status_code == 200 and r.json()["member_id"] == str(MIA)
    got = set_cookies(r)
    assert got[SESSION_COOKIE][0] == raw
    assert_host_prefix(got[SESSION_COOKIE][1])
    assert "max-age=0" in got[LEGACY_SESSION_COOKIE][1]
    # danach mit dem neuen: dieselbe Sitzung, nichts mehr umzuschreiben
    r = client.get(TOKEN, cookies={SESSION_COOKIE: raw})
    assert r.status_code == 200 and "set-cookie" not in r.headers


def test_new_cookie_wins_even_if_invalid(client):
    _, mine = create_session(MIA, "web")
    _, other = create_session(OLE, "web")
    r = client.get(TOKEN, cookies={SESSION_COOKIE: mine, LEGACY_SESSION_COOKIE: other})
    assert r.json()["member_id"] == str(MIA)
    r = client.get(TOKEN, cookies={SESSION_COOKIE: "kaputt", LEGACY_SESSION_COOKIE: other})
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_token_is_never_cached(client):
    _, raw = create_session(MIA, "web")
    for name in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        assert client.get(TOKEN, cookies={name: raw}).headers["cache-control"] == "no-store"


def test_invalid_old_cookie_is_not_rewritten(client):
    r = client.get(TOKEN, cookies={LEGACY_SESSION_COOKIE: "kaputt"})
    assert r.status_code == 401 and "set-cookie" not in r.headers


@pytest.mark.parametrize("name", [SESSION_COOKIE, LEGACY_SESSION_COOKIE])
def test_logout_needs_csrf_and_clears_both(client, name):
    _, raw = create_session(MIA, "web")
    r = client.post("/api/v1/auth/logout", cookies={name: raw})
    assert r.status_code == 403 and r.json()["code"] == "csrf"
    r = client.post("/api/v1/auth/logout", cookies={name: raw}, headers={"X-CF-CSRF": "1"})
    assert r.status_code in (200, 204), r.text
    got = set_cookies(r)
    for n in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        assert "max-age=0" in got[n][1]
        assert_host_prefix(got[n][1])
    assert client.get(TOKEN, cookies={name: raw}).status_code == 401
