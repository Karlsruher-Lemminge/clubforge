"""clubforge als Anmeldedienst für Apps (server/clubforge/oidc, Migrationen 0070 und 0071).

Anmeldung, Token und Zustellung laufen im Testprozess, die Folgen von Austritt und entzogener Freigabe beobachtet
der Test am laufenden Worker: Beide teilen sich die Datenbank. Der fremde Client (Authlib) spricht mit der API."""

import base64
import hashlib
import json
import os
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, parse_qsl, quote, urlencode, urlsplit
from uuid import UUID

import httpx
import jwt
import psycopg
import pytest
from authlib.integrations.httpx_client import OAuth2Client
from authlib.oidc.core import CodeIDToken
from authlib.oidc.discovery import OpenIDProviderMetadata
from fastapi.testclient import TestClient
from joserfc import jwk
from joserfc import jwt as jose_jwt
from sqlalchemy import text

from clubforge import (
    access,
    admin,
    auth,
    authz,
    club_config,
    db,
    keys,
    lifecycle,
    login_broker,
    login_email,
    main,
    member_sync,
)
from clubforge.auth import create_session
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.integrations import token_hash
from clubforge.oidc import CLAIMS, clients, issuer, logout, provider

from . import test_content
from .conftest import PERSONAS, POWERSYNC, token_for
from .test_content import alembic
from .test_integrations import set_modules
from .test_member_source import needs_db
from .test_personal_keys import app as call
from .test_personal_keys import refused_elsewhere, update
from .test_privacy import make_member, q

empty_db = test_content.empty_db
ADA, MIA, TOM = PERSONAS["ada"], PERSONAS["mia"], PERSONAS["tom"]
ADMIN = "/api/v1/admin/apps"
ORIGIN = settings.public_url
BACK = "https://kasse.example.org/anmelden/zurueck"
BYE = "https://kasse.example.org/tschuess"
BACKCHANNEL = "https://kasse.example.org/abmelden"
VERIFIER = "v" * 43
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).decode().rstrip("=")
EVERYONE = access.EVERYONE.model_dump(mode="json")
NOBODY = {**EVERYONE, "everyone": False}


# ---------------------------------------------------------------- Aufbau


@pytest.fixture(scope="module", autouse=True)
def _module(owner, api_engine):
    """Alle Module an (sonst antworten ihre Routen vor der Prüfung der Anmeldung). Der Testprozess arbeitet wie die API
    als cf_api: Sonst fiele ein fehlendes Recht hier nicht auf."""
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    set_modules(owner, {**(before[0].value if before else {}), **{m: True for m in club_config.MODULES}})
    was, db.engine = db.engine, api_engine
    yield
    db.engine = was
    set_modules(owner, before[0].value if before else None)


@pytest.fixture(autouse=True)
def _tidy(owner):
    started = datetime.now(UTC)
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM oidc_app WHERE created_at >= :s"), {"s": started})
        c.execute(text("DELETE FROM login_attempt WHERE kind LIKE 'oidc%'"))
        c.execute(text("DELETE FROM audit_log WHERE at >= :s AND (action LIKE 'app.%' OR target_type LIKE 'app%')"),
                  {"s": started})


@pytest.fixture
def paula(owner) -> UUID:
    return make_member(owner, "oidc")


def body(**change) -> dict:
    return {"name": "Kasse", "start_url": "https://kasse.example.org/", "redirect_uris": [BACK],
            "post_logout_redirect_uris": [BYE], **change}


@pytest.fixture
def new_app(client):
    def make(grant=EVERYONE, roles: dict[str, dict] | None = None, **change) -> SimpleNamespace:
        r = call(client, ADA, "POST", ADMIN, json=body(**change))
        assert r.status_code == 201, r.text
        made = r.json()
        a = SimpleNamespace(id=UUID(made["app"]["id"]), client=made["app"]["client_id"], secret=made["client_secret"],
                            roles={})
        if grant:
            share(client, a, grant)
        for key, who in (roles or {}).items():
            out = call(client, ADA, "POST", f"{ADMIN}/{a.id}/roles", json={"key": key, "label": key.title()}).json()
            a.roles[key] = next(x["id"] for x in out["roles"] if x["key"] == key)
            share(client, a, who, key)
        return a

    return make


def share(client, a, who: dict, role: str | None = None) -> None:
    path = f"{ADMIN}/{a.id}/" + (f"roles/{a.roles[role]}/access" if role else "access")
    r = call(client, ADA, "PUT", path, json=who)
    assert r.status_code == 200, r.text


def only(*members: UUID) -> dict:
    return {**NOBODY, "member_ids": [str(m) for m in members]}


class Browser:
    """Browser einer Person, für den Anmeldedienst im Testprozess; die Cookies verwaltet der Test selbst"""

    def __init__(self, member: UUID | None, **session):
        self.http = TestClient(main.app, base_url=ORIGIN, follow_redirects=False)
        self.member, self.jar = member, {}
        if member:
            self.sign_in(member, **session)

    def sign_in(self, member: UUID, **session) -> None:
        self.session, raw = create_session(member, "web", platform="web", **session)
        self.jar[auth.SESSION_COOKIE] = raw

    def send(self, method: str, url: str, **kw):
        headers = {"Cookie": "; ".join(f"{k}={v}" for k, v in self.jar.items()), **kw.pop("headers", {})}
        r = self.http.request(method, url, headers=headers, **kw)
        self.http.cookies.clear()
        for line in r.headers.get_list("set-cookie"):
            name, _, rest = line.partition("=")
            value = rest.split(";")[0].strip('"')
            self.jar.pop(name, None)
            if value:
                self.jar[name] = value
        return r

    def ask(self, a, drop: tuple[str, ...] = (), **change):
        f = {"response_type": "code", "client_id": a.client, "redirect_uri": BACK, "state": "s-1", "nonce": "n-1",
             "scope": "openid profile email", "code_challenge": CHALLENGE, "code_challenge_method": "S256", **change}
        return self.send("GET", provider.AUTHORIZE, params={k: v for k, v in f.items() if k not in drop})

    def decide(self, page, decision="continue", path=provider.CONFIRM, **headers):
        h = {"Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded", **headers}
        return self.send("POST", path, content=urlencode({"request": seal(page), "decision": decision}), headers=h)

    def code(self, a, **change) -> str:
        r = self.ask(a, **change)
        if r.status_code == 200:
            r = self.decide(r)
        return back(r, change.get("redirect_uri", BACK))["code"]

    def token(self, a, basic: bool = False, **form):
        h = {"Content-Type": "application/x-www-form-urlencoded"}
        if basic:
            raw = f"{quote(a.client)}:{quote(form.pop('client_secret', a.secret))}"
            h["Authorization"] = "Basic " + base64.b64encode(raw.encode()).decode()
        else:
            form = {"client_id": a.client, "client_secret": a.secret, **form}
        return self.http.post(f"{provider.BASE}/token", headers=h,
                              content=urlencode({k: v for k, v in form.items() if v is not None}))

    def redeem(self, a, code: str, **change):
        return self.token(a, **{"grant_type": "authorization_code", "code": code, "redirect_uri": BACK,
                                "code_verifier": VERIFIER, **change})

    def login(self, a, **change) -> SimpleNamespace:
        r = self.redeem(a, self.code(a, **change))
        assert r.status_code == 200, r.text
        t = r.json()
        return SimpleNamespace(**t, claims=read(t["id_token"], a))

    def info(self, raw: str):
        return self.http.get(f"{provider.BASE}/userinfo", headers={"Authorization": f"Bearer {raw}"})


def seal(page) -> str:
    return re.search(r'name="request" value="([^"]+)"', page.text)[1]


def back(r, uri: str = BACK) -> dict[str, str]:
    assert r.status_code == 303, r.text
    where = r.headers["location"]
    assert where.startswith(uri + "?"), where
    return dict(parse_qsl(urlsplit(where).query))


def stays(r, status: int, word: str) -> None:
    """Fehlerseite ohne Weiterleitung"""
    assert r.status_code == status and "location" not in r.headers, (r.status_code, r.headers)
    assert word in r.text, r.text


def to_login(r) -> dict[str, str]:
    assert r.status_code == 303 and r.headers["location"].startswith("/anmelden?"), r.headers
    return dict(parse_qsl(urlsplit(r.headers["location"]).query))


def error(r) -> tuple[int, str]:
    assert r.headers["cache-control"] == "no-store"
    return r.status_code, r.json()["error"]


def read(raw: str, a, **options) -> dict:
    """ID-Token prüfen wie eine App: Schlüssel aus dem JWKS"""
    kid = jwt.get_unverified_header(raw)["kid"]
    key = next(k for k in keys.oidc_jwks()["keys"] if k["kid"] == kid)
    return jwt.decode(raw, jwt.PyJWK(key).key, algorithms=["RS256"], audience=a.client, issuer=issuer(), **options)


def logins(owner, a, m: UUID):
    return q(owner, "SELECT * FROM oidc_login WHERE app_id = :a AND member_id = :m ORDER BY id", a=a.id, m=m)


def ended(owner, login: UUID, timeout: float = 20.0) -> str:
    """Grund, aus dem der laufende Worker die Anmeldung beendet hat"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if reason := q(owner, "SELECT ended_reason FROM oidc_login WHERE id = :i", i=login)[0][0]:
            return reason
        time.sleep(0.2)
    raise AssertionError("nicht beendet")


# ---------------------------------------------------------------- Beschreibung


def test_discovery_names_issuer_and_only_what_works(client):
    r = client.get("/api/v1/oidc/.well-known/openid-configuration")
    d = r.json()
    assert r.status_code == 200 and d["issuer"] == f"{ORIGIN}/api/v1/oidc" == issuer()
    OpenIDProviderMetadata(d).validate()  # fremde Prüfung (Authlib)
    assert d["id_token_signing_alg_values_supported"] == ["RS256"] and d["response_types_supported"] == ["code"]
    assert d["code_challenge_methods_supported"] == ["S256"] and d["backchannel_logout_session_supported"] is True
    known = client.get("/api/v1/oidc/jwks.json").json()["keys"]
    assert known and all(k["kty"] == "RSA" and k["alg"] == "RS256" and "d" not in k for k in known)
    assert not {k["kid"] for k in known} & {k["kid"] for k in client.get("/api/v1/auth/jwks.json").json()["keys"]}


def test_module_off_pauses_everything_but_keys(client, owner, new_app, paula):
    a, b = new_app(), Browser(paula)
    code, t = b.code(a), b.login(a)
    value = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0].value
    set_modules(owner, {**value, "apps": False})
    try:
        assert b.http.get("/api/v1/oidc/.well-known/openid-configuration").status_code == 404
        assert b.http.get("/api/v1/oidc/jwks.json").status_code == 200
        stays(b.ask(a), 404, "Apps sind ausgeschaltet")
        assert error(b.redeem(a, code)) == (503, "temporarily_unavailable")
        assert b.info(t.access_token).status_code == 503
        assert call(b.http, paula, "GET", "/api/v1/me/apps").json() == []
    finally:
        set_modules(owner, value)
    assert b.redeem(a, code).status_code == 200 and b.info(t.access_token).status_code == 200


# ---------------------------------------------------------------- Der ganze Weg


def test_first_login_shows_notice_then_never_again(new_app, paula, owner):
    a, b = new_app(claims=["name"]), Browser(paula)
    page = b.ask(a)
    assert page.status_code == 200 and "Paula oidc" in page.text and "zum ersten Mal" in page.text
    assert not logins(owner, a, paula)
    csp = page.headers["content-security-policy"]
    assert "form-action 'self' https://kasse.example.org;" in csp and "frame-ancestors 'none'" in csp
    got = back(b.decide(page))
    assert got["state"] == "s-1" and got["iss"] == issuer()
    r = b.redeem(a, got["code"])
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    c = read(r.json()["id_token"], a)
    assert c["nonce"] == "n-1" and c["name"] == "Paula oidc" and "email" not in c
    assert c["sub"] not in (str(paula), "") and str(paula) not in json.dumps(c)
    assert c["exp"] - c["iat"] == 600 and abs(c["auth_time"] - time.time()) < 60
    assert UUID(c["sid"]) == logins(owner, a, paula)[0].id
    assert back(b.ask(a))["code"]  # beim zweiten Mal ohne Halt
    assert r.json()["expires_in"] == 300 and "refresh_token" not in r.json()


def test_cancel_goes_back_without_sending_anything(new_app, paula, owner):
    a, b = new_app(claims=["name"]), Browser(paula)
    got = back(b.decide(b.ask(a), "cancel"))
    assert (got["error"], got["state"]) == ("access_denied", "s-1") and "code" not in got
    assert not q(owner, "SELECT 1 FROM oidc_subject WHERE app_id = :a", a=a.id)


def test_new_claim_waits_for_a_new_notice(client, new_app, paula):
    a, b = new_app(claims=["name"]), Browser(paula)
    t = b.login(a)
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(claims=["name", "external_id"])).status_code == 200
    assert "external_id" not in b.info(t.access_token).json()  # die laufende Anmeldung erfährt nichts Neues
    assert back(b.ask(a, prompt="none"))["error"] == "consent_required"
    page = b.ask(a)
    assert page.status_code == 200 and "mehr Angaben" in page.text and f"PY-{paula}" in page.text
    assert b.login(a).claims["external_id"] == f"PY-{paula}"
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(claims=[])).status_code == 200
    assert not set(b.login(a).claims) & set(CLAIMS)  # abgeschaltet wirkt sofort und ohne Hinweis
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(claims=["name"])).status_code == 200
    assert back(b.ask(a, prompt="none"))["error"] == "consent_required"  # wieder eingeschaltet: neuer Hinweis


def test_new_address_needs_a_new_notice(client, new_app, paula):
    a, b = new_app(claims=["name"]), Browser(paula)
    b.login(a)
    same = [BACK, BACK + "/zweite"]
    r = call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(claims=["name"], redirect_uris=same))
    assert r.status_code == 200, r.text
    assert "code" in back(b.ask(a, prompt="none"))  # gleiche Adresse, anderer Pfad
    moved = [BACK, "https://neu.example.org/zurueck"]
    r = call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(claims=["name"], redirect_uris=moved))
    assert r.status_code == 200, r.text
    assert back(b.ask(a, prompt="none"))["error"] == "consent_required"
    page = b.ask(a)
    assert page.status_code == 200 and "neue Adresse" in page.text
    b.decide(page)
    assert "code" in back(b.ask(a, prompt="none"))


def test_subject_differs_per_app_and_stays(new_app, paula):
    a, other, b = new_app(), new_app(name="Zweite"), Browser(paula)
    first = b.login(a).claims["sub"]
    assert first == b.login(a).claims["sub"] == Browser(paula).login(a).claims["sub"]
    assert first != b.login(other).claims["sub"]


def test_login_detour_keeps_the_request(new_app, paula):
    a, b = new_app(), Browser(None)
    assert to_login(b.ask(a)) == {"next": provider.AUTHORIZE}
    assert "s-1" not in b.jar[provider.WAITING]  # verschlüsselt
    b.sign_in(paula)
    r = b.send("GET", provider.AUTHORIZE)
    assert r.status_code == 200 and provider.WAITING in b.jar
    assert back(b.decide(r))["state"] == "s-1" and provider.WAITING not in b.jar
    stays(b.send("GET", provider.AUTHORIZE), 400, "Fast geschafft")


def test_post_request_continues_as_page(new_app, paula):
    a, b = new_app(), Browser(paula)
    f = {"response_type": "code", "client_id": a.client, "redirect_uri": BACK, "scope": "openid", "state": "ä&=",
         "code_challenge": CHALLENGE, "code_challenge_method": "S256"}
    r = Browser(None).send("POST", provider.AUTHORIZE, content=urlencode(f),
                           headers={"Origin": "https://kasse.example.org"})
    assert r.status_code == 303 and r.headers["location"].startswith(provider.AUTHORIZE + "?")
    assert back(b.decide(b.send("GET", r.headers["location"])))["state"] == "ä&="


# ---------------------------------------------------------------- Rückleitung und Anfrage


@pytest.mark.parametrize("uri", [
    BACK + "/", BACK + "?x=1", BACK + "#x", BACK.upper(), BACK.replace("https", "http"),
    BACK.replace(".org", ".org:443"), BACK.replace(".org", ".org:8443"), "https://kasse.example.org",
    "https://kasse.example.org@boese.example.net/anmelden/zurueck", "https://kasse.example.org\\@boese.example.net/",
    BACK.replace("anmelden", "x/../anmelden"), BACK + " ", "//kasse.example.org/anmelden/zurueck", ""])
def test_other_redirect_never_leaves(new_app, paula, uri):
    a, b = new_app(), Browser(paula)
    stays(b.ask(a, redirect_uri=uri), 400, "nicht eingetragen")
    stays(b.ask(a, drop=("redirect_uri",)), 400, "nicht eingetragen")


def test_unknown_disabled_and_deleted_app_never_leave(client, new_app, paula):
    a, b = new_app(), Browser(paula)
    stays(b.ask(SimpleNamespace(client="app-gibtesnicht")), 400, "kennt die App nicht")
    stays(b.send("GET", f"{provider.AUTHORIZE}?client_id={a.client}&client_id={a.client}"), 400, "unvollständig")
    stays(b.ask(a, state="x" * 3000), 400, "unvollständig")
    stays(b.ask(a, state="\x00"), 400, "unvollständig")
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(enabled=False)).status_code == 200
    stays(b.ask(a), 400, "kennt die App nicht")
    assert call(client, ADA, "DELETE", f"{ADMIN}/{a.id}").status_code == 204
    stays(b.ask(a), 400, "kennt die App nicht")
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body()).status_code == 404


@pytest.mark.parametrize(("change", "drop", "want"), [
    ({"response_type": "token"}, (), "unsupported_response_type"),
    ({}, ("response_type",), "invalid_request"),
    ({"response_mode": "fragment"}, (), "invalid_request"),
    ({"scope": "profile"}, (), "invalid_scope"),
    ({}, ("code_challenge",), "invalid_request"),
    ({}, ("code_challenge", "code_challenge_method"), "invalid_request"),
    ({"code_challenge_method": "plain"}, (), "invalid_request"),
    ({"code_challenge": "zu-kurz"}, (), "invalid_request"),
    ({"request": "x"}, (), "request_not_supported"),
    ({"request_uri": "https://a.example.org/"}, (), "request_uri_not_supported"),
    ({"prompt": "none login"}, (), "invalid_request"),
    ({"max_age": "-1"}, (), "invalid_request"),
])
def test_bad_request_is_told_to_the_app(new_app, paula, change, drop, want):
    got = back(Browser(paula).ask(new_app(), drop, **change))
    assert (got["error"], got["state"], got["iss"]) == (want, "s-1", issuer())


def test_redirect_with_query_and_unknown_scopes(new_app, paula):
    uri = BACK + "?weg=1"
    a, b = new_app(redirect_uris=[BACK, uri]), Browser(paula)
    r = b.decide(b.ask(a, redirect_uri=uri, scope="openid address phone offline_access"))
    assert r.headers["location"].startswith(uri + "&code=")
    code = dict(parse_qsl(urlsplit(r.headers["location"]).query))["code"]
    assert error(b.redeem(a, code)) == (400, "invalid_grant")  # die andere eingetragene zählt nicht
    code = b.code(a, scope="openid address phone")
    assert b.redeem(a, code).json()["scope"] == "openid"


def test_notice_only_from_own_page_and_session(new_app, paula, monkeypatch):
    a, b = new_app(), Browser(paula)
    page = b.ask(a)
    for headers in ({"Origin": "https://boese.example.net"}, {"Origin": "null"}, {"Sec-Fetch-Site": "cross-site"}):
        r = b.decide(page, **headers)
        assert r.status_code in (400, 401, 403) and "location" not in r.headers, headers
    stays(Browser(MIA).decide(page), 403, "nicht mehr gültig")
    stays(Browser(paula).decide(page), 403, "nicht mehr gültig")  # andere Sitzung derselben Person
    monkeypatch.setattr(provider, "NOTICE_TTL_S", -1)
    stays(b.decide(page), 403, "nicht mehr gültig")


# ---------------------------------------------------------------- PKCE, Code, Geheimnis


def test_pkce_is_required_unless_switched_off(new_app, paula):
    strict, loose, b = new_app(), new_app(name="Alt", require_pkce=False), Browser(paula)
    for wrong in ("w" * 43, "", None, "v" * 42):
        assert error(b.redeem(strict, b.code(strict), code_verifier=wrong)) == (400, "invalid_grant")
    # ohne beides fiele der App ein untergeschobener Code nicht auf
    assert back(b.ask(loose, ("code_challenge", "code_challenge_method", "nonce")))["error"] == "invalid_request"
    without = b.decide(b.ask(loose, ("code_challenge", "code_challenge_method")))
    r = b.redeem(loose, back(without)["code"], code_verifier=None)
    assert r.status_code == 200 and read(r.json()["id_token"], loose)["nonce"] == "n-1"
    # die Herausforderung unterwegs entfernt: Der Verifier der App verrät es
    code = back(b.ask(loose, ("code_challenge", "code_challenge_method")))["code"]
    assert error(b.redeem(loose, code)) == (400, "invalid_grant")
    # wer PKCE nutzt, muss es auch ohne Pflicht zu Ende bringen
    assert error(b.redeem(loose, b.code(loose), code_verifier=None)) == (400, "invalid_grant")
    assert back(b.ask(loose, ("code_challenge_method",)))["error"] == "invalid_request"


def test_code_works_once_and_a_second_use_ends_the_token(new_app, paula, owner):
    a, b = new_app(), Browser(paula)
    code = b.code(a)
    t = b.redeem(a, code).json()
    assert b.info(t["access_token"]).status_code == 200
    for _ in range(3):  # im Protokoll steht nur der erste Versuch
        assert error(b.redeem(a, code)) == (400, "invalid_grant")
    assert b.info(t["access_token"]).status_code == 401
    assert q(owner, "SELECT ended_at FROM oidc_login WHERE app_id = :a", a=a.id)[0][0] is None  # nur das Token
    assert q(owner, "SELECT count(*) FROM audit_log WHERE action = 'app.code_reuse' AND target_id = :a",
             a=a.id)[0][0] == 1


def test_code_only_for_its_app(new_app, paula):
    a, other, b = new_app(), new_app(name="Zweite"), Browser(paula)
    code = b.code(a)
    assert error(b.redeem(other, code)) == (400, "invalid_grant")
    assert b.redeem(a, code).status_code == 200  # die fremde App hat ihn nicht verbraucht


def test_wrong_details_burn_the_code(new_app, paula):
    a, b = new_app(), Browser(paula)
    code = b.code(a)
    assert error(b.redeem(a, code, redirect_uri=BYE)) == (400, "invalid_grant")
    assert error(b.redeem(a, code)) == (400, "invalid_grant")


def test_code_expires(new_app, paula, owner):
    a, b = new_app(), Browser(paula)
    code = b.code(a)
    update(owner, "UPDATE oidc_code SET expires_at = now() - interval '1 second' WHERE code_hash = :h",
           h=token_hash(code))
    assert error(b.redeem(a, code)) == (400, "invalid_grant")


def test_two_at_once_get_one_token(new_app, paula):
    a, b = new_app(), Browser(paula)
    code = b.code(a)
    with ThreadPoolExecutor(4) as pool:
        got = [r.status_code for r in pool.map(lambda _: Browser(None).redeem(a, code), range(4))]
    assert sorted(got) == [200, 400, 400, 400]


def test_client_authentication(client, new_app, paula):
    a, b = new_app(), Browser(paula)
    assert b.redeem(a, b.code(a), basic=True).status_code == 200
    code = b.code(a)
    r = b.redeem(a, code, basic=True, client_secret="falsch")
    assert error(r) == (401, "invalid_client") and r.headers["www-authenticate"].startswith("Basic")
    assert error(b.redeem(a, code, client_secret="falsch")) == (401, "invalid_client")
    assert error(b.redeem(a, code, client_secret=None)) == (401, "invalid_client")
    assert error(b.redeem(a, code, client_id="app-x")) == (401, "invalid_client")
    both = b.http.post(f"{provider.BASE}/token", headers={
        "Authorization": "Basic " + base64.b64encode(f"{a.client}:{a.secret}".encode()).decode()},
        content=urlencode({"grant_type": "authorization_code", "code": code, "client_secret": a.secret}))
    assert error(both) == (400, "invalid_request")
    assert error(b.token(a, grant_type="refresh_token", refresh_token="x")) == (400, "invalid_grant")
    assert error(b.token(a, grant_type="password", username="x", password="x")) == (400, "unsupported_grant_type")
    # ein neues Geheimnis löst das alte sofort ab
    new = call(client, ADA, "POST", f"{ADMIN}/{a.id}/secret").json()["client_secret"]
    assert error(b.redeem(a, code)) == (401, "invalid_client")
    assert b.redeem(a, code, client_secret=new).status_code == 200


def test_guessing_is_slowed_but_a_known_app_never(new_app, paula, monkeypatch):
    monkeypatch.setitem(login_email.LIMITS, "oidc_denied", [(timedelta(minutes=15), 3)])
    a, b = new_app(), Browser(paula)
    got = [b.redeem(a, "x", client_secret="falsch").status_code for _ in range(5)]
    assert got == [401, 401, 401, 429, 429]
    assert error(b.redeem(a, "x")) == (400, "invalid_grant")
    assert b.redeem(a, b.code(a)).status_code == 200


# ---------------------------------------------------------------- Angaben


def test_claims_follow_scope_and_switches(new_app, paula, owner):
    a = new_app(claims=list(CLAIMS), roles={"kasse": EVERYONE, "admin": only(MIA)})
    update(owner, "UPDATE member_email SET confirmed_at = now() WHERE member_id = :m", m=paula)
    b = Browser(paula)
    full = b.login(a).claims
    assert full["name"] == "Paula oidc" and full["email"].startswith("pytest.oidc.") and full["email_verified"] is True
    assert full["roles"] == ["kasse"] and full["external_id"] == f"PY-{paula}" and full["groups"] == []
    t = b.login(a, scope="openid")
    assert not {"name", "email", "email_verified"} & set(t.claims) and t.claims["roles"] == ["kasse"]
    info = b.info(t.access_token).json()
    assert {k: info[k] for k in ("sub", "roles", "external_id")} == {
        "sub": t.claims["sub"], "roles": ["kasse"], "external_id": f"PY-{paula}"} and "name" not in info


def test_groups_without_private_archived_and_everyone(new_app, owner):
    a = new_app(claims=["groups"])
    want = {str(r.id) for r in q(owner, """SELECT r.id FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id
                                           WHERE m.member_id = :m AND r.visibility <> 'private'
                                             AND r.archived_at IS NULL AND r.kind <> 'all_members'""", m=TOM)}
    left_out = {str(r.id) for r in q(owner, """SELECT r.id FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id
                                               WHERE m.member_id = :m""", m=TOM)} - want
    assert want and left_out
    assert set(Browser(TOM).login(a).claims["groups"]) == want


def test_email_only_when_confirmed_and_not_shared(client, new_app, paula, owner):
    a = new_app(claims=["email"])
    b = Browser(paula)
    page = b.ask(a)
    assert "noch keine Adresse bestätigt" in page.text
    b.decide(page)
    assert "email" not in b.login(a).claims
    mail = q(owner, "SELECT email_normalized FROM member_email WHERE member_id = :m", m=paula)[0][0]
    # Schalter für Software, die ohne Adresse nichts kann: nur als unbestätigt
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}",
                json=body(claims=["email"], unconfirmed_email=True)).status_code == 200
    c = b.login(a).claims
    assert (c["email"], c["email_verified"]) == (mail, False)
    with db.tx() as conn:
        login_broker.confirm_email(conn, paula, mail)
    assert b.login(a).claims["email_verified"] is True
    # dieselbe Adresse bei einer zweiten aktiven Person: gar keine, auch nicht als unbestätigt
    kind = make_member(owner, "oidckind")
    update(owner, "UPDATE member_email SET email_normalized = :e WHERE member_id = :m", e=mail, m=kind)
    assert "email" not in b.login(a).claims
    update(owner, "UPDATE member SET status = 'inactive' WHERE id = :m", m=kind)
    assert b.login(a).claims["email"] == mail


def test_confirmed_by_mail_link_but_not_by_emergency_link(owner, paula):
    def confirmed() -> bool:
        return q(owner, "SELECT confirmed_at FROM member_email WHERE member_id = :m", m=paula)[0][0] is not None

    mail = q(owner, "SELECT email_normalized FROM member_email WHERE member_id = :m", m=paula)[0][0]
    http = TestClient(main.app, base_url=ORIGIN, follow_redirects=False)

    def use(url: str) -> None:
        r = http.post("/api/v1/auth/email/link", content=urlencode({"t": parse_qs(urlsplit(url).query)["t"][0]}))
        assert r.status_code == 303, r.text

    use(login_email.emergency_link(mail))
    assert not confirmed()
    with db.tx() as conn:
        raw, _ = login_email.issue_ticket(conn, mail, paula, login_broker.Client())
    use(login_email.link_url(raw))
    assert confirmed()
    # ein neuer Abgleich mit der Mitgliederquelle legt die Zeilen neu an und behält die Bestätigung
    with owner.begin() as c:
        member_sync._set_emails(c, paula, (("private", "zweite@example.net"), ("primary", mail)))
    rows = dict(q(owner, "SELECT email_normalized, confirmed_at IS NOT NULL FROM member_email WHERE member_id = :m",
                  m=paula))
    assert rows == {mail: True, "zweite@example.net": False}


# ---------------------------------------------------------------- Frische Anmeldung


def test_prompt_none(new_app, paula):
    a, b = new_app(), Browser(paula)
    assert back(Browser(None).ask(a, prompt="none"))["error"] == "login_required"
    assert back(b.ask(a, prompt="none"))["error"] == "consent_required"
    t = b.login(a)
    assert back(b.ask(a, prompt="none"))["code"]
    assert back(b.ask(a, prompt="none", id_token_hint=t.id_token))["code"]
    other = Browser(MIA)
    other.login(a)
    assert back(other.ask(a, prompt="none", id_token_hint=t.id_token))["error"] == "login_required"
    assert back(b.ask(a, prompt="none", id_token_hint="quatsch"))["error"] == "login_required"


def pending(b: Browser) -> dict:
    return b.send("GET", f"{provider.BASE}/pending").json()


def test_prompt_login_needs_a_login_after_the_request(new_app, paula):
    a, b = new_app(), Browser(paula)
    b.login(a)
    assert to_login(b.ask(a, prompt="login")) == {"next": provider.AUTHORIZE, "neu": "1"}
    assert pending(b) == {"fresh": False, "provider_stale": False}
    to_login(b.send("GET", provider.AUTHORIZE))  # ohne neue Anmeldung geht es im Kreis, nicht weiter
    time.sleep(0.05)
    b.sign_in(paula, idp_auth_at=auth.IDP_AUTH_UNKNOWN)  # der Anbieter sagt nicht, wann
    assert pending(b) == {"fresh": False, "provider_stale": True}
    to_login(b.send("GET", provider.AUTHORIZE))
    b.sign_in(paula, idp_auth_at=datetime.now(UTC) - timedelta(minutes=5))  # er hat gar nicht neu gefragt
    to_login(b.send("GET", provider.AUTHORIZE))
    b.sign_in(paula)
    assert pending(b) == {"fresh": True, "provider_stale": False}
    assert back(b.send("GET", provider.AUTHORIZE))["code"]


def test_max_age(new_app, paula, owner):
    a, b = new_app(), Browser(paula)
    b.login(a)
    assert back(b.ask(a, max_age="300"))["code"]
    update(owner, "UPDATE session SET created_at = now() - interval '10 minutes' WHERE id = :s", s=b.session)
    assert back(b.ask(a, max_age="300", prompt="none"))["error"] == "login_required"
    to_login(b.ask(a, max_age="300"))
    time.sleep(0.05)
    b.sign_in(paula)
    r = b.redeem(a, back(b.send("GET", provider.AUTHORIZE))["code"])
    assert time.time() - read(r.json()["id_token"], a)["auth_time"] < 30
    b.sign_in(paula, idp_auth_at=datetime.now(UTC) - timedelta(hours=3))  # beim Anbieter schon lange angemeldet
    to_login(b.ask(a, max_age="300"))
    assert abs(time.time() - 3 * 3600 - b.login(a).claims["auth_time"]) < 30


# ---------------------------------------------------------------- Wer darf


def test_without_grant_nobody_gets_in(client, new_app, paula):
    a, b = new_app(grant=None), Browser(paula)
    stays(b.ask(a), 403, "nicht für dich freigegeben")
    stays(Browser(ADA).ask(a), 403, "nicht für dich freigegeben")  # auch kein Vereins-Admin
    assert back(b.ask(a, prompt="none"))["error"] == "access_denied"
    share(client, a, only(paula))
    page = b.ask(a)
    share(client, a, NOBODY)
    stays(b.decide(page), 403, "nicht für dich freigegeben")


def test_every_step_checks_again(client, new_app, paula, owner):
    a, b = new_app(grant=only(paula)), Browser(paula)
    t, code = b.login(a), b.code(a)
    share(client, a, NOBODY)
    assert error(b.redeem(a, code)) == (400, "invalid_grant") and b.info(t.access_token).status_code == 401
    share(client, a, only(paula))
    t, code = b.login(a), b.code(a)
    update(owner, "UPDATE session SET revoked_at = now(), revoked_reason = 'logout' WHERE id = :s", s=b.session)
    assert error(b.redeem(a, code)) == (400, "invalid_grant") and b.info(t.access_token).status_code == 401


@pytest.mark.parametrize("change", ["status = 'inactive', deactivated_at = now()",
                                    "app_blocked_at = now(), app_blocked_reason = 'Test'", "app_deletion_at = now()"])
def test_leaving_ends_codes_tokens_and_logins(client, new_app, paula, owner, change):
    a, b = new_app(), Browser(paula)
    t, code = b.login(a), b.code(a)
    update(owner, f"UPDATE member SET {change} WHERE id = :m", m=paula)
    assert not q(owner, "SELECT 1 FROM oidc_code WHERE member_id = :m AND login_id IS NULL", m=paula)
    assert error(b.redeem(a, code)) == (400, "invalid_grant") and b.info(t.access_token).status_code == 401
    assert ended(owner, UUID(t.claims["sid"])) in ("not_allowed", "session")
    r = b.ask(a)
    assert "location" not in r.headers or r.headers["location"].startswith("/anmelden"), r.headers


def test_tokens_are_worthless_elsewhere(client, new_app, paula):
    a, b = new_app(), Browser(paula)
    t = b.login(a)
    for raw in (t.access_token, t.id_token, a.secret):
        refused_elsewhere(client, raw, lambda p: p.startswith(provider.BASE))
        h = {"Authorization": f"Bearer {raw}"}
        assert client.get("/api/v1/me", headers=h).status_code == 401
        assert client.post("/mcp", headers=h, json={}).status_code in (401, 404)
        assert client.get("/api/v1/integration/me", headers=h).status_code in (401, 404)
        r = httpx.post(f"{POWERSYNC}/sync/stream", json={"buckets": []}, headers=h)
        assert r.status_code == 401, r.text
        for name in (auth.SESSION_COOKIE, auth.LEGACY_SESSION_COOKIE):
            assert httpx.get(f"{client.base_url}/api/v1/me", headers={"Cookie": f"{name}={raw}"}).status_code == 401
    assert b.info(token_for(paula)).status_code == 401 and b.info(t.id_token).status_code == 401


def test_userinfo_forms(new_app, paula, owner):
    a, b = new_app(claims=["name"]), Browser(paula)
    t = b.login(a)
    r = b.http.post(f"{provider.BASE}/userinfo", content=urlencode({"access_token": t.access_token}))
    assert r.json() == {"sub": t.claims["sub"], "name": "Paula oidc"}
    r = b.http.get(f"{provider.BASE}/userinfo")
    assert r.status_code == 401 and r.headers["www-authenticate"] == "Bearer"
    assert b.http.get(f"{provider.BASE}/userinfo?access_token={t.access_token}").status_code == 401
    update(owner, "UPDATE oidc_login SET token_expires_at = now() WHERE app_id = :a", a=a.id)
    assert 'error="invalid_token"' in b.info(t.access_token).headers["www-authenticate"]


# ---------------------------------------------------------------- Abmelden


def test_logout_from_the_app(new_app, paula, owner):
    a, b = new_app(backchannel_logout_uri=BACKCHANNEL), Browser(paula)
    t, stay = b.login(a), b.login(a)
    r = b.send("GET", provider.LOGOUT, params={"id_token_hint": t.id_token, "post_logout_redirect_uri": BYE,
                                               "state": "z"})
    assert r.status_code == 200 and f"{BYE}?state=z" in r.text and "beendet" in r.text
    rows = {str(x.id): x.ended_reason for x in logins(owner, a, paula)}
    assert rows[t.claims["sid"]] == "app" and rows[stay.claims["sid"]] is None
    # auch sie selbst bekommt die Nachricht, und nur eine
    b.send("GET", provider.LOGOUT, params={"id_token_hint": t.id_token})
    assert [str(x.login_id) for x in q(owner, "SELECT login_id FROM oidc_logout WHERE app_id = :a", a=a.id)] == [
        t.claims["sid"]]
    assert b.info(t.access_token).status_code == 401 and b.info(stay.access_token).status_code == 200
    # dieselbe Seite meldet auf Wunsch auch bei clubforge ab
    assert b.decide(r, path=provider.LOGOUT_CONFIRM, Origin="https://boese.example.net").status_code == 403
    out = b.decide(r, path=provider.LOGOUT_CONFIRM)
    assert out.headers["location"] == f"{BYE}?state=z" and auth.SESSION_COOKIE not in b.jar
    assert ended(owner, UUID(stay.claims["sid"])) == "session"
    # ohne Sitzung gleich zurück
    r = b.send("GET", provider.LOGOUT, params={"id_token_hint": t.id_token, "post_logout_redirect_uri": BYE})
    assert (r.status_code, r.headers["location"]) == (303, BYE)


def test_logout_without_proof_changes_nothing(new_app, paula, owner):
    a, other, b = new_app(), new_app(name="Zweite"), Browser(paula)
    t = b.login(a)
    forged = jwt.encode({**t.claims}, "geheim" * 8, algorithm="HS256",
                        headers={"kid": keys.oidc_signing_key().kid})
    byes = {"post_logout_redirect_uri": BYE}
    for f in ({**byes, "client_id": a.client}, {**byes, "id_token_hint": "x"}, {**byes, "id_token_hint": forged},
              {**byes, "id_token_hint": t.id_token, "client_id": other.client},
              {"id_token_hint": logout.logout_token(a.client, t.claims["sub"], UUID(t.claims["sid"])), **byes}):
        r = b.send("GET", provider.LOGOUT, params=f)
        assert r.status_code == 200 and BYE not in r.text, f
    assert logins(owner, a, paula)[0].ended_at is None
    r = b.send("GET", provider.LOGOUT, params={"id_token_hint": t.id_token,
                                               "post_logout_redirect_uri": "https://boese.example.net/"})
    assert r.status_code == 200 and "boese" not in r.text
    assert "nicht angemeldet" in Browser(None).send("GET", provider.LOGOUT).text


@pytest.fixture
def receiver(monkeypatch):
    """Die App: merkt sich, was an ihre Abmeldeadresse kommt; `status` ist ihre Antwort"""
    s = SimpleNamespace(got=[], status=200)

    class H(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            raw = self.rfile.read(int(self.headers["content-length"])).decode()
            s.got.append((self.path, self.headers["content-type"], parse_qs(raw)))
            self.send_response(s.status)
            self.send_header("content-length", "0")
            self.end_headers()

        def log_message(self, *_):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s.host = f"127.0.0.1:{srv.server_port}"
    s.url = f"http://{s.host}/abmelden"
    yield s
    srv.shutdown()


def queue(owner, a, login: UUID, subject: str) -> UUID:
    """Auftrag eine Stunde in der Zukunft: Der Worker des Stacks fasst ihn nicht an."""
    i = uuid7()
    update(owner, """INSERT INTO oidc_logout (id, app_id, subject, login_id, not_before)
                     VALUES (:i, :a, :s, :l, now() + interval '1 hour')""", i=i, a=a.id, s=subject, l=login)
    return i


def test_logout_token_reaches_the_app(new_app, paula, owner, receiver):
    a = new_app()
    t = Browser(paula).login(a)
    update(owner, "UPDATE oidc_app SET backchannel_logout_uri = :u WHERE id = :a", u=receiver.url, a=a.id)
    job = queue(owner, a, UUID(t.claims["sid"]), t.claims["sub"])
    now = datetime.now(UTC) + timedelta(hours=1, seconds=1)
    hosts = frozenset({receiver.host})
    receiver.status = 500
    assert logout.deliver_once(now, only=[a.id], extra_hosts=hosts) == 1
    row = q(owner, "SELECT * FROM oidc_logout WHERE id = :i", i=job)[0]
    assert (row.status, row.attempts, row.last_error) == ("pending", 1, "HTTP 500")
    assert row.not_before == now + timedelta(seconds=10)
    receiver.status = 200
    assert logout.deliver_once(now, only=[a.id], extra_hosts=hosts) == 0  # noch nicht fällig
    assert logout.deliver_once(now + timedelta(seconds=11), only=[a.id], extra_hosts=hosts) == 1
    assert q(owner, "SELECT status, last_error FROM oidc_logout WHERE id = :i", i=job)[0][:] == ("sent", None)
    (path, kind, form), (_, _, again) = receiver.got
    assert path == "/abmelden" and kind == "application/x-www-form-urlencoded" and list(form) == ["logout_token"]
    raw = again["logout_token"][0]
    c = read(raw, a)
    assert jwt.get_unverified_header(raw)["typ"] == "logout+jwt"
    assert (c["sub"], c["sid"]) == (t.claims["sub"], t.claims["sid"]) and "nonce" not in c
    assert c["events"] == {logout.EVENT: {}} and c["exp"] - c["iat"] == 120
    assert c["jti"] != read(form["logout_token"][0], a)["jti"]  # je Versuch ein eigenes


def test_logout_gives_up_and_never_goes_inside(new_app, paula, owner, receiver):
    a = new_app()
    t = Browser(paula).login(a)
    update(owner, "UPDATE oidc_app SET backchannel_logout_uri = :u WHERE id = :a", u=receiver.url, a=a.id)
    job, now = queue(owner, a, UUID(t.claims["sid"]), t.claims["sub"]), datetime.now(UTC) + timedelta(days=2)
    for _ in range(logout.MAX_ATTEMPTS):  # ohne `extra_hosts` ist 127.0.0.1 verboten
        assert logout.deliver_once(now, only=[a.id], extra_hosts=frozenset()) == 1
        now += timedelta(days=1)
    row = q(owner, "SELECT * FROM oidc_logout WHERE id = :i", i=job)[0]
    assert (row.status, row.attempts) == ("failed", 8) and row.last_error and not receiver.got
    assert logout.deliver_once(now, only=[a.id], extra_hosts=frozenset()) == 0


def wait_job(owner, a, timeout: float = 20.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if rows := q(owner, "SELECT * FROM oidc_logout WHERE app_id = :a ORDER BY created_at", a=a.id):
            return rows
        time.sleep(0.2)
    raise AssertionError("kein Auftrag")


def test_worker_notices_lost_grant_role_and_admin(client, new_app, paula, owner):
    """Der laufende Worker, nach der wirklichen Änderung über die Verwaltung"""
    a = new_app(grant=only(paula), claims=["roles"], roles={"kasse": only(paula)}, backchannel_logout_uri=BACKCHANNEL)
    b = Browser(paula)
    t = b.login(a)
    assert t.claims["roles"] == ["kasse"]
    share(client, a, NOBODY, "kasse")
    assert ended(owner, UUID(t.claims["sid"])) == "role_lost"
    job = wait_job(owner, a)[0]
    assert (job.subject, str(job.login_id)) == (t.claims["sub"], t.claims["sid"])
    t = b.login(a)
    assert t.claims["roles"] == []
    share(client, a, only(paula), "kasse")  # eine Rolle mehr gilt ab der nächsten Anmeldung und beendet nichts
    time.sleep(3)
    assert logins(owner, a, paula)[-1].ended_at is None
    share(client, a, NOBODY)
    assert ended(owner, UUID(t.claims["sid"])) == "not_allowed"


def test_losing_group_or_club_role_ends_the_login(new_app, paula, owner):
    role, group = uuid7(), q(owner, """SELECT id FROM rudel WHERE visibility <> 'private' AND archived_at IS NULL
                                       AND kind <> 'all_members' ORDER BY id LIMIT 1""")[0][0]
    update(owner, "INSERT INTO club_role (id, name) VALUES (:r, 'Kassenwart Test')", r=role)
    try:
        for who, add, drop in (
            ({"club_roles": [str(role)]}, "INSERT INTO member_role (id, member_id, club_role_id) VALUES (:i, :m, :x)",
             "DELETE FROM member_role WHERE member_id = :m AND club_role_id = :x"),
            ({"rudel_ids": [str(group)]}, "INSERT INTO rudel_membership (id, member_id, rudel_id) VALUES (:i, :m, :x)",
             "DELETE FROM rudel_membership WHERE member_id = :m AND rudel_id = :x")):
            x = role if "club_roles" in who else group
            update(owner, add, i=uuid7(), m=paula, x=x)
            t = Browser(paula).login(new_app(grant={**NOBODY, **who}))
            update(owner, drop, m=paula, x=x)
            assert ended(owner, UUID(t.claims["sid"])) == "not_allowed", who
    finally:
        update(owner, "DELETE FROM club_role WHERE id = :r", r=role)


def test_disabled_and_deleted_app_logs_out_everyone(client, new_app, paula, owner):
    off, gone = new_app(), new_app(name="Weg", backchannel_logout_uri=BACKCHANNEL)
    b = Browser(paula)
    t, u = b.login(off), b.login(gone)
    assert call(client, ADA, "PUT", f"{ADMIN}/{off.id}", json=body(enabled=False)).status_code == 200
    assert call(client, ADA, "DELETE", f"{ADMIN}/{gone.id}").status_code == 204
    assert ended(owner, UUID(t.claims["sid"])) == ended(owner, UUID(u.claims["sid"])) == "app_off"
    assert wait_job(owner, gone)
    # die Zeile bleibt, bis die Abmeldung draußen ist, höchstens einen Tag
    logout.drop_deleted(datetime.now(UTC) + timedelta(minutes=1))
    assert q(owner, "SELECT 1 FROM oidc_app WHERE id = :a", a=gone.id)
    logout.drop_deleted(datetime.now(UTC) + timedelta(days=2))
    assert not q(owner, "SELECT 1 FROM oidc_app WHERE id = :a", a=gone.id)
    assert q(owner, "SELECT 1 FROM oidc_app WHERE id = :a", a=off.id)


def test_a_login_that_commits_late_is_still_ended(client, new_app, paula, owner):
    """Die Anmeldung entsteht, während die Freigabe fällt: Der erste Blick des Workers sieht sie noch nicht."""
    a, b = new_app(grant=only(paula)), Browser(paula)
    b.login(a)
    code, login = b.code(a), uuid7()
    with db.tx() as conn:
        c = conn.execute(text("SELECT * FROM cf_oidc_take_code(:a, :h)"), {"a": a.id, "h": token_hash(code)}).one()
        assert conn.execute(text("SELECT * FROM cf_oidc_connect(:c, :l, 'x', interval '5 minutes')"),
                            {"c": c.code_id, "l": login}).one_or_none()
        share(client, a, NOBODY)
        time.sleep(3)  # der Worker hat den Eintrag jetzt gesehen
    assert ended(owner, login) == "not_allowed"


# ---------------------------------------------------------------- Verwaltung und Menü


def test_only_admins_and_the_secret_shows_once(client, new_app, paula, owner):
    assert call(client, MIA, "GET", ADMIN).status_code == 403
    assert call(client, MIA, "POST", ADMIN, json=body()).status_code == 403
    a = new_app(grant=None)
    assert a.secret.startswith("cfs_")
    seen = call(client, ADA, "GET", ADMIN)
    assert a.secret not in seen.text and token_hash(a.secret) not in seen.text and seen.json()["issuer"] == issuer()
    mine = next(x for x in seen.json()["apps"] if x["id"] == str(a.id))
    assert mine["access"] == NOBODY and mine["claims"] == [] and mine["require_pkce"] is True
    logged = q(owner, "SELECT action, before, after, note FROM audit_log WHERE target_id = :a", a=a.id)
    assert [x.action for x in logged] == ["app.create"] and a.secret not in str(logged)
    with db.tx(ADA) as conn, pytest.raises(Exception, match="permission denied"):
        conn.execute(text("SELECT secret_hash FROM oidc_app"))
    with db.tx(MIA) as conn:
        assert conn.execute(text("SELECT count(*) FROM (SELECT id FROM oidc_app) x")).scalar() == 0


@pytest.mark.parametrize("change", [
    {"redirect_uris": ["http://kasse.example.org/x"]}, {"redirect_uris": ["https://*.example.org/x"]},
    {"redirect_uris": ["https://kasse.example.org/*"]}, {"redirect_uris": ["https://kasse.example.org/x#y"]},
    {"redirect_uris": ["https://nutzer@kasse.example.org/x"]}, {"redirect_uris": ["https://kasse.example.org"]},
    {"redirect_uris": ["javascript:alert(1)"]}, {"redirect_uris": ["https://kasse.example.org\\x/"]},
    {"redirect_uris": []}, {"start_url": "ftp://kasse.example.org/"}, {"start_url": ""},
    {"backchannel_logout_uri": "http://localhost/x"}, {"backchannel_logout_uri": "https://10.0.0.1/x"},
    {"claims": ["birthday"]}, {"name": " "}, {"icon": "<svg>"}])
def test_admin_input_is_checked(client, change):
    assert call(client, ADA, "POST", ADMIN, json=body(**change)).status_code == 422


def test_localhost_only_for_development(new_app, client, paula):
    for uri in ("http://localhost:3000/zurueck", "http://127.0.0.1/zurueck", "http://[::1]:8080/zurueck"):
        a = new_app(redirect_uris=[uri])
        assert next(x for x in call(client, ADA, "GET", ADMIN).json()["apps"] if x["id"] == str(a.id))["local"] is True
        page = Browser(paula).ask(a, redirect_uri=uri)
        assert page.status_code == 200 and "form-action 'self' http:" in page.headers["content-security-policy"]


def test_roles(client, new_app):
    a = new_app(roles={"kasse": NOBODY})
    path = f"{ADMIN}/{a.id}/roles"
    assert call(client, ADA, "POST", path, json={"key": "kasse", "label": "X"}).status_code == 409
    assert call(client, ADA, "POST", path, json={"key": "Kasse!", "label": "X"}).status_code == 422
    r = call(client, ADA, "PUT", f"{path}/{a.roles['kasse']}", json={"label": "Kassenwart"})
    assert [(x["key"], x["label"]) for x in r.json()["roles"]] == [("kasse", "Kassenwart")]
    other = new_app(name="Zweite")
    assert call(client, ADA, "DELETE", f"{ADMIN}/{other.id}/roles/{a.roles['kasse']}").status_code == 404
    assert call(client, ADA, "DELETE", f"{path}/{a.roles['kasse']}").json()["roles"] == []


def test_menu_lists_only_what_is_open_to_me(client, new_app, paula):
    a = new_app(grant=only(paula), claims=["name"], description="Auslagen einreichen", icon="wallet")
    new_app(grant=only(MIA), name="Fremd")
    new_app(name="Aus", enabled=False)
    mine = [x for x in call(client, paula, "GET", "/api/v1/me/apps").json()]
    assert [(x["name"], x["icon"], x["known"], x["last_login"]) for x in mine] == [("Kasse", "wallet", False, None)]
    Browser(paula).login(a)
    mine = call(client, paula, "GET", "/api/v1/me/apps").json()[0]
    assert mine["known"] is True and mine["last_login"] and mine["start_url"] == "https://kasse.example.org/"


def test_python_model_agrees_on_who_may_use(client, new_app, owner):
    a = new_app(grant={**NOBODY, "club_admins": True}, roles={"kasse": only(MIA)})
    with owner.connect() as c:
        seen = authz.Visibility(authz.Dataset.load(c))
        for m in (ADA, MIA, TOM):
            for target, obj in (("app", a.id), ("app_role", UUID(a.roles["kasse"])), ("app", uuid7())):
                assert seen.may_use(m, target, obj) == access.may_use(c, target, m, obj), (m, target)
        assert seen.may_use(ADA, "app", a.id) and not seen.may_use(MIA, "app", a.id)


# ---------------------------------------------------------------- Datenschutz


def test_export_and_anonymisation(client, new_app, paula, owner):
    a = new_app(claims=["name"])
    t = Browser(paula).login(a)
    with owner.connect() as c:
        out = lifecycle.build_export(c, paula)["apps.json"]
    assert (out["bekannt"][0]["app"], out["bekannt"][0]["kennung"]) == ("Kasse", t.claims["sub"])
    assert len(out["anmeldungen"]) == 1 and "apps.json" in lifecycle.README
    assert {"oidc_code", "oidc_login", "oidc_subject"} <= set(lifecycle.OWN_ROWS)
    update(owner, "UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' WHERE id = :m",
           m=paula)
    assert lifecycle.anonymize_due(only=[paula]) == 1
    assert not q(owner, "SELECT 1 FROM oidc_subject WHERE member_id = :m", m=paula)
    gone = call(client, ADA, "GET", ADMIN).json()["forgotten"]
    assert [x for x in gone if x["subject"] == t.claims["sub"] and x["app"] == "Kasse"]


# ---------------------------------------------------------------- Schlüssel


def test_key_rotation_overlaps(tmp_path, monkeypatch):
    monkeypatch.setattr(keys, "settings", replace(settings, key_dir=str(tmp_path)))
    monkeypatch.setattr(keys, "_oidc_cache", None)
    first = keys.oidc_signing_key()
    assert first.key.key_size >= 2048 and first.since == 0 and (first.path.stat().st_mode & 0o777) == 0o600
    assert first.kid in admin.rotate_oidc_key(False) or len(keys.oidc_jwks()["keys"]) == 2
    new = keys.oidc_keys()[-1]
    assert keys.oidc_signing_key().kid == first.kid  # Apps kennen den neuen noch nicht
    assert keys.oidc_signing_key(time.time() + 86401).kid == new.kid
    assert keys.drop_old_oidc_keys() == 0
    os.rename(new.path, tmp_path / f"oidc-rsa-{int(time.time()) - 9 * 86400}.pem")
    monkeypatch.setattr(keys, "_oidc_cache", None)
    assert keys.drop_old_oidc_keys() == 1 and [k.kid for k in keys.oidc_keys()] == [new.kid]
    # Notfall: sofort der neue, kein alter mehr
    admin.rotate_oidc_key(True)
    assert [k.kid for k in keys.oidc_keys()] != [new.kid] and len(keys.oidc_keys()) == 1
    assert keys.oidc_signing_key().kid == keys.oidc_keys()[0].kid


def test_only_the_api_creates_keys():
    with pytest.raises(keys.KeyMissing):
        keys._load_or_create(keys.Path(settings.key_dir) / "oidc-rsa-1.pem", keys._rsa_pem)


# ---------------------------------------------------------------- Ein fremder Client


def test_with_authlib_against_the_running_api(client, new_app, paula):
    """Authlib tauscht den Code und prüft das ID-Token nach eigenen Regeln."""
    base = str(client.base_url).rstrip("/")
    a = new_app(claims=["name"])
    meta = OpenIDProviderMetadata(client.get("/api/v1/oidc/.well-known/openid-configuration").json())

    def here(url: str) -> str:
        return url.replace(ORIGIN, base)

    for method in ("client_secret_basic", "client_secret_post"):
        with OAuth2Client(a.client, a.secret, scope="openid profile", redirect_uri=BACK, code_challenge_method="S256",
                          token_endpoint_auth_method=method) as rp:
            verifier, nonce = secrets.token_urlsafe(48), secrets.token_urlsafe(8)
            url, state = rp.create_authorization_url(meta["authorization_endpoint"], code_verifier=verifier,
                                                     nonce=nonce)
            b = Browser(paula)
            r = b.send("GET", url)
            r = b.decide(r) if r.status_code == 200 else r
            assert state == back(r)["state"]
            t = rp.fetch_token(here(meta["token_endpoint"]), authorization_response=r.headers["location"],
                               code_verifier=verifier, state=state)
            known = jwk.KeySet.import_key_set(client.get(here(meta["jwks_uri"])[len(base):]).json())
            got = jose_jwt.decode(t["id_token"], known, algorithms=["RS256"])
            claims = CodeIDToken(got.claims, got.header, options={
                "iss": {"values": [meta["issuer"]]}, "aud": {"values": [a.client]}},
                params={"nonce": nonce, "client_id": a.client, "access_token": t["access_token"]})
            claims.validate()
            info = rp.get(here(meta["userinfo_endpoint"]))
            assert info.json() == {"sub": claims["sub"], "name": "Paula oidc"}


# ---------------------------------------------------------------- Migration


@needs_db
def test_migration_up_and_down(empty_db):
    name, dsn = empty_db
    alembic(name, "upgrade", "0062")
    with psycopg.connect(dsn) as c:
        before = c.execute("""SELECT pg_get_constraintdef(oid) FROM pg_constraint
                              WHERE conrelid = 'access_grant'::regclass ORDER BY 1""").fetchall()
        rule = c.execute("SELECT prosrc FROM pg_proc WHERE proname = 'cf_may_use'").fetchone()
    alembic(name, "upgrade", "head")
    with psycopg.connect(dsn) as c:
        c.execute("INSERT INTO oidc_app (id, client_id, name, start_url, redirect_uris, secret_hash) "
                  "VALUES (gen_random_uuid(), 'a', 'A', 'https://a.example.org/', '{https://a.example.org/}', 'x')")
        c.execute("INSERT INTO access_grant (id, target, app_id, subject_type) "
                  "SELECT gen_random_uuid(), 'app', id, 'everyone' FROM oidc_app")
        for target, app in (("app", "NULL"), ("plugin", "id"), ("personal:read", "id")):
            with pytest.raises(psycopg.errors.CheckViolation), c.transaction():
                c.execute("INSERT INTO access_grant (id, target, app_id, subject_type) "
                          f"SELECT gen_random_uuid(), '{target}', {app}, 'club_admins' FROM oidc_app")
    alembic(name, "downgrade", "0062")
    with psycopg.connect(dsn) as c:
        assert c.execute("""SELECT pg_get_constraintdef(oid) FROM pg_constraint
                            WHERE conrelid = 'access_grant'::regclass ORDER BY 1""").fetchall() == before
        assert c.execute("SELECT prosrc FROM pg_proc WHERE proname = 'cf_may_use'").fetchone() == rule
        assert not c.execute("SELECT 1 FROM access_grant WHERE target = 'app'").fetchall()
    alembic(name, "upgrade", "head")


def test_worker_and_admin_know_the_same_claims():
    assert set(clients.Claim.__args__) == set(CLAIMS)
