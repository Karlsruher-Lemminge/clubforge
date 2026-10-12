"""RLS mengenbasiert statt pro Zeile.

Befund im Spike: Policies mit einer Prüffunktion pro Zeile (cf_can_see_*) brauchen bei 100.000 Nachrichten
pro Abfrage Sekunden. Jetzt liefern SECURITY-DEFINER-Funktionen die Menge der sichtbaren IDs; Postgres
berechnet sie einmal pro Abfrage (InitPlan). Die Form `x = ANY (ARRAY(SELECT f()))` statt `x IN (SELECT f())`
ist Absicht: Nur sie kann einen B-Tree-Index nutzen; sonst wählt der Planer z. B. den BM25-Index als Vollscan. Gleiche Regeln wie authz.py.

Revision ID: 0002
"""

from alembic import op

revision = "0002"
down_revision = "0001"

FUNCTIONS = """
CREATE OR REPLACE FUNCTION cf_my_rudel_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT rudel_id FROM rudel_membership WHERE member_id = cf_member() $$;

CREATE OR REPLACE FUNCTION cf_visible_event_base_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  -- ohne Mitglieds-Kontext nichts (fail closed), sonst wären Vereinstermine für jede Verbindung sichtbar
  SELECT id FROM event WHERE deleted_at IS NULL AND visibility = 'club' AND cf_member() IS NOT NULL
  UNION SELECT e.id FROM event e JOIN event_rudel er ON er.event_id = e.id
        JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
        WHERE e.deleted_at IS NULL AND e.visibility = 'rudel' AND rm.member_id = cf_member()
  UNION SELECT e.id FROM event e JOIN event_invitee ei ON ei.event_id = e.id
        WHERE e.deleted_at IS NULL AND e.visibility = 'private' AND ei.member_id = cf_member()
  UNION SELECT e.id FROM event e JOIN event_responsible r ON r.event_id = e.id
        WHERE e.deleted_at IS NULL AND r.member_id = cf_member()
$$;

-- Termine: sichtbare Events plus eigene Zusagen (F-EVT-07 AK3)
CREATE OR REPLACE FUNCTION cf_visible_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id FROM occurrence o WHERE o.event_id = ANY (ARRAY(SELECT cf_visible_event_base_ids()))
  UNION SELECT c.occurrence_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION cf_visible_event_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_visible_event_base_ids()
  UNION SELECT o.event_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE c.member_id = cf_member() AND e.deleted_at IS NULL
$$;

-- Termine, deren Teilnehmerliste ich sehen darf (F-RSVP-02: alle bzw. nur Verantwortliche)
CREATE OR REPLACE FUNCTION cf_participant_visible_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE o.id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))
    AND (e.participants_visibility = 'all'
         OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = cf_member()))
$$;

CREATE OR REPLACE FUNCTION cf_my_conversation_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT id FROM conversation WHERE rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) $$;
"""

POLICIES = [
    ("rudel", "visibility <> 'private' OR id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
    ("rudel_membership", "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
    ("event", "id = ANY (ARRAY(SELECT cf_visible_event_ids()))"),
    ("event_rudel", "event_id = ANY (ARRAY(SELECT cf_visible_event_ids()))"),
    ("event_invitee", "event_id = ANY (ARRAY(SELECT cf_visible_event_ids()))"),
    ("event_responsible", "event_id = ANY (ARRAY(SELECT cf_visible_event_ids()))"),
    ("occurrence", "id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"),
    ("occurrence_stats", "id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"),
    ("commitment", "member_id = cf_member() OR occurrence_id = ANY (ARRAY(SELECT cf_participant_visible_occurrence_ids()))"),
    ("conversation", "id = ANY (ARRAY(SELECT cf_my_conversation_ids()))"),
    ("message", "conversation_id = ANY (ARRAY(SELECT cf_my_conversation_ids()))"),
    ("message_reaction", "message_id = ANY (ARRAY(SELECT id FROM message))"),  # RLS von message greift in der Unterabfrage
    ("notification", "member_id = cf_member()"),
]


def upgrade() -> None:
    op.execute(FUNCTIONS)
    for table, check in POLICIES:
        for action in ("select", "update", "delete"):
            op.execute(f"DROP POLICY IF EXISTS {table}_{action} ON {table}")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
        op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")


def downgrade() -> None:
    raise NotImplementedError("Spike: kein Downgrade für 0002")
