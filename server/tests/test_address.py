"""Adresse im Profil (F-MEM-03 AK5, F-MEM-05 AK4, Migration 0102): Standard aus, Freigabe nur durch die Person, nie an
Dienstkonten. Die Übernahme aus der Mitgliederquelle prüft test_member_source.py in der Wegwerf-Datenbank."""

import json
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge import address, club_config
from clubforge.ids import stable
from clubforge.member_source import SourceRecord

from .conftest import PERSONAS
from .test_integrations import _cleanup, _module_on, account
from .test_integrations import api as integration
from .test_profile import TEST_MEMBERS, clean_fields, cmd, log, ok, one, public, rudel_rows, set_field, world

# autouse-Fixtures der beiden Module: eigene Testmitglieder, Modul `integrations` an
__all__ = ["_cleanup", "_module_on", "clean_fields", "world"]

ADA = PERSONAS["ada"]
HOME = {"street": "Musterweg 1", "zip": "12345", "city": "Musterstadt"}


def test_clean_needs_street_zip_and_city():
    assert address.clean({"street": " Musterweg 1 ", "zip": "12345", "city": "Musterstadt", "country": ""}) == HOME
    assert address.clean({**HOME, "country": "Österreich"})["country"] == "Österreich"
    for bad in ({"city": "Musterstadt"}, {**HOME, "zip": None}, {**HOME, "street": "x" * 129}, {**HOME, "zip": 12345},
                {**HOME, "city": "Muster\nstadt"}):
        assert address.clean(bad) is None
    assert "Musterweg" not in repr(SourceRecord("1", "Erika", "Beispiel", address=HOME))


def test_offered_only_when_named():
    assert "address" not in club_config.profile_fields({}) and "city" in club_config.profile_fields({})
    assert "address" not in club_config.profile_fields({"profile": {"disciplines": []}})
    assert club_config.profile_fields({"profile": {"fields": ["address", "city"]}}) == ("city", "address")


@pytest.fixture
def offer(client, owner):
    """Feld an- und abwählen wie in der Verwaltung; danach gilt wieder der Stand von vorher."""
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'profile'")
    base = {k: v for k, v in (before.value if before else {}).items() if k != "fields"}

    def set_offer(on: bool) -> None:
        fields = [*club_config.profile_fields({}), *(["address"] if on else [])]
        ok(cmd(client, ADA, "config.set", {"key": "profile", "value": {**base, "fields": fields}}))
    yield set_offer
    if before:
        ok(cmd(client, ADA, "config.set", {"key": "profile", "value": before.value}))
    else:
        ok(cmd(client, ADA, "config.unset", {"key": "profile"}))


def from_source(owner, who: str, visibility: str = "nobody") -> None:
    m = TEST_MEMBERS[who]
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility, origin)
                          VALUES (:id, :m, 'address', CAST(:v AS jsonb), :s, 'source')"""),
                  {"id": stable("profile_field", m, "address"), "m": m, "v": json.dumps(HOME), "s": visibility})


def test_default_is_off(client):
    r = set_field(client, "a", "address", HOME)
    assert r.status_code == 422 and r.json()["code"] == "field_disabled"


def test_others_see_it_only_after_the_person_shares_it(client, owner, offer):
    offer(True)
    assert ok(set_field(client, "a", "address", {**HOME, "country": " "})) == {"field": "address",
                                                                              "visibility": "nobody"}
    ok(set_field(client, "a", "city", "Musterstadt", "members"))
    assert public(owner, "a").fields == {"city": "Musterstadt"} and rudel_rows(owner, "a") == {}
    ok(set_field(client, "a", "address", visibility="my_rudel"))
    assert public(owner, "a").fields == {"city": "Musterstadt"}
    assert [f for f in rudel_rows(owner, "a").values()] == [{"address": HOME}]
    ok(set_field(client, "a", "address", visibility="members"))
    assert public(owner, "a").fields == {"city": "Musterstadt", "address": HOME}
    assert ("address", "nobody", "my_rudel") in log(owner, "a")
    r = set_field(client, "a", "address", {"city": "Musterstadt"})
    assert r.status_code == 422 and "Postleitzahl" in r.json()["detail"]


def test_not_offered_hides_it_and_deletes_nothing(client, owner, offer):
    offer(True)
    ok(set_field(client, "a", "address", HOME, "members"))
    from_source(owner, "b", "members")
    assert public(owner, "b").fields == {"address": HOME}
    offer(False)
    assert public(owner, "a").fields == {} and public(owner, "b").fields == {}
    rows = "SELECT value, visibility FROM member_profile_field WHERE field = 'address' AND member_id = :m"
    assert one(owner, rows, m=TEST_MEMBERS["a"]) == (HOME, "members")
    assert one(owner, rows, m=TEST_MEMBERS["b"]) == (HOME, "members")
    offer(True)
    assert public(owner, "a").fields == public(owner, "b").fields == {"address": HOME}


def test_taken_over_birthday_lets_the_person_show_the_year(client, owner):
    m, day = TEST_MEMBERS["a"], {"day": 17, "month": 5, "year": 1984}
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility, origin)
                          VALUES (:id, :m, 'birthday', CAST(:v AS jsonb), 'members', 'source')"""),
                  {"id": stable("profile_field", m, "birthday"), "m": m,
                   "v": json.dumps({**day, "day_month_only": True})})
    assert "year" not in public(owner, "a").fields["birthday"]
    ok(set_field(client, "a", "birthday", {**day, "day_month_only": False}))
    assert public(owner, "a").fields["birthday"]["year"] == 1984
    r = set_field(client, "a", "birthday", {**day, "day": 18, "day_month_only": False})
    assert r.status_code == 409 and r.json()["code"] == "from_source"


def test_taken_over_address_is_read_only(client, owner, offer, api_engine):
    offer(True)
    from_source(owner, "a")
    for r in (set_field(client, "a", "address", {**HOME, "city": "Anderswo"}, "members"),
              cmd(client, "a", "profile.clear_field", {"field": "address"})):
        assert r.status_code == 409 and r.json()["code"] == "from_source"
    ok(set_field(client, "a", "address", visibility="members"))
    assert public(owner, "a").fields == {"address": HOME}
    # auch an der API vorbei: Herkunft setzen, ändern oder die Zeile löschen geht nicht
    a = TEST_MEMBERS["a"]

    def as_a(sql: str) -> int:
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(a)})
            return c.execute(text(sql), {"a": a}).rowcount
    assert as_a("DELETE FROM member_profile_field WHERE member_id = :a") == 0
    for sql in ("UPDATE member_profile_field SET origin = 'self' WHERE member_id = :a",
                "INSERT INTO member_profile_field (id, member_id, field, value, origin) "
                "VALUES (gen_random_uuid(), :a, 'phone', '\"1\"', 'source')"):
        with pytest.raises(DBAPIError):
            as_a(sql)


def test_no_trace_outside_the_profile(client, owner, offer):
    """Weder Dienstkonten noch Ereignisse, Command-Protokoll und Audit-Log kennen die Adresse."""
    offer(True)
    ok(set_field(client, "a", "address", {**HOME, "street": "Pytestgasse 99"}, "members"))
    a: UUID = TEST_MEMBERS["a"]
    _, token = account(client, ["members:read"])
    got = {m["id"]: m for m in integration(client, token, "GET", "/members").json()["members"]}
    assert str(a) in got and "address" not in got[str(a)]["fields"]
    with owner.connect() as c:
        for table in ("domain_event", "command_log", "audit_log", "consent_log"):
            assert c.execute(text(f"SELECT count(*) FROM {table} t WHERE t::text LIKE '%Pytestgasse%'")).scalar() == 0


def test_only_the_worker_asks_for_the_import(owner):
    q = "SELECT has_function_privilege(:r, 'cf_address_import()', 'EXECUTE') AS ok"
    assert one(owner, q, r="cf_worker").ok and not one(owner, q, r="cf_api").ok
