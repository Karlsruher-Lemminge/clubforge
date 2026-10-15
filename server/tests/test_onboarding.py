"""Onboarding beim ersten Login (SPEC.md F-AUTH-04): Merker je Person, einmalig, offline als Command."""

from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import stable

from .conftest import PERSONAS
from .test_chats import cmd, ok


@pytest.fixture(scope="module")
def fresh(owner):
    """Mitglied ohne Persona; Merker vorher weg, danach wieder gesetzt (wie im Seed)."""
    with owner.begin() as c:
        m = c.execute(text("""SELECT id FROM member WHERE status = 'active' AND NOT (id = ANY(:p))
                              ORDER BY id OFFSET 11 LIMIT 1"""), {"p": list(PERSONAS.values())}).scalar_one()
        c.execute(text("UPDATE member_setting SET onboarded_at = NULL WHERE member_id = :m"), {"m": m})
    yield m
    with owner.begin() as c:
        c.execute(text("UPDATE member_setting SET onboarded_at = coalesce(onboarded_at, now()) WHERE member_id = :m"),
                  {"m": m})


def onboarded(owner, m: UUID):
    with owner.connect() as c:
        return c.execute(text("SELECT onboarded_at FROM member_setting WHERE member_id = :m"), {"m": m}).scalar()


def test_done_once_and_kept(client, owner, fresh):
    assert onboarded(owner, fresh) is None
    ok(cmd(client, fresh, "onboarding.done", {}))
    first = onboarded(owner, fresh)
    assert first is not None
    ok(cmd(client, fresh, "onboarding.done", {}))  # nochmal (Profil › Einführung): bleibt beim ersten Zeitpunkt
    assert onboarded(owner, fresh) == first
    with owner.connect() as c:
        row = c.execute(text("SELECT id, digest FROM member_setting WHERE member_id = :m"), {"m": fresh}).one()
    assert row.id == stable("member_setting", fresh) and row.digest in ("off", "daily", "weekly")


def test_seed_marks_personas_as_onboarded(owner):
    with owner.connect() as c:
        missing = c.execute(text("""SELECT count(*) FROM member m LEFT JOIN member_setting s ON s.member_id = m.id
                                    WHERE m.id = ANY(:p) AND s.onboarded_at IS NULL"""),
                            {"p": list(PERSONAS.values())}).scalar()
    assert missing == 0
