"""Änderungsverlauf eines Termins (SPEC.md F-EVT-02 AK6): Lesefunktion über das Protokoll der Ereignisse.

Keine neue Tabelle: `domain_event` hält Änderungen 13 Monate und die API liest es sonst nicht. Die Funktion prüft selbst
dasselbe Recht wie `events.can_edit_occurrence` und gibt nur die Ereignisse dieses Termins und seiner Serie heraus.
Teilte jemand die Serie („dieser und folgende“), gehört auch die Zeit in der alten Serie dazu (`EventSplit`).

Revision ID: 0091
"""

from alembic import op

revision = "0091"
down_revision = "0090"


def upgrade() -> None:
    op.execute("""
CREATE INDEX domain_event_history ON domain_event (aggregate_id, seq)
  WHERE type IN ('OccurrenceChanged', 'OccurrenceRescheduled', 'OccurrenceCancelled', 'OccurrenceUncancelled',
                 'EventUpdated', 'EventLocationChanged');
CREATE INDEX domain_event_split ON domain_event ((payload->>'new_event_id')) WHERE type = 'EventSplit';

CREATE FUNCTION cf_occurrence_history(p_occurrence uuid)
RETURNS TABLE (at timestamptz, tx text, seq bigint, type text, actor_id uuid, payload jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH RECURSIVE occ AS (
    SELECT o.id, o.event_id, o.created_at FROM occurrence o JOIN event e ON e.id = o.event_id
    WHERE o.id = p_occurrence AND e.deleted_at IS NULL AND cf_member() IS NOT NULL AND (
      e.created_by = cf_member() OR cf_is_club_admin()
      OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = cf_member())
      OR EXISTS (SELECT 1 FROM occurrence_responsible r WHERE r.occurrence_id = o.id AND r.member_id = cf_member())
      OR EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                 WHERE er.event_id = e.id AND rm.member_id = cf_member() AND rm.role = 'admin'))),
  -- Serien, zu denen der Termin gehörte; `upto`: nur bis zur Teilung
  chain(event_id, upto) AS (
    SELECT event_id, NULL::bigint FROM occ
    UNION ALL
    SELECT s.aggregate_id, s.seq FROM chain c JOIN domain_event s
      ON s.type = 'EventSplit' AND s.payload->>'new_event_id' = c.event_id::text
         AND s.seq < coalesce(c.upto, s.seq + 1)),
  found AS (
    SELECT d.* FROM domain_event d JOIN occ ON d.aggregate_id = occ.id
      WHERE d.type IN ('OccurrenceChanged', 'OccurrenceRescheduled', 'OccurrenceCancelled', 'OccurrenceUncancelled')
    UNION ALL
    SELECT d.* FROM chain c JOIN domain_event d ON d.aggregate_id = c.event_id
      WHERE d.type IN ('EventUpdated', 'EventLocationChanged') AND d.seq < coalesce(c.upto, d.seq + 1)
    UNION ALL
    SELECT d.* FROM chain c JOIN domain_event d
      ON d.type = 'EventSplit' AND d.payload->>'new_event_id' = c.event_id::text)
  SELECT f.occurred_at, f.txid::text, f.seq, f.type, f.actor_id, f.payload FROM found f, occ
  WHERE f.occurred_at >= occ.created_at
  ORDER BY f.seq DESC LIMIT 500
$$;
REVOKE ALL ON FUNCTION cf_occurrence_history(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_occurrence_history(uuid) TO cf_api;
""")


def downgrade() -> None:
    op.execute("""DROP FUNCTION cf_occurrence_history(uuid);
                  DROP INDEX domain_event_split; DROP INDEX domain_event_history""")
