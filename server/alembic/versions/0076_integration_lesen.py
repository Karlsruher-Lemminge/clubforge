"""Integrations-API liest einen einzelnen Termin, Mitglieder einer Gruppe und Neuigkeiten (docs/api/integration.md).

- `cf_integration_occurrence_start`: nur der Beginn eines sichtbaren Einzeltermins. Den Rest liest die API über
  dieselben Funktionen wie die Liste (`cf_integration_occurrences`), damit es eine Regel bleibt.
- `cf_integration_group_members`: wer zu einer nicht privaten Gruppe gehört; verlangt `groups:read` und `members:read`
  und nennt nur, wen das Konto auch über `/members` liest.
- `cf_integration_news`: veröffentlichte Neuigkeiten mit Text, eigenes Recht `news:read:text`. Ohne die verfassende
  Person; ging sie auch an private Gruppen, steht nur das übrige Ziel da.

Revision ID: 0076
"""

from alembic import op

revision = "0076"
down_revision = "0074"

FUNCTIONS = """
CREATE FUNCTION cf_integration_occurrence_start(p_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT o.start_at FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'events:read' = ANY (a.scopes)
  WHERE o.id = p_id AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id)
$$;

CREATE FUNCTION cf_integration_group_members(p_rudel uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id FROM cf_integration_groups() g
  JOIN rudel_membership rm ON rm.rudel_id = g.id JOIN cf_integration_members() m ON m.id = rm.member_id
  WHERE g.id = p_rudel ORDER BY m.id
$$;

CREATE FUNCTION cf_integration_news(p_before timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (id uuid, title text, body text, audience text, rudel_ids jsonb, important boolean,
               published_at timestamptz, edited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT n.id, n.title, n.body, n.audience, cf_integration_public_rudel(n.aud_rudel), n.important, n.published_at,
         n.edited_at
  FROM news_post n
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'news:read:text' = ANY (a.scopes)
  WHERE n.published AND cf_integration_audience_ok(n.aud_club, n.aud_rudel, a.rudel_id)
    AND (p_before IS NULL OR (n.published_at, n.id) < (p_before, p_before_id))
  ORDER BY n.published_at DESC, n.id DESC LIMIT p_limit
$$;
"""

API = ["cf_integration_occurrence_start(uuid)", "cf_integration_group_members(uuid)",
       "cf_integration_news(timestamptz, uuid, integer)"]


def upgrade() -> None:
    op.execute(FUNCTIONS)
    for f in API:
        op.execute(f"REVOKE ALL ON FUNCTION {f} FROM PUBLIC, cf_api, cf_worker")
        op.execute(f"GRANT EXECUTE ON FUNCTION {f} TO cf_api")


def downgrade() -> None:
    op.execute("DROP FUNCTION " + ", ".join(API))
