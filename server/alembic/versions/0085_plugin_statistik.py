"""Statistik für Plugins (`clubforge/plugins/stats.py`), nur Funktionen und ein Index.

Beide Rechte prüft `cf_plugin_stats_ok`: Plugin an und für die Person freigegeben, Recht erteilt, Rolle aus
`stats.visible_to`. Termine nur für private Gruppen kommen nirgends vor.

- `cf_plugin_stats_occurrences`, `cf_plugin_stats_people`: Grundlage der Zahlen (`stats:read`). Personen heißen darin
  nur 1, 2, 3 …, bei jedem Aufruf neu gemischt; die Fünf-Personen-Grenze zieht `stats.py`.
- `cf_plugin_stats_commitments`: Verlauf der Zu- und Absagen (`stats:pseudonymous`), ohne Termine mit eingeschränkter
  Teilnehmerliste und ohne Anonymisierte. `cf_plugin_stats_restricted` zählt, wie viele Termine deshalb fehlen.

Revision ID: 0085
"""

from alembic import op

revision = "0085"
down_revision = "0084"

FUNCTIONS = """
CREATE INDEX domain_event_commitment ON domain_event (aggregate_id, seq)
  WHERE type IN ('CommitmentChanged', 'WaitlistPromoted');

CREATE FUNCTION cf_plugin_stats_ok(p_plugin uuid, p_scope text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version
    JOIN service_account a ON a.id = p.account_id AND a.disabled_at IS NULL
    WHERE p.id = p_plugin AND p.status = 'enabled' AND p_scope = ANY (p.scopes)
      AND cf_may_use('plugin', p.id, cf_member())
      AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(v.manifest->'stats'->'visible_to') x(role)
                  WHERE x.role = ANY (cf_plugin_member_roles(p.id, cf_member()))))
$$;

CREATE FUNCTION cf_plugin_stats_occurrences(p_plugin uuid, p_from timestamptz, p_to timestamptz, p_rudel uuid)
RETURNS TABLE (id uuid, event_id uuid, title text, rudel_ids jsonb, start_at timestamptz, cancelled boolean,
               capacity integer, taken boolean, present integer, absent integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT o.id, o.event_id, e.title, cf_integration_public_rudel(e.rudel_ids), o.start_at, o.cancelled_at IS NOT NULL,
         coalesce(o.capacity_override, e.capacity),
         t.id IS NOT NULL OR EXISTS (SELECT 1 FROM attendance x WHERE x.occurrence_id = o.id),
         coalesce(t.present, 0), coalesce(t.absent, 0)
  FROM plugin p JOIN service_account a ON a.id = p.account_id, occurrence o JOIN event e ON e.id = o.event_id
  LEFT JOIN attendance_total t ON t.id = o.id
  WHERE p.id = p_plugin AND cf_plugin_stats_ok(p_plugin, 'stats:read')
    AND e.deleted_at IS NULL AND o.start_at >= p_from AND o.start_at < p_to
    AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id)
    AND (p_rudel IS NULL OR cf_integration_public_rudel(e.rudel_ids) ? p_rudel::text)
$$;

-- Eine Zeile je Person und Termin. `*_at`: letzter Wechsel auf Zu- bzw. Absage; nur ein neuer Kommentar ist keiner.
-- `was_going`: Die Absage nahm eine Zusage zurück.
CREATE FUNCTION cf_plugin_stats_people(p_plugin uuid, p_from timestamptz, p_to timestamptz, p_rudel uuid)
RETURNS TABLE (occurrence_id uuid, person bigint, status text, present boolean, going_at timestamptz,
               declined_at timestamptz, was_going boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH salt AS MATERIALIZED (SELECT gen_random_uuid()::text AS s),
  occ AS MATERIALIZED (SELECT x.id FROM cf_plugin_stats_occurrences(p_plugin, p_from, p_to, p_rudel) x
                       WHERE NOT x.cancelled),
  facts AS (
    SELECT coalesce(c.occurrence_id, t.occurrence_id) AS occurrence_id, coalesce(c.member_id, t.member_id) AS member_id,
           c.status, t.present
    FROM (SELECT * FROM commitment WHERE occurrence_id IN (SELECT id FROM occ)) c
    FULL JOIN (SELECT * FROM attendance WHERE occurrence_id IN (SELECT id FROM occ)) t
      ON t.occurrence_id = c.occurrence_id AND t.member_id = c.member_id),
  moves AS (
    SELECT DISTINCT ON (d.aggregate_id, m, s) d.aggregate_id AS occurrence_id, m, s, d.occurred_at,
           d.payload->>'previous' = 'going' AS was_going
    FROM domain_event d, LATERAL (SELECT (d.payload->>'member_id')::uuid AS m,
           CASE d.type WHEN 'WaitlistPromoted' THEN 'going' ELSE d.payload->>'status' END AS s) y
    WHERE d.type IN ('CommitmentChanged', 'WaitlistPromoted') AND d.aggregate_id IN (SELECT id FROM occ)
      AND s IN ('going', 'declined') AND d.payload->>'previous' IS DISTINCT FROM s
    ORDER BY d.aggregate_id, m, s, d.seq DESC)
  SELECT f.occurrence_id, dense_rank() OVER (ORDER BY md5(salt.s || f.member_id::text)), f.status, f.present,
         g.occurred_at, n.occurred_at, coalesce(n.was_going, false)
  FROM facts f CROSS JOIN salt
  LEFT JOIN moves g ON g.occurrence_id = f.occurrence_id AND g.m = f.member_id AND g.s = 'going'
  LEFT JOIN moves n ON n.occurrence_id = f.occurrence_id AND n.m = f.member_id AND n.s = 'declined'
$$;

-- Termine des Zeitraums für den Verlauf; `restricted` wie in `cf_integration_occurrence_details` (0066)
CREATE FUNCTION cf_plugin_stats_scope(p_plugin uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, event_id uuid, restricted boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT o.id, o.event_id, e.participants_visibility = 'responsible' OR EXISTS (
           SELECT 1 FROM event_rudel er JOIN rudel r ON r.id = er.rudel_id
           WHERE er.event_id = e.id AND r.visibility = 'private')
  FROM plugin p JOIN service_account a ON a.id = p.account_id, occurrence o JOIN event e ON e.id = o.event_id
  WHERE p.id = p_plugin AND cf_plugin_stats_ok(p_plugin, 'stats:pseudonymous')
    AND e.deleted_at IS NULL AND o.start_at >= p_from AND o.start_at < p_to
    AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id)
$$;

CREATE FUNCTION cf_plugin_stats_commitments(p_plugin uuid, p_from timestamptz, p_to timestamptz,
                                            p_after timestamptz, p_after_id uuid, p_limit integer)
RETURNS TABLE (id uuid, at timestamptz, member_id uuid, occurrence_id uuid, event_id uuid, status text, previous text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT d.id, d.occurred_at, m.id, x.id, x.event_id,
         CASE d.type WHEN 'WaitlistPromoted' THEN 'going' ELSE d.payload->>'status' END,
         CASE d.type WHEN 'WaitlistPromoted' THEN 'waitlist' ELSE d.payload->>'previous' END
  FROM cf_plugin_stats_scope(p_plugin, p_from, p_to) x
  JOIN domain_event d ON d.aggregate_id = x.id AND d.type IN ('CommitmentChanged', 'WaitlistPromoted')
  JOIN member m ON m.id = (d.payload->>'member_id')::uuid AND m.anonymized_at IS NULL
  WHERE NOT x.restricted AND (p_after IS NULL OR (d.occurred_at, d.id) > (p_after, p_after_id))
  ORDER BY d.occurred_at, d.id LIMIT p_limit
$$;

CREATE FUNCTION cf_plugin_stats_restricted(p_plugin uuid, p_from timestamptz, p_to timestamptz) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT count(*) FROM cf_plugin_stats_scope(p_plugin, p_from, p_to) WHERE restricted $$;
"""

API = ("cf_plugin_stats_occurrences(uuid, timestamptz, timestamptz, uuid)",
       "cf_plugin_stats_people(uuid, timestamptz, timestamptz, uuid)",
       "cf_plugin_stats_commitments(uuid, timestamptz, timestamptz, timestamptz, uuid, integer)",
       "cf_plugin_stats_restricted(uuid, timestamptz, timestamptz)")
INNER = ("cf_plugin_stats_scope(uuid, timestamptz, timestamptz)", "cf_plugin_stats_ok(uuid, text)")


def upgrade() -> None:
    op.execute(FUNCTIONS)
    for fn in (*API, *INNER):
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
    for fn in API:
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO cf_api")


def downgrade() -> None:
    for fn in (*API[1:], API[0], *INNER):
        op.execute(f"DROP FUNCTION {fn}")
    op.execute("DROP INDEX domain_event_commitment")
