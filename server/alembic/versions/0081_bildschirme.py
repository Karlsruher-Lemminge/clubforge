"""Bildschirm im Vereinsheim (screens.py): ein Link, der kommende Termine zeigt, ohne Konto.

- `screen` pflegen nur Vereins-Admins. Vom Link kennt der Server nur die Prüfsumme.
- `cf_screen` ist der einzige Weg ohne Anmeldung zu den Daten. Sie wählt selbst aus: Termine an den ganzen Verein und
  die ausgesuchter, nicht privater Gruppen, nie Personen, Zahlen oder Beschreibungen. Wird eine Gruppe später privat,
  fehlen ihre Termine beim nächsten Abruf.
"""

from alembic import op

revision = "0081"
down_revision = "0080"
branch_labels = None
depends_on = None

SCHEMA = """
CREATE TABLE screen (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE,
  rudel_ids uuid[] NOT NULL DEFAULT '{}',
  days integer NOT NULL DEFAULT 7 CHECK (days BETWEEN 1 AND 31),
  show_location boolean NOT NULL DEFAULT true,
  show_news boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE screen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON screen FROM cf_powersync;
CREATE POLICY screen_admin ON screen TO cf_api USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());

CREATE FUNCTION cf_screen(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE s screen;
BEGIN
  SELECT * INTO s FROM screen WHERE token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE screen SET last_seen_at = now()
  WHERE id = s.id AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes');
  RETURN jsonb_build_object('name', s.name, 'days', s.days,
    'events', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.start_at, x.title), '[]') FROM (
      SELECT coalesce(o.title_override, e.title) AS title, o.start_at, o.end_at, e.all_day,
             CASE WHEN s.show_location THEN coalesce(o.location_override, e.location) END AS location,
             o.cancelled_at IS NOT NULL AS cancelled,
             (SELECT coalesce(jsonb_agg(r.name ORDER BY r.name), '[]')
              FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
              WHERE NOT o.aud_club AND r.id = ANY (s.rudel_ids) AND r.visibility <> 'private') AS groups
      FROM occurrence o JOIN event e ON e.id = o.event_id
      WHERE e.deleted_at IS NULL AND o.end_at > now()
        AND o.start_at < (date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') + make_interval(days => s.days))
                         AT TIME ZONE 'Europe/Berlin'
        AND (o.aud_club OR EXISTS (SELECT 1 FROM unnest(s.rudel_ids) g(id)
                                   WHERE o.aud_rudel ? g.id::text
                                     AND cf_integration_audience_ok(false, o.aud_rudel, g.id)))
      ORDER BY o.start_at, title LIMIT 60) x),
    'news', CASE WHEN s.show_news THEN (
      SELECT coalesce(jsonb_agg(to_jsonb(n) ORDER BY n.published_at DESC), '[]') FROM (
      SELECT p.title, p.published_at FROM news_post p
      WHERE p.published AND p.aud_club AND p.published_at > now() - interval '14 days'
      ORDER BY p.published_at DESC LIMIT 3) n) ELSE '[]' END);
END
$$;
REVOKE ALL ON FUNCTION cf_screen(text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_screen(text) TO cf_api;
"""


def upgrade() -> None:
    op.execute(SCHEMA)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_screen(text)")
    op.execute("DROP TABLE screen")
