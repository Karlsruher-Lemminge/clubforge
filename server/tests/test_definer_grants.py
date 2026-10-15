"""SECURITY-DEFINER-Funktionen (Härtung in 0029): Ausführen dürfen nur der Eigentümer, cf_api und cf_worker, nie
PUBLIC (also keine frische Rolle) und nie cf_powersync. PowerSync braucht keine: Die Stream-Abfragen rufen keine
Funktion der Datenbank auf, und gelesen wird mit BYPASSRLS ohne Policies."""

import re
from pathlib import Path

import pytest
from sqlalchemy import text

# DEFINER-Funktionen der Migrationen in public (ohne Funktionen von Erweiterungen)
DEFINER = """
    SELECT p.oid::regprocedure::text AS fn, p.oid
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                      AND d.deptype = 'e')"""
SYNC_CONFIG = Path("/app/sync-config.yaml")  # wie test_contract


@pytest.fixture(scope="module")
def definer(owner) -> list:
    with owner.connect() as c:
        rows = c.execute(text(DEFINER)).all()
    assert len(rows) > 20  # die Migrationen legen viele an; leer hieße, die Abfrage stimmt nicht
    return rows


def test_nobody_else_may_execute(owner, definer):
    with owner.connect() as c:
        bad = [r.fn for r in definer
               if c.execute(text("SELECT has_function_privilege('public', :o, 'EXECUTE') "
                                 "OR has_function_privilege('cf_powersync', :o, 'EXECUTE')"), {"o": r.oid}).scalar()]
        others = c.execute(text(f"""
            SELECT DISTINCT d.fn, coalesce(r.rolname, 'PUBLIC') AS role
            FROM ({DEFINER}) d JOIN pg_proc p ON p.oid = d.oid, aclexplode(p.proacl) x
            LEFT JOIN pg_roles r ON r.oid = x.grantee
            WHERE x.privilege_type = 'EXECUTE' AND x.grantee <> p.proowner
              AND coalesce(r.rolname, 'PUBLIC') NOT IN ('cf_api', 'cf_worker')""")).all()
    assert bad == [] and others == []


def test_fresh_role_cannot_execute(owner, definer):
    """Eine Rolle ohne Rechte hat nur, was PUBLIC hat; wenn die Testrolle Rollen anlegen darf, auch direkt geprüft."""
    with owner.connect() as c:
        if not c.execute(text("SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user")).scalar():
            pytest.skip("Testrolle darf keine Rollen anlegen; PUBLIC prüft test_nobody_else_may_execute")
        tx = c.begin()
        c.execute(text("CREATE ROLE cf_test_fresh NOLOGIN"))
        allowed = [r.fn for r in definer
                   if c.execute(text("SELECT has_function_privilege('cf_test_fresh', :o, 'EXECUTE')"),
                                {"o": r.oid}).scalar()]
        tx.rollback()
    assert allowed == []


def test_api_and_worker_keep_what_they_use(owner, api_engine):
    used = {"cf_api": ["cf_integration_login(text)", "cf_club_settings()", "cf_is_club_admin()",
                       "cf_i_am_club_admin()", "cf_push_subscribe(uuid,text,text,text,text,text)",
                       "cf_remove_attachment(uuid)"],
            "cf_worker": ["cf_club_settings()", "cf_integration_login(text)"]}
    with owner.connect() as c:
        for role, fns in used.items():
            for fn in fns:
                assert c.execute(text("SELECT has_function_privilege(:r, :f, 'EXECUTE')"),
                                 {"r": role, "f": fn}).scalar(), (role, fn)
    with api_engine.connect() as c:  # wirklich aufrufen
        c.execute(text("SELECT count(*) FROM cf_club_settings()")).scalar()
        assert c.execute(text("SELECT cf_is_club_admin()")).scalar() is False


def test_powersync_streams_call_no_database_function():
    """Wenn das je nötig wird: gezielt GRANT EXECUTE an cf_powersync in der Migration."""
    rules = SYNC_CONFIG.read_text()
    assert not re.findall(r"\bcf_\w+\s*\(", rules)
