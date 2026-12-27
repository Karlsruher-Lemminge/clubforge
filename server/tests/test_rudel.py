"""Rudel (F-RUD-01…06): Commands über die HTTP-API, Capabilities (Referenzmodell gegen SQL), Sichtbarkeit."""

import time
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.authz import CAPABILITIES, Dataset, Visibility, db_has_capability
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for

ADA, TOM, MIA, PIA, OLE, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))


CREATED: list[UUID] = []


def purge(owner, ids: list[UUID]) -> None:
    """Entfernt die in Tests angelegten Rudel samt Folgedaten (die Datenbank ist geteilt, kein Zurücksetzen)."""
    if not ids:
        return
    with owner.begin() as c:
        p = {"ids": ids}
        conv = "SELECT id FROM conversation WHERE rudel_id = ANY(:ids)"
        for sql in (
            f"DELETE FROM message_reaction WHERE conversation_id IN ({conv})",
            f"DELETE FROM message WHERE conversation_id IN ({conv})",
            "DELETE FROM conversation WHERE rudel_id = ANY(:ids)",
            "DELETE FROM rudel_join_request WHERE rudel_id = ANY(:ids)",
            "DELETE FROM rudel_capability_grant WHERE rudel_id = ANY(:ids)",
            "DELETE FROM rudel_membership WHERE rudel_id = ANY(:ids)",
            "DELETE FROM rudel WHERE id = ANY(:ids)",
            "DELETE FROM domain_event WHERE aggregate_id = ANY(:ids)",
        ):
            c.execute(text(sql), p)
        c.execute(
            text("DELETE FROM notification WHERE target_url = ANY(:urls)"), {"urls": [f"/groups/{i}" for i in ids]}
        )


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    purge(owner, CREATED)


def cmd(client, who: UUID, name: str, payload: dict, key: UUID | None = None):
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(key or uuid7())})


def ok(r):
    assert r.status_code == 202, r.text
    return r.json()["result"]


def new_rudel(client, visibility="open", name=None, admin=ADA, **extra) -> UUID:
    rid = uuid7()
    CREATED.append(rid)
    ok(cmd(client, admin, "rudel.create", {"id": str(rid), "name": name or f"Pytest {str(rid)[-6:]}",
                                             "visibility": visibility, **extra}))
    return rid


def events(owner, rid: UUID) -> list[str]:
    with owner.connect() as c:
        return [r.type for r in c.execute(text("SELECT type FROM domain_event WHERE aggregate_id = :a ORDER BY seq"),
                                          {"a": rid})]


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


# ---------------------------------------------------------------- Capabilities


def test_capability_sql_matches_reference(owner):
    """cf_has_capability (SQL) und Visibility.has_capability (Referenzmodell) stimmen für alle Paare überein."""
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
        members = list(vis.ds.rows["member"])[:20] + list(PERSONAS.values())
        rudel = list(vis.ds.rows["rudel"])
        diffs = []
        for m in members:
            for r in rudel:
                for cap in CAPABILITIES + ["UNBEKANNT"]:
                    if vis.has_capability(m, r, cap) != db_has_capability(c, m, r, cap):
                        diffs.append((m, r, cap))
        assert not diffs, diffs[:5]


def test_capability_defaults(owner):
    """Standardwerte aus SPEC.md § 4.2."""
    rid = {s: stable("rudel", s) for s in ("alle", "schwimmen", "kasse")}
    with owner.connect() as c:
        has = lambda m, r, cap: db_has_capability(c, m, r, cap)  # noqa: E731
        # normales offenes Rudel: Mitglieder dürfen Termine anlegen, Neuigkeiten nur Admins
        assert has(MIA, rid["schwimmen"], "EVENT_CREATE") and has(MIA, rid["schwimmen"], "CHANNEL_POST")
        assert not has(MIA, rid["schwimmen"], "NEWS_POST") and has(TOM, rid["schwimmen"], "NEWS_POST")
        # „Alle Mitglieder“: nur Vorstand (Ada) – Mia nicht, auch Schreiben im Kanal nicht
        assert has(ADA, rid["alle"], "CHANNEL_POST") and not has(MIA, rid["alle"], "CHANNEL_POST")
        # Nicht-Mitglied: nie
        assert not has(MIA, rid["kasse"], "TOPIC_CREATE") and not has(EVA, rid["schwimmen"], "TOPIC_CREATE")
        # Vereins-Admin hat implizit alles, aber nur als Mitglied (SPEC.md § 4.1 Fußnote 1)
        assert has(ADA, rid["kasse"], "NEWS_POST") and not has(ADA, rid["schwimmen"], "NEWS_POST")


def test_department_auto_defaults(owner):
    auto = stable("rudel", "tri-allgemein")
    with owner.connect() as c:
        assert db_has_capability(c, TOM, auto, "EVENT_CREATE")  # Admin und Trainer:in
        assert not db_has_capability(c, MIA, auto, "EVENT_CREATE")
        assert db_has_capability(c, MIA, auto, "TOPIC_CREATE")


# ---------------------------------------------------------------- Anlegen, Verwalten


def test_create_makes_channel_grants_and_admin(client, owner):
    rid = new_rudel(client, "private", description="Nur für Pytest", icon="hand-coins")
    r = one(owner, "SELECT member_count, visibility, department_id FROM rudel WHERE id = :r", r=rid)
    assert (r.member_count, r.visibility) == (1, "private")
    assert one(
        owner, "SELECT role FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=ADA
    ).role == "admin"
    assert one(owner, "SELECT count(*) AS n FROM conversation WHERE rudel_id = :r AND kind = 'channel'", r=rid).n == 1
    assert one(owner, "SELECT count(*) AS n FROM rudel_capability_grant WHERE rudel_id = :r", r=rid).n == 6
    assert events(owner, rid) == ["RudelCreated"]


def test_create_requires_club_admin_and_validates(client):
    assert cmd(client, MIA, "rudel.create", {"id": str(uuid7()), "name": "Nope"}).status_code == 403
    assert cmd(client, ADA, "rudel.create", {"id": str(uuid7()), "name": "X"}).status_code == 422
    assert cmd(client, ADA, "rudel.create", {"id": str(uuid7()), "name": "Okay", "color": "rot"}).status_code == 422
    assert cmd(client, ADA, "rudel.create", {"id": str(uuid7()), "name": "Okay", "icon": "../ufo"}).status_code == 422
    assert cmd(
        client, ADA, "rudel.create", {"id": str(uuid7()), "name": "Okay", "kind": "all_members"}
    ).status_code == 422


def test_create_is_idempotent(client, owner):
    rid, key = uuid7(), uuid7()
    CREATED.append(rid)
    payload = {"id": str(rid), "name": f"Idempotent {str(rid)[-6:]}"}
    assert cmd(client, ADA, "rudel.create", payload, key).status_code == 202
    assert cmd(client, ADA, "rudel.create", payload, key).status_code == 202
    assert one(owner, "SELECT count(*) AS n FROM rudel WHERE id = :r", r=rid).n == 1
    assert events(owner, rid) == ["RudelCreated"]


def test_update_permissions(client, owner):
    rid = new_rudel(client, "open")
    ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
    # Rudel-Admin (kein Vereins-Admin): Beschreibung, Icon, Farbe ja; Sichtbarkeit und Name nein
    assert ok(cmd(client, TOM, "rudel.update", {"rudel_id": str(rid), "description": "neu", "color": "#112233"}))
    assert cmd(client, TOM, "rudel.update", {"rudel_id": str(rid), "visibility": "private"}).status_code == 403
    assert cmd(client, TOM, "rudel.update", {"rudel_id": str(rid), "name": "Anders"}).status_code == 403
    assert cmd(client, MIA, "rudel.update", {"rudel_id": str(rid), "description": "x"}).status_code == 403
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "request", "name": "Umbenannt"}))
    r = one(owner, "SELECT description, color, visibility, name FROM rudel WHERE id = :r", r=rid)
    assert (r.description, r.color, r.visibility, r.name) == ("neu", "#112233", "request", "Umbenannt")
    assert "RudelVisibilityChanged" in events(owner, rid)


def test_visibility_change_updates_public_admin_scope(client, owner):
    rid = new_rudel(client, "open")
    assert one(
        owner, "SELECT aud_public FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=ADA
    ).aud_public
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "private"}))
    assert not one(
        owner, "SELECT aud_public FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=ADA
    ).aud_public
    ok(cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "visibility": "request"}))
    assert one(
        owner, "SELECT aud_public FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=ADA
    ).aud_public


def test_private_rudel_invisible_to_non_members(client):
    rid = new_rudel(client, "private")
    for who in (MIA, EVA):
        for name in ("rudel.join", "rudel.leave", "rudel.archive"):
            assert cmd(client, who, name, {"rudel_id": str(rid)}).status_code in (403, 404), name
        assert cmd(client, who, "rudel.update", {"rudel_id": str(rid), "description": "x"}).status_code == 404


def test_archive(client, owner):
    rid = new_rudel(client, "open")
    ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))
    conv = one(owner, "SELECT id FROM conversation WHERE rudel_id = :r", r=rid).id
    assert cmd(client, MIA, "rudel.archive", {"rudel_id": str(rid)}).status_code == 403  # nur Vereins-Admins
    ok(cmd(client, ADA, "rudel.archive", {"rudel_id": str(rid)}))
    assert events(owner, rid)[-1] == "RudelArchived"
    # kein Schreiben, kein Beitritt, keine Verwaltung (F-RUD-05 AK3)
    r = cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(conv), "body": "hallo"})
    assert r.status_code == 409 and r.json()["code"] == "rudel_archived"
    r = cmd(client, EVA, "rudel.join", {"rudel_id": str(rid)})
    assert r.status_code == 409 and r.json()["code"] == "rudel_archived"
    assert cmd(client, ADA, "rudel.update", {"rudel_id": str(rid), "description": "x"}).status_code == 409
    assert cmd(client, ADA, "rudel.archive", {"rudel_id": str(rid)}).status_code == 202  # idempotent


# ---------------------------------------------------------------- Beitritt


def test_open_rudel_join_leave(client, owner):
    rid = new_rudel(client, "open")
    assert ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))["status"] == "joined"
    assert ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))["status"] == "member"
    assert one(owner, "SELECT member_count FROM rudel WHERE id = :r", r=rid).member_count == 2
    # Mitglied darf im Kanal schreiben (CHANNEL_POST: alle Mitglieder)
    conv = one(owner, "SELECT id FROM conversation WHERE rudel_id = :r", r=rid).id
    ok(cmd(client, MIA, "message.send", {"id": str(uuid7()), "conversation_id": str(conv), "body": "hi"}))
    assert ok(cmd(client, MIA, "rudel.leave", {"rudel_id": str(rid)}))["status"] == "left"
    assert one(owner, "SELECT member_count FROM rudel WHERE id = :r", r=rid).member_count == 1
    assert events(owner, rid) == ["RudelCreated", "RudelMemberJoined", "RudelMemberLeft"]


def test_join_idempotent_by_key(client, owner):
    rid, key = new_rudel(client, "open"), uuid7()
    cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}, key)
    cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}, key)
    assert events(owner, rid).count("RudelMemberJoined") == 1


def test_join_request_flow(client, owner):
    rid = new_rudel(client, "request")
    assert ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))["status"] == "requested"
    r = ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))
    assert r["status"] == "requested" and r["duplicate"]
    assert not one(owner, "SELECT 1 FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=MIA)
    req = UUID(r["request_id"])
    # nur Rudel-Admins entscheiden
    assert cmd(
        client, PIA, "rudel.decide_join_request", {"request_id": str(req), "approve": True}
    ).status_code in (403, 404)
    assert cmd(client, MIA, "rudel.decide_join_request", {"request_id": str(req), "approve": True}).status_code == 403
    assert ok(
        cmd(client, ADA, "rudel.decide_join_request", {"request_id": str(req), "approve": True})
    )["status"] == "approved"
    assert one(owner, "SELECT 1 FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=MIA)
    assert cmd(client, ADA, "rudel.decide_join_request", {"request_id": str(req), "approve": False}).status_code == 409
    assert events(owner, rid) == ["RudelCreated", "RudelJoinRequested", "RudelMemberJoined", "RudelJoinDecided"]


def test_join_request_rejected_then_again(client, owner):
    rid = new_rudel(client, "request")
    req = ok(cmd(client, EVA, "rudel.join", {"rudel_id": str(rid)}))["request_id"]
    ok(cmd(client, ADA, "rudel.decide_join_request", {"request_id": req, "approve": False}))
    assert not one(owner, "SELECT 1 FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=EVA)
    assert ok(cmd(client, EVA, "rudel.join", {"rudel_id": str(rid)}))["request_id"] == req  # neue Anfrage, gleiche ID
    assert one(owner, "SELECT status FROM rudel_join_request WHERE id = :i", i=req).status == "pending"


def test_private_and_auto_rudel_not_joinable(client):
    rid = new_rudel(client, "private")
    assert cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}).status_code in (403, 404)
    auto = stable("rudel", "tri-allgemein")
    assert cmd(client, EVA, "rudel.join", {"rudel_id": str(auto)}).status_code == 403


def test_notifications_for_requests(client, owner):
    rid = new_rudel(client, "request")
    req = ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))["request_id"]
    ok(cmd(client, ADA, "rudel.decide_join_request", {"request_id": req, "approve": True}))
    deadline = time.time() + 20
    while time.time() < deadline:
        n = one(owner, "SELECT count(*) AS n FROM notification WHERE target_url = :u", u=f"/groups/{rid}").n
        if n >= 2:
            break
        time.sleep(0.5)
    assert n == 2  # eine Anfrage an die Admin (Ada), eine Bestätigung an Mia
    assert one(owner, "SELECT count(*) AS n FROM notification WHERE target_url = :u AND member_id = :m",
               u=f"/groups/{rid}", m=MIA).n == 1


# ---------------------------------------------------------------- Mitglieder und Rollen


def test_members_roles_and_last_admin(client, owner):
    rid = new_rudel(client, "open")
    body = {"rudel_id": str(rid), "member_id": str(PIA)}
    assert cmd(client, MIA, "rudel.add_member", body).status_code in (403, 404)  # kein Mitglied / kein Admin
    assert ok(cmd(client, ADA, "rudel.add_member", body))["status"] == "added"
    assert cmd(client, PIA, "rudel.add_member", {**body, "member_id": str(OLE)}).status_code == 403
    # letzte Admin bleibt (F-RUD-03 AK2)
    r = cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(ADA), "role": "member"})
    assert r.status_code == 409 and r.json()["code"] == "last_admin"
    assert cmd(client, ADA, "rudel.leave", {"rudel_id": str(rid)}).json()["code"] == "last_admin"
    assert cmd(
        client, ADA, "rudel.remove_member", {"rudel_id": str(rid), "member_id": str(ADA)}
    ).json()["code"] == "last_admin"
    ok(cmd(client, ADA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(PIA), "role": "admin"}))
    ok(cmd(client, PIA, "rudel.set_role", {"rudel_id": str(rid), "member_id": str(ADA), "role": "member"}))
    assert ok(
        cmd(client, PIA, "rudel.remove_member", {"rudel_id": str(rid), "member_id": str(ADA)})
    )["status"] == "removed"
    assert one(owner, "SELECT member_count FROM rudel WHERE id = :r", r=rid).member_count == 1


def test_add_member_resolves_pending_request(client, owner):
    rid = new_rudel(client, "request")
    req = ok(cmd(client, EVA, "rudel.join", {"rudel_id": str(rid)}))["request_id"]
    ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(EVA)}))
    assert one(owner, "SELECT status FROM rudel_join_request WHERE id = :i", i=req).status == "approved"


def test_system_rudel_cannot_be_left(client):
    for slug in ("alle", "tri-allgemein"):
        r = cmd(client, MIA, "rudel.leave", {"rudel_id": str(stable("rudel", slug))})
        assert r.status_code == 409 and r.json()["code"] == "cannot_leave", slug


def test_hide(client, owner):
    rid = new_rudel(client, "open")
    ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))
    ok(cmd(client, MIA, "rudel.hide", {"rudel_id": str(rid), "hidden": True}))
    assert one(owner, "SELECT hidden FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=MIA).hidden
    assert cmd(client, EVA, "rudel.hide", {"rudel_id": str(rid), "hidden": True}).status_code == 404


# ---------------------------------------------------------------- Capabilities setzen


def test_set_capabilities(client, owner):
    rid = new_rudel(client, "open")
    ok(cmd(client, MIA, "rudel.join", {"rudel_id": str(rid)}))
    with owner.connect() as c:
        assert db_has_capability(c, MIA, rid, "EVENT_CREATE")
    # nur Rudel-Admins; Mia ist Mitglied
    body = {"rudel_id": str(rid), "capability": "EVENT_CREATE", "subjects": [{"type": "admins"}]}
    assert cmd(client, MIA, "rudel.set_capabilities", body).status_code == 403
    ok(cmd(client, ADA, "rudel.set_capabilities", body))
    with owner.connect() as c:
        assert not db_has_capability(c, MIA, rid, "EVENT_CREATE")
        assert db_has_capability(c, ADA, rid, "EVENT_CREATE")
    # Vereinsrolle und einzelne Person
    trainer = one(owner, "SELECT id FROM club_role WHERE name = 'Trainer:in'").id
    ok(cmd(client, ADA, "rudel.set_capabilities", {**body, "subjects": [{"type": "member", "id": str(MIA)}]}))
    with owner.connect() as c:
        assert db_has_capability(c, MIA, rid, "EVENT_CREATE")
    ok(cmd(client, ADA, "rudel.set_capabilities", {**body, "subjects": [{"type": "role", "id": str(trainer)}]}))
    with owner.connect() as c:
        assert not db_has_capability(c, MIA, rid, "EVENT_CREATE")
    bad = {**body, "subjects": [{"type": "role"}]}
    assert cmd(client, ADA, "rudel.set_capabilities", bad).status_code == 422
    bad = {**body, "capability": "ALLES"}
    assert cmd(client, ADA, "rudel.set_capabilities", bad).status_code == 422
    # Wer nicht (mehr) Mitglied ist, hat keine Capability – auch Vereins-Admins nicht (SPEC.md § 4.1 Fußnote 1)
    ok(cmd(client, ADA, "rudel.remove_member", {"rudel_id": str(rid), "member_id": str(MIA)}))
    with owner.connect() as c:
        assert not db_has_capability(c, MIA, rid, "EVENT_CREATE")


def test_add_members_in_one_step(client, owner):
    """Verwaltung › Mitglieder: mehrere auf einmal, mit denselben Folgen je Person wie `rudel.add_member`."""
    rid = new_rudel(client, "request")
    req = ok(cmd(client, EVA, "rudel.join", {"rudel_id": str(rid)}))["request_id"]
    body = {"rudel_id": str(rid), "member_ids": [str(PIA), str(EVA), str(PIA), str(ADA), str(uuid7())]}
    assert cmd(client, MIA, "rudel.add_members", body).status_code == 403
    key = uuid7()
    assert ok(cmd(client, ADA, "rudel.add_members", body, key)) == {"added": 2, "already": 1, "skipped": 1}
    assert ok(cmd(client, ADA, "rudel.add_members", body, key))["added"] == 2  # gleicher Schlüssel, gleiche Antwort
    assert ok(cmd(client, ADA, "rudel.add_members", body)) == {"added": 0, "already": 3, "skipped": 1}
    assert events(owner, rid).count("RudelMemberAdded") == events(owner, rid).count("RudelMemberJoined") == 2
    assert one(owner, "SELECT status FROM rudel_join_request WHERE id = :i", i=req).status == "approved"
    m = one(owner, "SELECT id, role FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=PIA)
    assert (m.id, m.role) == (stable("rudel_membership", rid, PIA), "member")
    assert one(owner, "SELECT role FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=rid, m=ADA).role \
        == "admin"  # wer schon drin ist, behält die Rolle
    log = one(owner, "SELECT after FROM audit_log WHERE action = 'rudel.add_members' AND target_id = :r", r=rid)
    assert sorted(log.after["member_ids"]) == sorted([str(PIA), str(EVA)])


def test_add_members_limits_and_group_admins(client, owner):
    rid = new_rudel(client, "open")
    many = {"rudel_id": str(rid), "member_ids": [str(uuid7()) for _ in range(201)]}
    assert cmd(client, ADA, "rudel.add_members", many).status_code == 422
    assert cmd(client, ADA, "rudel.add_members", {"rudel_id": str(rid), "member_ids": []}).status_code == 422
    ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(rid), "member_id": str(TOM), "role": "admin"}))
    assert ok(cmd(client, TOM, "rudel.add_members", {"rudel_id": str(rid), "member_ids": [str(OLE)]}))["added"] == 1
    ok(cmd(client, ADA, "rudel.archive", {"rudel_id": str(rid)}))
    assert cmd(client, ADA, "rudel.add_members", {"rudel_id": str(rid), "member_ids": [str(MIA)]}).status_code == 409
