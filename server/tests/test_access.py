"""Freigabe (Entwurf 0.9 § 2, Migration 0055): wer Plugins, persönliche Keys und MCP nutzen darf.

Geprüft wird an eigenen Personen, Rollen und Gruppen in einer Transaktion, die am Ende zurückgeht: Der Worker des Stacks
sieht nichts davon. Die Vorgabe zu `personal:*` (0057) räumt `c` dort weg; nur `installed` legt wirklich ein Plugin
an."""

import json
from collections.abc import Iterator
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy import Connection, text
from sqlalchemy.exc import DBAPIError

from clubforge import access, lifecycle
from clubforge.access import EVERYONE, Access
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_chats import cmd
from .test_chats import ok as accepted
from .test_plugins_admin import calendar, call, logged, ok, slug, upload  # noqa: F401 (slug ist eine Fixture)

ADA, MIA, OLE = (PERSONAS[k] for k in ("ada", "mia", "ole"))
T = "personal:read"
NOBODY = Access(everyone=False, club_admins=False, club_roles=[], rudel_ids=[], member_ids=[])


def pick(**changes) -> Access:
    return NOBODY.model_copy(update=changes)


def run(c: Connection, sql: str, **p) -> None:
    c.execute(text(sql), p)


def as_member(c: Connection, m: UUID) -> None:
    run(c, "SELECT set_config('app.member_id', :m, true)", m=str(m))


@pytest.fixture
def c(owner) -> Iterator[Connection]:
    """Eigentümer: legt an und prüft; die Transaktion geht am Ende zurück."""
    with owner.connect() as conn:
        tx = conn.begin()
        run(conn, "DELETE FROM access_grant WHERE target LIKE 'personal:%'")
        yield conn
        tx.rollback()


def person(c: Connection, **cols) -> UUID:
    m = uuid7()
    run(c, "INSERT INTO member (id, display_name, first_name, last_name, status, first_login_at) "
           "VALUES (:m, 'Paula Freigabe', 'Paula', 'Freigabe', 'active', now())", m=m)
    for col, v in cols.items():
        run(c, f"UPDATE member SET {col} = :v WHERE id = :m", v=v, m=m)
    return m


def role(c: Connection, *members: UUID) -> UUID:
    r = uuid7()
    run(c, "INSERT INTO club_role (id, name) VALUES (:r, :n)", r=r, n=f"Pytest Freigabe {r}")
    for m in members:
        run(c, "INSERT INTO member_role (id, member_id, club_role_id) VALUES (:i, :m, :r)", i=uuid7(), m=m, r=r)
    return r


def group(c: Connection, *members: UUID, visibility: str = "open") -> UUID:
    g = uuid7()
    run(c, "INSERT INTO rudel (id, name, slug, visibility) VALUES (:g, :n, :n, :v)", g=g, n=f"pytest-{g}", v=visibility)
    for m in members:
        run(c, "INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :g, :m)", i=uuid7(), g=g, m=m)
    return g


def grant(c: Connection, a: Access, target: str = T) -> None:
    access.write(c, ADA, target, a)


def may(c: Connection, m: UUID, target: str = T) -> bool:
    return access.may_use(c, target, m)


# ---------------------------------------------------------------- Prüfen


def test_ohne_zeile_darf_niemand(c):
    assert not may(c, person(c)) and not may(c, ADA)  # auch kein Vereins-Admin
    assert not may(c, uuid7()) and not may(c, ADA, "personal:unbekannt")
    grant(c, EVERYONE)
    assert may(c, ADA) and not may(c, uuid7())
    assert not may(c, ADA, "personal:write")  # jedes Ziel für sich
    assert not access.may_use(c, T, ADA, uuid7())


def test_alle(c):
    grant(c, EVERYONE)
    assert may(c, person(c))


def test_vereins_admins(c):
    m = person(c, is_club_admin=True)
    grant(c, pick(club_admins=True))
    assert may(c, m) and not may(c, person(c))
    run(c, "UPDATE member SET is_club_admin = false WHERE id = :m", m=m)
    assert not may(c, m)


def test_vereinsrolle_wirkt_nur_solange_sie_besteht(c):
    m, other = person(c), person(c)
    r = role(c, m)
    role(c, other)
    grant(c, pick(club_roles=[r]))
    assert may(c, m) and not may(c, other)
    run(c, "DELETE FROM member_role WHERE member_id = :m", m=m)
    assert not may(c, m)


@pytest.mark.parametrize("change", ["visibility = 'private'", "archived_at = now()"])
def test_gruppe_privat_oder_archiviert_zaehlt_nicht(c, change):
    m = person(c)
    g = group(c, m)
    grant(c, pick(rudel_ids=[g]))
    assert may(c, m) and not may(c, person(c))
    run(c, f"UPDATE rudel SET {change} WHERE id = :g", g=g)
    assert not may(c, m)


def test_gruppe_verlassen(c):
    m = person(c)
    g = group(c, m)
    grant(c, pick(rudel_ids=[g]))
    run(c, "DELETE FROM rudel_membership WHERE member_id = :m AND rudel_id = :g", m=m, g=g)
    assert not may(c, m)


def test_einzelne_person(c):
    m = person(c)
    grant(c, pick(member_ids=[m]))
    assert may(c, m) and not may(c, person(c))


@pytest.mark.parametrize("change", ["status = 'inactive'", "app_blocked_at = now()", "app_deletion_at = now()"])
def test_gesperrt_geloescht_ausgetreten(c, change):
    """Jede Art von Eintrag endet, nicht nur „alle“."""
    m = person(c, is_club_admin=True)
    ways = [EVERYONE, pick(club_admins=True), pick(club_roles=[role(c, m)]), pick(rudel_ids=[group(c, m)]),
            pick(member_ids=[m])]
    for way in ways:
        grant(c, way)
        assert may(c, m), way
        with c.begin_nested() as sp:
            run(c, f"UPDATE member SET {change} WHERE id = :m", m=m)
            assert not may(c, m), way
            sp.rollback()


# ---------------------------------------------------------------- Schreiben


def test_nur_vereins_admins_schreiben(c, api_engine):
    with pytest.raises(Problem) as e:
        access.write(c, MIA, T, EVERYONE)
    assert e.value.status == 403 and access.read(c, T) == NOBODY
    # auch an der API vorbei: RLS
    with api_engine.connect() as api:
        as_member(api, MIA)
        assert api.execute(text("SELECT count(*) FROM access_grant")).scalar() == 0
        with pytest.raises(DBAPIError, match="row-level security"):
            run(api, "INSERT INTO access_grant (id, target, subject_type) VALUES (:i, :t, 'everyone')", i=uuid7(), t=T)


def test_admin_schreibt_unter_rls(api_engine):
    """Wie die API, im Kontext der Admin-Person; geht zurück"""
    with api_engine.connect() as api:
        as_member(api, ADA)
        full = pick(club_admins=True, member_ids=[MIA])
        access.write(api, ADA, T, full)
        assert access.read(api, T) == full
        as_member(api, MIA)  # prüfen darf jeder Kontext, lesen nicht
        assert access.may_use(api, T, MIA) and not access.may_use(api, T, OLE)
        assert access.read(api, T) == NOBODY


def test_nicht_waehlbar(c):
    gone = person(c, status="inactive")
    archived = group(c)
    run(c, "UPDATE rudel SET archived_at = now() WHERE id = :g", g=archived)
    for bad, code in ((pick(rudel_ids=[group(c, visibility="private")]), "invalid_rudel"),
                      (pick(rudel_ids=[archived]), "invalid_rudel"), (pick(rudel_ids=[uuid7()]), "invalid_rudel"),
                      (pick(club_roles=[uuid7()]), "invalid_role"), (pick(member_ids=[gone]), "invalid_role"),
                      (pick(member_ids=[uuid7()]), "invalid_role")):
        with pytest.raises(Problem) as e:
            grant(c, bad)
        assert (e.value.status, e.value.code) == (422, code), bad
    assert access.read(c, T) == NOBODY


def test_spaeter_nicht_mehr_waehlbar_haelt_das_speichern_nicht_auf(c):
    m, g, r = person(c), group(c), role(c)
    grant(c, pick(member_ids=[m], rudel_ids=[g]))
    run(c, "UPDATE member SET status = 'inactive' WHERE id = :m", m=m)
    run(c, "UPDATE rudel SET visibility = 'private' WHERE id = :g", g=g)
    grant(c, pick(member_ids=[m], rudel_ids=[g], club_roles=[r]))
    assert access.read(c, T) == pick(rudel_ids=[g], club_roles=[r])  # die Person fällt heraus, die Gruppe wirkt nicht
    grant(c, pick(club_roles=[r]))
    with pytest.raises(Problem):
        grant(c, pick(rudel_ids=[g]))  # abgewählt ist abgewählt


def test_alle_verwirft_die_auswahl_und_doppeltes_zaehlt_einmal(c):
    r = role(c)
    grant(c, pick(club_roles=[r, r]))
    assert access.read(c, T).club_roles == [r]
    grant(c, pick(everyone=True, club_roles=[r]))
    assert access.read(c, T) == EVERYONE


def test_protokoll_mit_vorher_und_nachher(c):
    def entries() -> list:
        return c.execute(text("""SELECT id, actor_id, target_type, target_id, before, after FROM audit_log
                                 WHERE action = 'access.set' AND note = :t"""), {"t": T}).all()

    old = {e.id for e in entries()}
    r = role(c)
    grant(c, pick(club_admins=True))
    grant(c, pick(club_roles=[r]))
    grant(c, pick(club_roles=[r]))  # unverändert: kein Eintrag
    assert len(new := [e for e in entries() if e.id not in old]) == 2
    # in derselben Transaktion ist die Zeit gleich und die Folge der IDs zufällig
    first, second = sorted(new, key=lambda e: e.after["club_roles"] != [])
    assert (first.actor_id, first.target_type, first.target_id) == (ADA, "access", None)
    assert first.before == NOBODY.model_dump(mode="json") and first.after["club_admins"] is True
    assert second.before == first.after
    assert second.after == pick(club_roles=[r]).model_dump(mode="json")


def test_angaben_sind_vollstaendig_und_begrenzt():
    for bad in ({"everyone": True}, {**NOBODY.model_dump(), "admins": True},
                {**NOBODY.model_dump(), "member_ids": [str(uuid7()) for _ in range(201)]}):
        with pytest.raises(ValidationError):
            Access.model_validate(bad)


def test_tabelle_nimmt_nur_passende_zeilen(c):
    for cols, vals in (("target, subject_type", "'plugin', 'everyone'"),
                       ("target, subject_type", f"'{T}', 'member'"),
                       ("target, subject_type, member_id", f"'{T}', 'everyone', '{MIA}'"),
                       ("target, subject_type", "'admin', 'everyone'")):
        with pytest.raises(DBAPIError, match="check constraint"), c.begin_nested():
            run(c, f"INSERT INTO access_grant (id, {cols}) VALUES (gen_random_uuid(), {vals})")


# ---------------------------------------------------------------- Plugins, Rollen, Personen


@pytest.fixture
def installed(client, owner, slug) -> tuple[str, UUID]:  # noqa: F811
    ok(upload(client, calendar(slug)), 201)
    with owner.connect() as conn:
        return slug, conn.execute(text("SELECT id FROM plugin WHERE slug = :s"), {"s": slug}).scalar_one()


def test_neues_plugin_ist_fuer_alle_da(client, owner, installed):
    name, pid = installed
    with owner.connect() as conn:
        assert access.read(conn, "plugin", pid) == EVERYONE
        assert access.may_use(conn, "plugin", MIA, pid) and not access.may_use(conn, "plugin", MIA)
    ok(upload(client, calendar(name, "1.1.0")), 201)  # eine neue Fassung ändert die Freigabe nicht
    assert [r.action for r in logged(owner, name)].count("access.set") == 1
    ok(call(client, "DELETE", f"/{name}"))
    with owner.connect() as conn:
        assert access.read(conn, "plugin", pid) == NOBODY
        with pytest.raises(Problem) as e:
            access.write(conn, ADA, "plugin", EVERYONE, pid)
    assert e.value.status == 404


def test_rolle_loeschen_nennt_die_plugins(client, owner, installed):
    name, pid = installed
    rid = str(uuid7())
    accepted(cmd(client, ADA, "club_role.create", {"id": rid, "name": f"Pytest {rid}"}))
    try:
        with owner.begin() as conn:
            access.write(conn, ADA, "plugin", pick(club_roles=[UUID(rid)]), pid)
        done = accepted(cmd(client, ADA, "club_role.delete", {"id": rid}))
        assert done == {"id": rid, "plugins": [{"slug": name, "name": calendar(name)["name"]}]}
        with owner.connect() as conn:
            assert access.read(conn, "plugin", pid) == NOBODY  # niemand, nicht plötzlich alle
        assert accepted(cmd(client, ADA, "club_role.delete", {"id": rid})) == {"id": rid, "plugins": []}
    finally:
        with owner.begin() as conn:
            run(conn, "DELETE FROM club_role WHERE id = :r", r=rid)


def test_export_und_anonymisierung(c):
    m = person(c)
    grant(c, pick(member_ids=[m, MIA]))
    said = lifecycle.build_export(c, m)["plugins.json"]["freigaben"]
    assert said == [{"ziel": T, "plugin": None}] and str(MIA) not in json.dumps(said)
    assert "access_grant" in lifecycle.OWN_ROWS
    for table in lifecycle.OWN_ROWS:  # wie `anonymize_member`
        run(c, f"DELETE FROM {table} WHERE member_id = :m", m=m)
    assert access.read(c, T) == pick(member_ids=[MIA])
