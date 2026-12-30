"""Jede Spalte, die auf ein Mitglied zeigt, ist für Datenexport und Anonymisierung entschieden (SPEC.md § 10.4/10.5).

Eine neue Tabelle mit Personenbezug macht diese Tests rot, bis sie in `lifecycle.build_export` bzw. `OWN_ROWS` steht
oder hier mit einem Grund."""

import re

from sqlalchemy import text

from clubforge import lifecycle

from .conftest import PERSONAS

TOM = PERSONAS["tom"]

# Fremdschlüssel auf member und Spalten, die eine Person ohne Fremdschlüssel nennen
COLUMNS = """
    SELECT c.conrelid::regclass::text AS tab, a.attname AS col
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
    WHERE c.contype = 'f' AND c.confrelid = 'member'::regclass
    UNION
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type = 'uuid'
      AND (column_name ~ '(^|_)(member|author|actor|reporter|driver)_id$'
           OR (table_name, column_name) = ('rudel_capability_grant', 'subject_id'))
      AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')"""

ADMIN = "Amtshandlung in der Verwaltung, keine Angabe zur Person; steht im Audit-Log"
OTHERS = "wer für andere gehandelt hat; die Zeile gehört der anderen Person"
SECRET = "nur Hashes und Fristen, ein Schlüssel"
COPY = "Kopie für den Sync oder eine Warteschlange, das Original steht im Export"

NOT_EXPORTED = {
    # Gründe wie im Docstring von build_export und in docs/betrieb/datenschutz.md
    ("notification", "member_id"): "zitiert Nachrichten anderer",
    ("notification_delivery", "member_id"): "zitiert Nachrichten anderer",
    ("command_log", "member_id"): "technisches Protokoll, die Inhalte stehen im Export",
    ("domain_event", "actor_id"): "technisches Protokoll, die Inhalte stehen im Export",
    ("audit_log", "actor_id"): "Protokoll der Verwaltung, nennt andere",
    ("report", "target_author_id"): "schützt, wer gemeldet hat; Folgen stehen unter massnahmen",
    ("member_block", "blocked_member_id"): "wer sie blockiert hat, erfährt sie nicht",
    ("export_job", "member_id"): "der Export selbst",
    ("poll", "created_by"): "die Frage steht als eigene Nachricht im Export",
    ("attachment", "created_by"): "steht über die Datei in dateien.json",
    ("commitment_guest", "host_member_id"): "steht bei der Zusage",
    ("plugin_notice", "member_id"): "zählt zwei Tage lang für Grenzen",
    ("plugin_notice_to", "member_id"): "zählt zwei Tage lang für Grenzen",
    ("extension_record_own", "member_id"): COPY,
    ("sync_member_public", "id"): COPY,
    ("sync_member_rudel_field", "member_id"): COPY,
    ("responsible_pending", "member_id"): COPY,
    ("oidc_recheck", "member_id"): COPY,
    ("login_ticket", "member_id"): SECRET,
    ("plugin_session", "member_id"): SECRET,
    ("oauth_code", "member_id"): SECRET,
    ("oidc_code", "member_id"): SECRET,
    ("second_factor_code", "member_id"): SECRET,
    ("commitment", "set_by"): OTHERS,
    ("attendance", "set_by"): OTHERS,
    ("late_decline", "set_by"): OTHERS,
    ("message", "deleted_by"): OTHERS,
    ("rudel_join_request", "decided_by"): OTHERS,
    **{(t, c): ADMIN for t, c in (
        ("member_sanction", "created_by"), ("member_sanction", "lifted_by"), ("report", "decided_by"),
        ("deletion_request", "done_by"), ("problem_report", "done_by"), ("email_owner", "set_by"),
        ("member_identity", "by_admin"), ("sync_conflict", "resolved_by"), ("sync_run", "requested_by"),
        ("member_source", "updated_by"), ("club_setting", "updated_by"), ("club_asset", "created_by"),
        ("club_rules", "updated_by"), ("word_filter", "updated_by"), ("maintenance_window", "created_by"),
        ("system_notice", "created_by"), ("service_account", "created_by"), ("service_token", "created_by"),
        ("webhook_subscription", "created_by"), ("gcal_config", "updated_by"), ("google_groups_config", "updated_by"),
        ("google_group_map", "created_by"), ("meet_account", "connected_by"), ("drive_account", "connected_by"),
        ("plugin", "installed_by"), ("plugin_version", "uploaded_by"))},
}

# `member_id` außerhalb von OWN_ROWS: was `anonymize_member` damit macht
STAYS = "bleibt als „Ehemaliges Mitglied“"
KEPT = {
    "commitment": STAYS + " ohne Kommentar, Künftiges ist abgesagt",
    "ride_passenger": STAYS + ", Künftiges ist abgesagt",
    "event_responsible": STAYS + ", nur Vergangenes",
    "occurrence_responsible": STAYS + ", nur Vergangenes",
    "event_invitee": STAYS + ", nur Vergangenes",
    "message_reaction": STAYS,
    "news_reaction": STAYS,
    "poll_vote": STAYS,
    "conversation_participant": STAYS + ", hält Unterhaltungen zusammen",
    "deletion_request": "Nachweis der Löschung ohne Notiz, zwei Jahre",
    "rudel_membership": "eigens gelöscht, mit Ereignis",
    "member_sanction": "eigens gelöscht",
    "attendance": "attendance.freeze",
    "plugin_subject": "bis der Dienst des Plugins davon weiß (lifecycle.retention)",
    "extension_record_own": "Trigger an extension_record",
    "sync_member_rudel_field": "Trigger am Profil",
    "responsible_pending": "Warteschlange, Minuten",
    "oidc_recheck": "Warteschlange, Minuten",
}


def columns(owner) -> set[tuple[str, str]]:
    with owner.connect() as c:
        found = {(r.tab, r.col) for r in c.execute(text(COLUMNS))}
    assert len(found) > 80  # leer oder wenig hieße, die Abfrage stimmt nicht
    return found


def test_every_personal_column_is_exported_or_explained(owner, monkeypatch):
    asked: list[str] = []
    rows = lifecycle._rows
    monkeypatch.setattr(lifecycle, "_rows", lambda conn, sql, **p: asked.append(sql) or rows(conn, sql, **p))
    with owner.connect() as c:
        lifecycle.build_export(c, TOM)

    def exported(tab: str, col: str) -> bool:
        return any(re.search(rf"\b(FROM|JOIN) {tab}\b", s) and re.search(rf"\b{col} = :member_id\b", s) for s in asked)

    found = columns(owner)
    done = {x for x in found if exported(*x)}
    assert sorted(found - done - NOT_EXPORTED.keys()) == []
    assert sorted(NOT_EXPORTED.keys() - found) == []  # veraltete Einträge
    assert sorted(NOT_EXPORTED.keys() & done) == []


def test_every_own_row_is_anonymized_or_explained(owner):
    tables = {tab for tab, col in columns(owner) if col == "member_id"}
    own = set(lifecycle.OWN_ROWS)
    assert sorted(tables - own - KEPT.keys()) == []
    assert sorted((own | KEPT.keys()) - tables) == []
    assert sorted(own & KEPT.keys()) == []


def test_readme_names_every_file(owner):
    with owner.connect() as c:
        files = lifecycle.build_export(c, TOM)
    assert [f for f in files if not re.search(rf"^{re.escape(f)}\s", lifecycle.README, re.M)] == []
