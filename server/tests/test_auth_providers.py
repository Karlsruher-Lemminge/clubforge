"""Verwaltung der Anmeldewege und Profil › Anmeldewege (SPEC-anmeldung § 2, § 6) gegen die API des Stacks."""

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import club_admin, db
from clubforge.auth import Principal, create_session
from clubforge.ids import uuid7

from . import test_privacy as privacy
from .conftest import PERSONAS, token_for
from .test_chats import cmd, code, ok, wait_dispatched
from .test_login_email import mail_to
from .test_privacy import make_member, q

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
_cleanup = privacy._cleanup
BASE = "/api/v1/admin/auth-providers"
CACHE_S = 5.5  # Zwischenspeicher der Wege in der API (`login_broker.load_providers`)


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


@pytest.fixture
def cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM auth_provider WHERE id LIKE 'pytest-%'"))
        c.execute(text("UPDATE auth_provider SET enabled = true WHERE id = 'email'"))


def test_only_club_admins(client):
    assert client.get(BASE, headers=auth(MIA)).status_code == 403
    r = client.get(BASE, headers=auth(ADA))
    assert r.status_code == 200
    body = r.json()
    assert {p["id"] for p in body["providers"]} >= {"email"}
    assert set(body["templates"]) == {"google", "microsoft", "authentik", "keycloak", "zitadel", "generic"}
    # Zitadel wie vor 0.7.0 mit prompt=login (nach dem Abmelden nicht still wieder drin, E2E 18)
    zitadel = next((p for p in body["providers"] if p["id"] == "zitadel"), None)
    assert zitadel is None or zitadel["extra_params"].get("prompt") == "login"


def test_create_update_delete_with_audit(client, owner, cleanup):
    r = client.post(BASE, json={"id": "pytest-g", "template": "google", "client_id": "cid", "client_secret": "s3cret",
                                "required_claims": {"hd": "example.org"}, "extra_params": {"hd": "example.org"}},
                    headers=auth(ADA))
    assert r.status_code == 201, r.text
    p = r.json()
    # angelegt, aber aus; Geheimnis nie zurück, nur ob es eins gibt
    assert p["enabled"] is False and p["has_secret"] is True and "s3cret" not in r.text
    assert p["issuer"] == "https://accounts.google.com" and p["label"] == "Mit Google anmelden"
    assert p["redirect_uri"].endswith("/api/v1/auth/oidc/pytest-g/callback")
    with owner.connect() as c:
        stored = c.execute(text("SELECT client_secret_enc FROM auth_provider WHERE id = 'pytest-g'")).scalar()
    assert stored and "s3cret" not in stored
    assert client.post(BASE, json={"id": "pytest-g", "template": "google"}, headers=auth(ADA)).status_code == 409

    r = client.patch(f"{BASE}/pytest-g", json={"enabled": True, "label": "Mit Vereins-Google"}, headers=auth(ADA))
    assert r.status_code == 200 and r.json()["enabled"] is True and r.json()["label"] == "Mit Vereins-Google"
    time.sleep(CACHE_S)
    ids = [m["id"] for m in client.get("/api/v1/auth/config").json()["methods"]]
    assert "pytest-g" in ids

    assert client.delete(f"{BASE}/pytest-g", headers=auth(ADA)).status_code == 204
    with owner.connect() as c:
        actions = c.execute(text("""SELECT action FROM audit_log WHERE note = 'pytest-g' ORDER BY at, id""")
                            ).scalars().all()
    assert actions[-3:] == ["auth_provider.create", "auth_provider.update", "auth_provider.delete"]


@pytest.mark.parametrize("body", [
    {"issuer": "http://idp.example.org"},
    {"allowed_domains": ["nicht eine domain"]},
    {"extra_params": {"redirect_uri": "https://evil.example.org"}},
])
def test_rejects_bad_input(client, cleanup, body):
    assert client.post(BASE, json={"id": "pytest-x", "template": "generic", **body},
                       headers=auth(ADA)).status_code == 422


def test_email_cannot_be_deleted_and_last_method_stays(client, owner, cleanup):
    assert client.delete(f"{BASE}/email", headers=auth(ADA)).json()["code"] == "builtin"
    with owner.connect() as c:
        others = c.execute(text("SELECT id FROM auth_provider WHERE enabled AND id <> 'email'")).scalars().all()
    if others:
        pytest.skip("weitere Wege aktiv (Zitadel im Stack): der letzte aktive Weg lässt sich hier nicht prüfen")
    r = client.patch(f"{BASE}/email", json={"enabled": False}, headers=auth(ADA))
    assert r.status_code == 409 and r.json()["code"] == "last_method"


def add_provider(owner, pid: str, template: str, enabled: bool, issuer: str = "https://accounts.google.com") -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
                          VALUES (:id, 'oidc', :t, 'Test', :i, 'cid', :e)"""),
                  {"id": pid, "t": template, "i": issuer, "e": enabled})


@pytest.mark.parametrize(("template", "issuer", "required"), [
    ("google", "https://accounts.google.com", True),
    ("microsoft", "https://login.microsoftonline.com/t/v2.0", True),
    ("generic", "https://accounts.google.com", True),
    ("generic", "https://accounts.google.com.", True),
    ("generic", "https://ACCOUNTS.google.com", True),
    ("generic", "https://sts.windows.net/t/", True),
    ("generic", "https://login.live.com", True),
    ("generic", "https://login.microsoftonline.us/t/v2.0", True),
    ("generic", "https://www.facebook.com", True),
    ("generic", "https://www.linkedin.com/oauth", True),
    ("generic", "https://www.amazon.com", True),
    ("generic", "https://accounts.google.com.example.org", False),
    ("keycloak", "https://kc.example.org/realms/x", False),
])
def test_email_stays_on_with_social_provider(client, owner, cleanup, template, issuer, required):
    add_provider(owner, "pytest-s", template, True, issuer)
    assert client.get(BASE, headers=auth(ADA)).json()["email_required"] is required
    r = client.patch(f"{BASE}/email", json={"enabled": False}, headers=auth(ADA))
    if required:
        assert r.status_code == 409 and r.json()["code"] == "email_required"
        with owner.connect() as c:
            assert c.execute(text("SELECT enabled FROM auth_provider WHERE id = 'email'")).scalar()
    else:
        assert r.status_code == 200, r.text


def test_social_provider_needs_email_first(client, owner, cleanup):
    add_provider(owner, "pytest-s", "google", False)
    add_provider(owner, "pytest-k", "keycloak", True, "https://kc.example.org/realms/x")
    assert client.patch(f"{BASE}/email", json={"enabled": False}, headers=auth(ADA)).status_code == 200
    r = client.patch(f"{BASE}/pytest-s", json={"enabled": True}, headers={**auth(ADA), "Accept-Language": "en"})
    assert r.status_code == 409 and r.json()["code"] == "email_required"
    assert r.json()["detail"] == "With Google or Microsoft, the email link must be active too"
    # auch nicht gleich beim Anlegen
    r = client.post(BASE, json={"id": "pytest-n", "template": "google", "client_id": "cid", "enabled": True},
                    headers=auth(ADA))
    assert r.status_code == 409 and r.json()["code"] == "email_required", r.text
    with owner.connect() as c:
        assert c.execute(text("SELECT 1 FROM auth_provider WHERE id = 'pytest-n'")).first() is None
    # Bestand von vor 0.8: schon ohne Mail, andere Änderungen gehen weiter
    with owner.begin() as c:
        c.execute(text("UPDATE auth_provider SET enabled = true WHERE id = 'pytest-s'"))
    assert client.patch(f"{BASE}/pytest-s", json={"label": "Neu"}, headers=auth(ADA)).status_code == 200
    assert client.patch(f"{BASE}/email", json={"enabled": True}, headers=auth(ADA)).status_code == 200


def at_once(*calls: Callable) -> list:
    """Alle Aufrufe gleichzeitig starten, Antworten in derselben Reihenfolge."""
    gate = threading.Barrier(len(calls))

    def run(call: Callable):
        gate.wait()
        return call()

    with ThreadPoolExecutor(len(calls)) as pool:
        return [f.result() for f in [pool.submit(run, c) for c in calls]]


ROUNDS = 12  # ohne Sperre gingen im Schnitt zwei von drei Versuchen durch


@pytest.mark.parametrize("how", ["enable", "create"])
def test_parallel_changes_keep_email_with_social(client, owner, cleanup, how):
    """„Google an“ und „Mail aus“ zugleich: Eine der beiden Änderungen muss scheitern."""
    ada = auth(ADA)
    add_provider(owner, "pytest-k", "keycloak", True, "https://kc.example.org/realms/x")
    for _ in range(ROUNDS):
        with owner.begin() as c:
            c.execute(text("DELETE FROM auth_provider WHERE id = 'pytest-s'"))
            c.execute(text("UPDATE auth_provider SET enabled = true WHERE id = 'email'"))
        if how == "enable":
            add_provider(owner, "pytest-s", "google", False)
        social = {
            "enable": lambda: client.patch(f"{BASE}/pytest-s", json={"enabled": True}, headers=ada),
            "create": lambda: client.post(BASE, json={"id": "pytest-s", "template": "google", "client_id": "cid",
                                                      "enabled": True}, headers=ada),
        }[how]
        got = at_once(social, lambda: client.patch(f"{BASE}/email", json={"enabled": False}, headers=ada))
        assert sorted(r.status_code for r in got) in ([200, 409], [201, 409]), [r.text for r in got]
        assert next(r for r in got if r.status_code == 409).json()["code"] == "email_required"


@pytest.fixture
def only_two(owner, cleanup):
    """Nur zwei aktive Wege (Keycloak); die übrigen des Stacks bekommen danach ihren Stand zurück."""
    with owner.begin() as c:
        on = c.execute(text("SELECT id FROM auth_provider WHERE enabled")).scalars().all()
    yield
    with owner.begin() as c:
        c.execute(text("UPDATE auth_provider SET enabled = true WHERE id = ANY(:ids)"), {"ids": on})


@pytest.mark.parametrize("second", ["disable", "delete"])
def test_parallel_changes_keep_the_last_method(client, owner, only_two, second):
    ada = auth(ADA)
    for _ in range(ROUNDS):
        with owner.begin() as c:
            c.execute(text("DELETE FROM auth_provider WHERE id LIKE 'pytest-%'"))
            c.execute(text("UPDATE auth_provider SET enabled = false"))
        for pid in ("pytest-a", "pytest-b"):
            add_provider(owner, pid, "keycloak", True, "https://kc.example.org/realms/x")
        other = {
            "disable": lambda: client.patch(f"{BASE}/pytest-b", json={"enabled": False}, headers=ada),
            "delete": lambda: client.delete(f"{BASE}/pytest-b", headers=ada),
        }[second]
        got = at_once(lambda: client.patch(f"{BASE}/pytest-a", json={"enabled": False}, headers=ada), other)
        assert sorted(r.status_code for r in got) in ([200, 409], [204, 409]), [r.text for r in got]
        assert next(r for r in got if r.status_code == 409).json()["code"] == "last_method"
        with owner.connect() as c:
            assert c.execute(text("SELECT count(*) FROM auth_provider WHERE enabled")).scalar() == 1


def test_email_sources(client, cleanup):
    r = client.patch(f"{BASE}/email", json={"sources": ["primary", "workspace"]}, headers=auth(ADA))
    assert r.status_code == 200 and r.json()["settings"]["sources"] == ["primary", "workspace"]
    r = client.patch(f"{BASE}/email", json={"sources": []}, headers=auth(ADA))
    assert r.json()["settings"]["sources"] is None  # leer = alle


def test_my_identities_link_and_unlink(client, owner, cleanup):
    paula = make_member(owner, "wege")  # Lösen löst Glocke und Mail aus
    with owner.begin() as c:
        c.execute(text("""INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
                          VALUES ('pytest-k', 'oidc', 'keycloak', 'Keycloak', 'https://kc.example.org/realms/x',
                                  'cid', true)"""))
        c.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, origin)
                          VALUES (gen_random_uuid(), 'pytest-k', 'src-1', :m, 'source'),
                                 (gen_random_uuid(), 'pytest-k', 'own-1', :m, 'login')"""), {"m": paula})
    time.sleep(CACHE_S)
    body = client.get("/api/v1/me/identities", headers=auth(paula)).json()
    mine = {i["origin"]: i for i in body["identities"] if i["provider"] == "pytest-k"}
    assert set(mine) == {"source", "login"}
    assert "pytest-k" not in [m["id"] for m in body["linkable"]]
    # aus der Quelle: bleibt; selbst verknüpft: lässt sich lösen
    r = client.delete(f"/api/v1/me/identities/{mine['source']['id']}", headers=auth(paula))
    assert r.status_code == 409 and r.json()["code"] == "from_source"
    assert client.delete(f"/api/v1/me/identities/{mine['login']['id']}", headers=auth(paula)).status_code == 204
    # fremde Zeile: unbekannt
    assert client.delete(f"/api/v1/me/identities/{mine['source']['id']}", headers=auth(ADA)).status_code == 404

    r = client.post("/api/v1/me/identities/link", json={"provider": "pytest-k"}, headers=auth(ADA))
    assert r.status_code == 200 and "/api/v1/auth/oidc/pytest-k/start?" in r.json()["url"]
    assert "link=" in r.json()["url"]


# ---------------------------------------------------------------- „Alle Sitzungen beenden“ mit Anmeldewegen


def identities(owner, member: UUID) -> list[tuple[str, str]]:
    return [tuple(r) for r in q(owner, "SELECT origin, subject FROM member_identity WHERE member_id = :m "
                                       "ORDER BY origin, subject", m=member)]


def give(owner, member: UUID, *rows: tuple[str, str]) -> None:
    with owner.begin() as c:
        for origin, provider in rows:
            c.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, origin)
                              VALUES (gen_random_uuid(), :p, :s, :m, :o)"""),
                      {"p": provider, "s": f"{origin}-{uuid7()}", "m": member, "o": origin})


def listed(client, owner, member: UUID) -> tuple[list[str], bool]:
    mail = q(owner, "SELECT email FROM member WHERE id = :m", m=member)[0][0]
    m = client.get("/api/v1/admin/members", params={"q": mail}, headers=auth(ADA)).json()["members"][0]
    assert m["id"] == str(member)
    return [i["label"] for i in m["own_identities"]], m["own_identities_removable"]


def end(client, member: UUID, **more):
    return cmd(client, ADA, "member.end_sessions", {"member_id": str(member), **more})


def test_ending_sessions_unlinks_own_methods_on_request(client, owner, cleanup):
    paula = make_member(owner, "beenden")
    add_provider(owner, "pytest-k", "keycloak", True, "https://kc.example.org/realms/x")
    give(owner, paula, ("source", "pytest-k"), ("admin", "pytest-k"), ("login", "pytest-k"), ("login", "pytest-k"))
    time.sleep(CACHE_S)
    ical = client.post("/api/v1/me/ical-token", headers=auth(paula)).json()["url"]
    assert listed(client, owner, paula) == (["Test", "Test"], True)

    out = ok(end(client, paula))  # ohne Auswahl bleibt alles, wie es war
    assert out["ended"] >= 1 and out["unlinked"] == 0 and len(identities(owner, paula)) == 4
    assert ok(end(client, paula, unlink_identities=True))["unlinked"] == 2  # auch ohne offene Sitzung
    assert [o for o, _ in identities(owner, paula)] == ["admin", "source"]
    assert listed(client, owner, paula) == ([], True)
    assert client.get("/api/v1/ical/" + ical.rsplit("/", 1)[1]).status_code == 200  # der Kalender-Link gilt weiter

    assert q(owner, "SELECT actor_id, before FROM audit_log WHERE target_id = :m AND action = 'member_identity.unlink'",
             m=paula) == [(ADA, {"provider": "pytest-k"})] * 2
    assert [r.after["identities"] for r in q(owner, "SELECT after FROM audit_log WHERE target_id = :m AND action = "
                                                    "'member.end_sessions' ORDER BY at", m=paula)] == [0, 2]
    wait_dispatched(owner, paula)
    bell = q(owner, "SELECT title, body FROM notification WHERE member_id = :m", m=paula)
    assert len(bell) == 2 and all("Anmeldeweg entfernt" == b.title and "Vereinsverwaltung" in b.body for b in bell)
    addr = q(owner, "SELECT email FROM member WHERE id = :m", m=paula)[0][0]
    assert "Vereinsverwaltung" in mail_to(addr, timeout=40)["Text"]


@pytest.mark.parametrize("left", ["nichts", "geteilte Adresse", "Weg abgeschaltet", "anderer Weg", "eigene Adresse"])
@pytest.mark.parametrize("blocked", [False, True])
def test_unlinking_never_locks_the_person_out(client, owner, cleanup, left, blocked):
    """Der Link per Mail ist im Stack an, hilft aber nur mit einer Adresse, die niemand sonst hat.
    Mit App-Sperre zählt dasselbe: Sonst bliebe ein fremder Weg gerade dann bis nach dem Entsperren."""
    paula, other = make_member(owner, "aussperren"), make_member(owner, "familie")
    add_provider(owner, "pytest-k", "keycloak", True, "https://kc.example.org/realms/x")
    add_provider(owner, "pytest-b", "keycloak", left == "anderer Weg", "https://kc.example.org/realms/y")
    give(owner, paula, ("login", "pytest-k"))
    if left in ("Weg abgeschaltet", "anderer Weg"):
        give(owner, paula, ("source", "pytest-b"))
    with owner.begin() as c:
        if left == "geteilte Adresse":
            c.execute(text("""UPDATE member_email SET email_normalized = (SELECT email_normalized FROM member_email
                                WHERE member_id = :m) WHERE member_id = :o"""), {"m": paula, "o": other})
        elif left != "eigene Adresse":
            c.execute(text("DELETE FROM member_email WHERE member_id = :m"), {"m": paula})
        if blocked:
            c.execute(text("UPDATE member SET app_blocked_at = now() WHERE id = :m"), {"m": paula})
    time.sleep(CACHE_S)
    sid = create_session(paula, "native")[0]
    before, may = identities(owner, paula), left in ("anderer Weg", "eigene Adresse")
    assert listed(client, owner, paula) == (["Test"], may)
    if may:
        assert ok(end(client, paula, unlink_identities=True))["unlinked"] == 1
        return
    tries = [end(client, paula, unlink_identities=True)]
    if not blocked:  # Gesperrte lösen selbst nichts
        own = q(owner, "SELECT id FROM member_identity WHERE member_id = :m AND origin = 'login'", m=paula)[0][0]
        tries.append(client.delete(f"/api/v1/me/identities/{own}", headers=auth(paula)))
    for r in tries:
        assert r.status_code == 409 and code(r) == "last_method"
    # abgelehnt heißt: nichts davon ist passiert, und die Verwaltung liest es so
    assert "nichts beendet, auch die Sitzungen nicht" in tries[0].json()["detail"]
    en = client.post("/api/v1/commands/member.end_sessions", json={"member_id": str(paula), "unlink_identities": True},
                     headers={**auth(ADA), "Idempotency-Key": str(uuid7()), "Accept-Language": "en"})
    assert "Nothing was ended, not even the sessions" in en.json()["detail"]
    assert identities(owner, paula) == before
    assert q(owner, "SELECT revoked_at FROM session WHERE id = :s", s=sid) == [(None,)]
    ok(end(client, paula))


@pytest.mark.parametrize(("mail", "removable"), [(True, True), (False, False)])
def test_member_list_without_any_oidc_method(owner, api_engine, monkeypatch, mail, removable):
    """Verein nur mit Link per Mail, und einer ganz ohne nutzbaren Weg: Die Liste der Wege ist leer."""
    paula = make_member(owner, "nurmail")
    monkeypatch.setattr(db, "engine", api_engine)
    monkeypatch.setattr(club_admin, "login_ways", lambda: {"ways": [], "mail": mail, "sources": None})
    p = Principal(ADA, create_session(ADA, "native")[0])
    addr = q(owner, "SELECT email FROM member WHERE id = :m", m=paula)[0][0]
    m = club_admin.admin_members(p, q=addr)["members"][0]
    assert (m.id, m.own_identities, m.own_identities_removable) == (str(paula), [], removable)
