"""Verwaltung für Vereins-Admins (SPEC.md § 3.14): Abteilungen (F-ADM-01), Vereinsrollen (F-ADM-02), Mitglieder
(F-ADM-05: Liste, Vereins-Admin, Sitzungen, App-Sperre), Orte (F-ADM-07), Audit-Log (F-ADM-09). Alles nur für
Vereins-Admins; die letzte Admin-Person kann das Recht nicht abgeben; jede Aktion steht im Audit-Log."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import worker
from clubforge.auth import _load_session, create_session
from clubforge.db import tx
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import sync_until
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
    ("member.set_app_access", {"member_id": str(TOM), "blocked": True, "reason": "Pytest"}),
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


def test_blocked_admin_does_not_count_and_admins_cannot_be_blocked(client, owner):
    """Eine gesperrte Admin-Person zählt nicht für „letzte Admin-Person“; Vereins-Admins lassen sich erst sperren,
    wenn ihnen das Recht entzogen ist."""
    ok(cmd(client, ADA, "member.set_club_admin", {"member_id": str(TOM), "admin": True}))
    try:
        r = cmd(client, ADA, "member.set_app_access", {"member_id": str(TOM), "blocked": True, "reason": "Pytest"})
        assert r.status_code == 409 and code(r) == "member_is_admin"
        with owner.begin() as c:  # z. B. aus der Zeit vor der Regel: Admin und gesperrt
            c.execute(text("UPDATE member SET app_blocked_at = now() WHERE id = :t"), {"t": TOM})
        r = cmd(client, ADA, "member.set_club_admin", {"member_id": str(ADA), "admin": False})
        assert r.status_code == 409 and code(r) == "last_admin"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, is_club_admin = false WHERE id = :t"), {"t": TOM})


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


def test_end_sessions_revokes_keys(client, owner):
    """Auch wenn keine Sitzung mehr offen ist; abgelaufene zählen nicht, die anderer bleiben."""
    made = {uuid7(): (MIA, 1), uuid7(): (MIA, 1), uuid7(): (MIA, -1), uuid7(): (TOM, 1)}
    try:
        with owner.begin() as c:
            for i, (m, days) in made.items():
                c.execute(text("""INSERT INTO personal_key (id, member_id, name, rights, token_hash, expires_at)
                                  VALUES (:i, :m, 'Pytest', '{read}', :h, now() + make_interval(days => :d))"""),
                          {"i": i, "m": m, "h": str(i), "d": days})
        with owner.begin() as c:
            c.execute(text("UPDATE session SET revoked_at = now(), revoked_reason = 'admin' WHERE member_id = :m "
                           "AND revoked_at IS NULL"), {"m": MIA})
        for m, n in ((MIA, 2), (TOM, 1)):
            name = one(owner, "SELECT display_name FROM member WHERE id = :m", m=m).display_name
            listed = client.get("/api/v1/admin/members", params={"q": name}, headers=auth(ADA)).json()["members"]
            assert [x["keys"] for x in listed if x["id"] == str(m)] == [n]
        out = ok(cmd(client, ADA, "member.end_sessions", {"member_id": str(MIA)}))
        assert (out["ended"], out["keys"]) == (0, 2)
        with owner.connect() as c:
            state = dict(c.execute(text("SELECT id, revoked_reason FROM personal_key WHERE id = ANY(:i)"),
                                   {"i": list(made)}).all())
        assert [state[i] for i in made] == ["club_admin", "club_admin", None, None]
        after = one(owner, """SELECT after FROM audit_log WHERE action = 'member.end_sessions' AND target_id = :m
                              ORDER BY at DESC LIMIT 1""", m=MIA).after
        assert (after["sessions"], after["keys"]) == (0, 2)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM personal_key WHERE id = ANY(:i)"), {"i": list(made)})


def test_end_sessions_stops_push(client, owner):
    """Ein verlorenes Handy zeigt danach keine Inhalte mehr: Mit den Sitzungen gehen die Abos, nur die dieser Person."""
    subs = {uuid7(): MIA, uuid7(): MIA, uuid7(): TOM}
    create_session(MIA, "native", device="pytest", platform="test")
    try:
        with owner.begin() as c:
            for i, m in subs.items():
                c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                                  VALUES (:i, :m, :e, :k, :a)"""),
                          {"i": i, "m": m, "e": f"https://push.example.org/{i}", "k": "k" * 87, "a": "a" * 22})
        with tx(TOM) as c, pytest.raises(DBAPIError, match="nur für Vereins-Admins"):
            c.execute(text("SELECT cf_end_push(:m)"), {"m": MIA})
        ok(cmd(client, ADA, "member.end_sessions", {"member_id": str(MIA)}))
        with owner.connect() as c:
            left = c.execute(text("SELECT id FROM push_subscription WHERE id = ANY(:i)"),
                             {"i": list(subs)}).scalars().all()
        assert left == [i for i, m in subs.items() if m == TOM]
        after = one(owner, """SELECT after FROM audit_log WHERE action = 'member.end_sessions' AND target_id = :m
                              ORDER BY at DESC LIMIT 1""", m=MIA).after
        assert after["sessions"] >= 1 and after["push_devices"] >= 2
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM push_subscription WHERE id = ANY(:i)"), {"i": list(subs)})


def test_member_list_only_for_admins(client):
    assert client.get("/api/v1/admin/members", headers=auth(MIA)).status_code == 403
    r = client.get("/api/v1/admin/members", params={"q": "mia"}, headers=auth(ADA))
    assert r.status_code == 200, r.text
    m = next(x for x in r.json()["members"] if x["id"] == str(MIA))
    assert m["email"] == "mia.mitglied@example.org" and m["status"] == "active" and not m["is_club_admin"]
    assert m["last_login_at"] and isinstance(m["rudel"], list)
    full = client.get("/api/v1/admin/members", params={"limit": 500}, headers=auth(ADA)).json()
    assert full["total"] >= len(full["members"]) > 50


def test_active_admins_counts_only_active_unblocked(client, owner, sample_members):
    """Der Admin-Bereich warnt bei nur einer Vereins-Admin-Person; gezählt werden aktive, nicht gesperrte, unabhängig
    von der Suche."""
    def count(q: str = "") -> int:
        r = client.get("/api/v1/admin/members", params={"q": q, "limit": 1}, headers=auth(ADA))
        return r.json()["active_admins"]

    base = count()
    assert base >= 1 and count("niemand-heisst-so") == base
    x, y = sample_members[-2], sample_members[-1]
    try:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET is_club_admin = true WHERE id = :x"), {"x": x})
            c.execute(text("UPDATE member SET is_club_admin = true, app_blocked_at = now() WHERE id = :y"), {"y": y})
        assert count() == base + 1
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :x"), {"x": x})
        assert count() == base
    finally:
        with owner.begin() as c:
            c.execute(text("""UPDATE member SET is_club_admin = false, app_blocked_at = NULL, status = 'active'
                              WHERE id = ANY(:i)"""), {"i": [x, y]})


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
    # dazu ein Termin, den Ada nicht sieht (Gruppe ohne sie): Auch dann „place_in_use“, nicht der allgemeine Konflikt
    hidden = str(uuid7())
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, place_id, created_by)
                          VALUES (:e, 'Pytest-Unsichtbar', now() + interval '3 days', 60, 'private', :p, :m)"""),
                  {"e": hidden, "p": used, "m": MIA})
    try:
        r = cmd(client, ADA, "place.delete", {"id": used})
        assert r.status_code == 409 and code(r) == "place_in_use"
        with owner.begin() as c:
            c.execute(text("UPDATE event SET place_id = NULL WHERE id = :e"), {"e": ev})
        r = cmd(client, ADA, "place.delete", {"id": used})
        assert r.status_code == 409 and code(r) == "place_in_use"
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET place_id = NULL WHERE id = :e"), {"e": ev})
            c.execute(text("DELETE FROM event WHERE id = :e"), {"e": hidden})
    pid2 = new("place")
    ok(cmd(client, ADA, "place.create", {"id": pid2, "name": "Pytest-Platz"}))
    ok(cmd(client, ADA, "place.archive", {"id": pid2}))
    assert one(owner, "SELECT archived_at FROM place WHERE id = :i", i=pid2).archived_at
    assert cmd(client, MIA, "place.unarchive", {"id": pid2}).status_code == 403
    ok(cmd(client, ADA, "place.unarchive", {"id": pid2}))
    ok(cmd(client, ADA, "place.unarchive", {"id": pid2}))  # Wiederholung ändert nichts
    assert one(owner, "SELECT archived_at FROM place WHERE id = :i", i=pid2).archived_at is None
    assert len(audited(owner, "place.unarchive", pid2)) == 1


def audited(owner, action: str, target: UUID | str | None = None) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT actor_id, before, after FROM audit_log WHERE action = :a
                                   AND (CAST(:t AS uuid) IS NULL OR target_id = :t) ORDER BY at"""),
                         {"a": action, "t": target}).all()


def test_app_block_and_unblock(client, owner, sample_members):
    """F-ADM-05 über die Sperre der Moderation (cf_set_app_access): keine Anmeldung, keine Sitzung, kein Sync;
    Entsperren gibt alles frei. Steht als Maßnahme `block` ohne Meldung und im Audit-Log."""
    x = sample_members[-1]
    try:
        sid, raw = create_session(x, "native", device="pytest", platform="test")
        assert code(cmd(client, ADA, "member.set_app_access", {"member_id": str(x), "blocked": True})) \
            == "invalid_command"
        assert code(cmd(client, ADA, "member.set_app_access",
                        {"member_id": str(ADA), "blocked": True, "reason": "Pytest"})) == "forbidden"
        ok(cmd(client, ADA, "member.set_app_access", {"member_id": str(x), "blocked": True, "reason": "Pytest-Sperre"}))
        ok(cmd(client, ADA, "member.set_app_access", {"member_id": str(x), "blocked": True, "reason": "noch mal"}))
        row = one(owner, "SELECT app_blocked_at, app_blocked_reason FROM member WHERE id = :x", x=x)
        assert row.app_blocked_at is not None and row.app_blocked_reason == "Pytest-Sperre"
        assert one(owner, "SELECT revoked_reason FROM session WHERE id = :s", s=sid).revoked_reason == "app_blocked"
        with pytest.raises(Problem) as e:
            _load_session(raw, rotate=True)
        assert (e.value.status, e.value.detail) == (401, "app_blocked")
        sanction = one(owner, """SELECT count(*) AS n FROM member_sanction WHERE member_id = :x AND kind = 'block'
                                   AND report_id IS NULL AND lifted_at IS NULL""", x=x)
        assert sanction.n == 1
        rows, _ = sync_until(POWERSYNC, token_for(x), lambda r, _: not any(r.values()))
        assert not any(rows.values())
        listed = client.get("/api/v1/admin/members", params={"limit": 500}, headers=auth(ADA)).json()["members"]
        m = next(y for y in listed if y["id"] == str(x))
        assert m["app_blocked_at"] and m["app_blocked_reason"] == "Pytest-Sperre"

        ok(cmd(client, ADA, "member.set_app_access", {"member_id": str(x), "blocked": False}))
        row = one(owner, "SELECT app_blocked_at, app_blocked_reason FROM member WHERE id = :x", x=x)
        assert (row.app_blocked_at, row.app_blocked_reason) == (None, None)
        assert one(owner, """SELECT count(*) AS n FROM member_sanction WHERE member_id = :x AND kind = 'block'
                               AND lifted_at IS NULL""", x=x).n == 0
        rows, _ = sync_until(POWERSYNC, token_for(x), lambda r, _: any(r.values()))
        assert any(rows.values())
        entries = audited(owner, "member.set_app_access", x)
        assert [(e.after["blocked"], e.actor_id) for e in entries[-2:]] == [(True, ADA), (False, ADA)]
        assert entries[-1].after["lifted"] == [entries[-2].after["sanction"]]
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :x"),
                      {"x": x})
            c.execute(text("""UPDATE member_sanction SET lifted_at = now() WHERE member_id = :x AND kind = 'block'
                                AND lifted_at IS NULL"""), {"x": x})


def test_admin_actions_are_audited(client, owner):
    """F-ADM-09: wer, was, wann, vorher, nachher; auch Einstellungen und Wartung."""
    d = new("department")
    ok(cmd(client, ADA, "department.create", {"id": d, "name": "Pytest-Audit"}))
    ok(cmd(client, ADA, "department.update", {"id": d, "name": "Pytest-Audit 2"}))
    (e,) = audited(owner, "department.update", d)
    assert (e.actor_id, e.before, e.after) == (ADA, {"name": "Pytest-Audit"}, {"name": "Pytest-Audit 2"})
    # event_defaults hat der Testverein nicht gesetzt; zurücksetzen stellt den Ausgangszustand wieder her
    ok(cmd(client, ADA, "config.set", {"key": "event_defaults", "value": {"reminder_min": 60}}))
    ok(cmd(client, ADA, "config.unset", {"key": "event_defaults"}))
    set_, unset = audited(owner, "config.set")[-1], audited(owner, "config.unset")[-1]
    assert set_.after == {"reminder_min": 60} and unset.before == set_.after
    w = uuid7()
    start = datetime.now(UTC) + timedelta(days=300)
    try:
        ok(cmd(client, ADA, "maintenance.create", {"id": str(w), "starts_at": start.isoformat(),
                                                   "ends_at": (start + timedelta(hours=1)).isoformat()}))
        ok(cmd(client, ADA, "maintenance.cancel", {"id": str(w)}))
        assert len(audited(owner, "maintenance.create", w)) == len(audited(owner, "maintenance.cancel", w)) == 1
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM maintenance_window WHERE id = :w"), {"w": w})


def test_audit_view_only_for_admins_with_filters(client, owner):
    assert client.get("/api/v1/admin/audit", headers=auth(MIA)).status_code == 403
    d = new("department")
    ok(cmd(client, ADA, "department.create", {"id": d, "name": "Pytest-Protokoll"}))
    r = client.get("/api/v1/admin/audit", params={"action": "department.", "limit": 5}, headers=auth(ADA))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["entries"] and all(e["action"].startswith("department.") for e in body["entries"])
    first = body["entries"][0]
    assert first["target_id"] == d and first["actor_name"] and "department.create" in body["actions"]
    later = datetime.now(UTC) + timedelta(minutes=1)
    assert client.get("/api/v1/admin/audit", params={"since": later.isoformat()},
                      headers=auth(ADA)).json()["entries"] == []
    by = client.get("/api/v1/admin/audit", params={"actor_id": str(TOM), "action": "department."},
                    headers=auth(ADA)).json()
    assert all(e["actor_id"] == str(TOM) for e in by["entries"])


def test_unblock_lifts_open_block_without_app_blocked_at(client, owner, sample_members):
    """Randfall: Die Spalte ist schon leer, eine Maßnahme `block` aber noch offen; Entsperren hebt sie trotzdem auf."""
    x = sample_members[-2]
    sid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, created_by)
                          VALUES (:id, :m, 'block', 'Pytest-Altlast', :a)"""), {"id": sid, "m": x, "a": ADA})
    try:
        listed = client.get("/api/v1/admin/members", params={"limit": 500}, headers=auth(ADA)).json()["members"]
        m = next(y for y in listed if y["id"] == str(x))
        assert [b["id"] for b in m["blocks"]] == [str(sid)] and m["blocks"][0]["reason"] == "Pytest-Altlast"
        ok(cmd(client, ADA, "member.set_app_access", {"member_id": str(x), "blocked": False}))
        assert one(owner, "SELECT lifted_by FROM member_sanction WHERE id = :s", s=sid).lifted_by == ADA
        assert audited(owner, "member.set_app_access", x)[-1].after == {"blocked": False, "lifted": [str(sid)]}
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_sanction WHERE id = :s"), {"s": sid})


def test_slow_consumers_run_apart():
    """Die Anmeldeseite (Zitadel) läuft im eigenen Faden, nicht zwischen Benachrichtigungen und Fahrten."""
    assert "login_branding" not in worker.CONSUMERS and "login_branding" in worker.SLOW_CONSUMERS


def test_audit_lists_acting_people(client):
    ok(cmd(client, ADA, "department.create", {"id": new("department"), "name": "Pytest-Handelnde"}))
    actors = client.get("/api/v1/admin/audit", params={"limit": 1}, headers=auth(ADA)).json()["actors"]
    assert str(ADA) in {a["id"] for a in actors} and all(a["name"] for a in actors)


def test_setup_status(client, owner):
    assert client.get("/api/v1/admin/setup", headers=auth(MIA)).status_code == 403
    before = one(owner, "SELECT (SELECT value FROM club_setting WHERE key = 'legal') AS v").v
    try:
        value = {"address": "Musterweg 1", "contact": "x@example.org", "hosting": "Beispiel-Hoster, Karlsruhe"}
        ok(cmd(client, ADA, "config.set", {"key": "legal", "value": value}))
        s = client.get("/api/v1/admin/setup", headers=auth(ADA)).json()
        assert s["legal"] is True and s["legal_missing"] == []
        del value["hosting"]
        ok(cmd(client, ADA, "config.set", {"key": "legal", "value": value}))
        s = client.get("/api/v1/admin/setup", headers=auth(ADA)).json()
        assert s["legal"] is False and s["legal_missing"] == ["hosting"]
        # eine eigene Seite ersetzt den Standardtext samt Platzhaltern
        ok(cmd(client, ADA, "config.set", {"key": "legal", "value": {"privacy_url": "https://example.org/privacy"}}))
        assert client.get("/api/v1/admin/setup", headers=auth(ADA)).json()["legal"] is True
        assert {"second_admin", "logo", "mail"} <= set(s)
    finally:
        ok(cmd(client, ADA, "config.set", {"key": "legal", "value": before}) if before
           else cmd(client, ADA, "config.unset", {"key": "legal"}))
