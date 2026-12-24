"""Login-Vermittlung mit OIDC-Anbieter (SPEC-anmeldung § 3, § 4.1): Web, App mit Einmal-Code, Regeln, Verknüpfen.

Die Anwendung läuft im Testprozess (TestClient), der Anbieter ist nachgebaut: Discovery, Schlüssel und Token-Endpunkt
sind ersetzt, das ID-Token signiert ein eigener Schlüssel. Datenbank wie im Stack (Eigentümer-Rolle)."""

import base64
import dataclasses
import hashlib
import json
import secrets
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from sqlalchemy import text

from clubforge import login_broker as lb
from clubforge.config import settings
from clubforge.main import app

from .conftest import PERSONAS

MIA, ADA = PERSONAS["mia"], PERSONAS["ada"]
ISSUER = "https://idp.example.org"
PID = "pytest-idp"


@pytest.fixture
def idp(owner, monkeypatch):
    """Ein Anbieter in auth_provider plus nachgebauter Endpunkte. `idp.claims` ergänzt die Angaben im nächsten Token."""
    key = ec.generate_private_key(ec.SECP256R1())
    state = SimpleNamespace(claims={}, nonce=None, sub=f"sub-{secrets.token_hex(4)}")
    with owner.begin() as c:
        c.execute(text("DELETE FROM auth_provider WHERE id = :p"), {"p": PID})
        c.execute(text("""INSERT INTO auth_provider (id, type, template, label, icon, issuer, client_id,
                                                     client_secret_enc, link_by_email, position)
                          VALUES (:p, 'oidc', 'generic', 'Testanbieter', 'key', :i, 'cid', :s, true, 99)"""),
                  {"p": PID, "i": ISSUER, "s": lb.encrypt_secret("geheim")})
    lb.invalidate_cache()
    monkeypatch.setattr(lb, "discovery", lambda _i: {
        "issuer": ISSUER, "authorization_endpoint": f"{ISSUER}/auth", "token_endpoint": f"{ISSUER}/token",
        "jwks_uri": f"{ISSUER}/jwks", "token_endpoint_auth_methods_supported": ["client_secret_post"]})
    monkeypatch.setattr(lb, "jwk_client", lambda _u: SimpleNamespace(
        get_signing_key_from_jwt=lambda _t: SimpleNamespace(key=key.public_key())))

    def token_endpoint(url, data=None, auth=None, timeout=None):
        assert url == f"{ISSUER}/token" and data["client_secret"] == "geheim" and data["code"] == "c-1"
        now = int(time.time())
        claims = {"iss": ISSUER, "aud": "cid", "sub": state.sub, "iat": now, "exp": now + 600,
                  "nonce": state.nonce, "email": state.email, "email_verified": True, **state.claims}
        return SimpleNamespace(status_code=200, json=lambda: {"id_token": jwt.encode(claims, key, algorithm="ES256")},
                               text="")

    monkeypatch.setattr(lb.httpx, "post", token_endpoint)
    with owner.connect() as c:
        state.email = c.execute(text("SELECT email_normalized FROM member_email WHERE member_id = :m ORDER BY priority"
                                     " LIMIT 1"), {"m": MIA}).scalar()
    yield state
    with owner.begin() as c:
        c.execute(text("DELETE FROM auth_provider WHERE id = :p"), {"p": PID})  # nimmt member_identity mit
        c.execute(text("DELETE FROM sync_conflict WHERE key LIKE :k"), {"k": f"{PID}:%"})
    lb.invalidate_cache()


@pytest.fixture
def http():
    return TestClient(app, base_url="https://testserver")


def flow(http, idp, **start) -> object:
    r = http.get(f"/api/v1/auth/oidc/{PID}/start", params=start, follow_redirects=False)
    assert r.status_code == 302, r.text
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert r.headers["location"].startswith(f"{ISSUER}/auth?")
    assert q["client_id"] == ["cid"] and q["code_challenge_method"] == ["S256"]
    assert q["redirect_uri"] == [f"{settings.public_url}/api/v1/auth/oidc/{PID}/callback"]
    idp.nonce = q["nonce"][0]
    return http.get(f"/api/v1/auth/oidc/{PID}/callback", params={"code": "c-1", "state": q["state"][0]},
                    follow_redirects=False)


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    return verifier, base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


@pytest.mark.parametrize("own,start,sent", [
    ({}, {}, None), ({}, {"fresh": "1"}, "login"), ({"prompt": "select_account"}, {"fresh": "1"}, "select_account"),
    ({"prompt": "select_account"}, {}, "select_account")])
def test_a_fresh_login_asks_the_provider_to_prompt(http, idp, owner, own, start, sent):
    with owner.begin() as c:
        c.execute(text("UPDATE auth_provider SET extra_params = CAST(:x AS jsonb) WHERE id = :p"),
                  {"x": json.dumps(own), "p": PID})
    lb.invalidate_cache()
    r = http.get(f"/api/v1/auth/oidc/{PID}/start", params=start, follow_redirects=False)
    assert parse_qs(urlsplit(r.headers["location"]).query).get("prompt") == (sent and [sent])


def test_web_login_sets_session_and_links_identity(http, idp, owner):
    r = flow(http, idp, client="web", next="/kalender")
    assert r.status_code == 303 and r.headers["location"] == "/kalender"
    assert r.headers["set-cookie"].startswith("__Host-cf_session=")
    with owner.connect() as c:
        row = c.execute(text("SELECT member_id, origin FROM member_identity WHERE provider = :p AND subject = :s"),
                        {"p": PID, "s": idp.sub}).one()
    assert (row.member_id, row.origin) == (MIA, "login")
    # zweite Anmeldung über die Kennung, auch mit anderer Adresse
    idp.claims = {"email": "ganz.anders@example.net"}
    assert flow(http, idp, client="web").headers["location"] == "/"


def test_next_must_be_local(http, idp):
    assert flow(http, idp, client="web", next="//evil.example.org/x").headers["location"] == "/"


def test_native_login_redeems_once_with_matching_verifier(http, idp):
    verifier, challenge = pkce()
    r = flow(http, idp, client="native", challenge=challenge, state="st-1", redirect_uri=settings.native_redirect_uri)
    assert r.status_code == 303 and r.headers["location"].startswith(settings.native_redirect_uri + "?")
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert q["state"] == ["st-1"]
    body = {"code": q["code"][0], "code_verifier": verifier, "platform": "ios", "app_version": "0.7.0"}
    ok = http.post("/api/v1/auth/native/redeem", json=body)
    assert ok.status_code == 200, ok.text
    assert ok.json()["member_id"] == str(MIA) and ok.json()["refresh_token"]
    again = http.post("/api/v1/auth/native/redeem", json=body)
    assert again.status_code == 400 and again.json()["code"] == "invalid_grant"
    # falscher Prüfwert: abgelehnt, und der Code ist danach verbraucht
    verifier2, challenge2 = pkce()
    r = flow(http, idp, client="native", challenge=challenge2, state="st-2", redirect_uri=settings.native_redirect_uri)
    code = parse_qs(urlsplit(r.headers["location"]).query)["code"][0]
    assert http.post("/api/v1/auth/native/redeem", json={"code": code, "code_verifier": verifier}).status_code == 400
    assert http.post("/api/v1/auth/native/redeem", json={"code": code, "code_verifier": verifier2}).status_code == 400


def test_native_errors_go_back_to_the_app(http, idp):
    _, challenge = pkce()
    idp.claims = {"email": "niemand@example.net"}
    r = flow(http, idp, client="native", challenge=challenge, state="st-3", redirect_uri=settings.native_redirect_uri)
    q = parse_qs(urlsplit(r.headers["location"]).query)
    assert r.headers["location"].startswith(settings.native_redirect_uri + "?")
    assert q == {"error": ["not_member"], "state": ["st-3"]}


def test_native_start_rejects_foreign_redirect(http, idp):
    _, challenge = pkce()
    r = http.get(f"/api/v1/auth/oidc/{PID}/start", follow_redirects=False,
                 params={"client": "native", "challenge": challenge, "state": "s",
                         "redirect_uri": "org.clubforge.app:/oauth/anderer-verein.example.org"})
    assert r.status_code == 303 and r.headers["location"] == "/anmelden?fehler=login_failed"


def test_oidc_rules_domain_and_required_claims(http, idp, owner):
    with owner.begin() as c:
        c.execute(text("""UPDATE auth_provider SET required_claims = '{"hd": "example.org"}' WHERE id = :p"""),
                  {"p": PID})
    lb.invalidate_cache()
    idp.claims = {"hd": "anderer.example.org"}
    assert flow(http, idp, client="web").headers["location"] == "/anmelden?fehler=claim_missing"
    idp.claims = {}  # fehlt ganz
    assert flow(http, idp, client="web").headers["location"] == "/anmelden?fehler=claim_missing"
    idp.claims = {"hd": "example.org"}
    assert flow(http, idp, client="web").headers["location"] == "/"
    with owner.begin() as c:
        c.execute(text("UPDATE auth_provider SET allowed_domains = '{verein.example.net}' WHERE id = :p"), {"p": PID})
    lb.invalidate_cache()
    assert flow(http, idp, client="web").headers["location"] == "/anmelden?fehler=domain_not_allowed"


def test_oidc_requires_verified_email(http, idp):
    idp.claims = {"email_verified": False}
    assert flow(http, idp, client="web").headers["location"] == "/anmelden?fehler=email_not_verified"


def test_id_token_is_used_once_and_must_match_nonce(http, idp, monkeypatch):
    r = http.get(f"/api/v1/auth/oidc/{PID}/start", follow_redirects=False)
    q = parse_qs(urlsplit(r.headers["location"]).query)
    idp.nonce = "fremd"
    r = http.get(f"/api/v1/auth/oidc/{PID}/callback", params={"code": "c-1", "state": q["state"][0]},
                 follow_redirects=False)
    assert r.headers["location"] == "/anmelden?fehler=invalid_id_token"


def test_link_identity_from_profile(http, idp, owner):
    raw = lb.create_link_ticket(ADA, PID)
    r = flow(http, idp, client="web", link=raw, next="/profil/anmeldewege")
    assert r.headers["location"] == "/profil/anmeldewege"
    with owner.connect() as c:
        assert c.execute(text("SELECT member_id FROM member_identity WHERE provider = :p AND subject = :s"),
                         {"p": PID, "s": idp.sub}).scalar() == ADA
    # dasselbe Ticket nicht zweimal, und die Kennung gehört schon Ada
    assert flow(http, idp, client="web", link=raw).headers["location"] == "/anmelden?fehler=link_expired"
    other = lb.create_link_ticket(MIA, PID)
    assert flow(http, idp, client="web", link=other).headers["location"] == "/anmelden?fehler=identity_taken"


def test_methods_hide_unavailable(monkeypatch):
    row = SimpleNamespace(id="email", type="email", template="email", label="Link per Mail", icon="mail", issuer=None,
                          client_id=None, client_secret_enc=None, scopes="openid", extra_params={},
                          link_by_email=True, allowed_domains=[], required_claims={}, settings={}, enabled=True,
                          position=0)
    monkeypatch.setattr(lb, "settings", dataclasses.replace(settings, smtp_host=""))
    assert lb._row_to_cfg(row).available is False and lb._row_to_cfg(row).reason == "no_smtp"
    monkeypatch.setattr(lb, "settings", dataclasses.replace(settings, smtp_host="mailpit"))
    assert lb._row_to_cfg(row).available is True
    incomplete = SimpleNamespace(**{**vars(row), "id": "x", "type": "oidc", "template": "generic"})
    assert lb._row_to_cfg(incomplete).reason == "incomplete"
    monkeypatch.setattr(lb, "oidc", lambda: (_ for _ in ()).throw(OSError("fehlt")))
    zitadel = SimpleNamespace(**{**vars(incomplete), "id": "zitadel", "template": "zitadel"})
    assert lb._row_to_cfg(zitadel).reason == "zitadel_missing"
