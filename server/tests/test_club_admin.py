"""Verwaltung für Vereins-Admins (SPEC.md § 3.14): Abteilungen (F-ADM-01), Vereinsrollen (F-ADM-02), Mitglieder
(F-ADM-05: Liste, Vereins-Admin, Sitzungen), Orte (F-ADM-07). Alles nur für Vereins-Admins; die letzte Admin-Person kann
das Recht nicht abgeben."""

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.auth import create_session
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_chats import cmd, code, ok, one

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
CREATED: dict[str, list[UUID]] = {"department": [], "club_role": [], "place": []}


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("UPDATE member SET is_club_admin = false WHERE id = :t"), {"t": TOM})
        c.execute(text("DELETE FROM member_role WHERE club_role_id = ANY(:r)"), {"r": CREATED["club_role"]})
        for table, ids in CREATED.items():
            c.execute(text(f"DELETE FROM {table} WHERE id = ANY(:i)"), {"i": ids})


def new(kind: str) -> str:
    i = uuid7()
    CREATED[kind].append(i)
    return str(i)


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


@pytest.mark.parametrize(("name", "payload"), [
    ("department.create", {"id": str(uuid7()), "name": "Pytest-Abteilung"}),
    ("club_role.create", {"id": str(uuid7()), "name": "Pytest-Rolle"}),
    ("place.create", {"id": str(uuid7()), "name": "Pytest-Ort"}),
    ("member.set_club_admin", {"member_id": str(MIA), "admin": True}),
    ("member.end_sessions", {"member_id": str(TOM)}),
    ("member.set_roles", {"member_id": str(MIA), "role_ids": []}),
    ("department.sort", {"ids": [str(uuid7())]}),
])
def test_only_club_admins(client, name, payload):
    r = cmd(client, MIA, name, payload)
    assert r.status_code == 403 and code(r) == "forbidden"


def test_departments(client, owner):
    a, b = new("department"), new("department")
    ok(cmd(client, ADA, "department.create", {"id": a, "name": "Pytest-Rudern"}))
    ok(cmd(client, ADA, "department.create", {"id": a, "name": "Pytest-Rudern"}))  # gleiche ID noch einmal
    ok(cmd(client, ADA, "department.create", {"id": b, "name": "Pytest-Segeln"}))
    assert code(cmd(client, ADA, "department.create", {"id": new("department"), "name": "pytest-rudern"})) \
        == "name_taken"
    ok(cmd(client, ADA, "department.update", {"id": a, "name": "Pytest-Rudern und Kanu"}))
    ok(cmd(client, ADA, "department.sort", {"ids": [b, a]}))
    sa, sb = (one(owner, "SELECT sort FROM department WHERE id = :i", i=x).sort for x in (a, b))
    assert sb == 1 and sa == 2
    assert one(owner, "SELECT name FROM department WHERE id = :i", i=a).name == "Pytest-Rudern und Kanu"


def test_roles_and_assignment(client, owner):
    rid = new("club_role")
    ok(cmd(client, ADA, "club_role.create", {"id": rid, "name": "Pytest-Kasse", "show_in_profile": True}))
    ok(cmd(client, ADA, "club_role.update", {"id": rid, "name": "Pytest-Kassenprüfung", "show_in_profile": True,
                                              "may_send_important": True}))
    assert one(owner, "SELECT may_send_important FROM club_role WHERE id = :i", i=rid).may_send_important
    ok(cmd(client, ADA, "member.set_roles", {"member_id": str(MIA), "role_ids": [rid]}))
    pub = one(owner, "SELECT role_ids FROM sync_member_public WHERE id = :m", m=MIA)
    assert rid in pub.role_ids  # im Verzeichnis sichtbar (im Profil sichtbar)
    assert code(cmd(client, ADA, "member.set_roles", {"member_id": str(MIA), "role_ids": [str(uuid7())]})) \
        == "invalid_command"
    ok(cmd(client, ADA, "club_role.delete", {"id": rid}))
    assert one(owner, "SELECT 1 FROM member_role WHERE club_role_id = :i", i=rid) is None
    assert rid not in one(owner, "SELECT role_ids FROM sync_member_public WHERE id = :m", m=MIA).role_ids
    ok(cmd(client, ADA, "club_role.delete", {"id": rid}))  # schon gelöscht


def test_last_club_admin_cannot_resign(client, owner):
    admins = [r.id for r in owner.connect().execute(
        text("SELECT id FROM member WHERE is_club_admin AND status = 'active'"))]
    assert admins == [ADA], "Testverein: genau eine Admin-Person"
    r = cmd(client, ADA, "member.set_club_admin", {"member_id": str(ADA), "admin": False})
    assert r.status_code == 409 and code(r) == "last_admin"
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": True}))
    # jetzt darf Tom verwalten und Ada das Recht wieder nehmen
    ok(cmd(client, TOM, "department.sort", {"ids": [str(uuid7())]}))
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": False}))
    assert code(cmd(client, TOM, "department.sort", {"ids": [str(uuid7())]})) == "forbidden"


def test_end_sessions(client, owner):
    sid, raw = create_session(MIA, "native", device="pytest", platform="test")
    token = token_for(MIA)
    assert client.get("/api/v1/me/ical-token", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    n = ok(cmd(client, ADA, "member.end_sessions", {"member_id": str(MIA)}))["ended"]
    assert n >= 2
    assert one(owner, "SELECT revoked_reason FROM session WHERE id = :s", s=sid).revoked_reason == "admin"
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert r.status_code == 401
    # das Zugriffstoken der beendeten Sitzung gilt sofort nicht mehr
    assert client.get("/api/v1/me/ical-token", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_member_list_only_for_admins(client):
    assert client.get("/api/v1/admin/members", headers=auth(MIA)).status_code == 403
    r = client.get("/api/v1/admin/members", params={"q": "mia"}, headers=auth(ADA))
    assert r.status_code == 200, r.text
    m = next(x for x in r.json()["members"] if x["id"] == str(MIA))
    assert m["email"] == "mia.mitglied@example.org" and m["status"] == "active" and not m["is_club_admin"]
    assert m["last_login_at"] and isinstance(m["rudel"], list)
    full = client.get("/api/v1/admin/members", params={"limit": 500}, headers=auth(ADA)).json()
    assert full["total"] >= len(full["members"]) > 50


def test_places(client, owner):
    pid = new("place")
    ok(cmd(client, ADA, "place.create", {"id": pid, "name": "Pytest-Halle", "address": "Beispielweg 1",
                                         "lat": 49.0, "lon": 8.4}))
    ok(cmd(client, ADA, "place.update", {"id": pid, "name": "Pytest-Halle Nord", "address": None}))
    row = one(owner, "SELECT name, address, lat FROM place WHERE id = :i", i=pid)
    assert (row.name, row.address, row.lat) == ("Pytest-Halle Nord", None, None)
    ok(cmd(client, ADA, "place.delete", {"id": pid}))
    assert one(owner, "SELECT 1 FROM place WHERE id = :i", i=pid) is None
    used = new("place")
    ok(cmd(client, ADA, "place.create", {"id": used, "name": "Pytest-Bad"}))
    ev = one(owner, "SELECT id FROM event WHERE place_id IS NULL AND deleted_at IS NULL ORDER BY id LIMIT 1").id
    with owner.begin() as c:
        c.execute(text("UPDATE event SET place_id = :p WHERE id = :e"), {"p": used, "e": ev})
    try:
        r = cmd(client, ADA, "place.delete", {"id": used})
        assert r.status_code == 409 and code(r) == "place_in_use"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET place_id = NULL WHERE id = :e"), {"e": ev})
    pid2 = new("place")
    ok(cmd(client, ADA, "place.create", {"id": pid2, "name": "Pytest-Platz"}))
    ok(cmd(client, ADA, "place.archive", {"id": pid2}))
    assert one(owner, "SELECT archived_at FROM place WHERE id = :i", i=pid2).archived_at
