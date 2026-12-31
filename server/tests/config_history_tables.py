"""Zuordnung für `test_config_history.py`: was bewusst nicht zum Verlauf der Einstellungen gehört.

Eine neue Tabelle oder Spalte lässt den Test scheitern, bis sie in `config_history.SECTIONS` oder hier steht.
Ausgenommen sind Inhalte (Termine, Chats, Plugin-Daten), Personenbezogenes (auch wer welche Rolle hat),
Anmeldungen und Laufzeit."""

NOT_SETTINGS = set("""
    alembic_version app_account_block attachment attendance attendance_total attendance_withdrawn audit_log
    club_asset command_log commitment commitment_guest config_backup config_snapshot consent_log conversation
    conversation_participant deletion_request document domain_event email_owner embedding_queue event
    event_consumer_offset event_dead_letter event_invitee event_notification_pref event_preview
    event_responsible event_rudel event_source event_source_write event_vector export_job extension_record
    extension_record_own file gcal_mapping gcal_queue goodbye_mail ical_token id_token_use late_decline
    link_preview_job live_location login_attempt login_ticket maintenance_window meet_cohost meet_room
    meet_space member member_block member_department member_email member_identity member_mail_state
    member_profile_field member_role member_sanction member_setting member_trait message message_edit
    message_reaction message_vector news_post news_post_rudel news_reaction news_vector notification
    notification_delivery notification_pref oauth_code oauth_connection oauth_token occurrence
    occurrence_responsible occurrence_stats oidc_code oidc_forgotten oidc_login oidc_logout oidc_recheck
    oidc_subject personal_change personal_key plugin_consent plugin_file plugin_link plugin_link_reminder
    plugin_mute plugin_notice plugin_notice_to plugin_record plugin_record_file plugin_schedule_run
    plugin_session plugin_subject plugin_submission poll poll_ballot poll_option poll_result poll_tally
    poll_vote problem_report push_subscription read_receipt read_receipt_start report report_target_type
    responsible_pending ride ride_passenger ride_vector route rudel_join_request rudel_membership
    rudel_notification_pref rules_acceptance second_factor second_factor_challenge second_factor_code
    second_factor_grace service_change service_namespace service_token session spatial_ref_sys sync_conflict
    sync_member_public sync_member_rudel_field sync_run system_notice webhook_delivery
""".split())

# Laufzeit, Zähler und Zugänge; von verbundenen Konten steht im Verlauf nur, dass es sie gibt
IGNORED_COLUMNS = {
    "document_target": ("access", "access_at"),
    "drive_account": ("client_id", "client_secret_enc", "connected_at", "connected_by", "email", "last_error",
        "refresh_token_enc"),
    "gcal_config": ("last_error", "last_full_sync_at", "last_sync_at", "purge_requested_at"),
    "google_group_map": ("added", "ambiguous", "approved_key", "error", "error_code", "google_members",
        "held_count", "held_key", "kept_admins", "last_ok_at", "last_run_at", "matched", "removed", "status",
        "unmatched"),
    "google_groups_config": ("last_error", "last_error_code", "last_started_at", "last_sync_at", "next_at"),
    "meet_account": ("client_id", "client_secret_enc", "connected_at", "connected_by", "email", "last_error",
                     "refresh_token_enc"),
    "member_source": ("config_changed_at", "secret_refreshed_at"),
    # `disabled_by_admin` folgt aus dem Status, den der Verlauf kennt
    "plugin": ("account_id", "disabled_by_admin", "installed_by", "previous_version", "scopes_ever",
        "update_checked_at", "update_error", "update_found"),
    "plugin_version": ("plugin_id", "sha256", "uploaded_by"),
    "rudel": ("member_count", "slug"),
    "rudel_folder": ("access", "access_at"),
    "screen": ("last_seen_at",),
    "service_account": ("changes_at", "changes_dropped", "events_blocked_at", "events_released_until"),
    "web_calendar": ("last_seen_at",),
    "webhook_subscription": ("disabled_reason", "failures"),
}
