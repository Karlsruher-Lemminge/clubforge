"""Sitzungs-Cookie aus fremdem Zusammenhang (`auth.current`, ADR 0004): Der Rahmen eines Plugins erreicht die API über
eine Weiterleitung, und WebKit schickt das Cookie dabei mit."""

import pytest

from clubforge import auth

from .conftest import PERSONAS, token_for
from .test_integrations import one

CROSS = {"Sec-Fetch-Site": "cross-site"}
NAVIGATE = {**CROSS, "Sec-Fetch-Mode": "navigate"}


@pytest.fixture(scope="module")
def cookie():
    sid, raw = auth.create_session(PERSONAS["mia"], "web")
    return sid, {"Cookie": f"{auth.SESSION_COOKIE}={raw}"}


@pytest.mark.parametrize(("headers", "status"), [
    ({}, 200),
    ({"Origin": "https://dev.example.org", "Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"}, 200),
    ({"Sec-Fetch-Site": "same-site", "Sec-Fetch-Mode": "cors"}, 200),
    ({"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}, 200),
    ({**NAVIGATE, "Sec-Fetch-Dest": "document"}, 200),  # Link aus einer Mail, Rückkehr von der Anmeldung
    ({"Origin": "null"}, 401),
    ({"Origin": "null", "Sec-Fetch-Site": "same-origin"}, 401),
    (CROSS, 401),
    ({**CROSS, "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image"}, 401),
    ({**CROSS, "Sec-Fetch-Dest": "document"}, 401),
    (NAVIGATE, 401),
    ({**NAVIGATE, "Sec-Fetch-Dest": "iframe"}, 401),
    ({**NAVIGATE, "Origin": "null", "Sec-Fetch-Dest": "iframe"}, 401),
])
def test_cookie_nur_aus_der_app(client, cookie, headers, status):
    r = client.get("/api/v1/me", headers={**cookie[1], **headers})
    assert r.status_code == status
    if status == 401:
        assert r.json()["code"] == "foreign_context"


@pytest.mark.parametrize("name", [auth.SESSION_COOKIE, auth.LEGACY_SESSION_COOKIE])
@pytest.mark.parametrize("foreign", [{"Origin": "null"}, CROSS, {**NAVIGATE, "Sec-Fetch-Dest": "iframe"}])
def test_token_nie_aus_dem_rahmen(client, cookie, name, foreign):
    """`/auth/token` liest das Cookie anders als der Rest; die Prüfung muss dort unabhängig davon greifen."""
    h = {"Cookie": f"{name}={cookie[1]['Cookie'].split('=', 1)[1]}"}
    r = client.get("/api/v1/auth/token", headers={**h, **foreign})
    assert (r.status_code, r.json()["code"]) == (401, "foreign_context") and "set-cookie" not in r.headers
    assert client.get("/api/v1/auth/token", headers=h).status_code == 200


def test_token_und_abmelden_aus_dem_rahmen(client, cookie):
    """Mit dem Token aus `/auth/token` käme ein Paket an alles, was die Person sieht."""
    h = {**cookie[1], "X-CF-CSRF": "1", "Origin": "null"}
    for r in (client.get("/api/v1/auth/token", headers=h), client.post("/api/v1/auth/logout", headers=h)):
        assert (r.status_code, r.json()["code"]) == (401, "foreign_context")
    assert client.get("/api/v1/auth/token", headers=cookie[1]).status_code == 200


def test_bearer_von_fremdem_ursprung_bleibt(client):
    """Die Desktop-App kommt mit eigenem Ursprung und Bearer."""
    h = {"Authorization": f"Bearer {token_for(PERSONAS['mia'])}"}
    for more in (CROSS, {"Origin": "null"}, {**CROSS, "Origin": "tauri://localhost"}):
        assert client.get("/api/v1/me", headers={**h, **more}).status_code == 200


def test_abgewiesene_anfrage_schreibt_die_sitzung_nicht_fort(owner, client, cookie):
    q = "SELECT last_used_at, expires_at FROM session WHERE id = :i"
    before = one(owner, q, i=cookie[0])
    client.get("/api/v1/me", headers={**cookie[1], **CROSS})
    assert one(owner, q, i=cookie[0]) == before
    client.get("/api/v1/me", headers=cookie[1])
    assert one(owner, q, i=cookie[0]) != before
