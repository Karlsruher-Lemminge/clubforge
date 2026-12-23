"""Sitzungs-Cookie `__Host-cf_session` und Übergang vom alten Namen (Entwurf Plugin-System § 7.1)."""

import time

import pytest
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


def later_session(member) -> str:
    """Sitzung sicher nach der vorigen: In derselben Millisekunde ist die Reihenfolge zweier UUIDv7 zufällig."""
    time.sleep(0.002)
    return create_session(member, "web")[1]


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


def revoke(owner, raw: str) -> None:
    with owner.begin() as c:
        c.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'logout' WHERE id = :id"),
                  {"id": raw.split(".")[0]})


def test_old_cookie_never_replaces_an_invalid_new_one(client):
    _, other = create_session(OLE, "web")
    r = client.get(TOKEN, cookies={SESSION_COOKIE: "kaputt", LEGACY_SESSION_COOKIE: other})
    assert r.status_code == 401 and "set-cookie" not in r.headers


def test_cookies_of_two_people_sign_in_nobody(client):
    """0.8 → 0.7 → 0.8 auf einem geteilten Gerät: Das neue Cookie gehört noch Mia, angemeldet hat sich unter 0.7 Ole."""
    _, mia = create_session(MIA, "web")
    ole = later_session(OLE)
    both = {SESSION_COOKIE: mia, LEGACY_SESSION_COOKIE: ole}
    for r in (client.get(TOKEN, cookies=both), client.get("/api/v1/me", cookies=both),
              client.post("/api/v1/auth/logout", cookies=both, headers={"X-CF-CSRF": "1"})):
        assert r.status_code == 401 and r.json()["code"] == "unauthenticated", r.text
        assert "set-cookie" not in r.headers
    # keine der beiden Sitzungen ist damit beendet
    for name, raw, who in ((SESSION_COOKIE, mia, MIA), (LEGACY_SESSION_COOKIE, ole, OLE)):
        assert client.get(TOKEN, cookies={name: raw}).json()["member_id"] == str(who)


def test_new_sign_in_beats_an_older_foreign_cookie(client):
    """Ein altes Cookie für die ganze Domain überlebt jede Anmeldung; es darf niemanden dauerhaft aussperren."""
    _, ole = create_session(OLE, "web")
    mia = later_session(MIA)
    r = client.get(TOKEN, cookies={SESSION_COOKIE: mia, LEGACY_SESSION_COOKIE: ole})
    assert r.status_code == 200 and r.json()["member_id"] == str(MIA)


def test_second_cookie_without_effect(client, owner):
    """Dieselbe Person zweimal, ein beendetes oder ein erfundenes altes Cookie: Das neue gilt weiter."""
    _, mia = create_session(MIA, "web")
    _, again = create_session(MIA, "web")
    _, ended = create_session(OLE, "web")
    revoke(owner, ended)
    sid, _ = create_session(OLE, "web")
    for old in (again, ended, "kaputt", f"{sid}.falsch"):
        r = client.get(TOKEN, cookies={SESSION_COOKIE: mia, LEGACY_SESSION_COOKIE: old})
        assert r.status_code == 200 and r.json()["member_id"] == str(MIA), (old, r.text)


def test_two_old_cookies_are_not_rewritten(client):
    """Ein Geschwister-Host kann ein zweites `cf_session` für die Domain setzen; es soll nicht `__Host-` werden."""
    _, mia = create_session(MIA, "web")
    _, ole = create_session(OLE, "web")
    line = f"{LEGACY_SESSION_COOKIE}={mia}; {LEGACY_SESSION_COOKIE}={ole}"
    r = client.get(TOKEN, headers={"Cookie": line})
    assert r.status_code == 200 and "set-cookie" not in r.headers
    # zweimal derselbe Wert ist eindeutig
    r = client.get(TOKEN, headers={"Cookie": f"{LEGACY_SESSION_COOKIE}={mia}; {LEGACY_SESSION_COOKIE}={mia}"})
    assert set_cookies(r)[SESSION_COOKIE][0] == mia
    # neben dem neuen zählt jedes der alten, nicht nur das letzte
    r = client.get(TOKEN, headers={"Cookie": f"{SESSION_COOKIE}={mia}; {LEGACY_SESSION_COOKIE}={ole}; "
                                             f"{LEGACY_SESSION_COOKIE}={mia}"})
    assert r.status_code == 401


def test_sign_out_under_07_survives_the_second_update(client, owner, capsys):
    """0.8 → `update.sh --rollback` → unter 0.7 an- und abgemeldet → 0.8: Mia darf nicht wieder angemeldet sein."""
    _, away = create_session(OLE, "web")  # war seit dem Update nicht da, hat noch das alte Cookie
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

    # 0.7 kennt nur das alte Cookie: anmelden, abmelden (löscht nur das alte)
    _, old = create_session(MIA, "web")
    assert client.post("/api/v1/auth/logout", cookies={LEGACY_SESSION_COOKIE: old},
                       headers={"X-CF-CSRF": "1"}).status_code in (200, 204)

    # wieder 0.8, im Browser liegt noch das Cookie von davor
    r = client.get(TOKEN, cookies={SESSION_COOKIE: mia})
    assert r.status_code == 401 and r.json()["code"] == "session_revoked", r.text
    # wer seit dem Update nicht da war, und die Apps: unberührt
    assert client.get(TOKEN, cookies={LEGACY_SESSION_COOKIE: away}).json()["member_id"] == str(OLE)
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": app}).status_code == 200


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
