"""Klarnamen (Einstellung `real_names`, Migration 0100): Der Anzeigename folgt immer der Mitgliederverwaltung."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle
from clubforge.ids import uuid7

from .test_chats import ADA, TOM, cmd, code, ok, one

KEY = "real_names"


@pytest.fixture
def people(client, owner):
    """Zwei eigene Personen, die zweite ohne Nachnamen. Einschalten schreibt die Namen aller um, danach zurück."""
    full, half = uuid7(), uuid7()
    with owner.begin() as c:
        before = c.execute(text("SELECT id, display_name FROM member")).tuples().all()
        for mid, first, last in ((full, " Paula ", "Beispiel"), (half, "Kim", "")):
            c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status)
                              VALUES (:i, 'Spitzname', :f, :l, :e, 'active')"""),
                      {"i": mid, "f": first, "l": last, "e": f"pytest.klar.{mid}@example.org"})
            c.execute(text("""INSERT INTO rules_acceptance (id, member_id, rules_version)
                              SELECT gen_random_uuid(), :m, version FROM club_rules ORDER BY version DESC LIMIT 1"""),
                      {"m": mid})
    yield full, half
    if one(owner, f"SELECT 1 AS x FROM club_setting WHERE key = '{KEY}'"):
        ok(cmd(client, ADA, "config.unset", {"key": KEY}))
    # Namen zuerst und für sich: Scheitert das Löschen, bleiben nicht alle umbenannt
    with owner.begin() as c:
        c.execute(text("""UPDATE member m SET display_name = x.n FROM unnest(CAST(:i AS uuid[]), CAST(:n AS text[]))
                          AS x(i, n) WHERE m.id = x.i AND m.display_name <> x.n"""),
                  {"i": [r[0] for r in before], "n": [r[1] for r in before]})
    with owner.begin() as c:
        for table in ("rudel_membership", "rules_acceptance", "sync_member_rudel_field", "session", "member_email",
                      "command_log"):
            c.execute(text(f"DELETE FROM {table} WHERE member_id = ANY(:m)"), {"m": [full, half]})
        c.execute(text("DELETE FROM sync_member_public WHERE id = ANY(:m)"), {"m": [full, half]})
        c.execute(text("DELETE FROM domain_event WHERE actor_id = ANY(:m)"), {"m": [full, half]})
        c.execute(text("DELETE FROM member WHERE id = ANY(:m)"), {"m": [full, half]})


def name(owner, mid: UUID) -> tuple[str, str | None]:
    """Name am Mitglied und in der Projektion, die andere sehen."""
    with owner.connect() as c:
        return tuple(c.execute(text("""SELECT m.display_name, p.display_name FROM member m
                                       LEFT JOIN sync_member_public p ON p.id = m.id WHERE m.id = :i"""),
                               {"i": mid}).one())


def switch(client, who: UUID, on: bool):
    return cmd(client, who, "config.set", {"key": KEY, "value": {"enabled": on}})


def rename(client, mid: UUID, n: str):
    return cmd(client, mid, "profile.set_display_name", {"display_name": n})


def test_off_by_default_and_admin_only(client, owner, people):
    full, _ = people
    ok(rename(client, full, "Paulchen"))
    assert name(owner, full)[0] == "Paulchen"
    assert code(switch(client, TOM, True)) == "forbidden"
    assert name(owner, full)[0] == "Paulchen"


def test_names_follow_the_member_records(client, owner, people):
    full, half = people
    ok(switch(client, ADA, True))
    # Vorhandene Spitznamen ziehen nach, auch für andere sichtbar; ohne Nachnamen gibt es keinen Klarnamen
    assert name(owner, full) == ("Paula Beispiel", "Paula Beispiel")
    assert name(owner, half)[0] == "Spitzname"
    assert code(rename(client, full, "Paulchen")) == KEY
    ok(rename(client, half, "Kimmy"))
    assert name(owner, half)[0] == "Kimmy"
    # Neuer Nachname aus dem Abgleich; ein direktes Schreiben des Anzeigenamens bleibt ohne Wirkung
    with owner.begin() as c:
        c.execute(text("UPDATE member SET last_name = 'Muster' WHERE id = ANY(:i)"), {"i": [full, half]})
        c.execute(text("UPDATE member SET display_name = 'Paulchen' WHERE id = :i"), {"i": full})
    assert name(owner, full) == ("Paula Muster", "Paula Muster")
    assert name(owner, half)[0] == "Kim Muster"
    assert code(rename(client, half, "Kimmy")) == KEY
    # Aus: Namen bleiben stehen und sind wieder frei
    ok(switch(client, ADA, False))
    assert name(owner, full)[0] == "Paula Muster"
    ok(rename(client, full, "Paulchen"))
    assert name(owner, full) == ("Paulchen", "Paulchen")


def test_anonymized_people_keep_the_placeholder(client, owner, people):
    full, _ = people
    ok(switch(client, ADA, True))
    with owner.begin() as c:
        c.execute(text("""UPDATE member SET display_name = :n, first_name = :f, last_name = :l, status = 'inactive',
                            anonymized_at = now() WHERE id = :i"""),
                  {"n": lifecycle.ANON_NAME, "f": lifecycle.ANON_FIRST, "l": lifecycle.ANON_LAST, "i": full})
    assert name(owner, full)[0] == lifecycle.ANON_NAME
