"""Login-Vermittlung mit OIDC-Anbieter (SPEC-anmeldung § 3, § 4.1): Web, App mit Einmal-Code, Regeln, Verknüpfen.

Die Anwendung läuft im Testprozess (TestClient), der Anbieter ist nachgebaut: Discovery, Schlüssel und Token-Endpunkt
sind ersetzt, das ID-Token signiert ein eigener Schlüssel. Datenbank wie im Stack (Rolle cf_api)."""

import base64
import dataclasses
import hashlib
import json
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import Response
from fastapi.testclient import TestClient
from sqlalchemy import text

from clubforge import app_account, club_admin, db
from clubforge import login_broker as lb
from clubforge import login_email as le
from clubforge.auth import (
    IDP_AUTH_UNKNOWN,
    SESSION_COOKIE,
    Principal,
    create_session,
    fresh_login,
    issue_access_token,
    login_age,
)
from clubforge.club_admin import EndSessions, MemberAppAccess, member_end_sessions, member_set_app_access
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.main import app
from clubforge.member_sync import deactivate_access
from clubforge.personal.oauth import AUTHORIZE

from . import test_privacy as privacy
from .conftest import PERSONAS
from .test_chats import wait_dispatched
from .test_delivery import mailpit
from .test_login_email import mail_to
from .test_privacy import make_member, q

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
_cleanup = privacy._cleanup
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
def paula(owner) -> UUID:
    return make_member(owner, "anmeldeweg")


@pytest.fixture
def http(api_engine, monkeypatch):
    """Rechte wie im Betrieb: `db.tx` verbindet im Testprozess sonst als Eigentümer, also ohne RLS."""
    monkeypatch.setattr(db, "engine", api_engine)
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


def test_login_leads_back_to_the_consent_page(http, idp):
    """Zustimmung für einen Assistenten (personal/oauth.py): Die App schickt diese Adresse mit"""
    assert flow(http, idp, client="web", next=AUTHORIZE).headers["location"] == AUTHORIZE
    # auch nach einem gescheiterten Versuch, etwa mit einem Konto, das hier niemand kennt
    idp.sub, idp.claims = "fremd", {"email": "niemand@example.net"}
    assert flow(http, idp, client="web", next=AUTHORIZE).headers["location"].endswith(f"&next={AUTHORIZE}")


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


# ---------------------------------------------------------------- Frische Anmeldung und Verknüpfen


def bearer(member: UUID, sid: UUID) -> dict:
    return {"Authorization": f"Bearer {issue_access_token(Principal(member, sid))[0]}"}


def newest(owner, member: UUID) -> tuple[UUID, datetime | None]:
    return q(owner, "SELECT id, idp_auth_at FROM session WHERE member_id = :m ORDER BY id DESC LIMIT 1", m=member)[0]


COOKIES: dict[UUID, str] = {}


def own_session(member: UUID) -> UUID:
    """Sitzung im Browser; `finish_link` schickt ihr Cookie mit."""
    sid, raw = create_session(member, "web")
    COOKIES[sid] = raw
    return sid


def link(http, member: UUID, sid: UUID, **body):
    r = http.post("/api/v1/me/identities/link", json={"provider": PID, **body}, headers=bearer(member, sid))
    r.sid = sid
    return r


def finish_link(http, idp, r, sid: UUID | None = None):
    """Schließt im Browser der Sitzung `sid` ab, ohne Angabe in dem, der angefangen hat."""
    assert r.status_code == 200, r.text
    http.cookies.clear()
    if raw := COOKIES.get(sid or r.sid):
        http.cookies.set(SESSION_COOKIE, raw)
    return flow(http, idp, **{k: v[0] for k, v in parse_qs(urlsplit(r.json()["url"]).query).items()})


def link_native(http, idp, member: UUID, sid: UUID, *, by: tuple[UUID, UUID] | None = None, wrong: bool = False):
    """App und Desktop: Der System-Browser kennt keine Sitzung, eingelöst wird mit dem Token der App (`by`)."""
    verifier, challenge = pkce()
    r = finish_link(http, idp, link(http, member, sid, client="native", challenge=challenge, state="s",
                                    redirect_uri=settings.native_redirect_uri, redeem=True))
    back = parse_qs(urlsplit(r.headers["location"]).query)
    assert back["state"] == ["s"], back
    return http.post("/api/v1/me/identities/link/redeem", headers=bearer(*(by or (member, sid))),
                     json={"code": back["link_code"][0], "code_verifier": pkce()[0] if wrong else verifier})


def test_older_apps_are_told_to_update(http, idp, paula):
    """Sie kennen den `link_code` nicht und stünden nach der Anmeldung beim Anbieter ohne Meldung da."""
    r = link(http, paula, own_session(paula), client="native", challenge=pkce()[1], state="s",
             redirect_uri=settings.native_redirect_uri)
    assert (r.status_code, r.json()["code"]) == (409, "app_too_old")


def linked(owner, member: UUID) -> list[str]:
    return [r[0] for r in q(owner, "SELECT subject FROM member_identity WHERE provider = :p AND member_id = :m",
                            p=PID, m=member)]


@pytest.mark.parametrize("own", [{}, {"max_age": "86400"}])
def test_a_fresh_login_limits_the_age_at_the_provider(http, idp, owner, own):
    with owner.begin() as c:
        c.execute(text("UPDATE auth_provider SET extra_params = CAST(:x AS jsonb) WHERE id = :p"),
                  {"x": json.dumps(own), "p": PID})
    lb.invalidate_cache()
    for start, sent in (({"fresh": "1"}, ["60"]), ({}, [own["max_age"]] if own else None)):
        r = http.get(f"/api/v1/auth/oidc/{PID}/start", params=start, follow_redirects=False)
        assert parse_qs(urlsplit(r.headers["location"]).query).get("max_age") == sent


def sign_in(http, idp, owner, kind: str, **start) -> tuple[UUID, datetime | None]:
    if kind == "web":
        assert flow(http, idp, client="web", **start).headers["location"] == "/"
    else:
        verifier, challenge = pkce()
        r = flow(http, idp, client="native", challenge=challenge, state="s", redirect_uri=settings.native_redirect_uri,
                 **start)
        code = parse_qs(urlsplit(r.headers["location"]).query)["code"][0]
        assert http.post("/api/v1/auth/native/redeem", json={"code": code, "code_verifier": verifier}).is_success
    return newest(owner, MIA)


@pytest.mark.parametrize("kind", ["web", "native"])
@pytest.mark.parametrize("start", [{}, {"fresh": "1"}])
@pytest.mark.parametrize("ago,age", [(0, "fresh"), (540, "fresh"), (660, "provider"), (30 * 86400, "provider"),
                                     (-3600, "fresh"), (None, None), ("gestern", None), (True, None), (-1e300, None)])
def test_age_at_the_provider(http, idp, owner, kind, start, ago, age):
    """`age` None: Der Anbieter nennt kein brauchbares `auth_time`. Dann zählt, ob clubforge eine neue Anmeldung
    verlangt hatte; sonst kann seine Sitzung beliebig alt sein, ohne dass er etwas falsch gemacht hätte."""
    if ago is not None:
        idp.claims = {"auth_time": time.time() - ago if type(ago) in (int, float) else ago}
    sid, at = sign_in(http, idp, owner, kind, **start)
    if age is None:
        assert at == (None if start else IDP_AUTH_UNKNOWN)
        age = "fresh" if start else "session"
    else:
        assert IDP_AUTH_UNKNOWN < at <= datetime.now(UTC)  # die Uhr des Anbieters darf vorgehen
    with owner.connect() as c:
        assert login_age(c, sid) == age and fresh_login(c, sid) == (age == "fresh")
    mine = http.get("/api/v1/me/identities", headers=bearer(MIA, sid)).json()
    assert (mine["fresh"], mine["provider_stale"]) == (age == "fresh", age == "provider")


def test_only_the_cookie_says_that_a_fresh_login_was_asked_for(http, idp, owner):
    r = http.get(f"/api/v1/auth/oidc/{PID}/start", follow_redirects=False)
    sent = parse_qs(urlsplit(r.headers["location"]).query)
    idp.nonce = sent["nonce"][0]
    back = http.get(f"/api/v1/auth/oidc/{PID}/callback", follow_redirects=False,
                    params={"code": "c-1", "state": sent["state"][0], "fresh": "1", "f": "true", "max_age": "60"})
    assert back.headers["location"] == "/"
    assert newest(owner, MIA)[1] == IDP_AUTH_UNKNOWN


@pytest.mark.parametrize("kind", ["web", "native"])
def test_one_fresh_login_is_enough_without_auth_time(http, idp, owner, kind):
    """Der Weg der App: normal angemeldet, abgewiesen ohne Vorwurf an den Anbieter, neu angemeldet, verknüpft."""
    sid, _ = sign_in(http, idp, owner, kind)
    r = link(http, MIA, sid)
    assert (r.status_code, r.json()["code"]) == (403, "login_required") and "Anbieter" not in r.json()["detail"]
    sid, _ = sign_in(http, idp, owner, kind, fresh="1")
    if kind == "web":
        COOKIES[sid] = http.cookies[SESSION_COOKIE]
        assert finish_link(http, idp, link(http, MIA, sid)).headers["location"] == "/profil/anmeldewege"
    else:
        assert link_native(http, idp, MIA, sid).json() == {"linked": PID}


def test_linking_needs_a_fresh_login_at_the_start(http, idp, owner, paula):
    sid = own_session(paula)
    assert link(http, paula, sid).status_code == 200
    for change in ("created_at = now() - interval '11 minutes'",
                   "created_at = now(), idp_auth_at = now() - interval '11 minutes'"):
        with owner.begin() as c:
            c.execute(text(f"UPDATE session SET {change} WHERE id = :s"), {"s": sid})
        r = link(http, paula, sid)
        assert (r.status_code, r.json()["code"]) == (403, "login_required") and "neu an" in r.json()["detail"]
    assert "Anbieter" in r.json()["detail"]


@pytest.mark.parametrize("change", ["created_at = now() - interval '11 minutes'",
                                    "idp_auth_at = now() - interval '11 minutes'",
                                    "idp_auth_at = to_timestamp(0)",
                                    "revoked_at = now(), revoked_reason = 'logout'"])
def test_linking_needs_a_fresh_login_at_the_end(http, idp, owner, paula, change):
    _, challenge = pkce()
    native = {"client": "native", "challenge": challenge, "state": "s", "redirect_uri": settings.native_redirect_uri,
              "redeem": True}
    for body, target in (({}, "/profil/anmeldewege?fehler=login_required"),
                         (native, f"{settings.native_redirect_uri}?error=login_required&state=s")):
        sid = own_session(paula)
        started = link(http, paula, sid, **body)
        with owner.begin() as c:
            c.execute(text(f"UPDATE session SET {change} WHERE id = :s"), {"s": sid})
        assert finish_link(http, idp, started).headers["location"] == target
    assert linked(owner, paula) == []


def test_ending_all_sessions_also_unlinks_what_is_being_linked(http, idp, owner, paula, monkeypatch):
    """Der Weg ist verknüpft, aber noch nicht festgeschrieben: „Alle Sitzungen beenden“ sähe ihn sonst nicht."""
    started = link(http, paula, own_session(paula))
    made, go_on = threading.Event(), threading.Event()
    emit = lb.emit

    def slow(*a) -> None:
        emit(*a)
        made.set()
        assert go_on.wait(20)

    def end() -> dict:
        with db.tx(ADA) as c:
            return member_end_sessions(c, ADA, EndSessions(member_id=paula, unlink_identities=True))

    monkeypatch.setattr(lb, "emit", slow)
    with ThreadPoolExecutor(2) as pool:
        linking = pool.submit(finish_link, http, idp, started)
        assert made.wait(20)
        ended = pool.submit(end)
        time.sleep(0.5)
        waited = not ended.done()
        go_on.set()
        assert linking.result().headers["location"] == "/profil/anmeldewege"
        assert (ended.result()["ended"], ended.result()["unlinked"], waited) == (1, 1, True)
    assert linked(owner, paula) == []


# ---------------------------------------------------------------- Angefangene Anmeldungen enden mit dem Zugang


def begun(http, idp, paula: UUID, kind: str):
    """Fängt eine Anmeldung an und gibt zurück, wie sie sich abschließen lässt."""
    addr = f"{paula}@example.net"
    verifier, challenge = pkce()
    native = lb.Client(kind="native", challenge=challenge, state="s", redirect_uri=settings.native_redirect_uri)
    if kind == "link":
        started = link(http, paula, own_session(paula))
        return lambda: finish_link(http, idp, started)
    with db.tx() as c:
        if kind == "grant":
            body = {"code": lb.issue_grant(c, paula, native, PID), "code_verifier": verifier}
            return lambda: http.post("/api/v1/auth/native/redeem", json=body)
        token, code = le.issue_ticket(c, addr, paula, native if kind == "mail-app" else lb.Client())
    if kind == "code":
        return lambda: http.post("/api/v1/auth/email/verify", json={"email": addr, "code": code})
    return lambda: http.post("/api/v1/auth/email/link", content=f"t={token}", follow_redirects=False)


BEGUN = {"grant": (200, 400), "mail-web": (303, 410), "mail-app": (200, 410), "code": (200, 400), "link": (303, 303)}


def alive(owner, member: UUID) -> tuple[int, int]:
    return q(owner, """SELECT (SELECT count(*) FROM session WHERE member_id = :m AND revoked_at IS NULL),
                              (SELECT count(*) FROM login_ticket WHERE member_id = :m AND used_at IS NULL)""",
             m=member)[0]


def end_all(paula: UUID) -> None:
    with db.tx(ADA) as c:
        member_end_sessions(c, ADA, EndSessions(member_id=paula))


def block(paula: UUID) -> None:
    with db.tx(ADA) as c:
        member_set_app_access(c, ADA, MemberAppAccess(member_id=paula, blocked=True, reason="Pytest"))


def delete_account(paula: UUID) -> None:
    p = Principal(paula, create_session(paula, "web")[0])
    app_account.delete_app_account(app_account.AppDeletionIn(), p, Response())


@pytest.mark.parametrize("ending", [end_all, block, delete_account, "Austritt"])
@pytest.mark.parametrize("kind", BEGUN)
def test_begun_logins_end_with_the_access(http, idp, owner, paula, kind, ending):
    """Sonst käme man mit einem offenen Code nach dem Beenden wieder hinein, nach der Konto-Löschung sogar ans
    Wiederherstellen."""
    done = begun(http, idp, paula, kind)
    if ending == "Austritt":
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": paula})
            deactivate_access(c, paula)
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": paula})  # tritt wieder ein
    else:
        ending(paula)
    assert alive(owner, paula) == (0, 0)
    r = done()
    assert r.status_code == BEGUN[kind][1]
    assert kind != "link" or r.headers["location"] == "/profil/anmeldewege?fehler=link_expired"
    assert alive(owner, paula) == (0, 0) and linked(owner, paula) == []


@pytest.mark.parametrize("kind", ["grant", "mail-web", "mail-app", "code"])
def test_a_login_finishing_first_is_ended_too(http, idp, owner, paula, monkeypatch, kind):
    done = begun(http, idp, paula, kind)
    made, go_on = threading.Event(), threading.Event()

    def pausing(real):
        def run(*a, **kw):
            out = real(*a, **kw)
            made.set()
            assert go_on.wait(20)
            return out
        return run

    for mod, name in ((lb, "create_session"), (le, "create_session"), (lb, "issue_grant")):
        monkeypatch.setattr(mod, name, pausing(getattr(mod, name)))
    with ThreadPoolExecutor(2) as pool:
        login = pool.submit(done)
        assert made.wait(20)
        ended = pool.submit(end_all, paula)
        time.sleep(0.5)
        waited = not ended.done()
        go_on.set()
        assert login.result(20).status_code == BEGUN[kind][0]
        ended.result(20)
    assert (alive(owner, paula), waited) == ((0, 0), True)


@pytest.mark.parametrize("kind", ["grant", "mail-web", "mail-app", "code"])
def test_a_login_finishing_second_is_refused(http, idp, owner, paula, monkeypatch, kind):
    done = begun(http, idp, paula, kind)
    held, go_on = threading.Event(), threading.Event()
    real = club_admin.end_login_tickets

    def slow(*a) -> int:
        held.set()  # Sitzungen sind beendet, nichts ist festgeschrieben, die Codes gelten noch
        assert go_on.wait(20)
        return real(*a)

    monkeypatch.setattr(club_admin, "end_login_tickets", slow)
    with ThreadPoolExecutor(2) as pool:
        ended = pool.submit(end_all, paula)
        assert held.wait(20)
        login = pool.submit(done)
        time.sleep(0.5)
        waited = not login.done()
        go_on.set()
        ended.result(20)
        assert login.result(20).status_code == BEGUN[kind][1]
    assert (alive(owner, paula), waited) == ((0, 0), True)


@pytest.mark.parametrize("kind", ["web", "native"])
def test_no_login_through_a_method_unlinked_meanwhile(http, idp, owner, paula, monkeypatch, kind):
    """Der Anbieter hat bestätigt, der Weg ist zugeordnet, die Sitzung fehlt noch: Da wird der Weg gelöst."""
    assert finish_link(http, idp, link(http, paula, own_session(paula))).status_code == 303
    real = lb.resolve_member

    def then_unlinked(*a) -> UUID:
        m = real(*a)
        with db.tx(ADA) as c:
            assert member_end_sessions(c, ADA, EndSessions(member_id=m, unlink_identities=True))["unlinked"] == 1
        return m

    monkeypatch.setattr(lb, "resolve_member", then_unlinked)
    start = {"challenge": pkce()[1], "state": "s", "redirect_uri": settings.native_redirect_uri}
    r = flow(http, idp, client=kind, **(start if kind == "native" else {}))
    assert "=not_member" in r.headers["location"]
    assert alive(owner, paula) == (0, 0)


def test_link_identity_from_profile(http, idp, owner, paula):
    sid = own_session(paula)
    started = link(http, paula, sid)
    assert finish_link(http, idp, started).headers["location"] == "/profil/anmeldewege"
    assert linked(owner, paula) == [idp.sub]
    # dasselbe Ticket nicht zweimal, und die Kennung gehört schon Paula
    back = "/profil/anmeldewege?fehler="
    assert finish_link(http, idp, started).headers["location"] == f"{back}link_expired"
    other = make_member(owner, "zweite")
    taken = link(http, other, own_session(other))
    assert finish_link(http, idp, taken).headers["location"] == f"{back}identity_taken"
    assert linked(owner, other) == []


def test_only_the_session_that_asked_gets_linked(http, idp, owner, paula):
    """Die Start-Adresse einer anderen Person untergeschoben: Deren Konto beim Anbieter darf nicht hier landen."""
    other = make_member(owner, "fremd")
    started = link(http, paula, own_session(paula))
    back = finish_link(http, idp, started, own_session(other))
    assert back.headers["location"] == "/profil/anmeldewege?fehler=link_expired"
    COOKIES.pop(started.sid)
    assert finish_link(http, idp, started).headers["location"] == "/profil/anmeldewege?fehler=link_expired"
    sid = create_session(paula, "native")[0]
    theirs = (other, create_session(other, "native")[0])
    for bad in ({"by": theirs}, {"wrong": True}):
        r = link_native(http, idp, paula, sid, **bad)
        assert (r.status_code, r.json()["code"]) == (400, "link_expired")
    assert linked(owner, paula) == linked(owner, other) == []
    assert link_native(http, idp, paula, sid).json() == {"linked": PID} and linked(owner, paula) == [idp.sub]


def test_every_change_of_sign_in_methods_is_told(http, idp, owner, paula):
    """Audit-Log, Glocke und Mail, auch wenn Mails abgeschaltet sind; nur, wenn sich etwas ändert."""
    addr = q(owner, "SELECT email FROM member WHERE id = :m", m=paula)[0][0]
    with owner.begin() as c:
        c.execute(text("INSERT INTO notification_pref (id, member_id, event_type, mail) "
                       "VALUES (:i, :m, 'identity_changed', false)"), {"i": uuid7(), "m": paula})
    sid = own_session(paula)

    def told(title: str) -> None:
        wait_dispatched(owner, paula)
        msg = mail_to(addr, timeout=40)
        mailpit("/api/v1/messages", "DELETE", json={"IDs": [msg["ID"]]})
        assert title in msg["Subject"] and "/profil/anmeldewege" in msg["Text"] and "„Testanbieter“" in msg["Text"]

    for _ in range(2):  # noch einmal dasselbe Konto: nichts Neues
        assert finish_link(http, idp, link(http, paula, sid)).headers["location"] == "/profil/anmeldewege"
    told("Neuer Anmeldeweg verknüpft")
    mine = http.get("/api/v1/me/identities", headers=bearer(paula, sid)).json()["identities"]
    assert http.delete(f"/api/v1/me/identities/{mine[0]['id']}", headers=bearer(paula, sid)).status_code == 204
    told("Anmeldeweg entfernt")
    assert q(owner, "SELECT title FROM notification WHERE member_id = :m ORDER BY created_at", m=paula) == [
        ("Neuer Anmeldeweg verknüpft",), ("Anmeldeweg entfernt",)]
    assert q(owner, "SELECT action, before, after FROM audit_log WHERE target_id = :m AND action LIKE "
                    "'member_identity.%' ORDER BY at", m=paula) == [
        ("member_identity.link", None, {"provider": PID}), ("member_identity.unlink", {"provider": PID}, None)]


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
