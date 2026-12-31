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


# Positivliste (Migration 0043): Was cf_api ausführen darf, brauchen Policies oder die API. Eine neue DEFINER-Funktion
# bekommt cf_api über die Default Privileges automatisch; dann hier eintragen oder in der Migration entziehen.
API_MAY_EXECUTE = {
    "cf_plugin_member_checks(uuid,uuid[],integer)", "cf_drive_connected()", "cf_group_drive(uuid)",
    "cf_occurrence_history(uuid)", "cf_link_decline_days(uuid)", "cf_plugin_own_group(uuid)",
    "cf_occurrence_has_deps(uuid)", "cf_service_event_ids()", "cf_service_occurrence_ids()",
    "cf_service_responsible(uuid[],uuid[])", "cf_service_live_groups(uuid[])", "cf_service_event_state()",
    "cf_service_events_block()",
    "cf_plugin_stats_occurrences(uuid,timestamp with time zone,timestamp with time zone,uuid)",
    "cf_plugin_stats_people(uuid,timestamp with time zone,timestamp with time zone,uuid)",
    "cf_plugin_stats_commitments(uuid,timestamp with time zone,timestamp with time zone,timestamp with time zone,"
    "uuid,integer)",
    "cf_plugin_stats_restricted(uuid,timestamp with time zone,timestamp with time zone)",
    "cf_google_managed(uuid)", "cf_google_unmap(uuid,boolean)", "cf_google_roles(uuid)",  # 0108, 0111
    "cf_meet_credentials()", "cf_meet_note(text)",
    "cf_admin_memberships()", "cf_link_external(uuid,text)", "cf_add_rudel_members(uuid,uuid[],uuid[])",
    "cf_admin_role_grants()",
    "cf_admin_member_roles()", "cf_audit(uuid,uuid,text,text,uuid,uuid,jsonb,jsonb,text)",
    "cf_blocked_by_any(uuid,uuid[])", "cf_club_asset(text)", "cf_club_settings()", "cf_consent_log_admin(uuid)",
    "cf_conversation_readers(uuid)", "cf_default_grants(uuid)", "cf_group_image_held(uuid)",
    "cf_delete_club_role(uuid)",
    "cf_drop_attachments(text,uuid[],interval)", "cf_export_file(uuid)", "cf_ext_delete_namespace(text)",
    "cf_ext_namespaces()", "cf_has_capability(uuid,uuid,text)", "cf_i_am_club_admin()", "cf_integration_login(text)",
    "cf_integration_may_write(text)", "cf_integration_members()",
    "cf_integration_deliver_members(uuid,text,text)", "cf_integration_member_run(uuid)",
    "cf_integration_club_wide(text,uuid)",
    "cf_integration_notices(timestamp with time zone)",
    "cf_integration_occurrences(timestamp with time zone,timestamp with time zone)",
    "cf_integration_owner_ok(text,uuid)", "cf_is_club_admin()", "cf_is_rudel_member(uuid,uuid)",
    "cf_match_identity(text,text,text,boolean)", "cf_link_identity(text,text,uuid,text,text)", "cf_note_login(uuid)",
    "cf_email_login_member(text,text[])", "cf_end_push(uuid)", "cf_member_private(uuid[])",
    "cf_moderate_attachment(uuid)",
    "cf_moderate_message(uuid,text)", "cf_moderate_news(uuid)", "cf_moderate_profile(uuid)",
    "cf_my_admin_rudel_ids()", "cf_my_conversation_ids()", "cf_my_report_info(uuid)", "cf_my_rudel_ids()",
    "cf_news_audience(text,uuid[])", "cf_note_login_rejection(text,text,text,uuid[])", "cf_occurrence_counts(uuid)",
    "cf_participant_visible_occurrence_ids()", "cf_passenger_visible_ride_ids()", "cf_poll_recount(uuid)",
    "cf_poll_cast(uuid,uuid,uuid)",
    "cf_second_factor_required(uuid)",
    "cf_promote_waitlist(uuid,integer,boolean)", "cf_push_subscribe(uuid,text,text,text,text,text)",
    "cf_remove_attachment(uuid)", "cf_report_scope(uuid,uuid)", "cf_report_threshold(text,uuid,integer)",
    "cf_reported_attachments(uuid)", "cf_reported_message(uuid)", "cf_reported_message_edits(uuid)",
    "cf_reported_news(uuid)", "cf_reported_profile(uuid)", "cf_reviews(text,uuid,uuid)", "cf_ride_people(uuid)",
    "cf_semantic_candidates(text,vector,integer)", "cf_set_app_access(uuid,boolean,text)",
    "cf_set_member_roles(uuid,uuid[])", "cf_visible_event_ids()", "cf_visible_news_ids()",
    "cf_visible_occurrence_ids()", "cf_my_attendance_occurrence_ids()", "cf_occurrence_has_attendance(uuid)",
    # Anmeldedienst für Apps (0070)
    "cf_confirm_email(uuid,text)", "cf_my_apps()", "cf_oidc_app(text)", "cf_oidc_client(text,text)",
    "cf_oidc_connect(uuid,uuid,text,interval)", "cf_oidc_logout(uuid,uuid,text)", "cf_oidc_preview(uuid)",
    "cf_oidc_take_code(uuid,text)", "cf_oidc_userinfo(text)",
    # Nutzerinhalte (0061)
    "cf_my_receipts_from()", "cf_message_readers(uuid)",  # 0092
    "cf_live_points(uuid)",  # 0093
    "cf_word_filter()", "cf_file_open(uuid,uuid)", "cf_held_image(uuid)", "cf_pending_images()",
    "cf_decide_image(uuid,boolean)", "cf_report_decidable(text,uuid,uuid)",
    # Plugins (0052)
    "cf_integration_groups()", "cf_integration_namespace(text,boolean)", "cf_plugin_member(uuid,uuid)",
    "cf_plugin_member_roles(uuid,uuid)", "cf_plugin_page_settings(uuid)", "cf_plugin_remove(uuid)",
    "cf_plugin_service(uuid)", "cf_plugin_subject(uuid,uuid,boolean)", "cf_plugins(text,uuid)",
    # Plugins (0053)
    "cf_my_plugins()", "cf_plugin_consent(uuid,uuid,text,boolean)", "cf_plugin_file(text,text,text)",
    "cf_plugin_session(text)",
    # Sammlungen der Plugins (0054)
    "cf_ext_forget(uuid,text,uuid)", "cf_ext_gone(uuid,text,uuid)", "cf_plugin_known_member(uuid,uuid)",
    "cf_plugin_synced(uuid)",
    "cf_manages_plugins()", "cf_manages_plugin(uuid)", "cf_manages_any_plugin()", "cf_manages_account(uuid)",  # 0118
    "cf_plugin_acted(uuid)", "cf_plugin_forget_me(uuid)",
    "cf_plugins_off()", "cf_plugins_barred()", "cf_plugin_groups(uuid)", "cf_plugin_entries(uuid)",
    "cf_ext_submit(uuid,text,uuid,text,uuid,jsonb,integer,boolean)",
    "cf_plugin_listed(uuid[])", "cf_plugin_owner_ok(uuid,text,uuid,boolean)", "cf_plugin_record_delete(uuid,uuid)",
    "cf_plugin_may(uuid,text,text,text,uuid,uuid)", "cf_plugin_own_record(uuid,uuid)",
    "cf_plugin_channels()", "cf_plugin_message(uuid)", "cf_plugin_message_add(uuid,uuid,text,uuid,text)",
    "cf_plugin_message_drop(uuid)", "cf_plugin_messages_since(timestamp with time zone)",
    "cf_screen(text)", "cf_web_calendar(text)",
    "cf_plugin_open_forms(uuid)", "cf_plugin_reviews(uuid,text)", "cf_plugin_submit(uuid,uuid,text,text,jsonb)",
    "cf_plugin_file_bytes(uuid)", "cf_plugin_files_set(uuid,uuid,uuid[])",
    "cf_plugin_record_count(uuid,text)", "cf_plugin_assistants()", "cf_plugin_owners(uuid,text)",
    "cf_plugin_roles(uuid)", "cf_plugin_service_owner(uuid,text,uuid)", "cf_plugin_unnamed(uuid)",
    "cf_plugin_subjects(uuid,uuid[],uuid[])", "cf_plugin_usage(uuid,boolean,text,text,uuid,uuid)",
    "cf_plugin_limit(uuid,text,uuid,uuid,uuid,jsonb,jsonb)",
    "cf_plugin_notices(uuid)", "cf_plugin_notice_add(uuid,uuid,text,text,integer)", "cf_plugin_role_filled(uuid,text)",
    "cf_integration_occurrence_details(timestamp with time zone,timestamp with time zone)",
    "cf_integration_commitments(timestamp with time zone,timestamp with time zone)",
    "cf_integration_logged(text)",  # 0066
    "cf_integration_attendance(timestamp with time zone,timestamp with time zone)",
    "cf_integration_occurrence_start(uuid)", "cf_integration_group_members(uuid)",
    "cf_integration_changes(bigint,integer)", "cf_integration_news(timestamp with time zone,uuid,integer)",  # 0076
    "cf_plugin_reads_club(uuid)",  # 0069
    # Freigabe (0055)
    "cf_may_use(text,uuid,uuid)",
    # Persönliche Keys (0057)
    "cf_hold_account(uuid)",
    "cf_personal_login(text)", "cf_oauth_login(text,text)", "cf_oauth_take_code(text)", "cf_oauth_end(uuid)",
    "cf_oauth_end_unlisted(text[],boolean)", "cf_oidc_api_rights(uuid)", "cf_oidc_api_end(uuid)",
    "cf_oidc_api_connect(uuid,uuid,text,text,text,interval)",
    "cf_oauth_connect(uuid,uuid,text,text,interval,interval,integer)", "cf_oauth_room(uuid,text[],integer)",
    "cf_oauth_refresh(text,text,text,text,text,interval,interval)",
}
# Der Worker braucht mindestens diese (Zustellung, Glocke, Ablauf von Nachrichten, Terminvorschau)
WORKER_NEEDS = {"cf_occurrence_has_deps(uuid)",
                "cf_conversation_readers(uuid)", "cf_occurrence_counts(uuid)", "cf_club_settings()",
                "cf_integration_login(text)", "cf_before_message_expiry(uuid[])", "cf_refresh_event_preview(uuid[])",
                "cf_match_identity(text,text,text,boolean)",
                "cf_plugin_groups(uuid)"}


def _may(c, role: str, definer: list) -> set[str]:
    return {r.fn for r in definer
            if c.execute(text("SELECT has_function_privilege(:r, :o, 'EXECUTE')"), {"r": role, "o": r.oid}).scalar()}


def test_api_executes_only_the_positive_list(owner, definer):
    with owner.connect() as c:
        api, worker = _may(c, "cf_api", definer), _may(c, "cf_worker", definer)
    assert api == API_MAY_EXECUTE, (sorted(api - API_MAY_EXECUTE), sorted(API_MAY_EXECUTE - api))
    assert WORKER_NEEDS <= worker, sorted(WORKER_NEEDS - worker)


def test_trigger_functions_need_no_execute(owner):
    """Trigger feuern ohne EXECUTE-Recht der handelnden Rolle; aufrufen kann sie weder die API noch der Worker."""
    with owner.connect() as c:
        bad = c.execute(text(f"""SELECT d.fn FROM ({DEFINER}) d JOIN pg_proc p ON p.oid = d.oid
                                 WHERE p.prorettype = 'trigger'::regtype
                                   AND (has_function_privilege('cf_api', d.oid, 'EXECUTE')
                                        OR has_function_privilege('cf_worker', d.oid, 'EXECUTE'))""")).scalars().all()
    assert bad == []


def test_definer_search_path_ends_with_pg_temp(owner, definer):
    """Eine temporäre Tabelle gleichen Namens überdeckt in DEFINER-Funktionen nichts (pg_temp zuletzt, 0043)."""
    with owner.connect() as c:
        configs = {r.fn: c.execute(text("SELECT coalesce(proconfig, '{}') FROM pg_proc WHERE oid = :o"),
                                   {"o": r.oid}).scalar() for r in definer}
    bad = [fn for fn, cfg in configs.items()
           if not any(s.replace(" ", "") == "search_path=public,pg_temp" for s in cfg)]
    assert bad == []
