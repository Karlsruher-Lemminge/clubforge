"""Verzeichnis und Profil (F-MEM-02…05): Validierung, Einwilligungsnachweis, Projektionen, Rechte.

Eigene Testmitglieder A (Eigentümerin der Felder), B (gemeinsames privates Rudel mit A) und C (kein gemeinsames Rudel);
die Datenbank ist geteilt, deshalb räumt das Modul alles wieder auf.
"""

import time
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for

ADA = PERSONAS["ada"]
TEST_MEMBERS: dict[str, UUID] = {}
RUDEL: dict[str, UUID] = {}


@pytest.fixture(scope="module", autouse=True)
def world(owner):
    """A und B im privaten Rudel R1, C im privaten Rudel R2; alle zusätzlich im Rudel „Alle Mitglieder“."""
    suffix = str(uuid7())[-8:]
    with owner.begin() as c:
        for key in "abc":
            mid = uuid7()
            TEST_MEMBERS[key] = mid
            c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, joined_year)
                              VALUES (:id, :dn, :fn, 'Profiltest', :email, 2020)"""),
                      {"id": mid, "dn": f"Profil {key.upper()} {suffix}", "fn": key.upper(),
                       "email": f"pytest-profil-{key}-{suffix}@example.org"})
        for key in ("r1", "r2"):
            rid = uuid7()
            RUDEL[key] = rid
            c.execute(text("""INSERT INTO rudel (id, name, slug, visibility) VALUES (:id, :n, :s, 'private')"""),
                      {"id": rid, "n": f"Pytest Profil {key} {suffix}", "s": f"pytest-profil-{key}-{suffix}"})
        # Profiltext und Anzeigename lesen andere: ohne bestätigte Verhaltensregeln abgelehnt (conduct.check_can_write)
        version = c.execute(text("SELECT version FROM club_rules")).scalar_one_or_none()
        if version is not None:
            for mid in TEST_MEMBERS.values():
                c.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :m, :v)"),
                          {"id": uuid7(), "m": mid, "v": version})
        alle = c.execute(text("SELECT id FROM rudel WHERE kind = 'all_members' LIMIT 1")).scalar_one()
        for who, rid in (("a", RUDEL["r1"]), ("b", RUDEL["r1"]), ("c", RUDEL["r2"]), ("a", alle), ("b", alle),
                         ("c", alle)):
            # in „Alle Mitglieder“ nimmt der Trigger neue Mitglieder (0013) schon auf
            c.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)
                              ON CONFLICT DO NOTHING"""),
                      {"id": uuid7(), "r": rid, "m": TEST_MEMBERS[who]})
    yield
    p = {"ids": list(TEST_MEMBERS.values()), "rudel": list(RUDEL.values())}
    cleanup = (
        "DELETE FROM member_profile_field WHERE member_id = ANY(:ids)",
        "DELETE FROM consent_log WHERE member_id = ANY(:ids)",
        "DELETE FROM rules_acceptance WHERE member_id = ANY(:ids)",
        "DELETE FROM rudel_membership WHERE member_id = ANY(:ids)",
        "DELETE FROM sync_member_rudel_field WHERE member_id = ANY(:ids) OR rudel_id = ANY(:rudel)",
        "DELETE FROM sync_member_public WHERE id = ANY(:ids)",
        "DELETE FROM session WHERE member_id = ANY(:ids)",
        "DELETE FROM notification_delivery WHERE member_id = ANY(:ids)",
        "DELETE FROM notification WHERE member_id = ANY(:ids)",
        "DELETE FROM command_log WHERE member_id = ANY(:ids)",
        "DELETE FROM domain_event WHERE actor_id = ANY(:ids)",
        "DELETE FROM rudel WHERE id = ANY(:rudel)",
        "DELETE FROM member WHERE id = ANY(:ids)",
    )
    for left in reversed(range(20)):
        try:
            with owner.begin() as c:
                for sql in cleanup:
                    c.execute(text(sql), p)
            break
        except IntegrityError:  # der Worker hat währenddessen noch eine Benachrichtigung geschrieben
            if not left:
                raise
            time.sleep(0.5)


@pytest.fixture(autouse=True)
def clean_fields(owner):
    """Jeder Test beginnt ohne Profilfelder und mit aktiven Mitgliedern (der Nachweis bleibt, er ist append-only)."""
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_profile_field WHERE member_id = ANY(:ids)"),
                  {"ids": list(TEST_MEMBERS.values())})
        c.execute(text("UPDATE member SET status = 'active' WHERE id = ANY(:ids)"),
                  {"ids": list(TEST_MEMBERS.values())})
        c.execute(text("DELETE FROM consent_log WHERE member_id = ANY(:ids)"), {"ids": list(TEST_MEMBERS.values())})


def cmd(client, who: str | UUID, name: str, payload: dict, key: UUID | None = None):
    m = TEST_MEMBERS[who] if isinstance(who, str) and who in TEST_MEMBERS else who
    return client.post(f"/api/v1/commands/{name}", json=payload,
                       headers={"Authorization": f"Bearer {token_for(m)}", "Idempotency-Key": str(key or uuid7())})


def ok(r):
    assert r.status_code == 202, r.text
    return r.json()["result"]


def set_field(client, who, field, value=None, visibility=None, **kw):
    payload = {"field": field, **({"value": value} if value is not None else {}),
               **({"visibility": visibility} if visibility else {})}
    return cmd(client, who, "profile.set_field", payload, **kw)


def one(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).one_or_none()


def public(owner, who: str):
    return one(owner, "SELECT * FROM sync_member_public WHERE id = :m", m=TEST_MEMBERS[who])


def rudel_rows(owner, who: str) -> dict[UUID, dict]:
    with owner.connect() as c:
        rows = c.execute(text("SELECT rudel_id, fields FROM sync_member_rudel_field WHERE member_id = :m"),
                         {"m": TEST_MEMBERS[who]})
        return {r.rudel_id: r.fields for r in rows}


def log(owner, who: str) -> list[tuple]:
    with owner.connect() as c:
        return [(r.field, r.old_visibility, r.new_visibility) for r in c.execute(
            text("SELECT field, old_visibility, new_visibility FROM consent_log WHERE member_id = :m ORDER BY at, id"),
            {"m": TEST_MEMBERS[who]})]


# ---------------------------------------------------------------- Validierung (F-MEM-03 AK1)

INVALID = [
    ("phone", "abc"),
    ("phone", "12"),
    ("contact_email", "kein-at-zeichen"),
    ("contact_email", "a@b"),
    ("birthday", {"day": 31, "month": 2}),
    ("birthday", {"day": 1, "month": 13}),
    ("birthday", {"day": 1, "month": 1, "year": 1850}),
    ("birthday", {"day": 29, "month": 2, "year": 2001}),
    ("birthday", "1.1."),
    ("city", "   "),
    ("city", "x" * 81),
    ("strava", "https://example.org/athletes/1"),
    ("strava", "https://www.strava.com/"),
    ("instagram", "name mit leerzeichen"),
    ("instagram", "https://evil.example.org/name"),
    ("about", "x" * 501),
    ("about", ""),
    ("disciplines", []),
    ("disciplines", ["schwimmen", "quidditch"]),
    ("disciplines", "schwimmen"),
]


@pytest.mark.parametrize(("field", "value"), INVALID)
def test_invalid_values_are_rejected(client, field, value):
    r = cmd(client, "a", "profile.set_field", {"field": field, "value": value})
    assert r.status_code == 422, (field, value, r.text)


def test_unknown_field_and_empty_command_are_rejected(client):
    assert cmd(client, "a", "profile.set_field", {"field": "gehalt", "value": "1"}).status_code == 422
    assert cmd(client, "a", "profile.set_field", {"field": "city"}).status_code == 422


def test_normalisation(client, owner):
    ok(set_field(client, "a", "strava", "strava.com/athletes/42/"))
    ok(set_field(client, "a", "instagram", "https://www.instagram.com/mia.fiktiv/?hl=de"))
    ok(set_field(client, "a", "phone", "  +49 170 5550199 "))
    ok(set_field(client, "a", "disciplines", ["rad", "schwimmen", "rad"]))
    ok(set_field(client, "a", "birthday", {"day": 29, "month": 2}))  # ohne Jahr: nur Tag und Monat
    with owner.connect() as c:
        got = {r.field: r.value for r in c.execute(
            text("SELECT field, value FROM member_profile_field WHERE member_id = :m"), {"m": TEST_MEMBERS["a"]})}
    assert got["strava"] == "https://www.strava.com/athletes/42"
    assert got["instagram"] == "mia.fiktiv"
    assert got["phone"] == "+49 170 5550199"
    assert got["disciplines"] == ["rad", "schwimmen"]
    assert got["birthday"] == {"day": 29, "month": 2, "day_month_only": True}


def test_valid_birthday_with_year(client, owner):
    ok(set_field(client, "a", "birthday", {"day": 29, "month": 2, "year": 2000}, "members"))
    assert one(owner, "SELECT value FROM member_profile_field WHERE member_id = :m AND field = 'birthday'",
               m=TEST_MEMBERS["a"]).value == {"day": 29, "month": 2, "year": 2000, "day_month_only": False}


# ---------------------------------------------------------------- Einwilligungsnachweis (AK4)


def test_default_is_nobody_and_logs_nothing(client, owner):
    assert ok(set_field(client, "a", "city", "Musterstadt"))["visibility"] == "nobody"
    assert log(owner, "a") == []
    p = public(owner, "a")
    assert p.fields == {} and rudel_rows(owner, "a") == {}


def test_consent_log_on_every_visibility_change(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550101"))
    ok(set_field(client, "a", "phone", visibility="members"))
    ok(set_field(client, "a", "phone", "+49 170 5550102"))  # nur der Wert: keine Änderung der Freigabe
    ok(set_field(client, "a", "phone", visibility="members"))  # gleiche Freigabe: kein Eintrag
    ok(set_field(client, "a", "phone", visibility="my_rudel"))
    ok(cmd(client, "a", "profile.clear_field", {"field": "phone"}))
    assert log(owner, "a") == [("phone", "nobody", "members"), ("phone", "members", "my_rudel"),
                               ("phone", "my_rudel", "nobody")]
    row = one(owner, "SELECT at FROM consent_log WHERE member_id = :m ORDER BY at LIMIT 1", m=TEST_MEMBERS["a"])
    assert row.at is not None


def test_new_field_with_visibility_logs_from_nobody(client, owner):
    ok(set_field(client, "a", "about", "Hallo (fiktiv)", "my_rudel"))
    assert log(owner, "a") == [("about", "nobody", "my_rudel")]


def test_idempotent_and_last_write_wins(client, owner):
    key = uuid7()
    ok(set_field(client, "a", "city", "Alt", "members", key=key))
    ok(set_field(client, "a", "city", "Neu", "nobody"))
    ok(set_field(client, "a", "city", "Alt", "members", key=key))  # Wiederholung: gleiche Antwort, keine Wirkung
    assert one(owner, "SELECT value, visibility FROM member_profile_field WHERE member_id = :m AND field = 'city'",
               m=TEST_MEMBERS["a"])._tuple() == ("Neu", "nobody")
    assert log(owner, "a") == [("city", "nobody", "members"), ("city", "members", "nobody")]


def test_visibility_only_needs_an_existing_value(client):
    r = set_field(client, "a", "city", visibility="members")
    assert r.status_code == 422 and r.json()["code"] == "value_missing"


def test_clear_is_idempotent(client, owner):
    ok(set_field(client, "a", "city", "X", "members"))
    ok(cmd(client, "a", "profile.clear_field", {"field": "city"}))
    ok(cmd(client, "a", "profile.clear_field", {"field": "city"}))  # nichts mehr da
    assert log(owner, "a") == [("city", "nobody", "members"), ("city", "members", "nobody")]
    assert public(owner, "a").fields == {}


def test_events_carry_no_values(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550177", "members"))
    with owner.connect() as c:
        payloads = [str(r.payload) for r in c.execute(
            text("SELECT payload FROM domain_event WHERE actor_id = :m AND type = 'ProfileFieldChanged'"),
            {"m": TEST_MEMBERS["a"]})]
    assert payloads and not any("5550177" in x for x in payloads)


# ---------------------------------------------------------------- Projektionen (F-MEM-02, F-MEM-03 AK2)


def test_members_visibility_projects_to_public_row(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550111", "members"))
    ok(set_field(client, "a", "city", "Musterstadt", "nobody"))
    ok(set_field(client, "a", "strava", "https://www.strava.com/athletes/7", "my_rudel"))
    p = public(owner, "a")
    assert p.fields == {"phone": "+49 170 5550111"}  # weder nobody noch my_rudel
    assert rudel_rows(owner, "a") == {RUDEL["r1"]: {"strava": "https://www.strava.com/athletes/7"}}


def test_public_row_has_identity_but_no_private_columns(owner):
    p = public(owner, "a")
    assert p.first_name == "A" and p.joined_year == 2020
    assert p.rudel_ids == []  # R1 ist privat, „Alle Mitglieder“ zählt nicht
    assert set(p._mapping) == {"id", "display_name", "first_name", "last_name", "avatar_color", "joined_year",
                               "department_ids", "role_ids", "rudel_ids", "fields", "updated_at"}


def test_my_rudel_ignores_all_members_rudel(client, owner):
    """Nur im Rudel „Alle Mitglieder“ gemeinsam: kein Rudel-Bucket (sonst wäre es dasselbe wie „alle Mitglieder“)."""
    ok(set_field(client, "a", "phone", "+49 170 5550112", "my_rudel"))
    assert list(rudel_rows(owner, "a")) == [RUDEL["r1"]]
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE member_id = :m AND rudel_id = :r"),
                  {"m": TEST_MEMBERS["a"], "r": RUDEL["r1"]})
    try:
        assert rudel_rows(owner, "a") == {}
    finally:
        with owner.begin() as c:
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                      {"id": uuid7(), "r": RUDEL["r1"], "m": TEST_MEMBERS["a"]})


def test_one_row_per_shared_rudel_and_leaving_removes_it(client, owner):
    other = uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, name, slug, visibility) VALUES (:id, 'Pytest Profil R3', :s, 'open')"),
                  {"id": other, "s": f"pytest-profil-r3-{str(other)[-8:]}"})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": uuid7(), "r": other, "m": TEST_MEMBERS["a"]})
        RUDEL["r3"] = other
    try:
        ok(set_field(client, "a", "strava", "https://www.strava.com/athletes/8", "my_rudel"))
        assert set(rudel_rows(owner, "a")) == {RUDEL["r1"], other}
        assert public(owner, "a").rudel_ids == [str(other)]  # das offene Rudel steht im Verzeichnis
        ok(cmd(client, "a", "rudel.leave", {"rudel_id": str(other)}))
        assert set(rudel_rows(owner, "a")) == {RUDEL["r1"]}
        assert public(owner, "a").rudel_ids == []
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r"), {"r": other})
            c.execute(text("DELETE FROM rudel WHERE id = :r"), {"r": other})
        RUDEL.pop("r3", None)


def test_joining_a_rudel_adds_the_row(client, owner):
    ok(set_field(client, "c", "phone", "+49 170 5550113", "my_rudel"))
    assert list(rudel_rows(owner, "c")) == [RUDEL["r2"]]
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": uuid7(), "r": RUDEL["r1"], "m": TEST_MEMBERS["c"]})
    try:
        assert set(rudel_rows(owner, "c")) == {RUDEL["r1"], RUDEL["r2"]}
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                      {"r": RUDEL["r1"], "m": TEST_MEMBERS["c"]})


def test_changing_back_to_nobody_removes_the_rows(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550114", "members"))
    ok(set_field(client, "a", "strava", "https://www.strava.com/athletes/9", "my_rudel"))
    ok(set_field(client, "a", "phone", visibility="nobody"))
    ok(set_field(client, "a", "strava", visibility="nobody"))
    assert public(owner, "a").fields == {} and rudel_rows(owner, "a") == {}


def test_leaving_the_club_removes_every_row(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550115", "members"))
    ok(set_field(client, "a", "strava", "https://www.strava.com/athletes/10", "my_rudel"))
    assert public(owner, "a") is not None and rudel_rows(owner, "a")
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": TEST_MEMBERS["a"]})
    assert public(owner, "a") is None and rudel_rows(owner, "a") == {}
    with owner.begin() as c:  # Rückkehr: die Felder sind noch da
        c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": TEST_MEMBERS["a"]})
    assert public(owner, "a").fields == {"phone": "+49 170 5550115"} and rudel_rows(owner, "a")


def test_birthday_year_never_leaves_the_server_for_day_month_only(client, owner):
    ok(set_field(client, "a", "birthday", {"day": 3, "month": 4, "year": 1990, "day_month_only": True}, "members"))
    assert public(owner, "a").fields["birthday"] == {"day": 3, "month": 4, "day_month_only": True}
    ok(set_field(client, "a", "birthday", {"day": 3, "month": 4, "year": 1990, "day_month_only": False}, "my_rudel"))
    assert public(owner, "a").fields == {}
    assert rudel_rows(owner, "a")[RUDEL["r1"]]["birthday"]["year"] == 1990
    ok(set_field(client, "a", "birthday", {"day": 3, "month": 4, "year": 1990, "day_month_only": True}, "my_rudel"))
    assert "year" not in rudel_rows(owner, "a")[RUDEL["r1"]]["birthday"]


def test_display_name_and_role_changes_follow(client, owner):
    ok(cmd(client, "a", "profile.set_display_name", {"display_name": "  Alex Fiktiv "}))
    assert public(owner, "a").display_name == "Alex Fiktiv"
    with owner.begin() as c:
        role = c.execute(text("SELECT id FROM club_role WHERE name = 'Trainer:in'")).scalar_one()
        c.execute(text("INSERT INTO member_role (id, member_id, club_role_id) VALUES (:id, :m, :r)"),
                  {"id": uuid7(), "m": TEST_MEMBERS["a"], "r": role})
    assert public(owner, "a").role_ids == [str(role)]
    with owner.begin() as c:
        c.execute(text("UPDATE club_role SET show_in_profile = false WHERE id = :r"), {"r": role})
    try:
        assert public(owner, "a").role_ids == []
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE club_role SET show_in_profile = true WHERE id = :r"), {"r": role})
            c.execute(text("DELETE FROM member_role WHERE member_id = :m"), {"m": TEST_MEMBERS["a"]})
    assert public(owner, "a").role_ids == []


@pytest.mark.parametrize("name", ["", " ", "A", "x" * 41])
def test_display_name_validation(client, name):
    assert cmd(client, "a", "profile.set_display_name", {"display_name": name}).status_code == 422


def test_easyverein_data_has_no_command(client):
    for name in ("profile.set_first_name", "profile.set_status", "profile.set_joined_year", "profile.update"):
        assert cmd(client, "a", name, {"x": 1}).status_code == 404


# ---------------------------------------------------------------- Rechte (RLS, REST)


@contextmanager
def as_api(api_engine, who: str | UUID) -> Iterator:
    """Verbindung als cf_api im RLS-Kontext der Person; Änderungen werden am Ende verworfen."""
    m = TEST_MEMBERS[who] if isinstance(who, str) and who in TEST_MEMBERS else who
    with api_engine.connect() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
        try:
            yield c
        finally:
            c.rollback()


def test_raw_fields_and_consent_log_only_for_the_person(client, owner, api_engine):
    ok(set_field(client, "a", "phone", "+49 170 5550121", "members"))
    a = TEST_MEMBERS["a"]
    for who in ("a", "b", "c", ADA):
        me = TEST_MEMBERS.get(who, who) if isinstance(who, str) else who
        with as_api(api_engine, who) as c:
            for table in ("member_profile_field", "consent_log"):
                foreign = c.execute(text(f"SELECT count(*) FROM {table} WHERE member_id <> :me"), {"me": me})
                assert foreign.scalar_one() == 0, (who, table)
                mine = c.execute(text(f"SELECT count(*) FROM {table} WHERE member_id = :a"), {"a": a}).scalar_one()
                assert mine == (1 if who == "a" else 0), (who, table)
def test_projections_follow_rudel_rls(client, owner, api_engine):
    ok(set_field(client, "a", "phone", "+49 170 5550122", "members"))
    ok(set_field(client, "a", "strava", "https://www.strava.com/athletes/11", "my_rudel"))
    a = TEST_MEMBERS["a"]
    for who, in_rudel in (("a", 1), ("b", 1), ("c", 0)):
        with as_api(api_engine, who) as c:
            assert c.execute(text("SELECT count(*) FROM sync_member_public WHERE id = :a"), {"a": a}).scalar_one() == 1
            n = c.execute(text("SELECT count(*) FROM sync_member_rudel_field WHERE member_id = :a"), {"a": a})
            assert n.scalar_one() == in_rudel, who
    with api_engine.connect() as c:  # ohne Mitgliedskontext nichts (fail closed)
        assert c.execute(text("SELECT count(*) FROM sync_member_public")).scalar_one() == 0
        assert c.execute(text("SELECT count(*) FROM sync_member_rudel_field")).scalar_one() == 0


def test_api_cannot_write_foreign_or_derived_data(client, owner, api_engine):
    ok(set_field(client, "a", "phone", "+49 170 5550123", "members"))
    b, a = TEST_MEMBERS["b"], TEST_MEMBERS["a"]

    def denied(sql: str, **p) -> bool:
        with as_api(api_engine, "b") as c:
            try:
                return c.execute(text(sql), p).rowcount == 0
            except DBAPIError:
                return True

    assert denied("INSERT INTO member_profile_field (id, member_id, field, value) "
                  "VALUES (gen_random_uuid(), :a, 'city', '\"x\"')", a=a)
    assert denied("UPDATE member_profile_field SET visibility = 'nobody' WHERE member_id = :a", a=a)
    assert denied("DELETE FROM member_profile_field WHERE member_id = :a", a=a)
    assert denied("INSERT INTO consent_log (member_id, field, old_visibility, new_visibility) "
                  "VALUES (:b, 'phone', 'members', 'nobody')", b=b)
    assert denied("DELETE FROM consent_log WHERE member_id = :a", a=a)
    assert denied("INSERT INTO sync_member_public (id, display_name, first_name, last_name) "
                  "VALUES (gen_random_uuid(), 'x', 'x', 'x')")
    assert denied("UPDATE sync_member_public SET fields = '{}' WHERE id = :a", a=a)
    assert denied("DELETE FROM sync_member_rudel_field")
    # auch die eigene Person ändert den Nachweis nicht
    with as_api(api_engine, "a") as c:
        assert c.execute(text("UPDATE consent_log SET new_visibility = 'nobody'")).rowcount == 0
        assert c.execute(text("DELETE FROM consent_log")).rowcount == 0


def test_consent_log_rest_for_self_and_club_admins(client, owner):
    ok(set_field(client, "a", "phone", "+49 170 5550124", "members"))
    a = TEST_MEMBERS["a"]

    def get(who):
        m = TEST_MEMBERS[who] if isinstance(who, str) and who in TEST_MEMBERS else who
        return client.get(f"/api/v1/members/{a}/consent-log", headers={"Authorization": f"Bearer {token_for(m)}"})

    for who in ("a", ADA):
        r = get(who)
        assert r.status_code == 200, r.text
        e = r.json()["entries"]
        assert [(x["field"], x["old"], x["new"]) for x in e] == [("phone", "nobody", "members")]
        assert e[0]["at"].endswith("Z")
    assert get("b").status_code == 403


# ---------------------------------------------------------------- Eigene Felder des Vereins (Migration 0080)

OWN = [{"id": "abzeichen", "label": "Schwimmabzeichen", "kind": "select", "options": ["Bronze", "Silber"]},
       {"id": "lizenz", "label": "Lizenz gültig bis", "kind": "date"},
       {"id": "motto", "label": "Motto", "kind": "text"}]


@pytest.fixture
def own_fields(client, owner):
    def put(items):
        ok(cmd(client, ADA, "config.set", {"key": "profile_fields", "value": {"items": items}}))
    put(OWN)
    yield put
    ok(cmd(client, ADA, "config.unset", {"key": "profile_fields"}))


def test_own_fields_follow_visibility(client, owner, own_fields):
    ok(set_field(client, "a", "own.abzeichen", "Silber", "members"))
    ok(set_field(client, "a", "own.lizenz", "2027-06-30", "my_rudel"))
    ok(set_field(client, "a", "own.motto", " Dranbleiben ", "nobody"))
    assert public(owner, "a").fields == {"own.abzeichen": "Silber"}
    rows = rudel_rows(owner, "a")
    assert set(rows) == {RUDEL["r1"]} and rows[RUDEL["r1"]] == {"own.lizenz": "2027-06-30"}
    ok(cmd(client, "a", "profile.clear_field", {"field": "own.abzeichen"}))
    assert public(owner, "a").fields == {}


@pytest.mark.parametrize("field, value, code", [
    ("own.abzeichen", "Gold", "field_invalid"), ("own.abzeichen", ["Silber"], "field_invalid"),
    ("own.lizenz", "30.06.2027", "field_invalid"), ("own.lizenz", "2027-02-30", "field_invalid"),
    ("own.motto", "x" * 201, "field_invalid"), ("own.motto", "a\x00b", "invalid_command"),
    ("own.fremd", "x", "field_disabled"), ("own.A/b", "x", None)])
def test_own_fields_are_checked(client, own_fields, field, value, code):
    r = set_field(client, "a", field, value)
    assert r.status_code == 422 and (code is None or r.json()["code"] == code), r.text


def test_removed_definition_deletes_the_values(client, owner, own_fields):
    from clubforge import lifecycle
    for f, v in (("own.abzeichen", "Silber"), ("own.motto", "Los"), ("about", "Bleibt")):
        ok(set_field(client, "a", f, v, "members"))
    own_fields(OWN[:2])
    ok(set_field(client, "a", "own.motto", visibility="nobody"))  # die Person kommt weiter an ihre Angabe
    with owner.begin() as c:
        lifecycle.retention(c)
    assert public(owner, "a").fields == {"own.abzeichen": "Silber", "about": "Bleibt"}


@pytest.mark.parametrize("items", [
    [{"id": "a", "label": "A", "kind": "select"}], [{"id": "a", "label": "A", "kind": "text", "options": ["x"]}],
    [{"id": "a", "label": "A", "kind": "select", "options": ["x", "x"]}],
    [{"id": "a", "label": "A", "kind": "text"}] * 2, [{"id": "a.b", "label": "A", "kind": "text"}]])
def test_own_field_definitions_are_checked(client, items):
    r = cmd(client, ADA, "config.set", {"key": "profile_fields", "value": {"items": items}})
    assert r.status_code == 422 and r.json()["code"] == "invalid_config", r.text


def test_reported_profile_includes_own_text(client, owner, own_fields):
    """Freier Text ist meldbar und geht mit dem Entfernen; Auswahl und Datum bleiben"""
    for f, v in (("own.abzeichen", "Silber"), ("own.motto", "Etwas Gemeines"), ("about", "Hallo")):
        ok(set_field(client, "a", f, v, "members"))
    target = {"target_type": "member_profile", "target_id": str(TEST_MEMBERS["a"]), "reason": "insult"}
    rid = UUID(ok(cmd(client, "b", "report.create", target))["id"])
    try:
        assert one(owner, "SELECT snapshot FROM report WHERE id = :i", i=rid).snapshot["about"] == \
            "Hallo\nMotto: Etwas Gemeines"
        ok(cmd(client, ADA, "report.decide", {"report_id": str(rid), "remove": {"reason": "Test"}}))
        assert public(owner, "a").fields == {"own.abzeichen": "Silber"}
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM report WHERE id = :i"), {"i": rid})
