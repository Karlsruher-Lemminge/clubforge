"""Apps handeln im Namen der angemeldeten Person (oidc/api.py, Migration 0077)."""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import auth
from clubforge.oidc import provider

from . import test_oidc_provider as o
from .conftest import token_for
from .test_integrations import set_modules
from .test_oidc_provider import ADA, ADMIN, EVERYONE, MIA, NOBODY, Browser, back, body, error, share
from .test_personal_keys import app as call
from .test_personal_keys import refused_elsewhere, update
from .test_privacy import q

_module, _tidy, new_app, paula = o._module, o._tidy, o.new_app, o.paula
API = "/api/v1/personal"
SCOPE = "openid api:read api:write"


@pytest.fixture(autouse=True)
def _no_wait(monkeypatch):
    monkeypatch.setattr(provider, "CONSENT_WAIT_S", 0.0)


def bearer(raw: str) -> dict:
    return {"Authorization": f"Bearer {raw}"}


def agenda(client, raw: str) -> int:
    return client.get(f"{API}/my_agenda", headers=bearer(raw)).status_code


def tokens(b: Browser, a, decision="allow", **change) -> dict:
    r = b.ask(a, **{"scope": SCOPE, **change})
    if r.status_code == 200:
        r = b.decide(r, decision)
    r = b.redeem(a, back(r)["code"])
    assert r.status_code == 200, r.text
    return r.json()


def renew(b: Browser, a, raw: str, **change):
    return b.token(a, **{"grant_type": "refresh_token", "refresh_token": raw, **change})


def rights(owner, a, m: UUID) -> list[str]:
    return q(owner, "SELECT api_rights FROM oidc_subject WHERE app_id = :a AND member_id = :m", a=a.id, m=m)[0][0]


def reasons(owner, a) -> list[str | None]:
    return [r[0] for r in q(owner, "SELECT revoked_reason FROM oauth_connection WHERE app_id = :a ORDER BY id", a=a.id)]


def edit(client, a, **change) -> None:
    r = call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(**change))
    assert r.status_code == 200, r.text


# ---------------------------------------------------------------- Zustimmen


def test_nothing_without_the_admin(client, new_app, paula, owner):
    a, b = new_app(), Browser(paula)
    page = b.ask(a, scope=SCOPE)
    assert 'id="oidc-rights"' not in page.text and "oidc-allow" not in page.text
    t = tokens(b, a, "continue")
    assert "refresh_token" not in t and t["expires_in"] == 300 and t["scope"] == "openid"
    assert agenda(client, t["access_token"]) == 401 and not reasons(owner, a)


def test_the_person_allows_and_the_app_acts(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read", "people"]), Browser(paula)
    page = b.ask(a, scope=SCOPE)
    assert page.status_code == 200 and "in deinem Namen handeln" in page.text
    shown = re.search(r'id="oidc-rights">(.*?)</dl>', page.text, re.S)[1]
    assert "<dd>Lesen</dd>" in shown and "Schreiben" not in shown  # weder mehr als erlaubt noch mehr als gefragt
    assert "Mitglieder und Teilnehmende" not in shown and "bekommt „Kasse“ nicht" not in page.text
    t = tokens(b, a)
    assert t["scope"] == "openid api:read" and t["expires_in"] == 3600 and t["refresh_token"].startswith("cfr_")
    assert agenda(client, t["access_token"]) == 200
    r = client.get(f"{API}/search_members", params={"query": "an"}, headers=bearer(t["access_token"]))
    assert (r.status_code, r.json()["code"]) == (403, "missing_right")
    assert b.info(t["access_token"]).status_code == 200  # Bibliotheken fragen userinfo mit demselben Token
    # beim nächsten Mal ohne Halt, und die Nachricht geht nur einmal hinaus
    assert "refresh_token" in b.redeem(a, back(b.ask(a, scope=SCOPE))["code"]).json()
    assert len(q(owner, """SELECT 1 FROM domain_event WHERE type = 'AssistantConnected'
                           AND aggregate_id IN (SELECT id FROM oauth_connection WHERE app_id = :a)""", a=a.id)) == 1


def test_just_signing_in_gives_no_access(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a, "continue")
    assert "refresh_token" not in t and agenda(client, t["access_token"]) == 401 and rights(owner, a, paula) == []
    assert back(b.ask(a, scope=SCOPE, prompt="none"))["error"] == "consent_required"
    assert "code" in back(b.ask(a, prompt="none"))  # ohne die Rechte geht es weiter


def test_what_was_allowed_stays_when_more_is_declined(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    tokens(b, a)
    edit(client, a, api_rights=["read", "write"])
    t = tokens(b, a, "continue")
    assert t["scope"] == "openid api:read" and rights(owner, a, paula) == ["read"]
    assert tokens(b, a)["scope"] == "openid api:read api:write"


def test_consent_needs_a_fresh_login(new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    page = b.ask(a, scope=SCOPE)
    update(owner, "UPDATE session SET created_at = now() - interval '11 minutes' WHERE id = :s", s=b.session)
    r = b.decide(page, "allow")
    assert r.status_code == 403 and "location" not in r.headers and not q(
        owner, "SELECT 1 FROM oidc_subject WHERE app_id = :a", a=a.id)
    r = b.ask(a, scope=SCOPE)
    assert r.status_code == 303 and r.headers["location"].startswith("/anmelden") and "neu=1" in r.headers["location"]
    assert b.send("GET", f"{provider.BASE}/pending").json()["fresh"] is False
    b.sign_in(paula)
    assert b.send("GET", f"{provider.BASE}/pending").json()["fresh"] is True
    assert "oidc-allow" in b.send("GET", provider.AUTHORIZE).text
    # nur zum Anmelden genügt die alte Anmeldung
    update(owner, "UPDATE session SET created_at = now() - interval '11 minutes' WHERE id = :s", s=b.session)
    assert b.ask(a).status_code == 200


def test_a_double_click_allows_nothing(new_app, paula, owner, monkeypatch):
    monkeypatch.setattr(provider, "CONSENT_WAIT_S", 60.0)
    a, b = new_app(api_rights=["read"]), Browser(paula)
    page = b.decide(b.ask(a, scope=SCOPE), "allow")
    assert page.status_code == 200 and 'id="oidc-hint"' in page.text
    assert not q(owner, "SELECT 1 FROM oidc_subject WHERE app_id = :a", a=a.id)
    monkeypatch.setattr(provider, "CONSENT_WAIT_S", 0.0)
    assert "code" in back(b.decide(page, "allow"))


def test_allow_counts_only_where_it_was_asked(new_app, paula, owner):
    a, b = new_app(), Browser(paula)
    assert back(b.decide(b.ask(a), "allow"))["error"] == "access_denied"


def test_pkce_is_always_required(new_app, paula):
    a, b = new_app(api_rights=["read"], require_pkce=False), Browser(paula)
    drop = ("code_challenge", "code_challenge_method")
    assert back(b.ask(a, drop=drop, scope=SCOPE))["error"] == "invalid_request"
    assert b.ask(a, drop=drop).status_code == 200


def test_a_right_taken_away_while_the_page_is_open(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read", "write"]), Browser(paula)
    page = b.ask(a, scope=SCOPE)
    edit(client, a, api_rights=["read"])
    r = b.redeem(a, back(b.decide(page, "allow"))["code"]).json()
    assert r["scope"] == "openid api:read" and rights(owner, a, paula) == ["read"]


# ---------------------------------------------------------------- Token


def test_renewing(client, new_app, paula, owner):
    a, other, b = new_app(api_rights=["read"]), new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    for wrong in ({"client_secret": "falsch"}, {"client_secret": None}):
        assert error(renew(b, a, t["refresh_token"], **wrong)) == (401, "invalid_client")
    assert error(renew(b, other, t["refresh_token"])) == (400, "invalid_grant")  # und ändert nichts
    r = renew(b, a, t["refresh_token"])
    assert r.status_code == 200, r.text
    n = r.json()
    assert n["scope"] == "api:read" and "id_token" not in n and agenda(client, n["access_token"]) == 200
    assert b.info(n["access_token"]).status_code == 401
    # nie länger als 30 Tage nach der Anmeldung
    [c] = q(owner, """SELECT c.expires_at, l.created_at, (SELECT max(expires_at) FROM oauth_token t
                        WHERE t.connection_id = c.id) AS last
                      FROM oauth_connection c JOIN oidc_login l ON l.id = c.login_id WHERE c.app_id = :a""", a=a.id)
    assert c.expires_at == c.last == c.created_at + timedelta(days=30)
    # ein zweiter Gebrauch beendet den Zugriff
    assert error(renew(b, a, t["refresh_token"])) == (400, "invalid_grant")
    assert agenda(client, n["access_token"]) == 401 and reasons(owner, a) == ["token_reuse"]
    assert error(renew(b, a, n["refresh_token"])) == (400, "invalid_grant")


def test_renewing_at_the_same_time(new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    with ThreadPoolExecutor(4) as pool:
        codes = sorted(r.status_code for r in pool.map(lambda _: renew(b, a, t["refresh_token"]), range(4)))
    assert codes[0] == 200 and codes[-1] == 400 and reasons(owner, a) == ["token_reuse"]


def test_a_code_used_twice_ends_the_access(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    code = back(b.decide(b.ask(a, scope=SCOPE), "allow"))["code"]
    t = b.redeem(a, code).json()
    assert error(b.redeem(a, code)) == (400, "invalid_grant")
    assert agenda(client, t["access_token"]) == 401 and reasons(owner, a) == ["token_reuse"]


def test_tokens_work_only_at_the_personal_api(client, new_app, paula):
    a, b = new_app(api_rights=["read", "write", "people", "publish"]), Browser(paula)
    t = tokens(b, a)
    for raw in (t["access_token"], t["refresh_token"]):
        refused_elsewhere(client, raw, lambda p: p.startswith((provider.BASE, f"{API}/")))
        r = client.post("/mcp", headers=bearer(raw), json={})
        assert r.status_code == 401, r.text
    assert agenda(client, t["refresh_token"]) == 401 and agenda(client, t["id_token"]) == 401
    r = client.post("/api/v1/oauth/token", data={"grant_type": "refresh_token", "refresh_token": t["refresh_token"],
                                                 "client_id": a.client})
    assert r.status_code == 400
    assert agenda(client, t["access_token"]) == 200


def test_only_hashes_are_stored(new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    stored = str(q(owner, "SELECT * FROM oauth_token")) + str(q(owner, "SELECT * FROM oidc_login"))
    assert t["access_token"] not in stored and t["refresh_token"] not in stored


# ---------------------------------------------------------------- Ende


def test_ends_with_the_session_at_once(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    update(owner, "UPDATE session SET revoked_at = now() WHERE id = :s", s=b.session)
    assert agenda(client, t["access_token"]) == 401 and error(renew(b, a, t["refresh_token"]))[1] == "invalid_grant"


@pytest.mark.parametrize("change", ["status = 'inactive', deactivated_at = now()",
                                    "app_blocked_at = now(), app_blocked_reason = 'Test'", "app_deletion_at = now()"])
def test_ends_when_someone_leaves(client, new_app, paula, owner, change):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    update(owner, f"UPDATE member SET {change} WHERE id = :m", m=paula)
    assert agenda(client, t["access_token"]) == 401 and error(renew(b, a, t["refresh_token"]))[1] == "invalid_grant"


def test_ends_when_the_app_may_not_be_used(client, new_app, paula):
    b = Browser(paula)
    a = new_app(api_rights=["read"])
    t = tokens(b, a)
    share(client, a, NOBODY)
    assert agenda(client, t["access_token"]) == 401
    a = new_app(api_rights=["read"])
    t = tokens(b, a)
    edit(client, a, api_rights=["read"], enabled=False)
    assert agenda(client, t["access_token"]) == 401
    a = new_app(api_rights=["read"])
    t = tokens(b, a)
    assert call(client, ADA, "DELETE", f"{ADMIN}/{a.id}").status_code == 204
    assert agenda(client, t["access_token"]) == 401


def test_a_right_taken_away_is_forgotten(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read", "write"]), Browser(paula)
    t = tokens(b, a)
    edit(client, a, api_rights=["read"])
    assert reasons(owner, a) == ["not_allowed"] and rights(owner, a, paula) == ["read"]
    assert agenda(client, t["access_token"]) == 401
    edit(client, a, api_rights=["read", "write"])
    assert agenda(client, t["access_token"]) == 401
    assert back(b.ask(a, scope=SCOPE, prompt="none"))["error"] == "consent_required"


def test_a_new_address_needs_a_new_consent(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    tokens(b, a)
    edit(client, a, api_rights=["read"], redirect_uris=[o.BACK, "https://neu.example.org/zurueck"])
    t = tokens(b, a, "continue")
    assert "refresh_token" not in t and rights(owner, a, paula) == []


def test_the_app_signs_out(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    b.send("GET", provider.LOGOUT, params={"id_token_hint": t["id_token"]})
    assert agenda(client, t["access_token"]) == 401 and reasons(owner, a) == ["login_ended"]


def test_the_person_ends_it(client, new_app, paula, owner):
    a, b, mia = new_app(api_rights=["read"]), Browser(paula), Browser(MIA)
    t, other = tokens(b, a), tokens(mia, a)
    waiting = back(b.ask(a, scope=SCOPE))["code"]
    mine = {"Authorization": f"Bearer {token_for(paula)}"}
    [shown] = [x for x in client.get("/api/v1/me/apps", headers=mine).json() if x["id"] == str(a.id)]
    assert shown["api_rights"] == ["read"]
    keys = client.get("/api/v1/me/personal-keys", headers=mine).json()
    assert keys["connections"] == []  # Assistenten sind etwas anderes
    assert client.delete(f"/api/v1/me/apps/{a.id}/api", headers=mine).status_code == 204
    assert agenda(client, t["access_token"]) == 401 and agenda(client, other["access_token"]) == 200
    assert "refresh_token" not in b.redeem(a, waiting).json()  # auch der offene Code bringt nichts mehr
    assert rights(owner, a, paula) == []
    assert client.delete(f"/api/v1/me/apps/{a.id}/api", headers=mine).status_code == 204


def test_ending_wins_over_a_code_redeemed_meanwhile(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    tokens(b, a)
    code = back(b.ask(a, scope=SCOPE))["code"]
    with ThreadPoolExecutor(1) as pool, owner.connect() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(paula)})
        assert c.execute(text("SELECT cf_oidc_api_end(:a)"), {"a": a.id}).scalar() == 1
        waiting = pool.submit(b.redeem, a, code)
        with pytest.raises(TimeoutError):  # wartet auf das Ende dieser Transaktion
            waiting.result(timeout=1)
        c.commit()
        t = waiting.result(timeout=10).json()
    assert "refresh_token" not in t and agenda(client, t["access_token"]) == 401 and set(reasons(owner, a)) == {"self"}


@pytest.mark.parametrize("off", ["personal_api", "apps"])
def test_switches_only_pause(client, new_app, paula, owner, off):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    was = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0].value
    try:
        set_modules(owner, {**was, off: False})
        assert agenda(client, t["access_token"]) in (401, 403, 404)
        assert error(renew(b, a, t["refresh_token"])) == (503, "temporarily_unavailable")
        if off == "personal_api":
            page = b.ask(a, scope=SCOPE)
            assert "code" in back(page)  # anmelden geht weiter
            d = b.send("GET", f"{provider.BASE}/.well-known/openid-configuration").json()
            assert d["grant_types_supported"] == ["authorization_code"] and "api:read" not in d["scopes_supported"]
    finally:
        set_modules(owner, was)
    assert agenda(client, t["access_token"]) == 200
    d = b.send("GET", f"{provider.BASE}/.well-known/openid-configuration").json()
    assert "refresh_token" in d["grant_types_supported"] and "api:write" in d["scopes_supported"]


# ---------------------------------------------------------------- Assistenten bleiben für sich


def test_the_list_of_assistants_does_not_touch_apps(client, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    t = tokens(b, a)
    with owner.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
        c.execute(text("SELECT cf_oauth_end_unlisted(ARRAY['claude.ai'], false)"))
    assert reasons(owner, a) == [None] and agenda(client, t["access_token"]) == 200


def test_the_limit_of_assistants_does_not_count_apps(new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    for _ in range(3):
        tokens(b, a)
    with owner.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(paula)})
        room = "SELECT cf_oauth_room(gen_random_uuid(), ARRAY['read'], 1)"
        assert c.execute(text(room)).scalar() == "ok"


def test_the_api_cannot_touch_consents_of_others(api_engine, new_app, paula, owner):
    a, b = new_app(api_rights=["read"]), Browser(paula)
    tokens(b, a)
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert c.execute(text("SELECT cf_oidc_api_end(:a)"), {"a": a.id}).scalar() == 0
        assert c.execute(text("UPDATE oidc_subject SET api_rights = '{}' WHERE app_id = :a"), {"a": a.id}).rowcount == 0
    assert rights(owner, a, paula) == ["read"] and reasons(owner, a) == [None]


def test_admin_sets_the_most(client, new_app):
    a = new_app(EVERYONE, api_rights=["write", "read", "read"])
    [shown] = [x for x in call(client, ADA, "GET", ADMIN).json()["apps"] if x["id"] == str(a.id)]
    assert shown["api_rights"] == ["read", "write"]
    assert call(client, ADA, "PUT", f"{ADMIN}/{a.id}", json=body(api_rights=["alles"])).status_code == 422
    assert auth.FRESH_LOGIN == timedelta(minutes=10)  # die Tests oben rechnen damit
