"""Assistenten über die Anmeldeseite verbinden (Entwurf 0.9 § 6, Migration 0062).

Anmeldeseite und Token-Endpunkt laufen im Testprozess, denn die Angaben des Assistenten liefert ein eigener kleiner
Server auf 127.0.0.1. `/mcp` beantwortet der Stack: Beide teilen sich die Datenbank."""

import asyncio
import base64
import hashlib
import json
import re
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, parse_qsl, urlencode, urlsplit
from uuid import UUID

import httpcore
import httpx2
import psycopg
import pytest
from fastapi.testclient import TestClient
from mcp.client import Client as McpClient
from mcp.client.auth import AuthorizationCodeResult, OAuthClientProvider
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.auth import OAuthClientMetadata
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError

from clubforge import auth, club_admin, club_config, db, lifecycle, main, netguard
from clubforge.auth import create_session
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.integrations import token_hash
from clubforge.personal import RIGHTS, mcp, oauth
from clubforge.personal.principal import PER_MINUTE

from . import test_content
from . import test_personal_keys as keys
from .conftest import PERSONAS
from .test_chats import auth as headers
from .test_chats import cmd, ok, wait_dispatched
from .test_content import alembic
from .test_delivery import mailpit
from .test_integrations import set_modules
from .test_login_email import mail_to
from .test_member_source import needs_db
from .test_personal_keys import ADMIN, ALL, ME, NOBODY, app, grants, new_key, refused_elsewhere, update
from .test_personal_mcp import READ, names, post, problem
from .test_privacy import make_member, q

_cleanup = keys._cleanup
_module = keys._module
empty_db = test_content.empty_db
ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
ORIGIN = settings.public_url
RESOURCE = f"{ORIGIN}/mcp"
CALLBACK = "https://assistent.example.org/callback"
VERIFIER = "v" * 43
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).decode().rstrip("=")
PRM = f'resource_metadata="{ORIGIN}/.well-known/oauth-protected-resource/mcp"'


# ---------------------------------------------------------------- Aufbau


@pytest.fixture(scope="module")
def site():
    """Server des Assistenten: `answers[pfad]` ist (Status, Kopfzeilen, Inhalt)"""
    s = SimpleNamespace(answers={}, hits=[])

    class H(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            s.hits.append(self.path)
            status, headers, body = s.answers.get(self.path, (404, {}, b""))
            self.send_response(status)
            for k, v in {"content-type": "application/json", "content-length": str(len(body)), **headers}.items():
                self.send_header(k, v)
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass

        def log_message(self, *_):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s.host = f"127.0.0.1:{srv.server_port}"
    s.id = f"http://{s.host}/client.json"
    yield s
    srv.shutdown()


def document(site, path: str = "/client.json", headers: dict | None = None, status: int = 200, **change) -> str:
    doc = {"client_id": f"http://{site.host}{path}", "client_name": "Testassistent", "redirect_uris": [CALLBACK],
           "token_endpoint_auth_method": "none", **change}
    body = json.dumps({k: v for k, v in doc.items() if v is not ...}).encode()
    site.answers[path] = (status, headers or {}, body)
    return f"http://{site.host}{path}"


@pytest.fixture
def config(owner):
    def run(**value) -> None:
        value = {"assistants": ["127.0.0.1", "assistent.example.org"], **value}
        update(owner, """INSERT INTO club_setting (id, key, value) VALUES (:i, 'personal_api', CAST(:v AS jsonb))
                         ON CONFLICT (key) DO UPDATE SET value = excluded.value""",
               i=club_config.setting_id("personal_api"), v=json.dumps(value))
    return run


@pytest.fixture(autouse=True)
def _setup(site, config, owner, monkeypatch):
    started = datetime.now(UTC)
    monkeypatch.setenv("CF_OAUTH_EXTRA_HOSTS", site.host)
    monkeypatch.setattr(oauth, "CONSENT_WAIT_S", 0.0)
    oauth._cache.clear()
    site.answers.clear()
    site.hits.clear()
    document(site)
    config()
    yield
    with owner.begin() as c:
        p = {"s": started}
        c.execute(text("DELETE FROM club_setting WHERE key = 'personal_api'"))
        c.execute(text("DELETE FROM login_attempt WHERE kind LIKE 'oauth%'"))
        c.execute(text("DELETE FROM audit_log WHERE action LIKE 'assistant.%' AND at >= :s"), p)
        c.execute(text("DELETE FROM oauth_code"))
        c.execute(text("DELETE FROM oauth_connection WHERE created_at >= :s"), p)
        c.execute(text("DELETE FROM notification_delivery WHERE rule_key = 'assistant_connected' "
                       "AND created_at >= :s"), p)
        c.execute(text("DELETE FROM notification WHERE type = 'assistant_connected' AND created_at >= :s"), p)


@pytest.fixture
def paula(owner) -> UUID:
    return make_member(owner, "oauth")


class Browser:
    """Browser einer angemeldeten Person am Anmeldeserver im Testprozess"""

    def __init__(self, member: UUID | None):
        self.http = TestClient(main.app, base_url=ORIGIN, follow_redirects=False)
        self.cookie = {}
        if member:
            self.cookie = {"Cookie": f"{auth.SESSION_COOKIE}={create_session(member, 'web', platform='web')[1]}"}

    def ask(self, site, drop: tuple[str, ...] = (), **change):
        a = {"response_type": "code", "client_id": site.id, "redirect_uri": CALLBACK, "state": "s-1",
             "code_challenge": CHALLENGE, "code_challenge_method": "S256", "resource": RESOURCE,
             "scope": " ".join(RIGHTS), **change}
        return self.http.get(oauth.AUTHORIZE, params={k: v for k, v in a.items() if k not in drop},
                             headers=self.cookie)

    def decide(self, page, rights=("read",), decision="allow", sealed: str | None = None, **headers):
        form = [("request", sealed or seal(page)), ("decision", decision), *(("right", r) for r in rights)]
        h = {"Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded", **self.cookie, **headers}
        return self.http.post(oauth.AUTHORIZE, content=urlencode(form),
                              headers={k: v for k, v in h.items() if v is not None})

    def token(self, **form):
        return self.http.post(oauth.TOKEN, content=urlencode(form),
                              headers={"Content-Type": "application/x-www-form-urlencoded"})

    def code(self, site, rights=("read",), **change) -> str:
        page = self.ask(site, **change)
        assert page.status_code == 200, page.text
        return back(self.decide(page, rights), change.get("redirect_uri", CALLBACK))["code"]

    def redeem(self, site, code: str, **change):
        return self.token(**{"grant_type": "authorization_code", "code": code, "client_id": site.id,
                             "redirect_uri": CALLBACK, "code_verifier": VERIFIER, "resource": RESOURCE, **change})

    def connect(self, site, rights=("read",), **change) -> dict:
        r = self.redeem(site, self.code(site, rights, **change), **{k: v for k, v in change.items()
                                                                   if k in ("redirect_uri", "client_id")})
        assert r.status_code == 200, r.text
        return r.json()

    def refresh(self, site, raw: str, **change):
        return self.token(**{"grant_type": "refresh_token", "refresh_token": raw, "client_id": site.id, **change})


def seal(page) -> str:
    return re.search(r'name="request" value="([^"]+)"', page.text)[1]


def back(r, uri: str = CALLBACK) -> dict[str, str]:
    assert r.status_code == 303, r.text
    where = r.headers["location"]
    assert where.startswith(uri + "?"), where
    return dict(parse_qsl(urlsplit(where).query))


def error(r) -> tuple[int, str]:
    assert r.headers["cache-control"] == "no-store"
    return r.status_code, r.json()["error"]


def stays(r, status: int, word: str) -> None:
    """Fehlerseite ohne Weiterleitung"""
    assert r.status_code == status and "location" not in r.headers, (r.status_code, r.headers)
    assert r.headers["content-type"].startswith("text/html") and word in r.text, r.text


def connection(owner, m: UUID):
    return q(owner, "SELECT * FROM oauth_connection WHERE member_id = :m ORDER BY created_at, id", m=m)


# ---------------------------------------------------------------- Beschreibungen und Verweis


def test_descriptions(client):
    for path in ("/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"):
        r = client.get(path)
        assert (r.status_code, r.headers["cache-control"]) == (200, "no-store")
        assert r.json() == {"resource": RESOURCE, "authorization_servers": [ORIGIN], "scopes_supported": list(RIGHTS),
                            "bearer_methods_supported": ["header"]}
    d = client.get("/.well-known/oauth-authorization-server").json()
    assert (d["issuer"], d["authorization_endpoint"], d["token_endpoint"]) == \
        (ORIGIN, ORIGIN + oauth.AUTHORIZE, ORIGIN + oauth.TOKEN)
    assert d["code_challenge_methods_supported"] == ["S256"] and d["response_types_supported"] == ["code"]
    assert d["token_endpoint_auth_methods_supported"] == ["none"] and d["client_id_metadata_document_supported"]
    assert d["authorization_response_iss_parameter_supported"] and "registration_endpoint" not in d


def test_everything_answers_404_while_off(client, owner, config, site, paula):
    raw = Browser(paula).connect(site)["access_token"]
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    paths = ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp",
             "/.well-known/oauth-authorization-server")
    try:
        for off in ({"mcp": False}, None):
            if off:
                config(**off)
            else:
                config()
                set_modules(owner, {**before, "personal_api": False})
            for path in paths:
                r = client.get(path)
                assert r.status_code == 404 and "json" in r.headers["content-type"], path
            stays(Browser(paula).ask(site), 404, "ausgeschaltet")
            assert error(Browser(None).refresh(site, "cfr_x")) == (503, "temporarily_unavailable")
            r = post(client, None, "tools/list")
            assert (r.status_code, r.headers["www-authenticate"]) == (401, "Bearer")
            assert problem(post(client, raw, "tools/list")) == (403, "mcp_off" if off else "module_disabled")
    finally:
        set_modules(owner, before)
    assert names(client, raw) == READ  # geruht, nicht beendet
    # Beenden geht auch, solange das Modul aus ist
    try:
        set_modules(owner, {**before, "personal_api": False})
        mine = app(client, paula, "GET", ME).json()
        assert mine["enabled"] is False and mine["mcp_url"] is None and mine["connections"]
        for c in mine["connections"]:
            assert app(client, paula, "DELETE", f"{ME}/connections/{c['id']}").status_code == 204
        assert app(client, paula, "GET", ME).json()["connections"] == []
    finally:
        set_modules(owner, before)
    assert post(client, raw, "tools/list").status_code == 401
    r = client.get("/.well-known/openid-configuration")
    assert r.status_code == 404 and "json" in r.headers["content-type"]


def test_the_door_points_to_the_login_page(client):
    r = post(client, None, "tools/list")
    assert (r.status_code, r.headers["www-authenticate"]) == (401, f'Bearer {PRM}, scope="read write people publish"')
    r = post(client, "cfo_falsch", "tools/list")
    assert r.status_code == 401 and r.headers["www-authenticate"].startswith(f'Bearer error="invalid_token", {PRM}')


# ---------------------------------------------------------------- Der ganze Weg


def test_connecting_and_using_it(client, owner, site, paula):
    b = Browser(paula)
    page = b.ask(site)
    assert page.status_code == 200, page.text
    r = b.decide(page, ("read", "people"))
    got = back(r)
    assert (got["state"], got["iss"]) == ("s-1", ORIGIN)
    assert r.headers["cache-control"] == "no-store" and r.headers["referrer-policy"] == "no-referrer"
    t = b.redeem(site, got["code"])
    assert t.status_code == 200 and t.headers["cache-control"] == "no-store"
    out = t.json()
    assert (out["token_type"], out["expires_in"], out["scope"]) == ("Bearer", 3600, "read people")
    assert re.fullmatch(r"cfo_[\w-]{43}", out["access_token"]) and re.fullmatch(r"cfr_[\w-]{43}", out["refresh_token"])
    assert names(client, out["access_token"]) == [*READ, "list_participants", "search_members"]
    c = connection(owner, paula)[0]
    assert (c.client_name, c.client_id, c.redirect_host, c.rights, c.use_count) == \
        ("Testassistent", site.id, "assistent.example.org", ["read", "people"], 1)
    assert timedelta(days=89, hours=23) < c.expires_at - datetime.now(UTC) <= timedelta(days=90)
    # nirgends steht ein Geheimnis, auch nicht der Code
    with owner.connect() as conn:
        export = lifecycle.build_export(conn, paula)
    assert [x["name"] for x in export["assistenten.json"]] == ["Testassistent"]
    assert "assistenten.json" in lifecycle.README and {"oauth_connection", "oauth_code"} <= set(lifecycle.OWN_ROWS)
    said = [json.dumps(export, default=str), app(client, paula, "GET", ME).text, app(client, ADA, "GET", ADMIN).text,
            *(str(q(owner, f"SELECT * FROM {x}")) for x in ("oauth_connection", "oauth_code", "oauth_token")),
            str(q(owner, "SELECT * FROM audit_log WHERE target_id = :i", i=c.id)),
            str(q(owner, "SELECT * FROM domain_event WHERE aggregate_id = :i", i=c.id))]
    assert all(str(c.id) in s for s in (said[1], said[2], said[6], said[7]))
    assert token_hash(out["access_token"]) in said[5]
    for s in said:
        assert not any(x in s for x in (out["access_token"], out["refresh_token"], got["code"]))
    assert q(owner, "SELECT action, actor_id FROM audit_log WHERE target_id = :i", i=c.id) == \
        [("assistant.connect", paula)]


def test_official_client_connects_by_itself(owner, site, paula, monkeypatch):
    """Das SDK findet Anmeldeserver, Rechte und `client_id` selbst; hier steht nur, was der Browser tut. Es prüft dabei
    `iss`, `resource` und PKCE."""
    b, seen = Browser(paula), {}

    async def go(url: str) -> None:
        page = await asyncio.to_thread(b.http.get, url, headers=b.cookie)
        seen["asked"] = parse_qs(urlsplit(url).query)
        seen["back"] = back(await asyncio.to_thread(b.decide, page))

    async def returned() -> AuthorizationCodeResult:
        x = seen["back"]
        return AuthorizationCodeResult(code=x["code"], state=x["state"], iss=x["iss"])

    class Storage:
        tokens = info = None

        async def get_tokens(self):
            return self.tokens

        async def set_tokens(self, t):
            self.tokens = t

        async def get_client_info(self):
            return self.info

        async def set_client_info(self, i):
            self.info = i

    # das SDK nimmt nur eine https-Adresse als client_id; abgerufen wird sie vom Testserver
    cid = "https://assistent.example.org/client.json"
    doc = {"client_id": cid, "client_name": "Testassistent", "redirect_uris": [CALLBACK]}
    monkeypatch.setattr(oauth, "_download", lambda url: (json.dumps(doc).encode(), 300))
    store = Storage()
    meta = OAuthClientMetadata(client_name="Testassistent", redirect_uris=[CALLBACK])

    async def run() -> list[str]:
        async with mcp.serving(main.app):
            provider = OAuthClientProvider(RESOURCE, meta, store, go, returned, client_metadata_url=cid)
            async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=main.app), auth=provider) as http:
                async with McpClient(streamable_http_client(RESOURCE, http_client=http)) as c:
                    return [t.name for t in (await c.list_tools()).tools]

    assert asyncio.run(run()) == READ
    assert seen["asked"]["client_id"] == [cid] and seen["asked"]["resource"] == [RESOURCE]
    assert store.tokens.scope == "read" and connection(owner, paula)[0].client_id == cid


# ---------------------------------------------------------------- PKCE, Code, Bindung


@pytest.mark.parametrize(("change", "drop", "want"), [
    ({}, ("code_challenge",), "invalid_request"), ({}, ("code_challenge_method",), "invalid_request"),
    ({"code_challenge_method": "plain"}, (), "invalid_request"), ({"code_challenge": "kurz"}, (), "invalid_request"),
    ({"response_type": "token"}, (), "unsupported_response_type"), ({}, ("resource",), "invalid_target"),
    ({"resource": "https://anders.example.org/mcp"}, (), "invalid_target"),
    ({"resource": ORIGIN}, (), "invalid_target"),
    ({"scope": "admin offline_access"}, (), "invalid_scope")])
def test_the_assistant_learns_what_is_wrong(site, paula, change, drop, want):
    got = back(Browser(paula).ask(site, drop, **change))
    assert (got["error"], got["state"], got["iss"]) == (want, "s-1", ORIGIN) and "code" not in got


@pytest.mark.parametrize(("change", "want"), [
    ({"code_verifier": "w" * 43}, "invalid_grant"), ({"code_verifier": ""}, "invalid_grant"),
    ({"code_verifier": CHALLENGE}, "invalid_grant"), ({"redirect_uri": CALLBACK + "/"}, "invalid_grant"),
    ({"redirect_uri": ""}, "invalid_grant"), ({"resource": "https://anders.example.org/mcp"}, "invalid_target"),
    ({"resource": ""}, "invalid_target")])
def test_a_failed_attempt_uses_up_the_code(owner, site, paula, change, want):
    b = Browser(paula)
    code = b.code(site)
    assert error(b.redeem(site, code, **change)) == (400, want)
    assert error(b.redeem(site, code)) == (400, "invalid_grant")
    assert connection(owner, paula) == []


def test_a_code_belongs_to_its_program(owner, site, paula):
    other = document(site, "/anderes.json", client_name="Anderes")
    b = Browser(paula)
    assert error(b.redeem(site, b.code(site), client_id=other)) == (400, "invalid_grant")
    assert connection(owner, paula) == []


def test_a_code_lives_a_minute(owner, site, paula):
    b = Browser(paula)
    code = b.code(site)
    left = q(owner, "SELECT expires_at - now() FROM oauth_code WHERE member_id = :m", m=paula)[0][0]
    assert timedelta(seconds=40) < left <= timedelta(seconds=60)
    update(owner, "UPDATE oauth_code SET expires_at = now() WHERE member_id = :m", m=paula)
    assert error(b.redeem(site, code)) == (400, "invalid_grant")


def test_a_code_used_twice_ends_the_connection(client, owner, site, paula):
    b = Browser(paula)
    code = b.code(site)
    raw = b.redeem(site, code).json()["access_token"]
    assert names(client, raw) == READ
    assert error(b.redeem(site, code)) == (400, "invalid_grant")
    assert problem(post(client, raw, "tools/list")) == (401, "token_revoked")
    c, = connection(owner, paula)
    assert c.revoked_reason == "token_reuse"
    assert error(b.redeem(site, code)) == (400, "invalid_grant")  # beendet wird nur einmal
    assert q(owner, "SELECT actor_id, before FROM audit_log WHERE action = 'assistant.reuse' AND target_id = :i",
             i=c.id) == [(None, {"name": "Testassistent", "member_id": str(paula)})]


def test_a_code_at_the_same_time_connects_once(owner, site, paula):
    b = Browser(paula)
    code = b.code(site)
    with ThreadPoolExecutor(4) as pool:
        got = [r.status_code for r in pool.map(lambda _: b.redeem(site, code), range(4))]
    assert sorted(got) == [200, 400, 400, 400] and len(connection(owner, paula)) == 1


def test_a_token_for_another_address_is_unknown_here(client, owner, site, paula):
    raw = Browser(paula).connect(site)
    update(owner, "UPDATE oauth_connection SET resource = 'https://anders.example.org/mcp' WHERE member_id = :m",
           m=paula)
    r = post(client, raw["access_token"], "tools/list")
    assert problem(r) == (401, "invalid_token")
    assert error(Browser(None).refresh(site, raw["refresh_token"])) == (400, "invalid_grant")
    assert error(Browser(None).refresh(site, "cfr_x", resource="https://anders.example.org/mcp")) == \
        (400, "invalid_target")


# ---------------------------------------------------------------- Rückleitung


@pytest.mark.parametrize("uri", [
    "", "https://boese.example.org/callback", CALLBACK + "/", CALLBACK + "?a=1", CALLBACK + "#x", CALLBACK.upper(),
    "http://assistent.example.org/callback", "https://assistent.example.org:444/callback", "/callback",
    "https://assistent.example.org@boese.example.org/callback", "javascript:alert(1)", "assistent://callback"])
def test_foreign_redirects_go_nowhere(site, paula, uri):
    stays(Browser(paula).ask(site, redirect_uri=uri), 400, "Verbindung abgelehnt")


@pytest.mark.parametrize("listed", [
    "https://boese.example.org/callback", "http://assistent.example.org/callback", "assistent://callback",
    "https://assistent.example.org/a b", "https://assistent.example.org/\\x", "https://assistent.example.org/c#x",
    "https://u@assistent.example.org/c", "http://127.0.0.2/c", "http://[::2]/c", "https://a;b.example.org/c"])
def test_even_the_program_may_not_name_any_address(site, config, paula, listed):
    config(local_assistants=True)
    document(site, redirect_uris=[listed])
    stays(Browser(paula).ask(site, redirect_uri=listed), 400, "Verbindung abgelehnt")


def test_own_device_needs_its_switch_and_any_port_will_do(client, owner, site, config, paula):
    document(site, redirect_uris=["http://localhost/callback", "http://127.0.0.1/callback"])
    b = Browser(paula)
    local = "http://localhost:53682/callback"
    stays(b.ask(site, redirect_uri=local), 403, "auf deinem Gerät")
    config(local_assistants=True)
    page = b.ask(site, redirect_uri=local)
    assert 'id="oauth-local"' in page.text and "form-action 'self' http://localhost:53682;" in \
        page.headers["content-security-policy"]
    for bad in ("http://localhost:53682/anders", "http://localhost:99999/callback",
                "http://localhost.boese.example/callback",
                "http://localhost:1@boese.example.org/callback", "http://localhost:1\\@boese.example.org/callback",
                "https://localhost/callback", "http://127.0.0.2:1/callback", "http://localhost:1/callback#x"):
        stays(b.ask(site, redirect_uri=bad), 400, "Verbindung abgelehnt")
    stays(b.ask(site, redirect_uri=local + "\n"), 400, "unvollständig oder ungültig")
    t = b.connect(site, redirect_uri=local)
    assert names(client, t["access_token"]) == READ
    b.connect(site, redirect_uri="http://127.0.0.1:9/callback")
    # eingelöst wird genau die Adresse aus der Anfrage
    assert error(b.redeem(site, b.code(site, redirect_uri=local), redirect_uri="http://localhost:1/callback")) == \
        (400, "invalid_grant")
    config()  # an der Verwaltung vorbei geändert: Auch dann öffnet sie nichts
    assert problem(post(client, t["access_token"], "tools/list")) == (403, "assistant_not_allowed")
    assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")


def test_own_device_over_ipv6(owner, site, config, paula):
    document(site, redirect_uris=["http://[::1]/callback"])
    config(local_assistants=True)
    b = Browser(paula)
    uri = "http://[::1]:53682/callback"
    page = b.ask(site, redirect_uri=uri)
    csp = page.headers["content-security-policy"]
    assert "form-action 'self' http:;" in csp and "<dd>[::1]</dd>" in page.text and 'id="oauth-local"' in page.text
    b.connect(site, redirect_uri=uri)
    assert [c.redirect_host for c in connection(owner, paula)] == ["::1"]
    for bad in ("http://[::1]:53682/anders", "http://[::2]:1/callback", "http://[::1]:99999/callback",
                "https://[::1]/callback", "http://[::1].boese.example/callback", "http://localhost:1/callback"):
        stays(b.ask(site, redirect_uri=bad), 400, "Verbindung abgelehnt")


# ---------------------------------------------------------------- Angaben des Assistenten


def test_only_listed_servers_are_asked(site, config, paula):
    config(assistants=["claude.ai"])
    for b in (Browser(paula), Browser(None)):  # wer nicht angemeldet ist, soll sich dafür nicht erst anmelden
        stays(b.ask(site), 403, "127.0.0.1")
    for host in ("https://claude.ai.boese.example.org/x", "https://x.claude.ai/x", "https://claude.ai@boese.example/x"):
        assert Browser(paula).ask(site, client_id=host).status_code in (400, 403)
    assert site.hits == []


def test_nobody_is_fetched_for_strangers(site):
    r = Browser(None).ask(site)
    assert r.status_code == 303 and site.hits == []


def test_default_list_names_only_claude():
    assert club_config.assistants({}) == club_config.assistants({"personal_api": {}}) == ("claude.ai",)
    assert club_config.assistants({"personal_api": {"assistants": []}}) == ()
    assert club_config.local_assistants({}) is False
    ok = club_config.PersonalApi(assistants=["Claude.AI", "xn--bcher-kva.example"])
    assert ok.assistants == ["claude.ai", "xn--bcher-kva.example"]
    for bad in ("https://claude.ai", "claude.ai/x", "claude.ai:443", "*.claude.ai", "localhost", "127.0.0.1", "",
                "claude.ai\n.x", "a..b", "claude.ai."):
        with pytest.raises(ValueError):
            club_config.PersonalApi(assistants=[bad])


@pytest.mark.parametrize("change", [
    {"client_id": "https://claude.ai/anders"}, {"client_id": ...}, {"client_name": ...}, {"client_name": "\u202e"},
    {"redirect_uris": ...}, {"redirect_uris": []}, {"redirect_uris": CALLBACK}, {"client_secret": "x"},
    {"token_endpoint_auth_method": "client_secret_post"}, {"token_endpoint_auth_method": "private_key_jwt"},
    {"fuellung": "x" * 17_000}, {"status": 201}, {"status": 404},
    {"headers": {"content-type": "text/html"}}, {"status": 302, "headers": {"location": "/client2.json"}}])
def test_bad_documents(site, paula, change):
    document(site, "/client2.json", client_id=site.id)
    document(site, **change)
    b = Browser(paula)
    r = b.ask(site)
    assert r.status_code in (400, 502) and "location" not in r.headers and "/client2.json" not in site.hits
    document(site)  # ein Fehler bleibt nicht hängen
    assert b.ask(site).status_code == 200


def test_the_document_is_kept_as_long_as_it_says(site, paula):
    b = Browser(paula)
    for header, hits in (("max-age=300", 1), ("no-store", 2), ("max-age=0", 2), ("", 1)):
        oauth._cache.clear()
        site.hits.clear()
        document(site, headers={"cache-control": header})
        assert [b.ask(site).status_code for _ in range(2)] == [200, 200]
        assert len(site.hits) == hits, header
    assert oauth._max_age("public, max-age=99999999") == 3600


def test_no_way_into_the_own_network(site, config, paula, monkeypatch):
    monkeypatch.delenv("CF_OAUTH_EXTRA_HOSTS")
    config(assistants=["127.0.0.1", "postgres", "intern.example.org", "claude.ai"])
    b = Browser(paula)
    for url in (site.id, "https://127.0.0.1/c.json", "https://postgres/c.json", "http://claude.ai/c.json",
                "https://claude.ai:8443/c.json", "https://claude.ai/", "https://claude.ai", "https://claude.ai/a/../b",
                "https://claude.ai/%2e%2e/b", "https://claude.ai/c.json#x", "https://claude.ai\\@boese.example/c"):
        stays(b.ask(site, client_id=url), 400, "Das hat nicht geklappt")
    # ein erlaubter Name, der auf eine interne Adresse zeigt: keine Verbindung, nicht nur keine Antwort
    tried = []

    def connect(self, host, port, *a, **kw):
        tried.append(host)
        raise httpcore.ConnectError("Test")

    monkeypatch.setattr(httpcore.SyncBackend, "connect_tcp", connect)
    where = ["10.0.0.5"]
    monkeypatch.setattr(netguard, "resolve", lambda *a: [(2, 1, 6, "", (ip, 443)) for ip in where])
    stays(b.ask(site, client_id="https://intern.example.org/c.json"), 502, "intern.example.org")
    assert site.hits == [] and tried == []
    where[0] = "93.184.215.14"  # öffentlich: verbunden wird mit der geprüften Adresse
    stays(b.ask(site, client_id="https://intern.example.org/c.json"), 502, "intern.example.org")
    assert tried == where


def test_a_dripping_server_does_not_hold_the_page(site, paula, monkeypatch):
    monkeypatch.setattr(oauth, "FETCH_S", 0.5)

    class Slow(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            for _ in range(50):
                try:
                    self.wfile.write(b" ")
                except OSError:
                    return
                time.sleep(0.1)

        def log_message(self, *_):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Slow)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    host = f"127.0.0.1:{srv.server_port}"
    monkeypatch.setenv("CF_OAUTH_EXTRA_HOSTS", host)
    start = time.monotonic()
    stays(Browser(paula).ask(site, client_id=f"http://{host}/c.json"), 502, "nicht erreichbar")
    srv.shutdown()
    assert time.monotonic() - start < 3


# ---------------------------------------------------------------- Zustimmung


def test_the_page_says_who_gets_what(site, paula):
    document(site, client_name="<b>Claude</b>\u202e\n")
    r = Browser(paula).ask(site)
    assert "&lt;b&gt;Claude&lt;/b&gt;" in r.text and "<b>Claude" not in r.text and "\u202e" not in r.text
    facts = re.search(r'<dl id="oauth-facts">(.*?)</dl>', r.text, re.S)[1]
    assert re.findall(r"<dd>(.*?)</dd>", facts) == ["127.0.0.1", "assistent.example.org"]
    assert "Angemeldet als Paula oauth" in r.text and "verarbeitet sein Anbieter" in r.text
    boxes = re.findall(r'<input type="checkbox"[^>]*>', r.text)
    assert [(re.search(r'value="(\w+)"', b)[1], "checked" in b) for b in boxes] == \
        [("read", True), ("write", False), ("people", False), ("publish", False)]
    h = r.headers
    assert "frame-ancestors 'none'" in h["content-security-policy"] and h["x-frame-options"] == "DENY"
    assert "script-src" not in h["content-security-policy"] and "default-src 'none'" in h["content-security-policy"]
    assert "form-action 'self' https://assistent.example.org;" in h["content-security-policy"]
    assert (h["cache-control"], h["referrer-policy"]) == ("no-store", "same-origin")
    en = Browser(paula)
    en.cookie["Accept-Language"] = "en"
    assert "Connect assistant" in en.ask(site).text


def test_nothing_risky_is_ever_preselected(site, paula):
    r = Browser(paula).ask(site, scope="write publish people")
    assert 'value="write"' in r.text and 'value="read"' not in r.text and " checked" not in r.text


def test_rights_are_the_smallest_common_set(client, owner, site, paula):
    b = Browser(paula)
    page = b.ask(site, scope="read write")
    # mitgeschickt, aber nie angefragt
    t = b.redeem(site, back(b.decide(page, ("read", "people", "publish")))["code"]).json()
    assert t["scope"] == "read" and names(client, t["access_token"]) == READ
    try:
        grants(owner, write=NOBODY)
        assert 'value="write"' not in b.ask(site).text
        stays(b.decide(page, ("write",)), 403, "Nicht freigegeben")
        both = b.connect(site, ("read", "people"))["access_token"]
        assert "search_members" in names(client, both)
        grants(owner, people=NOBODY)
        assert names(client, both) == READ  # ab der nächsten Anfrage
        grants(owner, read=NOBODY)
        assert problem(post(client, both, "tools/list")) == (403, "not_granted")
        grants(owner, publish=NOBODY)
        stays(b.ask(site), 403, "Nicht freigegeben")
    finally:
        grants(owner, **{r: ALL for r in RIGHTS})
    assert "search_members" in names(client, both)


def test_declining(owner, site, paula):
    b = Browser(paula)
    got = back(b.decide(b.ask(site), decision="deny"))
    assert got == {"error": "access_denied", "state": "s-1", "iss": ORIGIN}
    assert back(b.decide(b.ask(site), decision="irgendwas"))["error"] == "access_denied"
    assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula) == []


def test_confirming_takes_a_second_and_a_choice(site, paula, monkeypatch):
    monkeypatch.setattr(oauth, "CONSENT_WAIT_S", 1.0)
    b = Browser(paula)
    page = b.ask(site)
    assert 'class="button late"' in page.text
    early = b.decide(page, ("read", "write"))
    assert early.status_code == 422 and "location" not in early.headers and 'id="oauth-hint"' in early.text
    assert re.search(r'value="write"[^>]*checked', early.text)  # die Auswahl bleibt
    time.sleep(1.1)
    none = b.decide(early, ())
    assert none.status_code == 422 and "mindestens ein Recht" in none.text
    assert "code" in back(b.decide(none))


@pytest.mark.parametrize("headers", [
    {"Origin": None}, {"Origin": "null"}, {"Origin": "https://boese.example.org"}, {"Sec-Fetch-Site": "cross-site"},
    {"Sec-Fetch-Site": "same-site"}, {"Cookie": None}])
def test_no_other_page_can_confirm(owner, site, paula, headers):
    b = Browser(paula)
    r = b.decide(b.ask(site), **headers)
    assert r.status_code in (401, 403) and "location" not in r.headers
    assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula) == []


def test_a_page_belongs_to_one_session(owner, site, paula, monkeypatch):
    """Wer eine eigene Seite unterschiebt, bekommt damit keine fremde Zustimmung"""
    b, attacker = Browser(paula), Browser(MIA)
    page = b.ask(site)
    stays(b.decide(page, sealed=seal(attacker.ask(site))), 403, "nicht mehr gültig")
    stays(Browser(paula).decide(page), 403, "nicht mehr gültig")  # andere Sitzung derselben Person
    for bad in ("x", seal(page)[:-6] + "AAAAA="):
        stays(b.decide(page, sealed=bad), 400, "nicht mehr gültig")
    monkeypatch.setattr(oauth, "CONSENT_TTL_S", -1)
    stays(b.decide(page), 400, "nicht mehr gültig")
    monkeypatch.undo()
    assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = ANY(:m)", m=[paula, MIA]) == []


def test_a_change_between_page_and_consent_counts(owner, site, config, paula):
    b = Browser(paula)
    page = b.ask(site)
    config(assistants=["claude.ai"])
    stays(b.decide(page), 403, "nicht zugelassen")
    config(mcp=False)
    stays(b.decide(page), 404, "ausgeschaltet")


def test_a_frame_gets_no_session(site, paula):
    b = Browser(paula)
    b.cookie |= {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe"}
    assert b.ask(site).status_code == 401
    b.cookie["Sec-Fetch-Dest"] = "document"  # Link vom Assistenten
    assert b.ask(site).status_code == 200


def test_signing_in_first(site, paula):
    b = Browser(None)
    r = b.ask(site, state="mit leerzeichen & ü")
    assert (r.status_code, r.headers["location"]) == (303, "/login?next=/api/v1/oauth/authorize")
    cookie = r.headers["set-cookie"]
    for part in ("__Host-cf_oauth=", "HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=900"):
        assert part in cookie
    pending = cookie.split(";")[0]
    b.cookie = {"Cookie": f"{Browser(paula).cookie['Cookie']}; {pending}"}
    r = b.http.get(oauth.AUTHORIZE, headers=b.cookie)
    assert r.status_code == 303 and r.headers["location"].startswith(oauth.AUTHORIZE + "?")
    page = b.http.get(r.headers["location"], headers=b.cookie)
    done = b.decide(page)
    assert back(done)["state"] == "mit leerzeichen & ü"
    assert '__Host-cf_oauth=""' in done.headers["set-cookie"]
    # Bestätigung der Anmeldung in einem anderen Browser, oder ein Cookie, das keins ist
    for value in ("", "__Host-cf_oauth=%%%", "__Host-cf_oauth=" + base64.urlsafe_b64encode(b"a=\r\nb").decode()):
        r = Browser(None).http.get(oauth.AUTHORIZE, headers={"Cookie": value})
        stays(r, 400, "noch einmal")


def test_malformed_requests(site, paula):
    b = Browser(paula)
    q_ = urlencode({"client_id": site.id, "redirect_uri": CALLBACK})
    for query in (q_ + "&" + q_, q_ + "&state=" + "x" * 4000, "client_id=", "a=b"):
        stays(b.http.get(f"{oauth.AUTHORIZE}?{query}", headers=b.cookie), 400, "Das hat nicht geklappt")


def test_blocked_people_see_no_consent(owner, site, paula):
    b = Browser(paula)
    page = b.ask(site)
    update(owner, "UPDATE member SET app_deletion_at = now() WHERE id = :m", m=paula)
    try:
        stays(b.ask(site), 403, "Kein Zugang")
        stays(b.decide(page), 403, "Kein Zugang")
    finally:
        update(owner, "UPDATE member SET app_deletion_at = NULL WHERE id = :m", m=paula)


# ---------------------------------------------------------------- Erneuern


def test_refreshing(client, owner, site, paula):
    b = Browser(paula)
    first = b.connect(site, ("read", "people"))
    r = b.refresh(site, first["refresh_token"], resource=RESOURCE)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    second = r.json()
    assert second["scope"] == "read people" and len({*first.values(), *second.values()} & {
        first["access_token"], first["refresh_token"], second["access_token"], second["refresh_token"]}) == 4
    for t in (first, second):
        assert "search_members" in names(client, t["access_token"])
    assert len(connection(owner, paula)) == 1
    # abgelaufen
    update(owner, "UPDATE oauth_token SET expires_at = now() WHERE token_hash = :h",
           h=token_hash(second["access_token"]))
    r = post(client, second["access_token"], "tools/list")
    assert problem(r) == (401, "token_expired") and 'error="invalid_token"' in r.headers["www-authenticate"]
    update(owner, "UPDATE oauth_token SET expires_at = now() WHERE token_hash = :h",
           h=token_hash(second["refresh_token"]))
    assert error(b.refresh(site, second["refresh_token"])) == (400, "invalid_grant")


def test_a_refresh_token_used_twice_ends_everything(client, owner, site, paula):
    b = Browser(paula)
    first = b.connect(site)
    other = b.connect(site)
    second = b.refresh(site, first["refresh_token"]).json()
    assert names(client, second["access_token"]) == READ
    assert error(b.refresh(site, first["refresh_token"])) == (400, "invalid_grant")
    for t in (first, second):
        assert problem(post(client, t["access_token"], "tools/list")) == (401, "token_revoked")
    assert error(b.refresh(site, second["refresh_token"])) == (400, "invalid_grant")
    assert names(client, other["access_token"]) == READ  # eine andere Verbindung derselben Person bleibt
    c = connection(owner, paula)[0]
    assert c.revoked_reason == "token_reuse"
    assert ("assistant.reuse", None) in q(owner, "SELECT action, actor_id FROM audit_log WHERE target_id = :i", i=c.id)


def test_a_lost_answer_does_not_end_the_connection(client, owner, site, paula):
    b = Browser(paula)
    first = b.connect(site)
    lost = b.refresh(site, first["refresh_token"]).json()
    r = b.refresh(site, first["refresh_token"])
    assert r.status_code == 200
    second = r.json()
    # die verlorene Antwort gilt nicht mehr, die neue ganz normal
    assert problem(post(client, lost["access_token"], "tools/list")) == (401, "invalid_token")
    assert names(client, second["access_token"]) == READ
    third = b.refresh(site, second["refresh_token"]).json()
    assert names(client, third["access_token"]) == READ
    assert [c.revoked_at for c in connection(owner, paula)] == [None]


def stolen(client, owner, b, site, paula, raw: str) -> None:
    """`raw` beendet die Verbindung"""
    assert error(b.refresh(site, raw)) == (400, "invalid_grant")
    c, = connection(owner, paula)
    assert c.revoked_reason == "token_reuse"
    assert q(owner, "SELECT count(*) FROM audit_log WHERE action = 'assistant.reuse' AND target_id = :i",
             i=c.id) == [(1,)]


@pytest.mark.parametrize("use", ["access", "refresh"])
def test_no_second_chance_once_the_successor_is_in_use(client, owner, site, paula, use):
    b = Browser(paula)
    first = b.connect(site)
    second = b.refresh(site, first["refresh_token"]).json()
    if use == "access":
        assert names(client, second["access_token"]) == READ
    else:
        assert b.refresh(site, second["refresh_token"]).status_code == 200
    stolen(client, owner, b, site, paula, first["refresh_token"])


@pytest.mark.parametrize(("age", "fine"), [(28, True), (31, False)])
def test_the_second_chance_lasts_30_seconds(client, owner, site, paula, age, fine):
    b = Browser(paula)
    first = b.connect(site)
    second = b.refresh(site, first["refresh_token"]).json()
    update(owner, "UPDATE oauth_token SET used_at = used_at - make_interval(secs => :s) WHERE token_hash = :h", s=age,
           h=token_hash(first["refresh_token"]))
    if fine:
        assert b.refresh(site, first["refresh_token"]).status_code == 200
    else:
        stolen(client, owner, b, site, paula, first["refresh_token"])
        assert problem(post(client, second["access_token"], "tools/list")) == (401, "token_revoked")


@pytest.mark.parametrize("which", ["first", "replaced"])
def test_only_one_second_chance(client, owner, site, paula, which):
    """Dieb und Assistent erneuern beide in der Frist: Wer das ersetzte Token noch vorlegt, verrät es."""
    b = Browser(paula)
    first = b.connect(site)
    replaced = b.refresh(site, first["refresh_token"]).json()
    second = b.refresh(site, first["refresh_token"]).json()
    stolen(client, owner, b, site, paula, {"first": first, "replaced": replaced}[which]["refresh_token"])
    assert problem(post(client, second["access_token"], "tools/list")) == (401, "token_revoked")


@pytest.mark.parametrize(("n", "want"), [(2, [200, 200]), (4, [200, 200, 400, 400])])
def test_refreshing_at_the_same_time(client, owner, site, paula, n, want):
    b = Browser(paula)
    raw = b.connect(site)["refresh_token"]
    with ThreadPoolExecutor(n) as pool:
        got = list(pool.map(lambda _: b.refresh(site, raw), range(n)))
    assert sorted(r.status_code for r in got) == want
    works = [post(client, r.json()["access_token"], "tools/list").status_code for r in got if r.status_code == 200]
    assert sorted(works) == ([200, 401] if n == 2 else [401, 401])
    assert connection(owner, paula)[0].revoked_reason == (None if n == 2 else "token_reuse")


def test_using_the_access_while_it_is_replaced(client, owner, api_engine, site, paula):
    b = Browser(paula)
    first = b.connect(site)
    lost = b.refresh(site, first["refresh_token"]).json()
    with ThreadPoolExecutor(1) as pool:
        with api_engine.begin() as c:
            again = c.execute(text("SELECT state FROM cf_oauth_refresh(:h, :c, :r, :a, :n, '1h', '1h')"),
                              {"h": token_hash(first["refresh_token"]), "c": site.id, "r": RESOURCE,
                               "a": first["access_token"] + "a", "n": first["access_token"] + "r"}).scalar_one()
            using = pool.submit(post, client, lost["access_token"], "tools/list")
            time.sleep(1)
            assert again == "ok" and not using.done()
        assert problem(using.result(20)) == (401, "invalid_token")


def test_a_refresh_token_belongs_to_its_program(client, site, paula):
    other = document(site, "/anderes.json")
    b = Browser(paula)
    t = b.connect(site)
    assert error(b.refresh(site, t["refresh_token"], client_id=other)) == (400, "invalid_grant")
    assert error(b.refresh(site, t["access_token"])) == (400, "invalid_grant")
    assert problem(post(client, t["refresh_token"], "tools/list")) == (401, "invalid_token")
    assert names(client, t["access_token"]) == READ
    assert b.refresh(site, t["refresh_token"]).status_code == 200  # niemand anders kann sie beenden


def test_token_endpoint_speaks_oauth(site, config):
    b = Browser(None)
    assert error(b.token(grant_type="password", client_id=site.id)) == (400, "unsupported_grant_type")
    assert error(b.token(client_id=site.id)) == (400, "invalid_request")
    assert error(b.token(grant_type="refresh_token", client_id="x")) == (400, "invalid_client")
    r = b.http.post(oauth.TOKEN, content="grant_type=refresh_token&grant_type=refresh_token")
    assert error(r) == (400, "invalid_request")
    assert error(b.http.post(oauth.TOKEN, content="x=" + "y" * 9000)) == (400, "invalid_request")
    config(assistants=[])
    assert error(b.refresh(site, "cfr_x")) == (400, "invalid_grant")
    assert b.http.get(oauth.TOKEN).status_code == 405


# ---------------------------------------------------------------- Gilt nirgends sonst


def test_tokens_work_only_at_mcp(client, site):
    t = Browser(ADA).connect(site, RIGHTS)
    assert "publish_news" in names(client, t["access_token"])
    for kind in ("access_token", "refresh_token"):
        refused_elsewhere(client, t[kind], but=lambda p: p == "/mcp")
    r = client.get("/api/v1/personal/my_agenda", headers={"Authorization": f"Bearer {t['access_token']}"})
    assert (r.status_code, r.json()["code"]) == (401, "unauthenticated")
    r = client.get("/api/v1/me", headers={"Cookie": f"{auth.SESSION_COOKIE}={t['access_token']}"})
    assert r.status_code == 401


def test_the_api_reads_no_tokens(api_engine, site, paula):
    Browser(paula).connect(site)
    for sql in ("SELECT * FROM oauth_token", "SELECT * FROM oauth_code", "SELECT resource FROM oauth_connection",
                "UPDATE oauth_connection SET rights = '{read,write}'", "SELECT cf_oauth_alive(gen_random_uuid())",
                "INSERT INTO oauth_token VALUES ('x', gen_random_uuid(), 'access', now())"):
        with api_engine.connect() as c, pytest.raises(DBAPIError, match="permission denied"):
            c.execute(text(sql))
    for who, n in ((paula, 1), (MIA, 0), (ADA, 1)):
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            assert c.execute(text("SELECT count(*) FROM oauth_connection WHERE member_id = :m"),
                             {"m": paula}).scalar() == n
    with api_engine.connect() as c, pytest.raises(DBAPIError, match="row-level security"):
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        c.execute(text("""INSERT INTO oauth_code (id, code_hash, member_id, client_id, client_name, redirect_uri,
                                                  redirect_host, challenge, resource, rights, expires_at)
                          VALUES (gen_random_uuid(), 'x', :m, 'x', 'x', 'x', 'x', 'x', 'x', '{read}', now())"""),
                  {"m": paula})


# ---------------------------------------------------------------- Ende und Pause


@pytest.mark.parametrize(("change", "back_", "reason"), [
    ("status = 'inactive'", "status = 'active'", "member_inactive"),
    ("app_blocked_at = now()", "app_blocked_at = NULL", "app_blocked"),
    ("app_deletion_at = now()", "app_deletion_at = NULL", "app_deletion")])
def test_leaving_block_and_deletion_end_it_for_good(client, owner, site, paula, change, back_, reason):
    b = Browser(paula)
    t, codes = b.connect(site), [b.code(site), b.code(site)]
    update(owner, f"UPDATE member SET {change} WHERE id = :m", m=paula)
    for code in codes:  # sofort, und auch nach der Rückkehr
        assert problem(post(client, t["access_token"], "tools/list")) == (401, "token_revoked")
        assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")
        assert error(b.redeem(site, code)) == (400, "invalid_grant")
        update(owner, f"UPDATE member SET {back_} WHERE id = :m", m=paula)
    assert [c.revoked_reason for c in connection(owner, paula)] == [reason]


@pytest.mark.parametrize("change", ["status = 'inactive'", "app_blocked_at = now()", "app_deletion_at = now()"])
def test_the_person_counts_at_every_request(client, owner, site, paula, change):
    """Zweite Sperre: Auch eine Verbindung, die der Trigger verpasst hätte, öffnet nichts."""
    b = Browser(paula)
    t = b.connect(site)
    update(owner, f"UPDATE member SET {change} WHERE id = :m", m=paula)
    update(owner, "UPDATE oauth_connection SET revoked_at = NULL, revoked_reason = NULL WHERE member_id = :m", m=paula)
    assert problem(post(client, t["access_token"], "tools/list")) == (401, "token_revoked")
    assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")


def test_only_hashes_are_stored(owner, site, paula):
    b = Browser(paula)
    code = b.code(site)
    first = b.redeem(site, code).json()
    second = b.refresh(site, first["refresh_token"]).json()
    raw = [code, *(t[k] for t in (first, second) for k in ("access_token", "refresh_token"))]
    stored = "".join(q(owner, f"SELECT coalesce(string_agg(t::text, ''), '') AS s FROM {table} t")[0].s
                     for table in ("oauth_code", "oauth_token", "oauth_connection", "audit_log", "notification"))
    assert [token_hash(r) in stored for r in raw] == [True] * 5
    assert not any(r in stored or r[4:] in stored for r in raw)


def test_leaving_while_the_code_is_redeemed(owner, api_engine, site, paula):
    code = Browser(paula).code(site)
    take = "SELECT code_id FROM cf_oauth_take_code(:h)"
    connect = "SELECT * FROM cf_oauth_connect(:c, :i, 'a', 'r', '1h', '1h', 10)"
    with api_engine.begin() as c:
        cid = c.execute(text(take), {"h": token_hash(code)}).scalar_one()
    update(owner, "UPDATE member SET status = 'inactive' WHERE id = :m", m=paula)
    with api_engine.begin() as c:
        assert c.execute(text(connect), {"c": cid, "i": uuid7()}).all() == []
    assert connection(owner, paula) == []


def test_ending_all_sessions_ends_the_connections(client, owner, api_engine, site, paula):
    """Verlorenes Gerät: auch ein Code, den der Assistent noch nicht eingelöst hat"""
    b = Browser(paula)
    t, code = b.connect(site), b.code(site)
    listed = client.get("/api/v1/admin/members", params={"q": str(paula)[-8:]}, headers=headers(ADA)).json()["members"]
    assert [x["assistants"] for x in listed if x["id"] == str(paula)] == [1]
    out = ok(cmd(client, ADA, "member.end_sessions", {"member_id": str(paula)}))
    assert out["assistants"] == 1
    assert problem(post(client, t["access_token"], "tools/list")) == (401, "token_revoked")
    assert error(b.redeem(site, code)) == (400, "invalid_grant")
    assert [c.revoked_reason for c in connection(owner, paula)] == ["club_admin"]
    with pytest.raises(DBAPIError, match="nur Vereins-Admins"), api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(paula)})
        c.execute(text("SELECT cf_oauth_end(:m)"), {"m": paula})


ENDS = {"club_admin": None,  # „Alle Sitzungen beenden“
        "member_inactive": "UPDATE member SET status = 'inactive' WHERE id = :m",
        "app_blocked": "UPDATE member SET app_blocked_at = now() WHERE id = :m",
        "app_deletion": "UPDATE member SET app_deletion_at = now() WHERE id = :m"}
STEPS = {"code": "INSERT INTO oauth_code", "connect": "cf_oauth_connect(", "refresh": "cf_oauth_refresh("}


def end_account(owner, paula, reason: str, before_commit=lambda: None) -> None:
    with owner.begin() as c:
        if ENDS[reason]:
            c.execute(text(ENDS[reason]), {"m": paula})
        else:
            c.execute(text("SELECT set_config('app.member_id', :a, true)"), {"a": str(ADA)})
            club_admin.member_end_sessions(c, ADA, club_admin.EndSessions(member_id=paula))
        before_commit()


def prepared(site, paula, step: str):
    """Alles bis vor den Schritt; zurück kommt der Schritt selbst"""
    b = Browser(paula)
    if step == "code":
        page = b.ask(site)
        return lambda: b.decide(page)
    if step == "connect":
        code = b.code(site)
        return lambda: b.redeem(site, code)
    raw = b.connect(site)["refresh_token"]
    return lambda: b.refresh(site, raw)


@pytest.mark.parametrize("reason", ENDS)
@pytest.mark.parametrize("step", STEPS)
def test_what_is_made_at_the_same_time_ends_too(client, owner, site, paula, step, reason):
    """Der Schritt ist getan, aber noch nicht festgeschrieben: Wer den Zugang beendet, wartet darauf."""
    run = prepared(site, paula, step)
    made, go_on = threading.Event(), threading.Event()

    def hold(conn, cursor, statement, *a) -> None:
        if STEPS[step] in statement:
            made.set()
            assert go_on.wait(20)

    event.listen(db.engine, "after_cursor_execute", hold)
    try:
        with ThreadPoolExecutor(2) as pool:
            doing = pool.submit(run)
            assert made.wait(20)
            ending = pool.submit(end_account, owner, paula, reason)
            time.sleep(0.7)
            waits = not ending.done()
            go_on.set()
            r = doing.result(20)
            ending.result(20)
    finally:
        go_on.set()
        event.remove(db.engine, "after_cursor_execute", hold)
    assert waits
    if step == "code":
        code = back(r)["code"]
        assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula) == []
        assert error(Browser(None).redeem(site, code)) == (400, "invalid_grant")
    else:
        assert r.status_code == 200
        assert problem(post(client, r.json()["access_token"], "tools/list")) == (401, "token_revoked")
        assert error(Browser(None).refresh(site, r.json()["refresh_token"])) == (400, "invalid_grant")
    assert [c.revoked_reason for c in connection(owner, paula)] == ([] if step == "code" else [reason])


@pytest.mark.parametrize("reason", ENDS)
@pytest.mark.parametrize("step", STEPS)
def test_nothing_is_made_while_the_account_is_ending(owner, site, paula, step, reason):
    run = prepared(site, paula, step)
    with ThreadPoolExecutor(1) as pool:
        doing = []

        def start() -> None:
            doing.append(pool.submit(run))
            time.sleep(0.7)
            assert not doing[0].done()

        end_account(owner, paula, reason, start)
        r = doing[0].result(20)
    if step == "code":
        stays(r, 403, "nicht mehr gültig")
    else:
        assert error(r) == (400, "invalid_grant")
    assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m AND used_at IS NULL", m=paula) == []
    assert [c.revoked_reason for c in connection(owner, paula)] == ([reason] if step == "refresh" else [])


def test_disconnecting(client, owner, site, paula):
    b = Browser(paula)
    mine, theirs = b.connect(site), b.connect(site)
    one, two = connection(owner, paula)
    listed = app(client, paula, "GET", ME).json()
    assert listed["mcp_url"] == RESOURCE and {c["id"] for c in listed["connections"]} == {str(one.id), str(two.id)}
    assert set(listed["connections"][0]) == {"id", "name", "host", "rights", "created_at", "last_used_at"}
    assert listed["connections"][0]["host"] == "127.0.0.1"
    assert app(client, MIA, "DELETE", f"{ME}/connections/{one.id}").status_code == 404
    assert app(client, MIA, "DELETE", f"{ADMIN}/connections/{one.id}").status_code == 403
    assert names(client, mine["access_token"]) == READ
    for _ in range(2):
        assert app(client, paula, "DELETE", f"{ME}/connections/{one.id}").status_code == 204
    assert problem(post(client, mine["access_token"], "tools/list")) == (401, "token_revoked")
    assert error(b.refresh(site, mine["refresh_token"])) == (400, "invalid_grant")
    row = next(c for c in app(client, ADA, "GET", ADMIN).json()["connections"] if c["id"] == str(two.id))
    assert set(row) == {"id", "name", "host", "back", "local", "member_id", "member", "last_used_at"}
    assert row["member"] == "Paula oauth"
    assert app(client, ADA, "DELETE", f"{ADMIN}/connections/{two.id}").status_code == 204
    assert app(client, ADA, "DELETE", f"{ADMIN}/connections/{uuid7()}").status_code == 404
    assert problem(post(client, theirs["access_token"], "tools/list")) == (401, "token_revoked")
    assert [c.revoked_reason for c in connection(owner, paula)] == ["self", "club_admin"]
    assert app(client, paula, "GET", ME).json()["connections"] == []
    log = q(owner, "SELECT action, actor_id FROM audit_log WHERE target_id = :i ORDER BY at", i=two.id)
    assert log == [("assistant.connect", paula), ("assistant.disconnect", ADA)]


def test_a_removed_redirect_server_counts_everywhere(client, site, config, paula):
    """Der Assistent selbst bleibt zugelassen, nur der Server, an den es zurückgeht, nicht mehr"""
    b = Browser(paula)
    t, code, page = b.connect(site), b.code(site), b.ask(site)
    config(assistants=["127.0.0.1"])  # an der Verwaltung vorbei: Nichts davon ist beendet
    stays(b.ask(site), 400, "Verbindung abgelehnt")
    stays(b.decide(page), 400, "Verbindung abgelehnt")
    stays(b.decide(page, decision="deny"), 400, "Verbindung abgelehnt")
    assert error(b.redeem(site, code)) == (400, "unauthorized_client")
    assert problem(post(client, t["access_token"], "tools/list")) == (403, "assistant_not_allowed")
    assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")


def test_a_redirect_server_removed_while_someone_consents(owner, site, paula):
    b = Browser(paula)
    page = b.ask(site)
    with ThreadPoolExecutor(1) as pool:
        with owner.begin() as c:
            club_config.lock_assistants(c, shared=False)
            waits = pool.submit(b.decide, page)
            time.sleep(1)
            assert not waits.done()
            c.execute(text("""UPDATE club_setting SET value = '{"assistants": ["127.0.0.1"]}'
                              WHERE key = 'personal_api'"""))
        stays(waits.result(10), 400, "Verbindung abgelehnt")


def test_both_rules_agree(owner):
    """`_check_allowed` lässt zu, `cf_oauth_listed` beendet"""
    hosts = ["a.example.org", "b.example.org", "localhost", "127.0.0.1", "::1"]
    for listed in ([], ["a.example.org"], ["a.example.org", "b.example.org"], ["b.example.org", "localhost"]):
        for local in (False, True):
            cfg = {"personal_api": {"assistants": listed, "local_assistants": local}}
            for host in hosts[:3]:
                for back_ in hosts:
                    try:
                        oauth._check_allowed(cfg, host, back_)
                        mine = True
                    except oauth.Refused:
                        mine = False
                    theirs = q(owner, "SELECT cf_oauth_listed(:c, :b, :h, :l)", c=f"https://{host}/c.json", b=back_,
                               h=listed, l=local)[0][0]
                    assert mine is theirs, (listed, local, host, back_)


def test_switches_only_pause(client, site, config, paula):
    b = Browser(paula)
    t = b.connect(site)
    config(mcp=False)
    assert problem(post(client, t["access_token"], "tools/list"))[0] == 403
    config()
    assert names(client, t["access_token"]) == READ and b.refresh(site, t["refresh_token"]).status_code == 200


LISTED = ["claude.ai", "bleibt.example.org"]


@pytest.fixture
def linked(owner, paula):
    """Verbindungen ohne Ablauf durch die Anmeldeseite: (Server des Assistenten, Rückleitung) → ID"""
    def run(*pairs: tuple[str, str]) -> dict[tuple[str, str], UUID]:
        out = {pair: uuid7() for pair in pairs}
        for (host, back_), i in out.items():
            update(owner, """INSERT INTO oauth_connection (id, member_id, client_id, client_name, redirect_host, rights,
                                                           resource, expires_at)
                             VALUES (:i, :m, :c, 'Testassistent', :b, '{read}', :r, now() + interval '1 day')""",
                   i=i, m=paula, c=f"https://{host}/client.json", b=back_, r=RESOURCE)
        return out
    return run


def ended(owner, paula) -> set[UUID]:
    rows = connection(owner, paula)
    assert {c.revoked_reason for c in rows} <= {None, "not_allowed"}
    return {c.id for c in rows if c.revoked_at}


def test_what_the_club_no_longer_allows_ends_for_good(client, owner, config, paula, linked):
    config(assistants=LISTED, local_assistants=True)
    c = linked(("claude.ai", "claude.ai"), ("claude.ai", "localhost"), ("claude.ai", "::1"),
               ("claude.ai", "bleibt.example.org"), ("bleibt.example.org", "bleibt.example.org"))
    ids = list(c.values())
    listed = [x for x in app(client, ADA, "GET", ADMIN).json()["connections"] if x["member_id"] == str(paula)]
    assert {(x["host"], x["back"], x["local"]) for x in listed} == {
        (host, back_, back_ in oauth.LOCAL_HOSTS) for host, back_ in c}

    def save(**value) -> None:
        ok(cmd(client, ADA, "config.set", {"key": "personal_api", "value": value}))

    save(assistants=LISTED, local_assistants=True, mcp=False)  # der Schalter für alle Assistenten pausiert nur
    save(assistants=[*LISTED, "neu.example.org"], local_assistants=True)
    assert ended(owner, paula) == set()
    save(assistants=LISTED)
    assert ended(owner, paula) == {ids[1], ids[2]}
    save(assistants=["claude.ai"], local_assistants=True)
    assert ended(owner, paula) == {ids[1], ids[2], ids[3], ids[4]}
    save(assistants=LISTED, local_assistants=True)  # wieder zugelassen: Es bleibt beendet
    assert len(ended(owner, paula)) == 4
    said = q(owner, "SELECT after FROM audit_log WHERE action = 'assistant.end_unlisted' AND actor_id = :a "
                    "ORDER BY at DESC, id DESC LIMIT 2", a=ADA)
    assert [s.after for s in said] == [{"connections": 2}, {"connections": 2}]


def test_resetting_the_setting_ends_them_too(client, owner, config, paula, linked):
    config(assistants=LISTED, local_assistants=True)
    c = linked(("claude.ai", "claude.ai"), ("claude.ai", "127.0.0.1"), ("bleibt.example.org", "bleibt.example.org"))
    ok(cmd(client, ADA, "config.unset", {"key": "personal_api"}))
    assert ended(owner, paula) == set(list(c.values())[1:])


def test_an_open_code_ends_with_its_provider(client, owner, site, config, paula):
    b = Browser(paula)
    t, code = b.connect(site), b.code(site)
    ok(cmd(client, ADA, "config.set", {"key": "personal_api", "value": {"assistants": ["claude.ai"]}}))
    # `invalid_grant` heißt für Claude: neu verbinden
    assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")
    config()  # sofort wieder zugelassen
    assert problem(post(client, t["access_token"], "tools/list")) == (401, "token_revoked")
    assert error(b.refresh(site, t["refresh_token"])) == (400, "invalid_grant")
    assert error(b.redeem(site, code)) == (400, "invalid_grant")


def test_removing_a_provider_while_a_code_is_redeemed(owner, site, config, paula):
    """Die Verbindung entsteht erst nach der Änderung: Das Beenden hätte sie nicht gesehen."""
    b = Browser(paula)
    code = b.code(site)
    with ThreadPoolExecutor(1) as pool:
        with owner.begin() as c:
            club_config.lock_assistants(c, shared=False)
            waits = pool.submit(b.redeem, site, code)
            time.sleep(1)
            assert not waits.done()
            c.execute(text("""UPDATE club_setting SET value = '{"assistants": ["claude.ai"]}'
                              WHERE key = 'personal_api'"""))
        assert error(waits.result(10)) == (400, "unauthorized_client")
    assert connection(owner, paula) == []


def test_removing_a_provider_while_someone_consents(owner, site, paula):
    b = Browser(paula)
    page = b.ask(site)
    with ThreadPoolExecutor(1) as pool:
        with owner.begin() as c:
            club_config.lock_assistants(c, shared=False)
            waits = pool.submit(b.decide, page)
            time.sleep(1)
            assert not waits.done()
            c.execute(text("""UPDATE club_setting SET value = '{"assistants": ["claude.ai"]}'
                              WHERE key = 'personal_api'"""))
        stays(waits.result(10), 403, "nicht zugelassen")
    assert q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula) == []


def test_only_admins_end_connections(api_engine, paula):
    with pytest.raises(DBAPIError, match="nur Vereins-Admins"), api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(paula)})
        c.execute(text("SELECT cf_oauth_end_unlisted('{}', false)"))


# ---------------------------------------------------------------- Frische Anmeldung


OLD = {"session": "created_at = now() - interval '11 minutes'",
       "provider": "idp_auth_at = now() - interval '11 minutes'"}


@pytest.mark.parametrize("old", OLD.values(), ids=OLD)
def test_consent_needs_a_fresh_login(owner, site, paula, old):
    b = Browser(paula)
    page = b.ask(site, state="s & ü")
    update(owner, f"UPDATE session SET {old} WHERE member_id = :m", m=paula)
    site.hits.clear()
    asked, decided = b.ask(site, state="s & ü"), b.decide(page)
    assert site.hits == [] and q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula) == []
    for r in (asked, decided):  # beim Öffnen und beim Zustimmen
        assert (r.status_code, r.headers["location"]) == (303, "/login?next=/api/v1/oauth/authorize")
        pending = r.headers["set-cookie"].split(";")[0]
        # neue Sitzung, dieselbe Anfrage, wieder ganz geprüft
        new = Browser(paula)
        new.cookie = {"Cookie": f"{new.cookie['Cookie']}; {pending}"}
        r = new.http.get(oauth.AUTHORIZE, headers=new.cookie)
        got = back(new.decide(new.http.get(r.headers["location"], headers=new.cookie)))
        assert got["state"] == "s & ü" and new.redeem(site, got["code"]).status_code == 200
    # Ablehnen geht immer
    assert back(b.decide(page, decision="deny"))["error"] == "access_denied"


def test_the_waiting_request_is_checked_like_any_other(site, paula):
    good = dict(response_type="code", client_id=site.id, state="s", code_challenge=CHALLENGE,
                code_challenge_method="S256", resource=RESOURCE)
    for change, status in (({"redirect_uri": "https://boese.example.org/x"}, 400),
                           ({"redirect_uri": CALLBACK, "client_id": "https://boese.example.org/c"}, 403)):
        b = Browser(paula)
        value = base64.urlsafe_b64encode(urlencode({**good, **change}).encode()).decode().rstrip("=")
        b.cookie = {"Cookie": f"{b.cookie['Cookie']}; {oauth.PENDING}={value}"}
        r = b.http.get(oauth.AUTHORIZE, headers=b.cookie)
        r = b.http.get(r.headers["location"], headers=b.cookie)
        assert r.status_code == status and "location" not in r.headers


def test_retention(owner, site, paula):
    b = Browser(paula)
    for _ in range(3):
        b.connect(site)
    old, recent, live = connection(owner, paula)
    with owner.connect() as c:
        tx = c.begin()
        for cid, days in ((old.id, 91), (recent.id, 89)):
            c.execute(text("UPDATE oauth_connection SET revoked_reason = 'self', revoked_at = now() - "
                           "make_interval(days => :d) WHERE id = :i"), {"d": days, "i": cid})
        c.execute(text("UPDATE oauth_token SET expires_at = now() - interval '1 minute' WHERE kind = 'access' "
                       "AND connection_id = :i"), {"i": live.id})
        c.execute(text("UPDATE oauth_token SET used_at = now() WHERE kind = 'refresh' AND connection_id = :i"),
                  {"i": live.id})
        c.execute(text("UPDATE oauth_code SET expires_at = now() - interval '2 days' WHERE member_id = :m"),
                  {"m": paula})
        lifecycle.retention(c)
        left = set(c.execute(text("SELECT id FROM oauth_connection WHERE member_id = :m"), {"m": paula}).scalars())
        # das verbrauchte Erneuerungstoken bleibt, sonst fiele ein zweiter Gebrauch nicht auf
        kinds = c.execute(text("SELECT kind FROM oauth_token WHERE connection_id = :i"), {"i": live.id}).scalars().all()
        codes = c.execute(text("SELECT count(*) FROM oauth_code WHERE member_id = :m"), {"m": paula}).scalar()
        tx.rollback()
    assert left == {recent.id, live.id} and kinds == ["refresh"] and codes == 0


# ---------------------------------------------------------------- Grenzen, Nachricht, Änderungen


def test_the_minute_counts_per_connection(client, owner, site, paula):
    b = Browser(paula)
    t = b.connect(site)
    assert names(client, t["access_token"]) == READ
    update(owner, "UPDATE oauth_connection SET rate_count = :n WHERE member_id = :m", n=PER_MINUTE, m=paula)
    r = post(client, t["access_token"], "tools/list")
    assert problem(r) == (429, "rate_limited") and int(r.headers["retry-after"]) > 0
    fresh = b.refresh(site, t["refresh_token"]).json()["access_token"]  # hilft nicht darüber hinweg
    assert problem(post(client, fresh, "tools/list")) == (429, "rate_limited")


def few(monkeypatch, kind: str, n: int) -> None:
    monkeypatch.setitem(oauth.over_limit.__globals__["LIMITS"], kind, [(timedelta(minutes=15), n)])


def test_limits(site, paula, monkeypatch):
    b = Browser(paula)
    few(monkeypatch, "oauth_refresh", 1)
    t = b.connect(site)
    t = b.refresh(site, t["refresh_token"]).json()
    r = b.refresh(site, t["refresh_token"])
    assert error(r) == (429, "temporarily_unavailable") and int(r.headers["retry-after"]) > 0
    few(monkeypatch, "oauth_refresh", 10)
    assert b.refresh(site, t["refresh_token"]).status_code == 200  # das Token hat die Ablehnung überstanden
    few(monkeypatch, "oauth_authorize", 1)
    site.hits.clear()
    oauth._cache.clear()
    stays(b.ask(site), 429, "Zu viele Versuche")
    assert site.hits == []
    assert Browser(MIA).ask(site).status_code == 200
    few(monkeypatch, "oauth_denied", 2)
    got = [b.refresh(site, "cfr_geraten").status_code for _ in range(4)]
    assert got == [400, 400, 429, 429]


def test_wrong_guesses_do_not_stop_the_others(owner, site, paula, monkeypatch):
    """Hinter der Adresse eines Anbieters stehen viele Personen"""
    b = Browser(paula)
    t, code = b.connect(site), b.code(site)
    few(monkeypatch, "oauth_denied", 2)
    assert [b.redeem(site, "geraten").status_code for _ in range(5)] == [400, 400, 429, 429, 429]
    assert b.refresh(site, t["refresh_token"]).status_code == 200
    assert b.redeem(site, code).status_code == 200
    r = b.token(grant_type="password")
    assert error(r) == (429, "temporarily_unavailable") and int(r.headers["retry-after"]) > 0
    # Gebremstes schreibt nichts mehr
    assert q(owner, "SELECT count(*) FROM login_attempt WHERE kind = 'oauth_denied'") == [(2,)]


def test_who_was_connected_always_learns_that_it_is_over(client, owner, site, paula, monkeypatch):
    """Andere hinter derselben Adresse haben die Grenze gefüllt: Bei 429 bliebe der Assistent dabei, statt zum
    Neuverbinden aufzufordern. Wer nur rät, erfährt weiterhin nichts."""
    b = Browser(paula)
    code = b.code(site)
    t, other, unused = b.redeem(site, code).json(), b.connect(site), b.code(site)
    ok(cmd(client, ADA, "member.end_sessions", {"member_id": str(paula)}))
    few(monkeypatch, "oauth_denied", 1)
    guesses = [lambda: b.redeem(site, "geraten"), lambda: b.refresh(site, "cfr_geraten"),
               lambda: b.redeem(site, unused),  # mit den Sitzungen gelöscht, also unbekannt
               lambda: b.refresh(site, t["access_token"]),  # kein Erneuerungstoken
               lambda: b.refresh(site, t["refresh_token"], client_id=site.id + "x")]  # echt, aber fremd: wie geraten
    assert error(guesses[0]()) == (400, "invalid_grant")
    for _ in range(2):
        assert [error(g()) for g in guesses] == [(429, "temporarily_unavailable")] * len(guesses)
        assert error(b.redeem(site, code)) == (400, "invalid_grant")
        for raw in (t["refresh_token"], other["refresh_token"]):
            assert error(b.refresh(site, raw)) == (400, "invalid_grant")
    assert q(owner, "SELECT count(*) FROM login_attempt WHERE kind = 'oauth_denied'") == [(1,)]


def test_removing_the_server_is_told_despite_the_limit(client, owner, site, config, paula, monkeypatch):
    b = Browser(paula)
    code = b.code(site)
    t = b.redeem(site, code).json()
    ok(cmd(client, ADA, "config.set", {"key": "personal_api", "value": {"assistants": ["claude.ai"]}}))
    few(monkeypatch, "oauth_denied", 2)
    # solange nichts gebremst ist, klingt Geratenes wie vorher
    assert error(b.redeem(site, "geraten")) == (400, "unauthorized_client")
    assert error(b.refresh(site, "cfr_geraten")) == (400, "invalid_grant")
    assert error(b.redeem(site, "geraten")) == error(b.refresh(site, "cfr_geraten")) == (429, "temporarily_unavailable")
    assert error(b.refresh(site, t["refresh_token"])) == error(b.redeem(site, code)) == (400, "invalid_grant")


@pytest.mark.parametrize("bad", ["\x00", "\x1f", "\x7f", "\n", "ü", "\ud7ff", "\uffff", "%00", "'"])
def test_strange_characters_are_no_server_error(site, paula, bad):
    b = Browser(paula)
    t = b.connect(site)
    code = b.code(site)
    for field in ("grant_type", "client_id", "code", "redirect_uri", "code_verifier", "resource", "sonst"):
        r = b.token(**{"grant_type": "authorization_code", "code": code + "x", "client_id": site.id,
                       "redirect_uri": CALLBACK, "code_verifier": VERIFIER, "resource": RESOURCE, field: site.id + bad})
        assert r.status_code == 400, (field, r.text)
    for field in ("client_id", "refresh_token", "resource"):
        r = b.token(**{"grant_type": "refresh_token", "refresh_token": t["refresh_token"] + "x", "client_id": site.id,
                       field: site.id + bad})
        assert r.status_code == 400, (field, r.text)
    for field in ("response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method",
                  "resource", "scope", "sonst"):
        r = b.ask(site, **{field: site.id + bad})
        assert r.status_code < 500 or (field, r.status_code) == ("client_id", 502), (field, r.status_code)
    page = b.ask(site)
    for form in ({"sealed": bad}, {"rights": (bad,)}, {"decision": bad}):
        assert b.decide(page, **form).status_code < 500
    document(site, client_name=f"Test{bad}")
    oauth._cache.clear()
    assert b.ask(site).status_code in (200, 502)
    assert b.refresh(site, t["refresh_token"]).status_code == 200


def more(owner, paula, n: int) -> None:
    update(owner, """INSERT INTO oauth_connection (id, member_id, client_id, client_name, redirect_host, rights,
                                                   resource, expires_at)
                     SELECT gen_random_uuid(), member_id, client_id, client_name, redirect_host, rights, resource,
                            expires_at FROM (SELECT * FROM oauth_connection WHERE member_id = :m LIMIT 1) c,
                            generate_series(1, :n)""", m=paula, n=n)


def test_a_consent_page_connects_once(owner, site, paula):
    b = Browser(paula)
    page = b.ask(site)
    codes = {back(b.decide(page))["code"] for _ in range(3)}  # Doppelklick: derselbe Code
    assert len(codes) == 1 and len(q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m", m=paula)) == 1
    stays(b.decide(page, ("read", "write")), 409, "nur einmal")
    assert b.redeem(site, codes.pop()).status_code == 200
    stays(b.decide(page), 409, "nur einmal")
    # auch wenn die Seite mit einem Hinweis wiederkam
    page = b.ask(site)
    again = b.decide(page, ())
    assert again.status_code == 422
    assert back(b.decide(again))["code"] == back(b.decide(page))["code"]


def test_open_codes_count_too(owner, site, paula):
    b = Browser(paula)
    b.connect(site)
    more(owner, paula, 7)
    pages = [b.ask(site) for _ in range(4)]
    codes = [back(b.decide(p))["code"] for p in pages[:2]]
    stays(b.decide(pages[2]), 409, "Zu viele Verbindungen")
    assert [b.redeem(site, c).status_code for c in codes] == [200, 200]
    stays(b.decide(pages[2]), 409, "Zu viele Verbindungen")
    assert len(connection(owner, paula)) == 10


def test_the_tenth_connection_at_the_same_time(owner, api_engine, site, paula):
    """Zwei Codes sind angenommen, aber nur noch ein Platz ist frei"""
    b = Browser(paula)
    b.connect(site)
    codes = [b.code(site), b.code(site)]
    more(owner, paula, 8)
    connect = "SELECT * FROM cf_oauth_connect(:c, :i, :a, :r, '1h', '1h', 10)"

    def values(code: str) -> dict:
        with api_engine.begin() as c:
            cid = c.execute(text("SELECT code_id FROM cf_oauth_take_code(:h)"), {"h": token_hash(code)}).scalar_one()
        return {"c": cid, "i": uuid7(), "a": code + "a", "r": code + "r"}

    def second(v: dict) -> list:
        with api_engine.begin() as c:
            return c.execute(text(connect), v).all()

    one, two = map(values, codes)
    with ThreadPoolExecutor(1) as pool:
        with api_engine.begin() as c:
            assert len(c.execute(text(connect), one).all()) == 1
            waits = pool.submit(second, two)
            time.sleep(1)
            assert not waits.done()
        assert waits.result(20) == []
    assert len(connection(owner, paula)) == 10


@pytest.mark.parametrize("ending", ["cf_oauth_end(:m)", "cf_oauth_end_unlisted('{}', false)"])
def test_two_ways_to_end_do_not_deadlock(owner, site, paula, ending):
    """Ein Dritter hält die Verbindung fest; dahinter stellen sich beide an"""
    b = Browser(paula)
    b.connect(site)
    b.code(site)

    def leave() -> None:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": paula})

    def end() -> None:
        with owner.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :a, true)"), {"a": str(ADA)})
            c.execute(text(f"SELECT {ending}"), {"m": paula} if ":m" in ending else {})

    with ThreadPoolExecutor(2) as pool:
        with owner.begin() as c:
            c.execute(text("SELECT 1 FROM oauth_connection WHERE member_id = :m FOR UPDATE"), {"m": paula})
            first = pool.submit(leave)
            time.sleep(0.7)
            then = pool.submit(end)
            time.sleep(0.7)
            assert not first.done() and not then.done()
        first.result(20)
        then.result(20)
    assert connection(owner, paula)[0].revoked_at and q(owner, "SELECT 1 FROM oauth_code WHERE member_id = :m "
                                                               "AND connection_id IS NULL", m=paula) == []


def test_ten_connections_at_most(owner, site, paula):
    b = Browser(paula)
    b.connect(site)
    more(owner, paula, 9)
    page = b.ask(site)
    stays(b.decide(page), 409, "Zu viele Verbindungen")
    update(owner, """UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'self' WHERE id =
                     (SELECT id FROM oauth_connection WHERE member_id = :m LIMIT 1)""", m=paula)
    assert "code" in back(b.decide(page))


def test_mail_and_bell_for_every_connection(owner, site, paula):
    addr = q(owner, "SELECT email FROM member WHERE id = :m", m=paula)[0][0]
    update(owner, "INSERT INTO notification_pref (id, member_id, event_type, mail) "
                  "VALUES (:i, :m, 'assistant_connected', false)", i=uuid7(), m=paula)  # lässt sich nicht abstellen
    Browser(paula).connect(site)
    wait_dispatched(owner, connection(owner, paula)[0].id)
    msg = mail_to(addr, timeout=40)
    try:
        assert "Testassistent" in msg["Subject"] and "/profile/programs" in msg["Text"]
    finally:
        mailpit("/api/v1/messages", "DELETE", json={"IDs": [msg["ID"]]})
    bell = q(owner, "SELECT title, target_url FROM notification WHERE member_id = :m", m=paula)
    assert bell == [("„Testassistent“ ist mit deinem Konto verbunden", "/profile/programs")]


def test_changes_carry_the_assistant_and_survive_a_refresh(client, owner, site):
    """Vorschau vor dem Erneuern, Bestätigung danach: Zugang ist die Verbindung, nicht das einzelne Token"""
    b = Browser(ADA)
    t = b.connect(site, ("read", "write"))
    title = f"Pytest OAuth {secrets.token_hex(4)}"
    data = {"title": title, "start_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(), "duration_min": 60}

    def call(raw: str, **more) -> dict:
        r = post(client, raw, "tools/call", {"name": "create_event", "arguments": {**data, **more}})
        out = r.json()["result"]
        assert not out.get("isError"), out
        return out["structuredContent"]

    try:
        seen = call(t["access_token"])
        assert seen["done"] is False
        fresh = b.refresh(site, t["refresh_token"]).json()["access_token"]
        done = call(fresh, confirm=seen["confirm"])
        assert done["done"] is True
        cid = str(connection(owner, ADA)[-1].id)
        via = q(owner, "SELECT payload->'via' FROM domain_event WHERE aggregate_id = :e AND payload ? 'via'",
                e=done["event_id"])
        assert via and via[0][0] == {"kind": "oauth", "id": cid, "name": "Testassistent"}
        with owner.connect() as c:
            rows = lifecycle.build_export(c, ADA)["programme-aenderungen.json"]
        assert any(r["assistent"] == "Testassistent" and r["funktion"] == "create_event" for r in rows)
    finally:
        with owner.begin() as c:
            ev = [r[0] for r in c.execute(text("SELECT id FROM event WHERE title = :t"), {"t": title})]
            mine = "(SELECT id FROM occurrence WHERE event_id = ANY(:e))"
            for sql in (f"DELETE FROM commitment WHERE occurrence_id IN {mine}",
                        f"DELETE FROM occurrence_stats WHERE id IN {mine}",
                        "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                        "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                        "DELETE FROM event_rudel WHERE event_id = ANY(:e)", "DELETE FROM event WHERE id = ANY(:e)"):
                c.execute(text(sql), {"e": ev})
            c.execute(text("DELETE FROM personal_change WHERE credential_id IN (SELECT id FROM oauth_connection "
                           "WHERE member_id = :m)"), {"m": ADA})
            c.execute(text("DELETE FROM audit_log WHERE action = 'personal.change' AND after->'via'->>'name' = "
                           "'Testassistent'"))


def test_keys_still_work_at_mcp(client, paula):
    _, key = new_key(client, paula)
    assert names(client, key) == READ


@needs_db
def test_downgrade(empty_db):
    name, dsn = empty_db
    alembic(name, "upgrade", "0062")
    with psycopg.connect(dsn, autocommit=True) as c:
        def state() -> tuple:
            return (c.execute("SELECT to_regclass('oauth_connection') IS NOT NULL").fetchone()[0],
                    c.execute("SELECT count(*) FROM pg_proc WHERE proname LIKE 'cf_oauth%'").fetchone()[0],
                    "oauth" in c.execute("SELECT prosrc FROM pg_proc WHERE proname = 'cf_trg_member_end_keys'")
                    .fetchone()[0])

        assert state() == (True, 10, True)
        alembic(name, "downgrade", "0057")
        assert state() == (False, 0, False)
        alembic(name, "upgrade", "0062")
        assert state() == (True, 10, True)
