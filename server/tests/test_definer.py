"""SECURITY-DEFINER-Funktionen aus Wartung/Gästen (0020) und Moderation (0021, 0028): nur die Rolle, die sie braucht,
darf sie ausführen (G8), und die Belegung eines Termins gibt es nur für sichtbare Termine."""

import pytest
from sqlalchemy import text

from .conftest import PERSONAS

MIA = PERSONAS["mia"]

API = ["cf_occurrence_counts(uuid)", "cf_promote_waitlist(uuid, integer, boolean)", "cf_reviews(text, uuid, uuid)",
       "cf_report_threshold(text, uuid, integer)", "cf_reported_message(uuid)", "cf_moderate_message(uuid, text)",
       "cf_reported_news(uuid)", "cf_moderate_news(uuid)", "cf_moderate_profile(uuid)", "cf_reported_profile(uuid)",
       "cf_report_scope(uuid, uuid)", "cf_set_app_access(uuid, boolean, text)",
       "cf_audit(uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text)"]
WORKER = ["cf_before_message_expiry(uuid[])"]
OWNER_ONLY = ["cf_trg_commitment_guest_insert()", "cf_trg_commitment_guests()", "cf_is_rudel_admin(uuid, uuid)"]


@pytest.mark.parametrize("fn", API + WORKER + OWNER_ONLY)
def test_execute_only_where_needed(owner, fn):
    with owner.connect() as c:
        def may(role: str) -> bool:
            return c.execute(text("SELECT has_function_privilege(:r, :f, 'EXECUTE')"), {"r": role, "f": fn}).scalar()

        assert not may("public") and not may("cf_powersync")
        assert may("cf_api") == (fn in API)
        assert may("cf_worker") == (fn in WORKER)


def test_one_club_admin_function(owner):
    """Doppel aufgelöst: cf_i_am_club_admin bleibt, cf_is_club_admin ist weg."""
    with owner.connect() as c:
        assert c.execute(text("SELECT to_regprocedure('cf_is_club_admin()')")).scalar() is None
        assert c.execute(text("SELECT to_regprocedure('cf_i_am_club_admin()')")).scalar() is not None


def test_counts_only_for_visible_occurrences(owner, api_engine):
    with owner.connect() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, false)"), {"m": str(MIA)})
        hidden = c.execute(text("""SELECT c.occurrence_id FROM commitment c WHERE c.status = 'going'
                                     AND NOT c.occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
                                   LIMIT 1""")).scalar()
        seen = c.execute(text("""SELECT c.occurrence_id, count(*) FROM commitment c WHERE c.status = 'going'
                                   AND c.occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
                                 GROUP BY 1 LIMIT 1""")).one()
    assert hidden is not None, "Seed: Termin mit Zusagen, den Mia nicht sieht"
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert c.execute(text("SELECT going FROM cf_occurrence_counts(:o)"), {"o": hidden}).scalar_one() == 0
        assert c.execute(text("SELECT going FROM cf_occurrence_counts(:o)"), {"o": seen[0]}).scalar_one() == seen[1]
