"""Verwaltung der Anmeldewege und Profil › Anmeldewege (SPEC-anmeldung § 2, § 6) gegen die API des Stacks."""

import time
from uuid import UUID

import pytest
from sqlalchemy import text

from .conftest import PERSONAS, token_for

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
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


def test_email_sources(client, cleanup):
    r = client.patch(f"{BASE}/email", json={"sources": ["primary", "workspace"]}, headers=auth(ADA))
    assert r.status_code == 200 and r.json()["settings"]["sources"] == ["primary", "workspace"]
    r = client.patch(f"{BASE}/email", json={"sources": []}, headers=auth(ADA))
    assert r.json()["settings"]["sources"] is None  # leer = alle


def test_my_identities_link_and_unlink(client, owner, cleanup):
    with owner.begin() as c:
        c.execute(text("""INSERT INTO auth_provider (id, type, template, label, issuer, client_id, enabled)
                          VALUES ('pytest-k', 'oidc', 'keycloak', 'Keycloak', 'https://kc.example.org/realms/x',
                                  'cid', true)"""))
        c.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, origin)
                          VALUES (gen_random_uuid(), 'pytest-k', 'src-1', :m, 'source'),
                                 (gen_random_uuid(), 'pytest-k', 'own-1', :m, 'login')"""), {"m": MIA})
    time.sleep(CACHE_S)
    body = client.get("/api/v1/me/identities", headers=auth(MIA)).json()
    mine = {i["origin"]: i for i in body["identities"] if i["provider"] == "pytest-k"}
    assert set(mine) == {"source", "login"}
    assert "pytest-k" not in [m["id"] for m in body["linkable"]]
    # aus der Quelle: bleibt; selbst verknüpft: lässt sich lösen
    r = client.delete(f"/api/v1/me/identities/{mine['source']['id']}", headers=auth(MIA))
    assert r.status_code == 409 and r.json()["code"] == "from_source"
    assert client.delete(f"/api/v1/me/identities/{mine['login']['id']}", headers=auth(MIA)).status_code == 204
    # fremde Zeile: unbekannt
    assert client.delete(f"/api/v1/me/identities/{mine['source']['id']}", headers=auth(ADA)).status_code == 404

    r = client.post("/api/v1/me/identities/link", json={"provider": "pytest-k"}, headers=auth(ADA))
    assert r.status_code == 200 and "/api/v1/auth/oidc/pytest-k/start?" in r.json()["url"]
    assert "link=" in r.json()["url"]
