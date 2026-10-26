"""Härtung aus dem Review (2026-10-26): Rechte in der Datenbank enger, damit ein Fehler in der API nicht gleich alles
öffnet. Rein ergänzend, keine Datenänderung.

- A1: `member` behält kein Tabellenrecht für cf_api. Lesbar sind alle Spalten außer Login- und Sperrdaten (`email`,
  `zitadel_sub`, `app_blocked_reason`, `idp_email`, `external_id`); die liefert `cf_member_private()` nur der Person
  selbst und Vereins-Admins. Schreiben darf die API nur `display_name` (Profil), `zitadel_sub` (erste Anmeldung) und
  `is_club_admin` (Verwaltung). Neue Spalten von `member` brauchen künftig ein eigenes `GRANT SELECT (spalte)`.
  `session` und `ical_token` bleiben ohne RLS: Anmeldung, Refresh und Kalender-Abo laufen ohne Mitgliedskontext und
  finden die Zeile nur über den Hash des Tokens. `command_log`/`domain_event`: Lesen nur über den Schlüssel bzw. im
  Worker; dass `command_log` nur die eigene Antwort liefert, prüft `commands.run` (Review D5).
- A2: Schreib-Policies mit `WITH CHECK (true)`. UPDATE prüft dieselbe Bedingung wie USING: Die Sichtbarkeitsfunktionen
  sehen den Stand vor der Anweisung, also bleibt weiches Löschen erlaubt, aber keine Zeile lässt sich in einen fremden
  Bereich umhängen. INSERT in Unterhaltungen, Zusagen, Fahrten, Reaktionen, Anhänge, Neuigkeiten und
  Beitrittsanfragen nur dort, wo die Person das Ziel sieht. Verwaltungstabellen (`rudel`, `department`, `place`,
  `club_role`, `member_role`) schreiben nur Vereins-Admins; `rudel_membership` und `rudel_capability_grant` außerdem
  Rudel-Admins, sich selbst eintragen nur als `member`. Ohne Prüfung bleiben Einfügungen, die erst später im selben
  Command sichtbar werden (Event, Einzeltermin, Event-Ziele, Unterhaltung, Glocke, Zahlen): Teilen einer Serie legt
  ein Event mit der ursprünglichen Ersteller:in an.
  `report`: Prüfende ändern nur die Entscheidungsspalten (Spaltenrecht), die meldende Person liest ihre Meldung nicht
  mehr per RLS (Snapshot und Entscheidung bleiben Prüfenden vorbehalten); Duplikat und Tageslimit beim Melden prüft
  `cf_my_report_info`. Auf dem Gerät kommen die eigenen Meldungen weiter über den Stream `me`.
- A3: Teilen einer Serie (`UPDATE occurrence SET event_id`) zieht die Zielgruppe beider Event-Zeilen und die
  Terminvorschau sofort nach.
- A4: cf_api führt nur noch DEFINER-Funktionen aus, die Policies oder die API brauchen (Positivliste in
  `test_definer_grants.py`); Trigger-Funktionen führen weder cf_api noch cf_worker aus (Postgres prüft das Recht nur
  beim Anlegen des Triggers).
- A5: Alle DEFINER-Funktionen suchen in `public, pg_temp`: eine temporäre Tabelle gleichen Namens überdeckt nichts.
- E2: Gelöschte oder von der Moderation entfernte Nachrichten verlieren ihren Text auch in der Glocke und in den
  Zustellaufträgen (wie abgelaufene in `worker.expire_messages`); offene Aufträge werden verworfen.
- Neue Tabellen: `id_token_use` (eingelöste ID-Tokens der App, nur Hashes, ohne Personenbezug, daher ohne RLS) und
  `event_dead_letter` (Ereignisse, an denen ein Consumer wiederholt scheitert; nur der Worker).

Revision ID: 0043
"""

from alembic import op

revision = "0043"
down_revision = "0042"

PATH = "public, pg_temp"

# ---------------------------------------------------------------- A1: member

PRIVATE_COLUMNS = ("email", "zitadel_sub", "app_blocked_reason", "idp_email", "external_id")
API_UPDATE_COLUMNS = ("display_name", "zitadel_sub", "is_club_admin", "updated_at")

MEMBER = f"""
REVOKE SELECT, INSERT, UPDATE, DELETE ON member FROM cf_api;
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid = 'member'::regclass AND attnum > 0 AND NOT attisdropped
             AND attname NOT IN ({", ".join(f"'{c}'" for c in PRIVATE_COLUMNS)}) LOOP
    EXECUTE format('GRANT SELECT (%I) ON member TO cf_api', c);
  END LOOP;
END $$;
GRANT UPDATE ({", ".join(API_UPDATE_COLUMNS)}) ON member TO cf_api;

-- Login- und Sperrdaten: die Person selbst und Vereins-Admins (Verwaltung, Konflikte der Mitgliederquelle)
CREATE FUNCTION cf_member_private(p_ids uuid[] DEFAULT NULL)
RETURNS TABLE (id uuid, email text, zitadel_sub text, app_blocked_reason text, idp_email text, external_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = {PATH} AS
$$
  SELECT m.id, m.email, m.zitadel_sub, m.app_blocked_reason, m.idp_email, m.external_id FROM member m
  WHERE (m.id = cf_member() OR cf_is_club_admin()) AND (p_ids IS NULL OR m.id = ANY (p_ids))
$$;
REVOKE ALL ON FUNCTION cf_member_private(uuid[]) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_member_private(uuid[]) TO cf_api;
"""

MEMBER_DOWN = """
DROP FUNCTION cf_member_private(uuid[]);
REVOKE SELECT, UPDATE ON member FROM cf_api;
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT attname FROM pg_attribute WHERE attrelid = 'member'::regclass AND attnum > 0 AND NOT attisdropped LOOP
    EXECUTE format('REVOKE SELECT (%1$I), UPDATE (%1$I) ON member FROM cf_api', c);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON member TO cf_api;
"""

# ---------------------------------------------------------------- A2: Policies

ADMIN = "cf_is_club_admin()"
RUDEL_ADMIN = f"(rudel_id = ANY (ARRAY(SELECT cf_my_admin_rudel_ids())) OR {ADMIN})"
VISIBLE_OCC = "occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"

# UPDATE-Policies: WITH CHECK = USING (der heutige Ausdruck wird aus pg_policies übernommen)
CHECK_LIKE_USING = [
    ("attachment", "attachment_update"), ("commitment", "commitment_update"),
    ("commitment_guest", "commitment_guest_update"), ("conversation", "conversation_update"),
    ("event", "event_update"), ("event_invitee", "event_invitee_update"),
    ("event_responsible", "event_responsible_update"), ("event_rudel", "event_rudel_update"),
    ("message", "message_update"), ("message_reaction", "message_reaction_update"),
    ("news_post", "news_post_update"), ("news_post_rudel", "news_post_rudel_update"),
    ("news_reaction", "news_reaction_update"), ("notification", "notification_update"),
    ("occurrence", "occurrence_update"), ("occurrence_responsible", "occurrence_responsible_update"),
    ("occurrence_stats", "occurrence_stats_update"), ("poll", "poll_update"), ("poll_option", "poll_option_update"),
    ("ride", "ride_update"), ("ride_passenger", "ride_passenger_update"), ("route", "route_update"),
    ("rudel_join_request", "rudel_join_request_update"),
]
# INSERT-Policies, deren Prüfung die USING-Bedingung der UPDATE-Policy derselben Tabelle ist
INSERT_LIKE_UPDATE = [
    ("attachment", "attachment_insert", "attachment_update"), ("message", "message_insert", "message_update"),
    ("poll", "poll_insert", "poll_update"), ("poll_option", "poll_option_insert", "poll_option_update"),
    ("route", "route_insert", "route_update"),
    ("commitment_guest", "commitment_guest_insert", "commitment_guest_update"),
]
# (Tabelle, Policy, Klausel, neu, alt)
EXPLICIT = [
    ("message_reaction", "message_reaction_insert", "WITH CHECK",
     "member_id = cf_member() AND message_id = ANY (ARRAY(SELECT message.id FROM message))", "true"),
    ("news_reaction", "news_reaction_insert", "WITH CHECK",
     "member_id = cf_member() AND news_post_id = ANY (ARRAY(SELECT cf_visible_news_ids()))", "true"),
    ("news_post", "news_post_insert", "WITH CHECK", "author_id = cf_member()", "true"),
    ("news_post_rudel", "news_post_rudel_insert", "WITH CHECK",
     "news_post_id = ANY (ARRAY(SELECT cf_visible_news_ids()))", "true"),
    ("commitment", "commitment_insert", "WITH CHECK", VISIBLE_OCC, "true"),
    ("ride", "ride_insert", "WITH CHECK", VISIBLE_OCC, "true"),
    ("ride_passenger", "ride_passenger_insert", "WITH CHECK",
     "member_id = cf_member() OR ride_id = ANY (ARRAY(SELECT cf_passenger_visible_ride_ids()))", "true"),
    ("rudel_join_request", "rudel_join_request_insert", "WITH CHECK", "member_id = cf_member()", "true"),
    # Rudel: anlegen und löschen nur Vereins-Admins; privat machen nur, wer danach noch drin ist (oder Vereins-Admin)
    ("rudel", "rudel_insert", "WITH CHECK", ADMIN, "true"),
    ("rudel", "rudel_update", "WITH CHECK",
     f"visibility <> 'private' OR id = ANY (ARRAY(SELECT cf_my_rudel_ids())) OR {ADMIN}", "true"),
    ("rudel", "rudel_delete", "USING", ADMIN,
     "visibility <> 'private' OR id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
    # Mitgliedschaften: sich selbst nur als Mitglied, Rollen und andere Personen nur Admins
    ("rudel_membership", "rudel_membership_insert", "WITH CHECK",
     f"(member_id = cf_member() AND role = 'member') OR {RUDEL_ADMIN}", "true"),
    ("rudel_membership", "rudel_membership_update", "WITH CHECK",
     f"(member_id = cf_member() AND role = 'member') OR {RUDEL_ADMIN}", "true"),
    ("rudel_membership", "rudel_membership_delete", "USING", f"member_id = cf_member() OR {RUDEL_ADMIN}",
     "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) "
     "OR (aud_public AND cf_member() IS NOT NULL)"),
    ("rudel_capability_grant", "rudel_capability_grant_insert", "WITH CHECK", RUDEL_ADMIN, "true"),
    ("rudel_capability_grant", "rudel_capability_grant_update", "WITH CHECK", RUDEL_ADMIN, "true"),
    ("rudel_capability_grant", "rudel_capability_grant_delete", "USING", RUDEL_ADMIN,
     "rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
    # Vereinsweite Stammdaten: nur Vereins-Admins (die Commands prüfen das schon)
    *[(t, f"{t}_{op}", clause, ADMIN, old)
      for t in ("department", "place", "club_role")
      for op, clause, old in (("insert", "WITH CHECK", "true"), ("update", "WITH CHECK", "true"),
                              ("delete", "USING", "cf_member() IS NOT NULL"))],
    ("member_role", "member_role_insert", "WITH CHECK", ADMIN, "true"),
    ("member_role", "member_role_update", "USING", ADMIN, "member_id = cf_member()"),
    ("member_role", "member_role_update", "WITH CHECK", ADMIN, "true"),
    ("member_role", "member_role_delete", "USING", ADMIN, "member_id = cf_member()"),
    # Meldungen: Prüfende sehen und entscheiden; die meldende Person liest nur über den Stream `me`
    ("report", "report_update", "WITH CHECK", "cf_reviews(scope, rudel_id, target_author_id)", "true"),
    ("report", "report_select", "USING", "cf_reviews(scope, rudel_id, target_author_id)",
     "reporter_id = cf_member() OR cf_reviews(scope, rudel_id, target_author_id)"),
]
REPORT_DECISION_COLUMNS = ("status", "outcome", "decided_by", "decided_at", "decision_note", "updated_at")


def _copy(table: str, policy: str, source: str, clause: str = "WITH CHECK") -> str:
    return f"""
DO $$
DECLARE q text;
BEGIN
  SELECT qual INTO STRICT q FROM pg_policies WHERE schemaname = 'public' AND tablename = '{table}'
    AND policyname = '{source}';
  EXECUTE format('ALTER POLICY %I ON %I {clause} (%s)', '{policy}', '{table}', q);
END $$"""


REPORT = f"""
REVOKE UPDATE ON report FROM cf_api;
GRANT UPDATE ({", ".join(REPORT_DECISION_COLUMNS)}) ON report TO cf_api;

-- Melden ohne Leserecht auf die eigenen Meldungen: Duplikat (deterministische ID) und Tageslimit (F-CHAT-08)
CREATE FUNCTION cf_my_report_info(p_id uuid) RETURNS TABLE (own boolean, recent bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = {PATH} AS
$$
  SELECT EXISTS (SELECT 1 FROM report WHERE id = p_id AND reporter_id = cf_member()),
         (SELECT count(*) FROM report WHERE reporter_id = cf_member() AND created_at > now() - interval '24 hours')
$$;
REVOKE ALL ON FUNCTION cf_my_report_info(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_my_report_info(uuid) TO cf_api;
"""

REPORT_DOWN = f"""
DROP FUNCTION cf_my_report_info(uuid);
REVOKE UPDATE ({", ".join(REPORT_DECISION_COLUMNS)}) ON report FROM cf_api;
GRANT UPDATE ON report TO cf_api;
"""

# ---------------------------------------------------------------- A3: Serien-Split

OCCURRENCE = f"""
CREATE OR REPLACE FUNCTION cf_trg_occurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = {PATH} AS
$$
BEGIN
  PERFORM cf_refresh_occurrence_audience(NEW.id);
  -- Serie geteilt (events.event_update): beide Event-Zeilen tragen Zusagen, Fahrten und Verantwortliche ihrer Termine
  IF TG_OP = 'UPDATE' AND OLD.event_id IS DISTINCT FROM NEW.event_id THEN
    PERFORM cf_refresh_event_row(OLD.event_id);
    PERFORM cf_refresh_event_row(NEW.event_id);
  END IF;
  RETURN NULL;
END
$$;
DROP TRIGGER occurrence_event_preview ON occurrence;
CREATE TRIGGER occurrence_event_preview
  AFTER INSERT OR UPDATE OF start_at, end_at, cancelled_at, title_override, event_id ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_preview_occurrence();
"""

OCCURRENCE_DOWN = """
CREATE OR REPLACE FUNCTION cf_trg_occurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ BEGIN PERFORM cf_refresh_occurrence_audience(NEW.id); RETURN NULL; END $$;
DROP TRIGGER occurrence_event_preview ON occurrence;
CREATE TRIGGER occurrence_event_preview AFTER INSERT OR UPDATE OF start_at, end_at, cancelled_at, title_override
  ON occurrence FOR EACH ROW EXECUTE FUNCTION cf_trg_event_preview_occurrence();
"""

# ---------------------------------------------------------------- E2: Text gelöschter Nachrichten

MESSAGE_NOTICES = f"""
CREATE FUNCTION cf_trg_message_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = {PATH} AS
$$
BEGIN
  UPDATE notification SET body = NULL, updated_at = now() WHERE message_id = NEW.id AND body IS NOT NULL;
  UPDATE notification_delivery SET body = NULL, updated_at = now(),
         status = CASE WHEN status = 'pending' THEN 'suppressed' ELSE status END,
         reason = CASE WHEN status = 'pending' THEN 'message_deleted' ELSE reason END
  WHERE message_id = NEW.id AND (body IS NOT NULL OR status = 'pending');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_message_gone() FROM PUBLIC, cf_api, cf_worker;
CREATE TRIGGER message_gone AFTER UPDATE OF deleted_at, moderation_state ON message FOR EACH ROW
  WHEN ((OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
        OR (NEW.moderation_state IN ('removed', 'hidden')
            AND OLD.moderation_state IS DISTINCT FROM NEW.moderation_state))
  EXECUTE FUNCTION cf_trg_message_gone();
"""

MESSAGE_NOTICES_DOWN = """
DROP TRIGGER message_gone ON message;
DROP FUNCTION cf_trg_message_gone();
"""

# ---------------------------------------------------------------- neue Tabellen

TABLES = """
CREATE TABLE id_token_use (token_hash text PRIMARY KEY, expires_at timestamptz NOT NULL);
REVOKE ALL ON id_token_use FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, INSERT, DELETE ON id_token_use TO cf_api;

CREATE TABLE event_dead_letter (
  consumer text NOT NULL,
  event_id uuid NOT NULL,
  error text NOT NULL,
  attempts int NOT NULL DEFAULT 1,
  failed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);
REVOKE ALL ON event_dead_letter FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_dead_letter TO cf_worker;
ALTER TABLE event_dead_letter ENABLE ROW LEVEL SECURITY;
"""

# ---------------------------------------------------------------- A4/A5: DEFINER-Funktionen

# Braucht weder eine Policy noch die API (Trigger und andere DEFINER-Funktionen rufen sie als Eigentümer auf)
API_REVOKE = [
    "cf_add_grant(uuid, text, text, uuid)", "cf_event_audience(uuid)",
    "cf_integration_audience_ok(boolean, jsonb, uuid)", "cf_integration_public_rudel(jsonb)",
    "cf_is_responsible(uuid, uuid)", "cf_profile_fields(uuid, text)", "cf_refresh_event_audience(uuid)",
    "cf_refresh_event_row(uuid)", "cf_refresh_member(uuid)", "cf_refresh_member_public(uuid)",
    "cf_refresh_member_rudel_fields(uuid)", "cf_refresh_news_row(uuid)", "cf_refresh_occurrence_audience(uuid)",
    "cf_visible_event_base_ids()",
]
# Trigger-Funktionen aus 0028, die schon vorher niemand ausführen durfte (Downgrade lässt sie so)
TRIGGER_KEEP_REVOKED = ("cf_trg_commitment_guest_insert", "cf_trg_commitment_guests")
DEFINER = """
  SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                    AND d.deptype = 'e')"""


def _definer_loop(body: str, where: str = "") -> str:
    return f"""
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN {DEFINER} {where} LOOP
    {body}
  END LOOP;
END $$"""


def upgrade() -> None:
    op.execute(TABLES)
    op.execute(MEMBER)
    op.execute(REPORT)
    for table, policy in CHECK_LIKE_USING:
        op.execute(_copy(table, policy, policy))
    for table, policy, source in INSERT_LIKE_UPDATE:
        op.execute(_copy(table, policy, source))
    for table, policy, clause, new, _ in EXPLICIT:
        op.execute(f"ALTER POLICY {policy} ON {table} {clause} ({new})")
    op.execute(OCCURRENCE)
    op.execute(MESSAGE_NOTICES)
    for fn in API_REVOKE:
        op.execute(f"REVOKE EXECUTE ON FUNCTION {fn} FROM cf_api")
    op.execute(_definer_loop("EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM cf_api, cf_worker', f);",
                             "AND p.prorettype = 'trigger'::regtype"))
    # A5 zuletzt, damit auch die Funktionen dieser Migration erfasst sind
    op.execute(_definer_loop(f"EXECUTE format('ALTER FUNCTION %s SET search_path = {PATH}', f);"))


def downgrade() -> None:
    op.execute(_definer_loop("EXECUTE format('ALTER FUNCTION %s SET search_path = public', f);"))
    keep = ", ".join(f"'{n}'" for n in TRIGGER_KEEP_REVOKED)
    op.execute(_definer_loop("EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_api, cf_worker', f);",
                             f"AND p.prorettype = 'trigger'::regtype AND p.proname NOT IN ({keep})"))
    for fn in API_REVOKE:
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO cf_api")
    op.execute(MESSAGE_NOTICES_DOWN)
    op.execute(OCCURRENCE_DOWN)
    for table, policy, clause, _, old in reversed(EXPLICIT):
        op.execute(f"ALTER POLICY {policy} ON {table} {clause} ({old})")
    for table, policy, _ in INSERT_LIKE_UPDATE:
        op.execute(f"ALTER POLICY {policy} ON {table} WITH CHECK (true)")
    for table, policy in CHECK_LIKE_USING:
        op.execute(f"ALTER POLICY {policy} ON {table} WITH CHECK (true)")
    op.execute(REPORT_DOWN)
    op.execute(MEMBER_DOWN)
    op.execute("DROP TABLE event_dead_letter, id_token_use")
