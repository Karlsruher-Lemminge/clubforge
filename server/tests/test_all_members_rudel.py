"""Migration 0013: Rudel „Alle Mitglieder“ auf einer frischen Instanz (SPEC § 4, events._all_members_rudel).

Läuft in einer Wegwerf-Datenbank (Migrationen von Grund auf, ohne Seed), damit die Prüfung unabhängig vom Bestand der
Testinstanz ist. Braucht CF_ADMIN_DB_PASSWORD (Postgres-Superuser); ohne wird übersprungen.
"""

import os
import subprocess
import uuid

import psycopg
import pytest
from sqlalchemy import create_engine, text

from clubforge import events
from clubforge.config import settings
from clubforge.ids import stable

ADMIN_PW = os.environ.get("CF_ADMIN_DB_PASSWORD")
pytestmark = pytest.mark.skipif(not ADMIN_PW, reason="CF_ADMIN_DB_PASSWORD fehlt")


def _env(db: str, **extra: str) -> dict[str, str]:
    return {**os.environ, "CF_DB_NAME": db, "CF_DB_USER": settings.db_user,
            "CF_DB_PASSWORD": settings.db_password, **extra}


def _run(args: list[str], db: str, **extra: str) -> str:
    r = subprocess.run(args, env=_env(db, **extra), capture_output=True, text=True, cwd="/app")
    assert r.returncode == 0, f"{args}: {r.stdout}\n{r.stderr}"
    return r.stdout


@pytest.fixture(scope="module")
def dbname():
    name = f"cf_mig_{uuid.uuid4().hex[:8]}"
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
        c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")
    yield name
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture(scope="module")
def eng(dbname):
    e = create_engine(settings.db_url.replace(f"/{settings.db_name}", f"/{dbname}"))
    yield e
    e.dispose()


def _count(eng, sql: str) -> int:
    with eng.connect() as c:
        return c.execute(text(sql)).scalar_one()


def test_a_migration_legt_rudel_genau_einmal_an(dbname, eng):
    _run(["alembic", "upgrade", "head"], dbname)
    assert _count(eng, "SELECT count(*) FROM rudel WHERE kind = 'all_members'") == 1
    assert _count(eng, "SELECT count(*) FROM rudel WHERE kind = 'all_members' AND visibility = 'open'") == 1
    assert _count(eng, "SELECT count(*) FROM conversation c JOIN rudel r ON r.id = c.rudel_id "
                       "WHERE r.kind = 'all_members' AND c.kind = 'channel'") == 1
    assert _count(eng, "SELECT count(*) FROM rudel WHERE id = :i".replace(":i", f"'{stable('rudel', 'alle')}'")) == 1


def test_b_admin_ist_mitglied_und_events_finden_das_rudel(dbname, eng):
    out = _run(["python", "-m", "clubforge.admin", "create-admin", "--email", "vorstand@example.org",
                "--first", "Vera", "--last", "Vorstand"], dbname)
    assert "angelegt" in out
    _run(["python", "-m", "clubforge.admin", "create-member", "--email", "max@example.org",
          "--first", "Max", "--last", "Muster"], dbname)
    assert _count(eng, "SELECT count(*) FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id "
                       "WHERE r.kind = 'all_members'") == 2
    with eng.connect() as conn:
        rid = events._all_members_rudel(conn)  # scalar_one scheiterte auf frischen Instanzen
    assert rid == stable("rudel", "alle")


def test_c_migration_wiederholt_kein_duplikat(dbname, eng):
    _run(["alembic", "downgrade", "0012"], dbname)
    assert _count(eng, "SELECT count(*) FROM rudel WHERE kind = 'all_members'") == 1  # Downgrade löscht keine Daten
    _run(["alembic", "upgrade", "head"], dbname)
    assert _count(eng, "SELECT count(*) FROM rudel WHERE kind = 'all_members'") == 1
    assert _count(eng, "SELECT count(*) FROM rudel_membership") == 2


def test_d_seed_auf_frischer_instanz_ohne_duplikat(dbname):
    pw = {"CF_DB_USER": settings.db_user}
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    # Seed verlangt eine leere Mitgliedertabelle: Admin und Mitglied des vorigen Tests entfernen
    with psycopg.connect(f"{dsn} dbname={dbname}", autocommit=True) as c:
        c.execute("DELETE FROM rudel_membership; DELETE FROM member_email; DELETE FROM member")
    _run(["python", "-m", "clubforge.seed"], dbname, CF_SEED_MESSAGES="300", **pw)
    e = create_engine(settings.db_url.replace(f"/{settings.db_name}", f"/{dbname}"))
    assert _count(e, "SELECT count(*) FROM rudel WHERE kind = 'all_members'") == 1
    assert _count(e, "SELECT count(*) FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id "
                     "WHERE r.kind = 'all_members'") == _count(e, "SELECT count(*) FROM member")
    assert _count(e, "SELECT count(*) FROM conversation c JOIN rudel r ON r.id = c.rudel_id "
                     "WHERE r.kind = 'all_members' AND c.kind = 'channel'") == 1
    e.dispose()
