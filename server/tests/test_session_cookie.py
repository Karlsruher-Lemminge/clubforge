"""Sitzungs-Cookie `__Host-cf_session`; das alte `cf_session` zählt nicht mehr (Entwurf Plugin-System § 7.1)."""

import time

from fastapi import Response
from sqlalchemy import text

from clubforge import admin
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


def test_old_cookie_signs_in_nobody(client):
    """Ein Geschwister-Host könnte es für die ganze Domain setzen und so eine Sitzung unterschieben."""
    _, raw = create_session(MIA, "web")
    old = {LEGACY_SESSION_COOKIE: raw}
    for r in (client.get("/api/v1/me", cookies=old), client.get(TOKEN, cookies=old),
              client.post("/api/v1/auth/logout", cookies=old, headers={"X-CF-CSRF": "1"})):
        assert r.status_code == 401 and r.json()["code"] == "unauthenticated", r.text
        assert "set-cookie" not in r.headers
    # die Sitzung selbst lebt weiter
    assert client.get(TOKEN, cookies={SESSION_COOKIE: raw}).status_code == 200


def test_old_cookie_changes_nothing_beside_the_new_one(client):
    """Weder jünger noch von jemand anderem, und neben einem ungültigen neuen springt es nicht ein."""
    _, mia = create_session(MIA, "web")
    _, ole = create_session(OLE, "web")
    r = client.get(TOKEN, cookies={SESSION_COOKIE: mia, LEGACY_SESSION_COOKIE: ole})
    assert r.status_code == 200 and r.json()["member_id"] == str(MIA) and "set-cookie" not in r.headers
    r = client.get(TOKEN, cookies={SESSION_COOKIE: "kaputt", LEGACY_SESSION_COOKIE: ole})
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_end_web_sessions_spares_older_ones_and_the_apps(client, owner, capsys):
    """`update.sh --rollback` auf 0.7: Das neue Cookie bleibt dort liegen und darf danach niemanden wieder anmelden."""
    _, away = create_session(OLE, "web")
    _, app = create_session(MIA, "native")
    with owner.begin() as c:
        c.execute(text("UPDATE session SET last_used_at = now() - interval '1 day' WHERE id = :id"),
                  {"id": away.split(".")[0]})
    update = int(time.time())
    _, mia = create_session(MIA, "web")
    assert client.get(TOKEN, cookies={SESSION_COOKIE: mia}).status_code == 200
    capsys.readouterr()
    assert admin.main(["end-web-sessions", "--since", str(update)]) == 0
    assert int(capsys.readouterr().out) >= 1
    r = client.get(TOKEN, cookies={SESSION_COOKIE: mia})
    assert r.status_code == 401 and r.json()["code"] == "session_revoked", r.text
    assert client.get(TOKEN, cookies={SESSION_COOKIE: away}).json()["member_id"] == str(OLE)
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": app}).status_code == 200


def test_token_is_never_cached(client):
    _, raw = create_session(MIA, "web")
    assert client.get(TOKEN, cookies={SESSION_COOKIE: raw}).headers["cache-control"] == "no-store"


def test_logout_needs_csrf_and_clears_both(client):
    _, raw = create_session(MIA, "web")
    r = client.post("/api/v1/auth/logout", cookies={SESSION_COOKIE: raw})
    assert r.status_code == 403 and r.json()["code"] == "csrf"
    r = client.post("/api/v1/auth/logout", cookies={SESSION_COOKIE: raw}, headers={"X-CF-CSRF": "1"})
    assert r.status_code in (200, 204), r.text
    got = set_cookies(r)
    for n in (SESSION_COOKIE, LEGACY_SESSION_COOKIE):
        assert "max-age=0" in got[n][1]
        assert_host_prefix(got[n][1])
    assert client.get(TOKEN, cookies={SESSION_COOKIE: raw}).status_code == 401
