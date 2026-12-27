"""Ansprechpersonen und Rollenseite (F-MEM-06, F-ADM-02, F-ADM-11, Migration 0103): Reihenfolge, Personen einer Rolle,
„Was darf diese Rolle?“ und „Hilfe zur App“. Kein Recht ändert sich, verborgene Rollen erreichen andere nie."""

import threading
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync
from .test_chats import cmd, code, ok, one
from .test_plugins_registry import example, insert, remove_all

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))
MADE: list[UUID] = []


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


def run(owner, sql: str, **p) -> None:
    with owner.begin() as c:
        c.execute(text(sql), p)


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    with owner.connect() as c:
        order = c.execute(text("SELECT id, sort FROM club_role")).all()
    yield
    with owner.begin() as c:
        c.execute(text("UPDATE member SET is_club_admin = false WHERE id = :t"), {"t": TOM})
        c.execute(text("UPDATE member SET app_help = true WHERE NOT app_help"))
        for sql in ("DELETE FROM rudel_capability_grant WHERE subject_id = ANY(:r)",
                    "DELETE FROM member_role WHERE club_role_id = ANY(:r)", "DELETE FROM club_role WHERE id = ANY(:r)"):
            c.execute(text(sql), {"r": MADE})
        for r in order:
            c.execute(text("UPDATE club_role SET sort = :s WHERE id = :i"), {"s": r.sort, "i": r.id})


def new_role(client, name: str, **extra) -> str:
    rid = uuid7()
    MADE.append(rid)
    ok(cmd(client, ADA, "club_role.create", {"id": str(rid), "name": f"Pytest {name} {str(rid)[-6:]}", **extra}))
    return str(rid)


def info(client, rid: str) -> dict:
    r = client.get("/api/v1/admin/club-roles", headers=auth(ADA))
    assert r.status_code == 200, r.text
    return next(x for x in r.json()["roles"] if x["id"] == rid)


@pytest.mark.parametrize(("name", "payload"), [
    ("club_role.sort", {"ids": [str(uuid7())]}),
    ("club_role.set_members", {"id": str(uuid7()), "add": [str(TOM)]}),
    ("member.set_app_help", {"member_id": str(ADA), "show": False}),
])
def test_only_club_admins_write(client, name, payload):
    r = cmd(client, MIA, name, payload)
    assert r.status_code == 403 and code(r) == "forbidden"


@pytest.mark.parametrize("path", ["club-roles", f"club-roles/{uuid7()}/members", "club-admins"])
def test_only_club_admins_read(client, path):
    assert client.get(f"/api/v1/admin/{path}", headers=auth(MIA)).status_code == 403


def test_new_roles_come_last_and_sort_is_audited(client, owner):
    a, b = new_role(client, "Eins"), new_role(client, "Zwei")
    sort = {r.id: r.sort for r in owner.connect().execute(text("SELECT id, sort FROM club_role"))}
    assert sort[UUID(b)] == max(sort.values()) and sort[UUID(a)] == sort[UUID(b)] - 1
    got = ok(cmd(client, ADA, "club_role.sort", {"ids": [b, str(uuid7()), a]}))["ids"]
    assert got[:2] == [b, a] and len(got) == len(sort)  # Unbekanntes fällt weg, nicht Genanntes folgt
    assert one(owner, "SELECT sort FROM club_role WHERE id = :i", i=b).sort == 1
    last = one(owner, "SELECT after FROM audit_log WHERE action = 'club_role.sort' ORDER BY at DESC LIMIT 1")
    assert last.after == {"value": got}


def test_older_apps_keep_the_contact_switch(client, owner):
    rid = new_role(client, "Kontakt")
    def contact() -> bool:
        return one(owner, "SELECT show_as_contact AS v FROM club_role WHERE id = :i", i=rid).v
    base = {"id": rid, "name": f"Pytest Kontakt {rid[-6:]}", "show_in_profile": True, "may_send_important": False}
    assert contact()
    ok(cmd(client, ADA, "club_role.update", {**base, "show_as_contact": False}))
    ok(cmd(client, ADA, "club_role.update", base))
    assert not contact()


def test_members_change_only_this_role(client, owner):
    a, b = new_role(client, "A"), new_role(client, "B")
    ok(cmd(client, ADA, "member.set_roles", {"member_id": str(MIA), "role_ids": [a]}))
    assert ok(cmd(client, ADA, "club_role.set_members", {"id": b, "add": [str(MIA), str(OLE)]}))["changed"] == 2
    assert ok(cmd(client, ADA, "club_role.set_members", {"id": b, "add": [str(MIA)]}))["changed"] == 0
    def held(m: UUID) -> set[str]:
        with owner.connect() as c:
            return {str(x) for x in c.execute(text("SELECT club_role_id FROM member_role WHERE member_id = :m"),
                                              {"m": m}).scalars()} & {a, b}
    assert held(MIA) == {a, b} and held(OLE) == {b}
    people = client.get(f"/api/v1/admin/club-roles/{b}/members", headers=auth(ADA)).json()
    assert all(p["first_name"] and p["last_name"] for p in people)
    assert {p["id"] for p in people} == {str(MIA), str(OLE)} and info(client, b)["people"] == 2
    ok(cmd(client, ADA, "club_role.set_members", {"id": b, "remove": [str(MIA)]}))
    assert held(MIA) == {a}
    assert one(owner, """SELECT after FROM audit_log WHERE action = 'member.set_roles' AND target_id = :m
                         ORDER BY at DESC LIMIT 1""", m=MIA).after == {"value": [a]}
    assert cmd(client, ADA, "club_role.set_members", {"id": str(uuid7()), "add": [str(MIA)]}).status_code == 404


def test_rights_name_groups_but_not_foreign_private_ones(client, owner):
    rid = new_role(client, "Rechte")
    assert info(client, rid)["rights"] == []
    with owner.begin() as c:
        mine = c.execute(text("""SELECT r.id, r.name FROM rudel r JOIN rudel_membership m ON m.rudel_id = r.id
                                 WHERE m.member_id = :a AND r.archived_at IS NULL LIMIT 1"""), {"a": ADA}).one()
        private, gone = uuid7(), uuid7()
        for g, archived in ((private, "NULL"), (gone, "now()")):
            c.execute(text(f"""INSERT INTO rudel (id, name, slug, visibility, archived_at)
                               VALUES (:g, 'Pytest geheim', :s, 'private', {archived})"""),
                      {"g": g, "s": f"pytest-{g}"})
        for g, cap in ((mine.id, "EVENT_CREATE"), (private, "EVENT_CREATE"), (mine.id, "NEWS_POST"),
                       (gone, "TOPIC_CREATE")):
            c.execute(text("""INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
                              VALUES (:i, :g, :c, 'role', :r)"""), {"i": uuid7(), "g": g, "c": cap, "r": rid})
        c.execute(text("UPDATE club_role SET may_send_important = true WHERE id = :r"), {"r": rid})
    try:
        r = client.get("/api/v1/admin/club-roles", headers=auth(ADA))
        assert "Pytest geheim" not in r.text and str(private) not in r.text
        rights = {x["key"]: x for x in info(client, rid)["rights"]}
        assert list(rights) == ["important", "EVENT_CREATE", "NEWS_POST"]  # archivierte Gruppe zählt nicht
        assert rights["EVENT_CREATE"]["groups"] == [{"id": str(mine.id), "name": mine.name, "mine": True},
                                                    {"id": None, "name": None, "mine": False}]
    finally:
        run(owner, "DELETE FROM rudel_capability_grant WHERE subject_id = :r", r=rid)
        run(owner, "DELETE FROM rudel WHERE id IN (:a, :b)", a=private, b=gone)


def test_rights_from_apps_and_plugins_need_the_module(client, owner):
    rid = new_role(client, "Programme")
    app, app_role, slug = uuid7(), uuid7(), f"pytest-rollen-{str(rid)[-6:]}"
    doc = example("auslagen", slug)
    role = doc["roles"][0]
    pid, _ = insert(owner, doc, [], roles=((role["id"], rid, None),))
    with owner.begin() as c:
        c.execute(text("""INSERT INTO oidc_app (id, client_id, name, start_url, redirect_uris, secret_hash)
                          VALUES (:i, :c, 'Pytest-App', 'https://app.example.org',
                                  '{https://app.example.org/cb}', 'x')"""),
                  {"i": app, "c": str(app)})
        c.execute(text("INSERT INTO oidc_app_role VALUES (:i, :a, 'kasse', 'Kasse')"), {"i": app_role, "a": app})
        for target, col, x in (("personal:read", None, None), ("app", "app_id", app),
                               ("app_role", "app_role_id", app_role), ("plugin", "plugin_id", pid)):
            extra = (f", {col}", ", :x") if col else ("", "")
            c.execute(text(f"""INSERT INTO access_grant (id, target, subject_type, club_role{extra[0]})
                               VALUES (:i, :t, 'club_role', :r{extra[1]})"""),
                      {"i": uuid7(), "t": target, "r": rid} | ({"x": x} if col else {}))
    with owner.connect() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
    try:
        for on in (True, False):
            ok(cmd(client, ADA, "config.set", {"key": "modules", "value": {
                **(before or {}), "personal_api": on, "apps": on, "integrations": on}}))
            rights = info(client, rid)["rights"]
            assert [(x["kind"], x["key"]) for x in rights] == (
                [("app", str(app)), ("plugin", slug), ("personal", "personal:read")] if on else [])
            if on:
                a, p = rights[:2]
                assert (a["name"], a["use"], a["roles"]) == ("Pytest-App", True, ["Kasse"])
                assert (p["name"]["de"], p["use"]) == (doc["name"]["de"], True)
                assert [x["de"] for x in p["roles"]] == [role["label"]["de"]]
    finally:
        if before is None:
            ok(cmd(client, ADA, "config.unset", {"key": "modules"}))
        else:
            ok(cmd(client, ADA, "config.set", {"key": "modules", "value": before}))
        run(owner, "DELETE FROM oidc_app WHERE id = :a", a=app)
        run(owner, "DELETE FROM access_grant WHERE club_role = :r", r=rid)
        remove_all(owner, [slug])


def test_app_help_keeps_one_person(client, owner):
    def show(who: UUID, on: bool):
        return cmd(client, ADA, "member.set_app_help", {"member_id": str(who), "show": on})
    r = show(ADA, False)
    assert r.status_code == 409 and code(r) == "last_app_help"
    r = show(MIA, False)
    assert r.status_code == 409 and code(r) == "not_club_admin"
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": True}))
    try:
        # wer für andere nicht sichtbar ist, zählt nicht
        run(owner, "UPDATE member SET app_deletion_at = now() + interval '30 days' WHERE id = :t", t=TOM)
        assert code(show(ADA, False)) == "last_app_help"
        run(owner, "UPDATE member SET app_deletion_at = NULL WHERE id = :t", t=TOM)
        ok(show(ADA, False))
        assert code(show(TOM, False)) == "last_app_help"
        people = {p["id"]: p for p in client.get("/api/v1/admin/club-admins", headers=auth(ADA)).json()}
        assert not people[str(ADA)]["app_help"] and people[str(TOM)]["app_help"]
        assert "Vorstand" in people[str(ADA)]["roles"]
        # das Recht hängt nicht daran
        ok(cmd(client, ADA, "department.sort", {"ids": [str(uuid7())]}))
        ok(show(ADA, True))
        # gleichzeitig: genau eine Person kommt durch
        got: list[int] = []
        ts = [threading.Thread(target=lambda m=m: got.append(show(m, False).status_code)) for m in (ADA, TOM)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        assert sorted(got) == [202, 409]
    finally:
        run(owner, "UPDATE member SET app_deletion_at = NULL WHERE id = :t", t=TOM)
        ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": False}))
        run(owner, "UPDATE member SET app_help = true WHERE id IN (:a, :t)", a=ADA, t=TOM)


def test_appointed_again_starts_visible(client, owner):
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": True}))
    ok(cmd(client, ADA, "member.set_app_help", {"member_id": str(TOM), "show": False}))
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": False}))
    assert one(owner, "SELECT app_help FROM member WHERE id = :t", t=TOM).app_help


def test_device_gets_help_flag_but_no_hidden_assignment(client, owner):
    """Wer eine verborgene Rolle hat, erfährt auf dem Gerät nur die Person selbst."""
    rid = new_role(client, "Verborgen", show_in_profile=False)
    ok(cmd(client, ADA, "club_role.set_members", {"id": rid, "add": [str(OLE)]}))
    data: dict[str, dict[str, dict]] = {}
    rows, _ = initial_sync(POWERSYNC, token_for(MIA), data=data)
    assert data["member"][str(ADA)]["app_help"] in (1, True)
    assert not any(rid in (r["role_ids"] or "") for r in data["sync_member_public"].values())
    assert {r["member_id"] for r in data.get("member_role", {}).values()} <= {str(MIA)}
    assert {"sort", "show_as_contact"} <= set(next(iter(data["club_role"].values())))
